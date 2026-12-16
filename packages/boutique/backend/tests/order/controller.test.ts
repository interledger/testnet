import { Request } from 'express'
import { Knex } from 'knex'
import { Logger } from 'winston'
import { OrderController } from '@/order/controller'
import { GrantContinuationError, IOpenPayments } from '@/open-payments/service'
import { IOrderService } from '@/order/service'
import { IPaymentService } from '@/payment/service'
import { OneClickCache } from '@/cache/one-click'
import { Order } from '@/order/model'

const assertion = {
  id: 'AbCdEfGhIjKlMnOpQrStUv',
  type: 'public-key',
  response: {
    clientDataJSON: 'eyJ0eXBlIjoicGF5bWVudC5nZXQifQ',
    authenticatorData: 'SZYN5YgOjGh0NBcPZHZgW4',
    signature: 'MEUCIQDx'
  }
}

describe('Order Controller (SPC)', (): void => {
  const order = {
    id: '7f1c4d1e-1c4b-4a43-8f0e-6f1d7b6f3a10',
    payments: { id: 'payment-id' }
  } as unknown as Order

  let openPayments: jest.Mocked<
    Pick<IOpenPayments, 'createOutgoingPaymentWithSpc'>
  >
  let orderService: jest.Mocked<Pick<IOrderService, 'ensurePendingState'>>
  let paymentService: jest.Mocked<
    Pick<IPaymentService, 'fail' | 'claimContinuation'>
  >
  let controller: OrderController
  let res: { status: jest.Mock; json: jest.Mock }
  let next: jest.Mock

  const request = (body: unknown) =>
    ({ params: { id: order.id }, body }) as unknown as Request

  beforeEach((): void => {
    openPayments = { createOutgoingPaymentWithSpc: jest.fn() }
    orderService = { ensurePendingState: jest.fn().mockResolvedValue(order) }
    paymentService = {
      fail: jest.fn(),
      claimContinuation: jest.fn().mockResolvedValue(true)
    }
    const knex = {
      transaction: jest.fn(async (cb: (trx: unknown) => unknown) => cb({}))
    } as unknown as Knex

    controller = new OrderController(
      knex,
      {
        error: jest.fn(),
        info: jest.fn(),
        debug: jest.fn()
      } as unknown as Logger,
      openPayments as unknown as IOpenPayments,
      orderService as unknown as IOrderService,
      paymentService as unknown as IPaymentService,
      {} as OneClickCache
    )
    res = { status: jest.fn(), json: jest.fn() }
    res.status.mockReturnValue(res)
    next = jest.fn()
  })

  it('continues the grant with the SPC assertion', async (): Promise<void> => {
    await controller.finishSpc(request({ spc: assertion }), res as never, next)

    expect(openPayments.createOutgoingPaymentWithSpc).toHaveBeenCalledWith(
      order,
      expect.objectContaining(assertion)
    )
    expect(res.status).toHaveBeenCalledWith(200)
    expect(paymentService.fail).not.toHaveBeenCalled()
    expect(next).not.toHaveBeenCalled()
  })

  it('fails the payment if the AS rejects the assertion', async (): Promise<void> => {
    const error = new GrantContinuationError()
    openPayments.createOutgoingPaymentWithSpc.mockRejectedValueOnce(error)

    await controller.finishSpc(request({ spc: assertion }), res as never, next)

    expect(paymentService.fail).toHaveBeenCalledWith(order.payments, {})
    expect(next).toHaveBeenCalledWith(error)
    expect(res.status).not.toHaveBeenCalled()
  })

  it('keeps the payment pending if creating the outgoing payment fails', async (): Promise<void> => {
    const error = new Error('timeout')
    openPayments.createOutgoingPaymentWithSpc.mockRejectedValueOnce(error)

    await controller.finishSpc(request({ spc: assertion }), res as never, next)

    expect(paymentService.fail).not.toHaveBeenCalled()
    expect(next).toHaveBeenCalledWith(error)
  })

  it('reports the original error if failing the payment throws', async (): Promise<void> => {
    const error = new GrantContinuationError()
    openPayments.createOutgoingPaymentWithSpc.mockRejectedValueOnce(error)
    paymentService.fail.mockRejectedValueOnce(new Error('db down'))

    await controller.finishSpc(request({ spc: assertion }), res as never, next)

    expect(next).toHaveBeenCalledWith(error)
  })

  it('rejects a duplicate submission without failing the payment', async (): Promise<void> => {
    paymentService.claimContinuation.mockResolvedValueOnce(false)

    await controller.finishSpc(request({ spc: assertion }), res as never, next)

    expect(openPayments.createOutgoingPaymentWithSpc).not.toHaveBeenCalled()
    expect(paymentService.fail).not.toHaveBeenCalled()
    expect(next).toHaveBeenCalledWith(
      expect.objectContaining({ statusCode: 409 })
    )
  })

  it('rejects a request without an assertion', async (): Promise<void> => {
    await controller.finishSpc(request({}), res as never, next)

    expect(next).toHaveBeenCalled()
    expect(orderService.ensurePendingState).not.toHaveBeenCalled()
    expect(openPayments.createOutgoingPaymentWithSpc).not.toHaveBeenCalled()
  })
})
