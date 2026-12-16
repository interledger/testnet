import { APIError, fetcher } from '@/lib/fetcher.ts'
import { SpcAssertion } from '@/lib/spc.ts'
import { SuccessResponse } from '@/lib/types.ts'
import { UseMutationOptions, useMutation } from '@tanstack/react-query'

interface FinishSpcMutationParams {
  orderId: string
  spc: SpcAssertion
}

/** Sends the SPC passkey assertion so the backend can continue the grant. */
export function useFinishSpcMutation(
  options?: UseMutationOptions<
    SuccessResponse,
    APIError,
    FinishSpcMutationParams
  >
) {
  return useMutation({
    mutationFn: async function ({ orderId, spc }: FinishSpcMutationParams) {
      return await fetcher(`/orders/${orderId}/spc`, {
        method: 'PATCH',
        body: JSON.stringify({ spc })
      })
    },
    ...options
  })
}
