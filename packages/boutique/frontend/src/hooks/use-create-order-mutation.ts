import { APIError } from '@/lib/fetcher.ts'
import { SuccessResponse } from '@/lib/types.ts'
import { UseMutationOptions } from '@tanstack/react-query'
import { z } from 'zod'
import { useCustomMutation } from './use-custom-mutation.ts'
import { SpcPaymentParameters } from '@/lib/spc.ts'

export interface OrderItem {
  productId: string
  quantity: number
}

export type InteractionMethod = 'redirect' | 'spc'

interface CreateOrderMutationParams {
  walletAddressUrl: string
  products: OrderItem[]
  interaction?: InteractionMethod
}

interface CreateOrderMutationResponse {
  /** Absent when the wallet offers SPC instead of a redirect. */
  redirectUrl?: string
  orderId: string
  spc?: SpcPaymentParameters
}

export const createOrderSchema = z.object({
  walletAddressUrl: z.string()
})

export function useCreateOrderMutation(
  options?: UseMutationOptions<
    SuccessResponse<CreateOrderMutationResponse>,
    APIError<z.infer<typeof createOrderSchema>>,
    CreateOrderMutationParams
  >
) {
  return useCustomMutation({ endpoint: '/orders' }, options)
}
