import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, test } from 'node:test'
import { create } from '@bufbuild/protobuf'
import { Code, ConnectError, createConnectRouter } from '@connectrpc/connect'
import {
  AtallaMerchantService,
  createMerchantConnectRoutes
} from '@interledger/hsm-atalla-merchant'
import type {
  AtallaHealthCheckResult,
  AtallaResponse,
  AtallaTransport,
  AtallaTransportConfig,
  Logger
} from '@interledger/hsm-atalla-transport'
import {
  createLogger,
  logCalls,
  main,
  withTimeout,
  type AdapterServer,
  type Process,
  type ServerConfig
} from '../src/run'
import { readConfig } from '../src/config'

const configDir = mkdtempSync(join(tmpdir(), 'hsm-adapter-test-'))
after(() => rmSync(configDir, { recursive: true, force: true }))

let configFiles = 0
function configEnv(extra = '', startTimeoutMs = 50): Record<string, string> {
  const path = join(configDir, `config-${configFiles++}.yaml`)
  writeFileSync(
    path,
    `atalla:
  host: atalla-hsm
  port: 13506
start_timeout_ms: ${startTimeoutMs}
stop_timeout_ms: 50
${extra}`
  )
  return { HSM_ADAPTER_CONFIG_PATH: path }
}

const env = configEnv()

const never = new Promise<never>(() => {})

type Calls = string[]

class FakeTransport implements AtallaTransport {
  constructor(
    private readonly calls: Calls,
    private readonly connectResult: () => Promise<void> = async () => {}
  ) {}

  connect(): Promise<void> {
    this.calls.push('connect')
    return this.connectResult()
  }

  async close(): Promise<void> {
    this.calls.push('close')
  }

  async request(): Promise<AtallaResponse> {
    throw new Error('not used')
  }
}

class FakeServer implements AdapterServer {
  stopped = false
  started = false
  calls: Calls = []
  constructor(
    private readonly startResult: () => Promise<void> = async () => {},
    private readonly health: () => Promise<AtallaHealthCheckResult> = async () => ({
      healthy: true
    }),
    private readonly stopResult: () => Promise<void> = async () => {}
  ) {}

  start(): Promise<void> {
    this.started = true
    this.calls.push('start')
    return this.startResult()
  }

  async stop(): Promise<void> {
    this.stopped = true
    this.calls.push('stop')
    return this.stopResult()
  }

  healthCheck(): Promise<AtallaHealthCheckResult> {
    return this.health()
  }
}

interface Recorded {
  lines: { level: string; msg?: string; obj: object }[]
}

function recordingLogger(record: Recorded): Logger {
  const log = (level: string) => (obj: object, msg?: string) => {
    record.lines.push({ level, msg, obj })
  }
  const logger: Logger = {
    debug: log('debug'),
    info: log('info'),
    warn: log('warn'),
    error: log('error'),
    child: () => logger
  }
  return logger
}

class FakeProcess implements Process {
  handlers = new Map<string, () => void>()
  exits: number[] = []
  private exited!: (code: number) => void
  readonly exitedWith = new Promise<number>((resolve) => {
    this.exited = resolve
  })

  constructor(readonly env: Record<string, string | undefined>) {}

  exit(code: number): void {
    this.exits.push(code)
    this.exited(code)
  }

  once(signal: NodeJS.Signals, handler: () => void): void {
    this.handlers.set(signal, handler)
  }
}

function run(
  server: FakeServer,
  proc = new FakeProcess(env),
  connect?: () => Promise<void>
) {
  const record: Recorded = { lines: [] }
  let config: ServerConfig | undefined
  let hsm: AtallaTransportConfig | undefined
  const transport = new FakeTransport(server.calls, connect)
  const done = main(
    'merchant',
    (c) => {
      config = c
      return server
    },
    proc,
    () => recordingLogger(record),
    (h) => {
      hsm = h
      return transport
    }
  )
  return { done, proc, record, config: () => config, hsm: () => hsm, transport }
}

test('starts, checks health, stays up', async () => {
  const server = new FakeServer()
  const { done, proc, record, config, hsm, transport } = run(server)
  await done
  assert.deepEqual(proc.exits, [])
  assert.deepEqual(config()?.grpc, { host: '0.0.0.0', port: 50052 })
  assert.equal(config()?.transport, transport)
  assert.equal(config()?.interceptors.length, 1)
  assert.deepEqual(hsm(), {
    host: 'atalla-hsm',
    port: 13506,
    timeoutMs: 2000,
    tls: false
  })
  assert.deepEqual(server.calls, ['connect', 'start'])
  assert.ok(
    record.lines.some((l) => l.msg === 'gRPC server listening, HSM healthy')
  )
  assert.ok(proc.handlers.has('SIGTERM'))
  assert.ok(proc.handlers.has('SIGINT'))
})

test('SIGTERM stops the server and exits 0', async () => {
  const server = new FakeServer()
  const { done, proc } = run(server)
  await done
  proc.handlers.get('SIGTERM')!()
  proc.handlers.get('SIGINT')!()
  assert.equal(await proc.exitedWith, 0)
  assert.ok(server.stopped)
  assert.deepEqual(proc.exits, [0])
  assert.deepEqual(server.calls, ['connect', 'start', 'stop', 'close'])
})

test('a stop that fails or hangs exits 1', async () => {
  for (const stop of [() => Promise.reject(new Error('boom')), () => never]) {
    const { done, proc, record } = run(
      new FakeServer(undefined, undefined, stop)
    )
    await done
    proc.handlers.get('SIGTERM')!()
    assert.equal(await proc.exitedWith, 1)
    assert.ok(
      record.lines.some((l) => l.level === 'error' && l.msg === 'stop failed')
    )
  }
})

test('exits 1 when start fails, hangs, or the HSM is unhealthy', async () => {
  const servers = [
    new FakeServer(() => Promise.reject(new Error('ECONNREFUSED'))),
    new FakeServer(() => never),
    new FakeServer(undefined, async () => ({
      healthy: false,
      error: 'unexpected health-check response code: 00'
    })),
    new FakeServer(undefined, async () => ({
      healthy: false,
      responseCode: '00'
    })),
    new FakeServer(undefined, async () => ({ healthy: false }))
  ]
  for (const server of servers) {
    const { done, proc, record } = run(server)
    await done
    assert.deepEqual(proc.exits, [1])
    assert.ok(
      record.lines.some(
        (l) => l.level === 'error' && l.msg === 'adapter failed to start'
      )
    )
    // close() can hang on a pending connect.
    assert.equal(server.stopped, false)
    assert.ok(!server.calls.includes('close'))
  }
})

test('exits 1 without opening the gRPC port when the HSM connect fails or hangs', async () => {
  for (const connect of [
    () => Promise.reject(new Error('ECONNREFUSED')),
    () => never
  ]) {
    const server = new FakeServer()
    const { done, proc, record } = run(server, undefined, connect)
    await done
    assert.deepEqual(proc.exits, [1])
    assert.ok(
      record.lines.some(
        (l) => l.level === 'error' && l.msg === 'adapter failed to start'
      )
    )
    assert.equal(server.started, false)
    assert.deepEqual(server.calls, ['connect'])
  }
})

test('a SIGTERM during start-up stops without a second exit', async () => {
  let failConnect!: (error: Error) => void
  const server = new FakeServer()
  const proc = new FakeProcess(configEnv('', 10_000))
  const { done } = run(
    server,
    proc,
    () =>
      new Promise((_, reject) => {
        failConnect = reject
      })
  )
  proc.handlers.get('SIGTERM')!()
  failConnect(new Error('closed'))
  await done
  assert.equal(await proc.exitedWith, 0)
  assert.deepEqual(proc.exits, [0])
})

test('bad configuration exits 1 before building a server', async () => {
  const proc = new FakeProcess({})
  let built = false
  const errors: unknown[] = []
  const original = console.error
  console.error = (...args: unknown[]) => {
    errors.push(args.join(' '))
  }
  try {
    await main(
      'issuer',
      () => {
        built = true
        return new FakeServer()
      },
      proc,
      undefined,
      () => {
        built = true
        return new FakeTransport([])
      }
    )
  } finally {
    console.error = original
  }
  assert.deepEqual(proc.exits, [1])
  assert.equal(built, false)
  assert.match(
    String(errors[0]),
    /hsm-adapter-issuer: HSM_ADAPTER_CONFIG_PATH must be set/
  )
})

test('logCalls logs the RPC name, duration and code at debug, never the payload', async () => {
  const record: Recorded = { lines: [] }
  const interceptor = logCalls(recordingLogger(record))
  const request = {
    method: { name: 'TranslatePin' },
    header: new Headers(),
    message: { pinBlock: 'secret' }
  } as never

  const ok = interceptor(async () => ({ message: {} }) as never)
  await ok(request)
  const failing = interceptor(async () => {
    throw new ConnectError('hsm down', Code.Unavailable)
  })
  await assert.rejects(failing(request), /hsm down/)
  const unknown = interceptor(async () => {
    throw new Error('boom')
  })
  await assert.rejects(unknown(request), /boom/)

  const logged = record.lines.map(
    (l) => l.obj as { rpc: string; code: string; ms: number }
  )
  assert.deepEqual(
    logged.map((l) => [l.rpc, l.code]),
    [
      ['TranslatePin', 'OK'],
      ['TranslatePin', 'Unavailable'],
      ['TranslatePin', 'Unknown']
    ]
  )
  assert.ok(logged.every((l) => typeof l.ms === 'number'))
  assert.ok(record.lines.every((l) => l.level === 'debug'))
  assert.ok(!JSON.stringify(record.lines).includes('secret'))
})

test('logCalls logs the x-request-id header as request_id', async () => {
  const record: Recorded = { lines: [] }
  const call = logCalls(recordingLogger(record))(
    async () => ({ message: {} }) as never
  )
  const request = (header: Headers) =>
    ({ method: { name: 'TranslatePin' }, header, message: {} }) as never

  await call(request(new Headers({ 'x-request-id': 'pos-42' })))
  await call(request(new Headers()))

  const [tagged, untagged] = record.lines.map((l) => l.obj)
  assert.equal((tagged as { request_id?: string }).request_id, 'pos-42')
  assert.ok(!('request_id' in untagged))
})

test('createLogger tags every line logged during a call with its request_id', async () => {
  const lines: { msg: string; request_id?: string }[] = []
  const logger = createLogger(
    readConfig('merchant', configEnv('log:\n  level: debug\n')),
    { write: (line) => lines.push(JSON.parse(line)) }
  )
  const call = logCalls(logger)(async () => {
    logger.debug({}, 'hsm rpc start')
    await new Promise((resolve) => setImmediate(resolve))
    logger.info({}, 'hsm rpc ok')
    return { message: {} } as never
  })

  await call({
    method: { name: 'TranslatePin' },
    header: new Headers({ 'x-request-id': 'pos-42' }),
    message: {}
  } as never)
  logger.info({}, 'after the call')

  assert.deepEqual(
    lines.map((l) => [l.msg, l.request_id]),
    [
      ['hsm rpc start', 'pos-42'],
      ['hsm rpc ok', 'pos-42'],
      ['grpc call done', 'pos-42'],
      ['after the call', undefined]
    ]
  )
})

function translatePinCall() {
  const router = createConnectRouter()
  createMerchantConnectRoutes(new AtallaMerchantService(new FakeTransport([])))(
    router
  )
  const method = router.handlers.find(
    (h) => h.method.name === 'TranslatePin'
  )!.method
  if (method.methodKind !== 'unary') throw new Error('TranslatePin is unary')
  const request = {
    stream: false,
    method,
    header: new Headers({ 'x-request-id': 'pos-42' }),
    message: create(method.input, {
      pan: '4111111111111111',
      pinBlock: Uint8Array.of(1, 2, 3)
    })
  } as never
  const ok = async () =>
    ({
      stream: false,
      method,
      message: create(method.output, { pinBlock: Uint8Array.of(9) })
    }) as never
  const failing = async () => {
    throw new ConnectError('hsm down', Code.Unavailable)
  }
  return { request, ok, failing }
}

test('logCalls logs request and response payloads as protobuf JSON when payload logging is on', async () => {
  const record: Recorded = { lines: [] }
  const interceptor = logCalls(recordingLogger(record), true)
  const { request, ok, failing } = translatePinCall()

  await interceptor(ok)(request)
  await assert.rejects(interceptor(failing)(request), /hsm down/)

  assert.ok(record.lines.every((l) => l.level === 'debug'))
  assert.deepEqual(
    record.lines.map((l) => {
      const { ms, ...rest } = l.obj as { ms?: number }
      return [l.msg, typeof ms, rest]
    }),
    [
      [
        'grpc call start',
        'undefined',
        {
          request_id: 'pos-42',
          rpc: 'TranslatePin',
          request: { pan: '4111111111111111', pinBlock: 'AQID' }
        }
      ],
      [
        'grpc call done',
        'number',
        {
          request_id: 'pos-42',
          rpc: 'TranslatePin',
          code: 'OK',
          response: { pinBlock: 'CQ==' }
        }
      ],
      [
        'grpc call start',
        'undefined',
        {
          request_id: 'pos-42',
          rpc: 'TranslatePin',
          request: { pan: '4111111111111111', pinBlock: 'AQID' }
        }
      ],
      [
        'grpc call done',
        'number',
        {
          request_id: 'pos-42',
          rpc: 'TranslatePin',
          code: 'Unavailable',
          err: 'hsm down'
        }
      ]
    ]
  )
})

test('logCalls logs no payload, response or error message when payload logging is off', async () => {
  const record: Recorded = { lines: [] }
  const interceptor = logCalls(recordingLogger(record), false)
  const { request, ok, failing } = translatePinCall()

  await interceptor(ok)(request)
  await assert.rejects(interceptor(failing)(request), /hsm down/)

  assert.deepEqual(
    record.lines.map((l) => [l.msg, Object.keys(l.obj)]),
    [
      ['grpc call done', ['request_id', 'rpc', 'ms', 'code']],
      ['grpc call done', ['request_id', 'rpc', 'ms', 'code']]
    ]
  )
})

test('main logs payloads only when log.payloads is true', async () => {
  for (const [extra, logged] of [
    ['', false],
    ['log:\n  payloads: true\n', true]
  ] as const) {
    const { done, record, config } = run(
      new FakeServer(),
      new FakeProcess(configEnv(extra))
    )
    await done
    const { request, ok } = translatePinCall()
    await config()!.interceptors[0](ok)(request)
    assert.equal(
      record.lines.some((l) => l.msg === 'grpc call start'),
      logged
    )
  }
})

test('readConfig turns payload logging on only when log.payloads is true', () => {
  assert.equal(readConfig('merchant', env).logPayloads, false)
  assert.equal(
    readConfig('merchant', configEnv('log:\n  payloads: true\n')).logPayloads,
    true
  )
})

test('withTimeout passes a result through and rejects a slow promise', async () => {
  assert.equal(await withTimeout(Promise.resolve(7), 50, 'x'), 7)
  await assert.rejects(
    withTimeout(never, 5, 'connect'),
    /connect timed out after 5 ms/
  )
})

test('createLogger builds a pino logger at the configured level', () => {
  const logger = createLogger(
    readConfig('issuer', configEnv('log:\n  level: debug\n'))
  )
  assert.equal((logger as unknown as { level: string }).level, 'debug')
})

test('readConfig reads business_check for the issuer only', () => {
  const businessCheck = 'business_check:\n  backend_url: http://backend:3003\n'
  const issuerEnv = configEnv(businessCheck)

  assert.equal(readConfig('issuer', env).businessCheck, undefined)
  assert.deepEqual(readConfig('issuer', issuerEnv).businessCheck, {
    backendUrl: 'http://backend:3003',
    timeoutMs: 2000
  })
  assert.throws(
    () => readConfig('merchant', issuerEnv),
    /business_check is only for hsm-adapter-issuer/
  )
  assert.throws(
    () =>
      readConfig('issuer', configEnv(`${businessCheck}  timeout_ms: 1.5\n`)),
    /business_check.timeout_ms/
  )
})

test('main gives the issuer server a business check when business_check is set', async () => {
  const procEnv = configEnv(
    'business_check:\n  backend_url: http://backend:3003\n'
  )
  const configs: (ServerConfig | undefined)[] = []
  for (const proc of [new FakeProcess(procEnv), new FakeProcess(env)]) {
    const server = new FakeServer()
    await main(
      'issuer',
      (c) => {
        configs.push(c)
        return server
      },
      proc,
      () => recordingLogger({ lines: [] }),
      () => new FakeTransport(server.calls)
    )
  }
  assert.equal(typeof configs[0]?.businessCheck, 'function')
  assert.equal(configs[1]?.businessCheck, undefined)
})
