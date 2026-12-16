export interface PasskeyResponse {
  id: string
  nickname: string
  transports: string[]
  createdAt: string | Date
}

export const PASSKEY_NOT_STORED = 'not_stored'
