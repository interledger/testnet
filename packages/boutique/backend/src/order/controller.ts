import { NextFunction, Request } from 'express'
import { IOrderService } from './service'
import { Order } from './model'
import {
  BadRequest,
  Conflict,
  Unauthorized,
  Controller,
  InternalServerError,
  toSuccessResponse
} from '@shared/backend'
import { Logger } from 'winston'
import {
  GrantContinuationError,
  IOpenPayments,
  TokenInfo
} from '@/open-payments/service'
import { validate } from '@/middleware/validate'
import { IPaymentService } from '@/payment/service'
import { Knex } from 'knex'
import { OneClickCache } from '@/cache/one-click'
import {
  instantBuySchema,
  createOrderSchema,
  finishOrderSchema,
  finishOrderSpcSchema,
  setupFinishSchema,
  oneClickSetupSchema
} from '@boutique/shared'
import { OpenPaymentsClientError } from '@interledger/open-payments'
import { SpcPaymentParameters } from '@/open-payments/spc'

interface GetParams {
  id?: string
}

interface CreateResponse {
  redirectUrl: string
}

interface CreateOrderResponse {
  /** Absent when the AS offers SPC instead of a redirect. */
  redirectUrl?: string
  orderId: string
  spc?: SpcPaymentParameters
}

export interface IOrderController {
  get: Controller<Order>
  create: Controller<CreateOrderResponse>
  finish: Controller
  finishSpc: Controller
  setup: Controller<CreateResponse>
  setupFinish: Controller<TokenInfo>
  instantBuy: Controller
}

export class OrderController implements IOrderController {
  constructor(
    private knex: Knex,
    private logger: Logger,
    private openPayments: IOpenPayments,
    private orderService: IOrderService,
    private paymentService: IPaymentService,
    private oneClickCache: OneClickCache
  ) {}

  get = async (
    req: Request<GetParams>,
    res: TypedResponse<Order>,
    next: NextFunction
  ) => {
    try {
      const { params } = req
      if (!params.id) {
        throw new BadRequest('Order ID was not provided.')
      }

      const order = await this.orderService.get(params.id)

      res.status(200).json(toSuccessResponse(order))
    } catch (err) {
      this.logger.error(err)
      next(err)
    }
  }

  create = async (
    req: Request,
    res: TypedResponse<CreateOrderResponse>,
    next: NextFunction
  ) => {
    try {
      const { products, walletAddressUrl, interaction } = await validate(
        createOrderSchema,
        req.body
      )

      const order = await Order.transaction(async (trx) => {
        const newOrder = await this.orderService.create(
          { orderItems: products },
          trx
        )
        return await newOrder.calculateTotalAmount(trx)
      })

      const grant = await this.openPayments.preparePayment({
        order,
        walletAddressUrl,
        interaction
      })

      this.logger.debug(JSON.stringify(grant, null, 2))

      const spc = interaction === 'spc' ? grant.interact.spc : undefined
      const redirectUrl = grant.interact.redirect
      if (interaction === 'spc' && !spc) {
        this.logger.info(
          `AS did not offer SPC for order ${order.id}; falling back to redirect.`
        )
      }
      if (!spc && !redirectUrl) {
        this.logger.error(
          `AS returned neither SPC parameters nor a redirect for order ${order.id}.`
        )
        throw new InternalServerError()
      }

      res.status(201).json(
        toSuccessResponse({
          orderId: order.id,
          ...(redirectUrl ? { redirectUrl } : {}),
          ...(spc ? { spc } : {})
        })
      )
    } catch (err) {
      next(err)
    }
  }

  finish = async (req: Request, res: TypedResponse, next: NextFunction) => {
    try {
      const orderId = req.params.id
      if (!orderId) {
        throw new BadRequest('Order ID was not provided.')
      }

      const { interactRef, hash, result } = await validate(
        finishOrderSchema,
        req.body
      )

      const order = await this.orderService.ensurePendingState(orderId)

      if (result) {
        const isRejected = result === 'grant_rejected'
        const status = isRejected ? 200 : 400
        const message = isRejected ? 'SUCCESS' : 'FAILED'
        await this.knex.transaction(async (trx) => {
          await this.paymentService.fail(order.payments, trx)
        })
        res.status(status).json({ success: isRejected, message })
        return
      }

      await this.openPayments.verifyHash({
        interactRef,
        receivedHash: hash,
        clientNonce: order.payments.clientNonce,
        interactNonce: order.payments.interactNonce,
        walletAddressUrl: order.payments.walletAddress
      })
      await this.openPayments.createOutgoingPayment(order, interactRef)

      res.status(200).json({ success: true, message: 'SUCCESS' })
    } catch (err) {
      next(err)
    }
  }

  finishSpc = async (req: Request, res: TypedResponse, next: NextFunction) => {
    try {
      const orderId = req.params.id
      if (!orderId) {
        throw new BadRequest('Order ID was not provided.')
      }

      const { spc } = await validate(finishOrderSpcSchema, req.body)

      const order = await this.orderService.ensurePendingState(orderId)

      // A duplicate or concurrent submission must neither continue the grant
      // again nor fail a payment that the first submission may have created.
      // The order's outcome is settled by `processPendingPayments`.
      if (!(await this.paymentService.claimContinuation(order.payments))) {
        throw new Conflict('The payment was already submitted.')
      }

      try {
        await this.openPayments.createOutgoingPaymentWithSpc(order, spc)
      } catch (err) {
        // Only a rejected continuation guarantees that no outgoing payment
        // exists. For any later error the payment may have been created, so
        // it stays pending and `processPendingPayments` settles it.
        if (err instanceof GrantContinuationError) {
          try {
            await this.knex.transaction(async (trx) => {
              await this.paymentService.fail(order.payments, trx)
            })
          } catch (failErr) {
            this.logger.error(
              `Could not mark payment for order ${order.id} as failed.`,
              failErr
            )
          }
        }
        throw err
      }

      res.status(200).json({ success: true, message: 'SUCCESS' })
    } catch (err) {
      next(err)
    }
  }

  setup = async (
    req: Request,
    res: TypedResponse<CreateResponse>,
    next: NextFunction
  ) => {
    try {
      const { walletAddressUrl, amount } = await validate(
        oneClickSetupSchema,
        req.body
      )

      const redirectUrl = await this.openPayments.setupOneClick(
        walletAddressUrl,
        Number(amount)
      )
      res.status(200).json(toSuccessResponse({ redirectUrl }))
    } catch (err) {
      next(err)
    }
  }

  setupFinish = async (
    req: Request,
    res: TypedResponse<TokenInfo>,
    next: NextFunction
  ) => {
    try {
      const { interactRef, hash, identifier, result } = await validate(
        setupFinishSchema,
        req.body
      )

      const identifierData = await this.oneClickCache.get(identifier)

      if (!identifierData) {
        this.logger.error(
          `Could not find interaction data for identifier "${identifier}"`
        )
        throw new InternalServerError()
      }

      if (result) {
        const isRejected = result === 'grant_rejected'
        const status = isRejected ? 200 : 400
        const message = isRejected ? 'SUCCESS' : 'FAILED'
        res.status(status).json({ success: isRejected, message })
        return
      }

      await this.openPayments.verifyHash({
        interactRef,
        receivedHash: hash,
        clientNonce: identifierData.clientNonce,
        interactNonce: identifierData.interactNonce,
        walletAddressUrl: identifierData.walletAddressUrl
      })

      const tokenInfo = await this.openPayments.continueGrant({
        accessToken: identifierData.continueToken,
        url: identifierData.continueUri,
        interactRef
      })

      res.status(200).json(
        toSuccessResponse({
          ...tokenInfo,
          walletAddressUrl: identifierData.walletAddressUrl
        })
      )
    } catch (err) {
      next(err)
    }
  }

  instantBuy = async (
    req: Request,
    res: TypedResponse<CreateResponse>,
    next: NextFunction
  ) => {
    let order: Order
    try {
      const args = await validate(instantBuySchema, req.body)

      order = await Order.transaction(async (trx) => {
        const newOrder = await this.orderService.create(
          { orderItems: args.products },
          trx
        )
        return await newOrder.calculateTotalAmount(trx)
      })
      const tokenInfo = await this.openPayments.instantBuy({ order, ...args })

      res.status(200).json(
        toSuccessResponse({
          ...tokenInfo,
          walletAddressUrl: args.walletAddressUrl
        })
      )
    } catch (err) {
      if (err instanceof OpenPaymentsClientError && err.status === 401) {
        next(
          new Unauthorized('Instant-buy is not valid please initiate it again')
        )
        await Order.transaction(async (trx) => {
          return await this.orderService.delete(order!.id, trx)
        })
      } else next(err)
    }
  }
}
