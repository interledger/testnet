import { Account } from '@/account/model'
import { AccountService } from '@/account/service'
import { Env } from '@/config/env'
import { RhyzaAdminClient } from '@/rhyza/admin-client'
import axios from 'axios'
import { getRandomValues } from 'crypto'
import { Cache, RedisClient } from '@shared/backend'
import { WalletAddress } from './model'
import { TransactionService } from '@/transaction/service'
import { Conflict, NotFound } from '@shared/backend'
import { WalletAddressOP } from '@wallet/shared'
import { replaceIlpDev } from '@/utils/helpers'
import type { PasskeyService } from '@/passkey/service'
import type { Logger } from 'winston'

export interface UpdateWalletAddressArgs {
  userId: string
  accountId: string
  walletAddressId: string
  publicName: string
}

export interface CreateWalletAddressArgs {
  userId: string
  accountId: string
  walletAddressName: string
  publicName: string
  isCard?: boolean
}

export type GetWalletAddressArgs = {
  walletAddressId: string
  accountId: string
  userId: string
}

export type WalletAddressList = {
  wmWalletAddresses: WalletAddress[]
  walletAddresses: WalletAddress[]
}

interface IWalletAddressService {
  create: (params: CreateWalletAddressArgs) => Promise<WalletAddress>
  update: (args: UpdateWalletAddressArgs) => Promise<void>
  list: (userId: string, accountId: string) => Promise<WalletAddress[]>
  getById: (args: GetWalletAddressArgs) => Promise<WalletAddress>
  softDelete: (userId: string, id: string) => Promise<void>
}

export const createWalletAddressIfFalsy = async ({
  walletAddress,
  userId,
  accountId,
  publicName,
  walletAddressService
}: {
  walletAddress?: WalletAddress
  userId: string
  accountId: string
  publicName: string
  walletAddressService: WalletAddressService
}): Promise<WalletAddress> => {
  if (walletAddress) {
    return walletAddress
  }

  const newWalletAddress = await walletAddressService.create({
    userId,
    accountId,
    walletAddressName: getRandomValues(new Uint32Array(1))[0].toString(16),
    publicName
  })

  return newWalletAddress
}

export class WalletAddressService implements IWalletAddressService {
  private cache: Cache<WalletAddress>
  constructor(
    private accountService: AccountService,
    private rhyzaAdminClient: RhyzaAdminClient,
    private env: Env,
    redisClient: RedisClient,
    private transactionService: TransactionService,
    private passkeyService: PasskeyService,
    private logger: Logger
  ) {
    this.cache = new Cache<WalletAddress>(redisClient, 'WalletAddresses')
  }

  async create(args: CreateWalletAddressArgs): Promise<WalletAddress> {
    const account = await this.accountService.findAccountById(
      args.accountId,
      args.userId
    )
    // Rafiki validates wallet-address identifiers as HTTPS URLs.
    const openPaymentsIdentifierHost = this.env.OPEN_PAYMENTS_HOST.replace(
      /^http:\/\//,
      'https://'
    )
    const url = `${openPaymentsIdentifierHost}/${args.walletAddressName}`
    let walletAddress = await WalletAddress.query().findOne({ url })
    // Whether this call made the address active, so a failed passkey sync
    // can undo exactly that.
    let activated = false

    if (walletAddress) {
      if (
        walletAddress.accountId != args.accountId ||
        account.userId !== args.userId
      ) {
        throw new Conflict(
          'This wallet address already exists. Please choose another name.'
        )
      } else if (
        walletAddress.accountId === args.accountId &&
        account.userId === args.userId
      ) {
        if (!walletAddress.active) {
          activated = true
          await this.rhyzaAdminClient
            .activateWalletAddress(walletAddress.id)
            .catch((e) => {
              if (!(e instanceof Conflict)) {
                throw e
              }
            })
        }
        walletAddress = await WalletAddress.query().patchAndFetchById(
          walletAddress.id,
          {
            publicName: args.publicName,
            active: true
          }
        )
      }
    } else {
      const rhyzaWalletAddress = await this.rhyzaAdminClient
        .createWalletAddress({
          pathName: args.walletAddressName,
          assetCode: account.assetCode,
          publicName: args.publicName,
          isActive: true
        })
        .catch((e) => {
          // Exists in Rhyza only, e.g. after a DB reset.
          if (e instanceof Conflict) {
            throw new Conflict(
              'This wallet address already exists. Please choose another name.'
            )
          }
          throw e
        })

      walletAddress = await WalletAddress.query().insert({
        url,
        publicName: args.publicName,
        accountId: args.accountId,
        id: rhyzaWalletAddress.id,
        isCard: args.isCard
      })
      activated = true

      await this.cache.set(walletAddress.id, walletAddress, {
        expiry: 60
      })
    }

    try {
      await this.passkeyService.syncToWalletAddress(
        args.userId,
        walletAddress.id
      )
    } catch (e) {
      // An active address without the user's passkeys cannot approve
      // payments. Leave it inactive instead: creating it again reactivates it
      // and retries the sync.
      if (activated) await this.deactivateAfterFailedSync(walletAddress.id)
      throw e
    }

    return walletAddress
  }

  private async deactivateAfterFailedSync(id: string): Promise<void> {
    try {
      await this.rhyzaAdminClient.deactivateWalletAddress(id).catch((e) => {
        if (!(e instanceof Conflict)) throw e
      })
      await WalletAddress.query().findById(id).patch({ active: false })
      await this.cache.delete(id)
    } catch (e) {
      this.logger.error(
        `Could not deactivate wallet address ${id} after a failed passkey sync`,
        e
      )
    }
  }

  async list(userId: string, accountId: string): Promise<WalletAddress[]> {
    const account = await this.accountService.findAccountById(accountId, userId)

    const walletAddressesResult = await WalletAddress.query()
      .where('accountId', account.id)
      .where('active', true)

    return walletAddressesResult
  }

  async listAll(userId: string): Promise<WalletAddress[]> {
    return WalletAddress.query()
      .where({ active: true })
      .joinRelated('account')
      .where({
        'account.userId': userId
      })
  }

  async getById(args: GetWalletAddressArgs): Promise<WalletAddress> {
    await this.accountService.findAccountById(args.accountId, args.userId)

    const walletAddress = await WalletAddress.query()
      .findById(args.walletAddressId)
      .where('active', true)
      .where('accountId', args.accountId)

    if (!walletAddress) {
      throw new NotFound()
    }

    return walletAddress
  }

  async listIdentifiersByUserId(userId: string): Promise<string[]> {
    const accounts = await Account.query()
      .where('userId', userId)
      .withGraphFetched('walletAddresses')

    return accounts.flatMap((account) =>
      account.walletAddresses.map(({ url }) => url)
    )
  }

  async belongsToUser(userId: string, url: string): Promise<boolean> {
    const walletAddress = await WalletAddress.query()
      .findOne({ url })
      .withGraphFetched('account')
      .modifyGraph('account', (builder) => {
        builder.where({ userId })
      })

    return !!walletAddress?.account
  }

  /**
   * This is a soft delete functionality. The wallet address will never be
   * deleted. We will change its `active` column to `false` when the user
   * wants to delete it.
   * */
  async softDelete(userId: string, id: string): Promise<void> {
    const walletAddress = await WalletAddress.query().findById(id)

    if (!walletAddress) {
      throw new NotFound()
    }

    // Check if the user owns the wallet address.
    // This function throws a NotFoundException.
    await this.accountService.findAccountById(walletAddress.accountId, userId)
    await this.rhyzaAdminClient
      .deactivateWalletAddress(walletAddress.id)
      .catch((e) => {
        if (!(e instanceof Conflict)) {
          throw e
        }
      })
    await WalletAddress.query().findById(id).patch({
      active: false
    })
    await this.transactionService.updateTransaction(
      { walletAddressId: walletAddress.id },
      { deletedAt: new Date() }
    )
  }

  async update(args: UpdateWalletAddressArgs): Promise<void> {
    const { userId, accountId, walletAddressId, publicName } = args
    const walletAddress = await this.getById({
      userId,
      accountId,
      walletAddressId
    })

    const trx = await WalletAddress.startTransaction()

    try {
      await walletAddress.$query(trx).patch({ publicName })

      await this.cache.delete(walletAddressId)
      const updatedWalletAddress = await walletAddress
        .$query(trx)
        .findById(walletAddressId)
      if (updatedWalletAddress) {
        await this.cache.set(walletAddressId, updatedWalletAddress, {
          expiry: 60
        })
      }

      await trx.commit()
    } catch {
      await trx.rollback()
    }
  }

  public async getExternalWalletAddress(url: string): Promise<WalletAddressOP> {
    url = replaceIlpDev(url)
    const headers = {
      'Host': new URL(url).host,
      'Content-Type': 'application/json',
      'Accept': 'application/json'
    }
    url =
      this.env.NODE_ENV === 'development'
        ? url.replace('https://', 'http://')
        : url

    const res = await axios.get(url, { headers })
    return res.data
  }

  async findByIdWithoutValidation(id: string) {
    const cacheHit = await this.cache.get(id)
    if (cacheHit) {
      //* TODO: reset ttl
      return cacheHit
    }

    const walletAddress = await WalletAddress.query()
      .findById(id)
      .where('active', true)

    if (!walletAddress) {
      throw new NotFound()
    }

    await this.cache.set(walletAddress.id, walletAddress, {
      expiry: 60
    })

    return walletAddress
  }

  async getByIds(ids: string[]): Promise<WalletAddress[]> {
    const walletAddresses = await WalletAddress.query()
      .whereIn('id', ids)
      .withGraphFetched('account.[user]')

    return walletAddresses
  }

  async getByUrl(url: string): Promise<WalletAddress | undefined> {
    const walletAddress = await WalletAddress.query()
      .findOne({ url })
      .withGraphFetched('account.[user]')

    return walletAddress
  }

  async getByIdWIthUserDetails(id: string): Promise<WalletAddress | undefined> {
    const walletAddress = await WalletAddress.query()
      .findById(id)
      .withGraphFetched('account.[user]')

    return walletAddress
  }
}
