import { WalletAddress } from '@/walletAddress/model'
import { validate } from '@/shared/validate'
import type { NextFunction, Request } from 'express'
import { WalletAddressService } from './service'
import { AccountService } from '@/account/service'
import {
  externalWalletAddressSchema,
  walletAddressFundsSchema,
  walletAddressSchema,
  updateWalletAddressSchema
} from './validation'
import {
  BadRequest,
  Controller,
  NotFound,
  toSuccessResponse
} from '@shared/backend'
import { WalletAddressOP, WalletAddressResponse } from '@wallet/shared'

interface InternalWalletAddress {
  url: string
  active: boolean
  assetCode: string
  assetScale: number
}

interface IWalletAddressController {
  create: Controller<WalletAddress>
  list: Controller<WalletAddress[]>
  getById: Controller<WalletAddress>
  softDelete: Controller
}

export class WalletAddressController implements IWalletAddressController {
  constructor(
    private walletAddressService: WalletAddressService,
    private accountService: AccountService
  ) {}

  create = async (
    req: Request,
    res: CustomResponse<WalletAddress>,
    next: NextFunction
  ) => {
    try {
      const userId = req.session.user.id
      const { accountId } = req.params
      const {
        body: { walletAddressName, publicName }
      } = await validate(walletAddressSchema, req)

      const walletAddress = await this.walletAddressService.create({
        userId,
        accountId,
        walletAddressName,
        publicName
      })
      res.status(200).json(toSuccessResponse(walletAddress))
    } catch (e) {
      next(e)
    }
  }

  list = async (
    req: Request,
    res: CustomResponse<WalletAddress[]>,
    next: NextFunction
  ) => {
    const userId = req.session.user.id
    const { accountId } = req.params

    try {
      const walletAddresses = await this.walletAddressService.list(
        userId,
        accountId
      )
      res.status(200).json(toSuccessResponse(walletAddresses))
    } catch (e) {
      next(e)
    }
  }

  listAll = async (
    req: Request,
    res: CustomResponse<WalletAddressResponse[]>,
    next: NextFunction
  ) => {
    const userId = req.session.user.id

    try {
      const walletAddresses = await this.walletAddressService.listAll(userId)

      res.status(200).json(toSuccessResponse(walletAddresses))
    } catch (e) {
      next(e)
    }
  }

  getExternalWalletAddress = async (
    req: Request,
    res: CustomResponse<WalletAddressOP>,
    next: NextFunction
  ) => {
    try {
      const {
        query: { url }
      } = await validate(externalWalletAddressSchema, req)
      const externalWalletAddress =
        await this.walletAddressService.getExternalWalletAddress(url)
      res.status(200).json(toSuccessResponse(externalWalletAddress))
    } catch (e) {
      next(e)
    }
  }

  getInternalByUrl = async (
    req: Request,
    res: CustomResponse<InternalWalletAddress>,
    next: NextFunction
  ) => {
    try {
      const {
        query: { url }
      } = await validate(externalWalletAddressSchema, req)
      const walletAddress = await this.walletAddressService.getByUrl(url)
      if (!walletAddress) {
        throw new NotFound()
      }
      res.status(200).json(
        toSuccessResponse({
          url: walletAddress.url,
          active: walletAddress.active,
          assetCode: walletAddress.account.assetCode,
          assetScale: walletAddress.account.assetScale
        })
      )
    } catch (e) {
      next(e)
    }
  }

  hasAvailableBalance = async (
    req: Request,
    res: CustomResponse<{ sufficient: boolean }>,
    next: NextFunction
  ) => {
    try {
      const {
        query: { url, value, assetCode, assetScale }
      } = await validate(walletAddressFundsSchema, req)
      const walletAddress = await this.walletAddressService.getByUrl(url)
      if (!walletAddress) {
        throw new NotFound()
      }
      if (walletAddress.account.assetCode !== assetCode) {
        throw new BadRequest(
          `Account holds ${walletAddress.account.assetCode}, not ${assetCode}`
        )
      }
      const sufficient = await this.accountService.hasAvailableBalance(
        walletAddress.account,
        value,
        assetScale
      )
      res.status(200).json(toSuccessResponse({ sufficient }))
    } catch (e) {
      next(e)
    }
  }

  getById = async (
    req: Request,
    res: CustomResponse<WalletAddressResponse>,
    next: NextFunction
  ) => {
    const userId = req.session.user.id
    const { accountId, id: walletAddressId } = req.params

    try {
      const walletAddress = await this.walletAddressService.getById({
        userId,
        accountId,
        walletAddressId
      })

      res.status(200).json(toSuccessResponse(walletAddress))
    } catch (e) {
      next(e)
    }
  }

  softDelete = async (
    req: Request,
    res: CustomResponse,
    next: NextFunction
  ) => {
    try {
      const userId = req.session.user.id
      const { id } = req.params

      await this.walletAddressService.softDelete(userId, id)

      res
        .status(200)
        .json(
          toSuccessResponse(
            undefined,
            'Wallet address was successfully deleted.'
          )
        )
    } catch (e) {
      next(e)
    }
  }

  update = async (req: Request, res: CustomResponse, next: NextFunction) => {
    try {
      const { accountId, walletAddressId } = req.params

      const {
        body: { publicName }
      } = await validate(updateWalletAddressSchema, req)

      await this.walletAddressService.update({
        userId: req.session.user.id,
        accountId,
        walletAddressId,
        publicName
      })

      res
        .status(200)
        .json(
          toSuccessResponse(
            undefined,
            'Wallet address was successfully updated.'
          )
        )
    } catch (e) {
      next(e)
    }
  }
}
