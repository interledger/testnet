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

  it('stores the issued challenge in the session', async () => {
    await controller.registrationOptions(req, res, next)

    expect(res.statusCode).toBe(200)
    expect(req.session.passkeyChallenge?.challenge).toBe(
      res._getJSONData().result.challenge
    )
    expect(req.session.passkeyChallenge?.expiresAt).toBeGreaterThan(Date.now())
  })

  it('passes the challenge once and clears it', async () => {
    const spy = jest
      .spyOn(service, 'verifyRegistration')
      .mockRejectedValue(new Error('stop'))
    req.session.passkeyChallenge = {
      challenge: 'abc',
      expiresAt: Date.now() + 60_000
    }

    await verify()
    expect(spy).toHaveBeenLastCalledWith(
      expect.objectContaining({ expectedChallenge: 'abc' })
    )
    expect(req.session.passkeyChallenge).toBeUndefined()

    await verify()
    expect(spy).toHaveBeenLastCalledWith(
      expect.objectContaining({ expectedChallenge: undefined })
    )
  })

  it('drops an expired challenge', async () => {
    const spy = jest
      .spyOn(service, 'verifyRegistration')
      .mockRejectedValue(new Error('stop'))
    req.session.passkeyChallenge = {
      challenge: 'abc',
      expiresAt: Date.now() - 1
    }

    await verify()
    expect(spy).toHaveBeenCalledWith(
      expect.objectContaining({ expectedChallenge: undefined })
    )
    expect(req.session.passkeyChallenge).toBeUndefined()
  })
})
