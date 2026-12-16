import { AwilixContainer } from 'awilix'
import { Knex } from 'knex'
import { Request, Response } from 'express'
import {
  createRequest,
  createResponse,
  MockRequest,
  MockResponse
} from 'node-mocks-http'
import { truncateTables } from '@shared/backend/tests'
import { Cradle, createContainer } from '@/createContainer'
import { env } from '@/config/env'
import { createApp, TestApp } from '@/tests/app'
import { applyMiddleware } from '@/tests/utils'
import { withSession } from '@/middleware/withSession'
import { PasskeyController } from '@/passkey/controller'
import { PasskeyService } from '@/passkey/service'
import { createUser } from '../helpers'
import { mockLogInRequest } from '../mocks'

describe('PasskeyController', () => {
  let bindings: AwilixContainer<Cradle>
  let appContainer: TestApp
  let knex: Knex
  let controller: PasskeyController
  let service: PasskeyService
  let req: MockRequest<Request>
  let res: MockResponse<Response>
  const next = jest.fn()

  const body = {
    nickname: 'My key',
    response: {
      id: 'cred-1',
      rawId: 'cred-1',
      type: 'public-key',
      response: { clientDataJSON: 'x', attestationObject: 'y' },
      clientExtensionResults: {}
    }
  }

  beforeAll(async () => {
    bindings = await createContainer(env)
    appContainer = await createApp(bindings)
    knex = appContainer.knex
    controller = bindings.resolve('passkeyController')
    service = bindings.resolve('passkeyService')
  })

  beforeEach(async () => {
    const user = await createUser({
      ...mockLogInRequest().body,
      isEmailVerified: true
    })
    req = createRequest()
    res = createResponse()
    await applyMiddleware(withSession, req, res)
    req.session.user = {
      id: user.id,
      email: user.email,
      needsWallet: false,
      needsIDProof: false
    }
  })

  afterEach(async () => {
    await truncateTables(knex)
    jest.restoreAllMocks()
  })

  afterAll(async () => {
    await appContainer.stop()
    await knex.destroy()
  })

  const verify = async () => {
    req.body = body
    await controller.registrationVerify(req, res, next)
  }

  it('keeps the issued challenge out of the cookie session', async () => {
    await controller.registrationOptions(req, res, next)

    expect(res.statusCode).toBe(200)
    expect(res._getJSONData().result.challenge).toEqual(expect.any(String))
    // A cookie can be replayed, so it must not carry the challenge.
    expect(JSON.stringify(req.session)).not.toContain(
      res._getJSONData().result.challenge
    )
  })

  it('passes the response to the service with the session user', async () => {
    const spy = jest
      .spyOn(service, 'verifyRegistration')
      .mockRejectedValue(new Error('stop'))

    await verify()
    expect(spy).toHaveBeenCalledWith({
      userId: req.session.user.id,
      nickname: body.nickname,
      response: body.response
    })
    expect(next).toHaveBeenCalledWith(new Error('stop'))
  })
})
