import { z } from 'zod'
import {
  getError,
  httpClient,
  type ErrorResponse,
  type SuccessResponse
} from '../httpClient'
import type { PasskeyResponse } from '@wallet/shared'
import type {
  RegistrationOptions,
  RegistrationResponseJSON
} from '@/utils/webauthn'

export const passkeyNicknameSchema = z.object({
  nickname: z
    .string()
    .trim()
    .min(3, { message: 'Name must be at least 3 characters long' })
    .max(64, { message: 'Name must be at most 64 characters long' })
})

type ListResult = SuccessResponse<PasskeyResponse[]> | ErrorResponse
type OptionsResult = SuccessResponse<RegistrationOptions> | ErrorResponse
type VerifyResult = SuccessResponse<PasskeyResponse> | ErrorResponse
type RemoveResult = SuccessResponse | ErrorResponse

interface PasskeyService {
  list(cookies?: string): Promise<ListResult>
  registrationOptions(): Promise<OptionsResult>
  verifyRegistration(args: {
    nickname: string
    response: RegistrationResponseJSON
  }): Promise<VerifyResult>
  remove(id: string): Promise<RemoveResult>
}

const createPasskeyService = (): PasskeyService => ({
  async list(cookies) {
    try {
      return await httpClient
        .get('passkeys', {
          headers: { ...(cookies ? { Cookie: cookies } : {}) }
        })
        .json<SuccessResponse<PasskeyResponse[]>>()
    } catch (error) {
      return getError(error, 'We could not load your passkeys.')
    }
  },

  async registrationOptions() {
    try {
      return await httpClient
        .post('passkeys/registration/options')
        .json<SuccessResponse<RegistrationOptions>>()
    } catch (error) {
      return getError(error, 'We could not start the passkey registration.')
    }
  },

  async verifyRegistration(args) {
    try {
      return await httpClient
        .post('passkeys/registration/verify', { json: args })
        .json<SuccessResponse<PasskeyResponse>>()
    } catch (error) {
      return getError(error, 'We could not register your passkey.')
    }
  },

  async remove(id) {
    try {
      return await httpClient.delete(`passkeys/${id}`).json<SuccessResponse>()
    } catch (error) {
      return getError(error, 'We could not remove your passkey.')
    }
  }
})

export const passkeyService = createPasskeyService()
