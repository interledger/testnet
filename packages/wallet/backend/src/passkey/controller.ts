import type { NextFunction, Request } from 'express'
import { Controller, toSuccessResponse } from '@shared/backend'
import type {
  PublicKeyCredentialCreationOptionsJSON,
  RegistrationResponseJSON
} from '@simplewebauthn/server'
import type { PasskeyResponse } from '@wallet/shared/src'
import { validate } from '@/shared/validate'
import { REGISTRATION_TIMEOUT_MS, type PasskeyService } from './service'
import type { Passkey } from './model'
import { removePasskeySchema, verifyRegistrationSchema } from './validation'

interface IPasskeyController {
  registrationOptions: Controller<PublicKeyCredentialCreationOptionsJSON>
  registrationVerify: Controller<PasskeyResponse>
  list: Controller<PasskeyResponse[]>
  remove: Controller
}

const toResponse = (p: Passkey): PasskeyResponse => ({
  id: p.id,
  nickname: p.nickname,
  transports: p.transports ?? [],
  createdAt: p.createdAt
})

export class PasskeyController implements IPasskeyController {
  constructor(private passkeyService: PasskeyService) {}

  registrationOptions = async (
    req: Request,
    res: CustomResponse<PublicKeyCredentialCreationOptionsJSON>,
    next: NextFunction
  ) => {
    try {
      const options = await this.passkeyService.generateRegistrationOptions(
        req.session.user.id
      )
      req.session.passkeyChallenge = {
        challenge: options.challenge,
        expiresAt: Date.now() + REGISTRATION_TIMEOUT_MS
      }
      await req.session.save()

      res.status(200).json(toSuccessResponse(options))
    } catch (e) {
      next(e)
    }
  }

  registrationVerify = async (
    req: Request,
    res: CustomResponse<PasskeyResponse>,
    next: NextFunction
  ) => {
    try {
      const {
        body: { nickname, response }
      } = await validate(verifyRegistrationSchema, req)

      const pending = req.session.passkeyChallenge
      // A challenge is single use, whether or not verification succeeds.
      delete req.session.passkeyChallenge
      await req.session.save()
      const expectedChallenge =
        pending && pending.expiresAt > Date.now()
          ? pending.challenge
          : undefined

      const passkey = await this.passkeyService.verifyRegistration({
        userId: req.session.user.id,
        nickname,
        response: response as RegistrationResponseJSON,
        expectedChallenge
      })

      res
        .status(200)
        .json(toSuccessResponse(toResponse(passkey), 'Passkey registered.'))
    } catch (e) {
      next(e)
    }
  }

  list = async (
    req: Request,
    res: CustomResponse<PasskeyResponse[]>,
    next: NextFunction
  ) => {
    try {
      const passkeys = await this.passkeyService.list(req.session.user.id)
      res.status(200).json(toSuccessResponse(passkeys.map(toResponse)))
    } catch (e) {
      next(e)
    }
  }

  remove = async (req: Request, res: CustomResponse, next: NextFunction) => {
    try {
      const {
        params: { id }
      } = await validate(removePasskeySchema, req)
      await this.passkeyService.remove(req.session.user.id, id)
      res.status(200).json(toSuccessResponse(undefined, 'Passkey removed.'))
    } catch (e) {
      next(e)
    }
  }
}
