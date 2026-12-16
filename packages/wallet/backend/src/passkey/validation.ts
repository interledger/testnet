import { z } from 'zod'

export const verifyRegistrationSchema = z.object({
  body: z.object({
    nickname: z
      .string()
      .trim()
      .min(3, { message: 'Name must be at least 3 characters long' })
      .max(64, { message: 'Name must be at most 64 characters long' }),
    response: z
      .object({
        id: z.string(),
        rawId: z.string(),
        type: z.literal('public-key'),
        response: z.object({
          clientDataJSON: z.string(),
          attestationObject: z.string(),
          transports: z.array(z.string()).optional()
        }),
        clientExtensionResults: z.record(z.unknown()).optional(),
        authenticatorAttachment: z.string().optional()
      })
      .passthrough()
  })
})

export const removePasskeySchema = z.object({
  params: z.object({ id: z.string().uuid() })
})
