import { AccountService } from '@/account/service'
import { IncomingPaymentService } from '@/incomingPayment/service'
import { WalletAddress } from '@/walletAddress/model'
import {
  incomingPaymentRegexp,
  isOwnOpenPaymentsUrl,
  rememberRemoteReceiver,
  replaceIlpDev,
  toBaseUnits
} from '@/utils/helpers'
import { WalletAddressService } from '@/walletAddress/service'
import { QuoteWithFees } from './controller'
import { RatesService } from '@/rates/service'
import { BadRequest, InternalServerError } from '@shared/backend'
import { RhyzaAdminClient } from '@/rhyza/admin-client'
import { Quote as RhyzaQuote } from '@/rhyza/types'
import { OpenPaymentsClient, RemoteWalletAddress } from '@/openPayments/client'
import { randomUUID } from 'crypto'

// Long enough to read and accept the quote, and for the payment to finish.
const REMOTE_INCOMING_PAYMENT_LIFETIME_MS = 10 * 60 * 1000

interface IQuoteService {
  create: (params: CreateQuoteParams) => Promise<QuoteWithFees>
}

type CreateQuoteParams = {
  userId: string
  walletAddressId: string
  amount: number
  isReceive: boolean
  receiver: string
  vopNonce?: string
  description?: string
}

type ConvertParams = {
  from: string
  to: string
  amount: bigint
}

export class QuoteService implements IQuoteService {
  constructor(
    private accountService: AccountService,
    private incomingPaymentService: IncomingPaymentService,
    private ratesService: RatesService,
    private walletAddressService: WalletAddressService,
    private rhyzaAdminClient: RhyzaAdminClient,
    private openPaymentsClient: OpenPaymentsClient
  ) {}

  async create(params: CreateQuoteParams): Promise<QuoteWithFees> {
    const existingWalletAddress = await WalletAddress.query().findById(
      params.walletAddressId
    )

    if (!existingWalletAddress || !existingWalletAddress.active) {
      throw new BadRequest('Invalid wallet address')
    }

    const { assetCode, assetScale } = await this.accountService.findAccountById(
      existingWalletAddress.accountId,
      params.userId
    )

    const account = await this.accountService.getAccountById(
      params.userId,
      existingWalletAddress.accountId
    )
    const balance = account.balance

    const originalValue = toBaseUnits(params.amount, assetScale)

    if (Number(balance) < originalValue) {
      throw new BadRequest('Not enough funds in account')
    }

    let value = originalValue

    const isIncomingPayment = incomingPaymentRegexp.test(params.receiver)

    let receiverUrl = params.receiver
    let assetDetails
    let remoteReceiver: RemoteWalletAddress | undefined
    if (isIncomingPayment) {
      const payment = await this.incomingPaymentService.getExternalPayment(
        params.receiver
      )
      assetDetails = {
        assetCode: payment.receivedAmount.assetCode,
        assetScale: payment.receivedAmount.assetScale
      }
    } else {
      const receiver = await this.walletAddressService.getByUrl(
        replaceIlpDev(params.receiver)
      )
      if (receiver) {
        if (!receiver.active) {
          throw new BadRequest('Invalid receiver wallet address')
        }
        receiverUrl = receiver.url
        assetDetails = {
          assetCode: receiver.account.assetCode,
          assetScale: receiver.account.assetScale
        }
      } else if (isOwnOpenPaymentsUrl(replaceIlpDev(params.receiver))) {
        throw new BadRequest('Invalid receiver wallet address')
      } else {
        // Refuses here if paying other providers isn't configured.
        remoteReceiver = await this.openPaymentsClient.getWalletAddress(
          params.receiver
        )
        assetDetails = {
          assetCode: remoteReceiver.assetCode,
          assetScale: remoteReceiver.assetScale
        }
        if (params.isReceive) {
          // The same amount of money, at the receiver's scale.
          value = toBaseUnits(params.amount, remoteReceiver.assetScale)
        }
      }
    }

    if (params.isReceive && assetDetails.assetCode !== assetCode) {
      let convertedValue = await this.convert({
        from: assetCode,
        to: assetDetails.assetCode,
        amount: value
      })
      if (isIncomingPayment) {
        // Snap to the request's remaining amount if within 1%; skip if unknown or paid.
        const payment = await this.incomingPaymentService
          .getPaymentDetailsByUrl(params.receiver)
          .catch(() => undefined)

        const amount =
          payment && payment.value > 0
            ? BigInt(Math.round(payment.value * 10 ** assetDetails.assetScale))
            : undefined

        if (
          amount &&
          Math.abs(1 - Number(amount) / Number(convertedValue)) < 0.01
        ) {
          convertedValue = amount
        }
      }

      value = convertedValue
    }

    if (value > BigInt(Number.MAX_SAFE_INTEGER)) {
      throw new BadRequest('Amount is too large')
    }

    let paymentIntentType:
      | { paymentIntentId: string }
      | { paymentIntentUrl: string }

    if (isIncomingPayment) {
      paymentIntentType = { paymentIntentUrl: params.receiver }
    } else if (remoteReceiver) {
      paymentIntentType = {
        paymentIntentUrl: await this.openPaymentsClient.createIncomingPayment({
          walletAddress: remoteReceiver,
          incomingAmount: params.isReceive ? value : undefined,
          expiresAt: new Date(Date.now() + REMOTE_INCOMING_PAYMENT_LIFETIME_MS),
          description: params.description
        })
      }
    } else {
      const { id } = await this.rhyzaAdminClient.createPaymentIntent({
        walletAddress: receiverUrl,
        incomingAmount: params.isReceive ? Number(value) : undefined,
        expiresAt: params.isReceive
          ? undefined
          : new Date(Date.now() + 1000 * 15).toISOString(),
        metadata:
          params.description || params.vopNonce
            ? { description: params.description, vopNonce: params.vopNonce }
            : undefined
      })
      paymentIntentType = { paymentIntentId: id }
    }

    const amountParams = params.isReceive
      ? { receiveAmount: value.toString() }
      : { debitAmount: value.toString() }

    const rhyzaQuote = await this.rhyzaAdminClient.createQuote({
      id: randomUUID(),
      walletAddress: existingWalletAddress.url,
      ...amountParams,
      ...paymentIntentType
    })

    if (rhyzaQuote.state !== 'COMPLETED') {
      throw new BadRequest('Could not calculate quote')
    }

    if (!rhyzaQuote.debitAmount || !rhyzaQuote.receiveAmount) {
      throw new InternalServerError()
    }

    // Conversion and the 1% snap can raise the debit above the requested amount.
    if (Number(balance) < Number(rhyzaQuote.debitAmount)) {
      throw new BadRequest('Not enough funds in account')
    }

    if (remoteReceiver) {
      rememberRemoteReceiver(rhyzaQuote.paymentIntentId, {
        url: params.receiver,
        publicName: remoteReceiver.publicName
      })
    }

    const quote: QuoteWithFees = {
      id: rhyzaQuote.id,
      paymentIntentId: rhyzaQuote.paymentIntentId,
      debitAmount: {
        assetCode,
        assetScale,
        value: rhyzaQuote.debitAmount
      },
      receiveAmount: {
        ...assetDetails,
        value: rhyzaQuote.receiveAmount
      }
    }

    return this.addConversionInfo(quote, rhyzaQuote)
  }

  private async addConversionInfo(
    quote: QuoteWithFees,
    rhyzaQuote: RhyzaQuote
  ): Promise<QuoteWithFees> {
    if (quote.receiveAmount.assetCode === quote.debitAmount.assetCode) {
      return quote
    }

    // exchangeRate is Rhyza's pre-fee rate in base units; round away float error.
    const receiveInSenderCurrency = rhyzaQuote.exchangeRate
      ? BigInt(
          Math.round(
            Number(quote.receiveAmount.value) / rhyzaQuote.exchangeRate
          )
        )
      : await this.convert({
          from: quote.receiveAmount.assetCode,
          to: quote.debitAmount.assetCode,
          amount: BigInt(quote.receiveAmount.value)
        })
    let fee = BigInt(quote.debitAmount.value) - receiveInSenderCurrency
    // Rounding can land just below zero.
    if (fee < 0n) fee = 0n

    return {
      ...quote,
      fee: {
        value: fee.toString(),
        assetScale: quote.debitAmount.assetScale,
        assetCode: quote.debitAmount.assetCode
      }
    }
  }

  private async convert(params: ConvertParams): Promise<bigint> {
    const conversionRate = await this.ratesService.getRates(params.from)
    return BigInt(
      (Number(params.amount) * conversionRate.rates[params.to]).toFixed()
    )
  }
}
