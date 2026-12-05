/**
 * Crawl4AI containment canary.
 *
 *   npx tsx scripts/verify-crawl-containment.ts
 *
 * Starts the crawler from docker-compose.yml plus docker-compose.crawl4ai-canary.yml
 * inside an isolated Compose project, asserts the reduced privilege posture from
 * `docker inspect`, proves the image's egress guard refuses private-network
 * targets, then re-deploys with the guard relaxed to show Chromium still renders
 * a page under the same posture. No model credential, no internet and no
 * PostgreSQL/Redis container is involved, and the operator's running crawler is
 * only ever read.
 *
 * Exit codes: 0 all checks passed, 1 runtime or environment unavailable,
 * 2 unsafe target (this run could touch a real stack), 4 a containment assertion
 * failed.
 */
import { execFileSync } from 'node:child_process'
import { config } from 'dotenv'
import { expand } from 'dotenv-expand'

expand(config({ path: '.env.local' }))

const PROJECT = process.env.RELAY_CRAWL_CANARY_PROJECT ?? 'relay-crawl-canary'
const CANARY_PORT = Number(process.env.CRAWL4AI_CANARY_PORT ?? '11299')
const BIND_IP = process.env.RELAY_CRAWL_CANARY_BIND_IP ?? '127.0.0.1'
const HEALTH_DEADLINE_MS = Number(
  process.env.RELAY_CRAWL_CANARY_HEALTH_MS ?? '240000',
)
const CHECK_SANDBOX = process.env.RELAY_CRAWL_CANARY_SANDBOX !== '0'
const ORIGIN_PATH = '/fixture.html'
const ORIGIN_URL = `http://origin:8080${ORIGIN_PATH}`
const MARKER = 'CANARY-ORIGIN-MARKER'

const results: { name: string; ok: boolean; detail: string }[] = []
const observations: Record<string, unknown> = {}
let code = 0

function check(name: string, ok: boolean, detail: string): void {
  results.push({ name, ok, detail })
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${detail}`)
  if (!ok && code < 4) code = 4
}

function abort(next: number, reason: string): never {
  console.error(`[${next === 2 ? 'unsafe-target' : 'runtime'}] ${reason}`)
  teardown()
  console.log(
    JSON.stringify(
      { verdict: next === 0 ? 'PASS' : 'ABORTED', reason, checks: results },
      null,
      2,
    ),
  )
  process.exit(next)
}

function docker(
  args: string[],
  options: { env?: NodeJS.ProcessEnv; tolerate?: boolean } = {},
): string {
  try {
    return execFileSync('docker', args, {
      encoding: 'utf8',
      maxBuffer: 64 * 1024 * 1024,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env, ...options.env },
    })
  } catch (error) {
    const failure = error as {
      status?: number
      stderr?: string
      message?: string
    }
    const detail = `${failure.stderr ?? ''}${failure.message ?? ''}`
      .replace(/\s+/g, ' ')
      .slice(0, 400)
    if (options.tolerate) return ''
    abort(1, `docker ${args.slice(0, 3).join(' ')} failed: ${detail}`)
  }
}

function compose(
  sub: string[],
  env: NodeJS.ProcessEnv = {},
  tolerate = false,
): string {
  return docker(
    [
      'compose',
      '-p',
      PROJECT,
      '--env-file',
      '.env.local',
      '-f',
      'docker-compose.yml',
      '-f',
      'docker-compose.crawl4ai-canary.yml',
      ...sub,
    ],
    { env, tolerate },
  )
}

function inspect(field: string, tolerate = false): unknown {
  const raw = docker(
    ['inspect', '-f', `{{json ${field}}}`, `${PROJECT}-crawl4ai-1`],
    { tolerate },
  ).trim()
  if (!raw || raw === 'null') return null
  return JSON.parse(raw)
}

function teardown(): void {
  compose(['down', '--remove-orphans'], {}, true)
}

async function health(token: string): Promise<boolean> {
  try {
    const response = await fetch(`http://${BIND_IP}:${CANARY_PORT}/health`, {
      headers: token ? { Authorization: `Bearer ${token}` } : {},
      signal: AbortSignal.timeout(5000),
    })
    return response.ok
  } catch {
    return false
  }
}

async function waitHealthy(token: string): Promise<boolean> {
  const deadline = Date.now() + HEALTH_DEADLINE_MS
  while (Date.now() < deadline) {
    if (await health(token)) return true
    await new Promise((resolve) => setTimeout(resolve, 3000))
  }
  return false
}

async function crawl(
  token: string,
  urls: string[],
): Promise<Record<string, unknown>> {
  const response = await fetch(`http://${BIND_IP}:${CANARY_PORT}/crawl`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify({ urls }),
    signal: AbortSignal.timeout(120000),
  })
  if (!response.ok)
    return {
      httpStatus: response.status,
      body: (await response.text()).slice(0, 300),
    }
  return (await response.json()) as Record<string, unknown>
}

function resultFields(payload: unknown): {
  success: unknown
  error: string
  htmlLength: number
  markerSeen: boolean
} {
  // /crawl answers with an envelope ({success, results: [...]}) or a bare list;
  // the rendered document only exists inside a result row.
  const list = Array.isArray(payload)
    ? payload
    : Array.isArray((payload as { results?: unknown[] }).results)
      ? (payload as { results: unknown[] }).results
      : [payload]
  const item = (list[0] ?? {}) as Record<string, unknown>
  const envelope = payload as Record<string, unknown>
  const rendered = `${String(item.html ?? '')}${String(item.cleaned_html ?? '')}${String(item.markdown ?? '')}`
  return {
    success: item.success ?? envelope.success,
    error: String(
      item.error_message ??
        item.error ??
        envelope.detail ??
        envelope.body ??
        envelope.server_error ??
        '',
    ).slice(0, 200),
    htmlLength: String(item.html ?? '').length,
    markerSeen: rendered.includes(MARKER),
  }
}

function originRequests(): string[] {
  return compose(['logs', '--no-color', 'origin'], {}, true)
    .split('\n')
    .filter((line) => line.includes('GET /'))
}

async function main(): Promise<void> {
  docker(['version', '--format', '{{.Server.Version}}']).trim()
  const images = docker(['images', '--format', '{{.Repository}}:{{.Tag}}'])
  if (!images.includes('relay-crawl4ai:latest'))
    abort(
      1,
      'relay-crawl4ai:latest is not built; run npm run docker:dev or docker compose --env-file .env.local build crawl4ai first',
    )
  if (PROJECT === 'relay')
    abort(
      2,
      "Refusing to run the canary under the relay project name; it would recreate the operator's crawler",
    )

  const liveBefore = docker([
    'ps',
    '-q',
    '--no-trunc',
    '-f',
    'name=^/relay-crawl4ai-1$',
  ]).trim()
  const liveStartedBefore = liveBefore
    ? docker(['inspect', '-f', '{{.State.StartedAt}}', liveBefore]).trim()
    : ''
  const token = process.env.CRAWL4AI_API_TOKEN ?? ''
  if (!token)
    abort(
      1,
      'CRAWL4AI_API_TOKEN is empty; the image binds loopback only without a credential, so the canary cannot be reached',
    )
  observations.liveCrawlerObserved = liveBefore
    ? 'present (read-only)'
    : 'absent'

  compose(['up', '-d', '--no-deps', '--no-build', 'origin'])

  async function deploy(settings: Record<string, string>): Promise<boolean> {
    compose(['up', '-d', '--no-deps', '--no-build', 'crawl4ai'], settings)
    return waitHealthy(token)
  }

  // Phase 1: the posture an operator gets from docker-compose.yml alone.
  if (
    !(await deploy({
      CRAWL4AI_ALLOW_INTERNAL_URLS: 'false',
      CRAWL4AI_CHROMIUM_SANDBOX: 'false',
    }))
  ) {
    observations.containerLogs = compose(
      ['logs', '--tail', '40', 'crawl4ai'],
      {},
      true,
    ).slice(-2000)
    abort(
      1,
      'The contained crawler never became healthy; containment is too strict for this image',
    )
  }

  check(
    'health over loopback',
    true,
    `GET /health on ${BIND_IP}:${CANARY_PORT} returned 200`,
  )

  const capAdd = (inspect('.HostConfig.CapAdd') as string[] | null) ?? []
  check(
    'no CAP_SYS_ADMIN',
    !capAdd.includes('SYS_ADMIN'),
    `CapAdd=${JSON.stringify(capAdd)}`,
  )
  check(
    'cap_drop ALL applied',
    capAdd.length === 0,
    `capabilities added back: ${JSON.stringify(capAdd)}`,
  )
  const security = (inspect('.HostConfig.SecurityOpt') as string[] | null) ?? []
  check(
    'seccomp confined',
    !security.some((entry) => entry.includes('seccomp:unconfined')),
    `SecurityOpt=${JSON.stringify(security)}`,
  )
  check(
    'no-new-privileges',
    security.some((entry) => entry.includes('no-new-privileges:true')),
    'present',
  )
  check(
    'read-only rootfs',
    inspect('.HostConfig.ReadonlyRootfs') === true,
    `ReadonlyRootfs=${JSON.stringify(inspect('.HostConfig.ReadonlyRootfs'))}`,
  )
  check(
    'pid ceiling',
    Number(inspect('.HostConfig.PidsLimit') ?? 0) > 0,
    `PidsLimit=${JSON.stringify(inspect('.HostConfig.PidsLimit'))}`,
  )
  const binds = (inspect('.HostConfig.Binds') as string[] | null) ?? []
  check(
    'host /dev/shm not bound',
    !binds.some((bind) => bind.includes('/dev/shm')),
    `Binds=${JSON.stringify(binds)}`,
  )
  check(
    'shm still sized',
    Number(inspect('.HostConfig.ShmSize') ?? 0) >= 1024 * 1024 * 1024,
    `ShmSize=${JSON.stringify(inspect('.HostConfig.ShmSize'))}`,
  )
  const tmpfs = Object.keys(
    (inspect('.HostConfig.Tmpfs') as Record<string, string> | null) ?? {},
  )
  check(
    'writable scratch mounts',
    ['/tmp', '/var/lib/redis', '/var/lib/crawl4ai'].every((path) =>
      tmpfs.includes(path),
    ),
    `tmpfs=${JSON.stringify(tmpfs)}`,
  )
  check(
    'non-root user',
    String(inspect('.Config.User')) !== 'root',
    `User=${JSON.stringify(inspect('.Config.User'))}`,
  )
  // Go templates cannot index a map with a quoted key through -f, so the whole
  // PortBindings map is read and matched here.
  const bindings =
    (inspect('.HostConfig.PortBindings') as Record<
      string,
      { HostIp: string }[]
    > | null) ?? {}
  const published = Object.entries(bindings).flatMap(([port, list]) =>
    list.map((entry) => ({ port, ip: entry.HostIp })),
  )
  check(
    'published on loopback only',
    published.length === 1 && published[0].ip === BIND_IP,
    `published=${JSON.stringify(published)}`,
  )
  const attached = Object.keys(
    (inspect('.NetworkSettings.Networks') as Record<string, unknown> | null) ??
      {},
  )
  check(
    'crawler network only',
    attached.length === 1 && attached[0].endsWith('crawler-network'),
    `networks=${JSON.stringify(attached)}`,
  )

  const blocked = [
    {
      label: 'link-local metadata',
      url: 'http://169.254.169.254/latest/meta-data/',
    },
    { label: 'container loopback', url: 'http://127.0.0.1:6379/' },
    { label: 'private canary origin', url: ORIGIN_URL },
  ]
  const blockedOutcomes: Record<string, string> = {}
  for (const target of blocked) {
    const outcome = resultFields(await crawl(token, [target.url]))
    const refused = outcome.success !== true
    blockedOutcomes[target.label] =
      `${refused ? 'refused' : 'FETCHED'}: ${outcome.error || `html ${outcome.htmlLength}b`}`
    check(
      `egress guard refuses ${target.label}`,
      refused,
      blockedOutcomes[target.label],
    )
  }
  const reached = originRequests().filter((line) => line.includes(ORIGIN_PATH))
  observations.blockedOutcomes = blockedOutcomes
  check(
    'blocked origin never connected',
    reached.length === 0,
    `origin logged ${reached.length} request(s) to ${ORIGIN_PATH}`,
  )

  // Phase 2: same privileges, guard relaxed, so a rendered page proves the
  // containment itself is not what stopped the browser.
  if (!(await deploy({ CRAWL4AI_ALLOW_INTERNAL_URLS: 'true' })))
    abort(1, 'The crawler never became healthy after relaxing the egress guard')
  const renderPayload = await crawl(token, [ORIGIN_URL])
  const rendered = resultFields(renderPayload)
  observations.phase2ResponseKeys = Object.keys(renderPayload).slice(0, 12)
  check(
    'chromium renders under containment',
    rendered.markerSeen,
    `success=${JSON.stringify(rendered.success)} html=${rendered.htmlLength}b marker=${rendered.markerSeen} error=${rendered.error || '-'}`,
  )
  observations.originLoggedPhase2Fetch = originRequests().some((line) =>
    line.includes(ORIGIN_PATH),
  )

  // Phase 3: the documented rollback knob. Reported, not asserted: whether the
  // renderer sandbox can start depends on host user namespaces.
  if (CHECK_SANDBOX) {
    const sandboxed = await deploy({
      CRAWL4AI_ALLOW_INTERNAL_URLS: 'true',
      CRAWL4AI_CHROMIUM_SANDBOX: 'true',
    })
    const attempt = sandboxed
      ? resultFields(await crawl(token, [ORIGIN_URL]))
      : { success: false, error: 'unhealthy', htmlLength: 0, markerSeen: false }
    observations.chromiumSandbox = {
      healthy: sandboxed,
      rendered: attempt.markerSeen,
      detail: attempt.error || `${attempt.htmlLength}b html`,
      note: 'CRAWL4AI_CHROMIUM_SANDBOX=true needs CAP_SYS_ADMIN and an unconfined seccomp profile on hosts without unprivileged user namespaces; use docker-compose.crawl4ai-compat.yml for that.',
    }
    console.log(
      `info chromium sandbox: ${JSON.stringify(observations.chromiumSandbox)}`,
    )
  }

  const liveAfter = docker([
    'ps',
    '-q',
    '--no-trunc',
    '-f',
    'name=^/relay-crawl4ai-1$',
  ]).trim()
  const liveStartedAfter = liveAfter
    ? docker(['inspect', '-f', '{{.State.StartedAt}}', liveAfter]).trim()
    : ''
  check(
    'operator crawler untouched',
    liveAfter === liveBefore && liveStartedAfter === liveStartedBefore,
    liveBefore
      ? `id ${liveAfter.slice(0, 12)} unchanged since ${liveStartedBefore}`
      : 'no relay-crawl4ai-1 container exists',
  )

  teardown()

  const failed = results.filter((result) => !result.ok)
  console.log(
    JSON.stringify(
      {
        verdict:
          failed.length === 0 && code === 0
            ? 'PASS'
            : failed.length > 0
              ? 'CONTAINMENT_FAILED'
              : 'RUNTIME',
        exitCode: failed.length === 0 && code === 0 ? 0 : code === 2 ? 2 : 4,
        project: PROJECT,
        port: `${BIND_IP}:${CANARY_PORT}`,
        passed: results.length - failed.length,
        failed: failed.map((result) => `${result.name}: ${result.detail}`),
        observations,
      },
      null,
      2,
    ),
  )
  process.exit(failed.length === 0 && code === 0 ? 0 : code === 2 ? 2 : 4)
}

main().catch((error) =>
  abort(1, error instanceof Error ? error.message : String(error)),
)
