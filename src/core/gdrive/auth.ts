// 구글 드라이브 REST 인증: OAuth 2.0 설치형 앱(루프백 + PKCE). 리프레시 토큰은 맥 키체인, 액세스 토큰은 메모리.
// 비밀(클라이언트 시크릿·토큰)은 로그·오류 메시지·인자 목록에 싣지 않는다. 네트워크·키체인·브라우저는 모두 주입할 수 있다(시험).
import { createHash, randomBytes } from 'node:crypto'
import { createServer } from 'node:http'
import { spawn } from 'node:child_process'
import { join } from 'node:path'
import { existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from '../nfs.ts'
import { currentPlatform, defaultClipmentHome } from '../platform.ts'

export const DRIVE_SCOPE = 'https://www.googleapis.com/auth/drive'
export const AUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth'
export const TOKEN_URL = 'https://oauth2.googleapis.com/token'
export const ABOUT_URL = 'https://www.googleapis.com/drive/v3/about?fields=user(emailAddress)'
export const KEYCHAIN_SERVICE = 'clipment-gdrive'

export type FetchFn = (url: string, init?: RequestInit) => Promise<Response>
export interface OAuthClient { client_id: string; client_secret: string }

export class DriveAuthError extends Error {
  constructor(msg: string) { super(msg); this.name = 'DriveAuthError' }
}

/** 데몬 홈(~/.clipment, CLIPMENT_HOME 으로 바꿈) */
export function gdriveHome(): string {
  const e = process.env.CLIPMENT_HOME
  return e && e.trim() ? e : defaultClipmentHome(currentPlatform())
}
export const oauthClientPath = () => join(gdriveHome(), 'google-oauth.json')
/** 로그인한 계정(이메일)만 적는 비밀 아닌 파일 */
export const accountFilePath = () => join(gdriveHome(), 'gdrive.json')

export const OAUTH_HELP = `구글 OAuth 클라이언트가 필요합니다. 한 번만 만들어 두세요 (저장소·릴리스에 넣지 않습니다).
  1. https://console.cloud.google.com/ 에서 프로젝트를 만들고 Google Drive API 를 사용 설정
  2. API 및 서비스 > 사용자 인증 정보 > OAuth 클라이언트 ID 만들기 > 애플리케이션 유형 "데스크톱 앱"
     (OAuth 동의 화면: 테스트 모드면 본인 계정을 테스트 사용자로 추가)
  3. ${oauthClientPath()} 에 저장:  {"client_id": "...", "client_secret": "..."}   (chmod 600 권장)
  4. clipment drive login`

export function loadOAuthClient(file = oauthClientPath()): OAuthClient | null {
  try {
    if (!existsSync(file)) return null
    const j = JSON.parse(readFileSync(file, 'utf8'))
    const c = j?.installed ?? j // 콘솔에서 받은 JSON({installed:{…}}) 도 받는다
    if (typeof c?.client_id === 'string' && c.client_id && typeof c?.client_secret === 'string' && c.client_secret) return { client_id: c.client_id, client_secret: c.client_secret }
  } catch {}
  return null
}

export function readAccount(file = accountFilePath()): string | null {
  try { const a = JSON.parse(readFileSync(file, 'utf8'))?.account; return typeof a === 'string' && a ? a : null } catch { return null }
}
export function writeAccount(account: string | null, file = accountFilePath()): void {
  if (account === null) { try { unlinkSync(file) } catch {} return }
  mkdirSync(join(file, '..'), { recursive: true })
  writeFileSync(file + '.tmp', JSON.stringify({ account }, null, 2) + '\n', { mode: 0o600 })
  renameSync(file + '.tmp', file)
}

// ---------- 키체인 ----------

export interface Keychain {
  get(account: string): Promise<string | null>
  set(account: string, secret: string): Promise<void>
  remove(account: string): Promise<void>
}
export type Exec = (cmd: string, args: string[], stdin?: string) => Promise<{ code: number; out: string }>
export const realExec: Exec = (cmd, args, stdin) => new Promise(res => {
  let out = ''
  try {
    const p = spawn(cmd, args, { stdio: ['pipe', 'pipe', 'pipe'] })
    p.stdout.on('data', d => { out += d })
    p.stderr.on('data', d => { out += d })
    p.on('error', e => res({ code: 127, out: String(e.message) }))
    p.on('close', code => res({ code: code ?? 1, out }))
    p.stdin.on('error', () => {})
    p.stdin.end(stdin ?? '')
  } catch (e) { res({ code: 127, out: String((e as Error).message) }) }
})

const SAFE_ACCOUNT = /^[^\s"'\\`$]+$/
const SAFE_SECRET = /^[A-Za-z0-9._~+/=-]+$/

/**
 * macOS 키체인(security). 비밀은 인자 목록(ps 에 보임)에 싣지 않고 `security -i` 의 표준 입력으로 넘긴다.
 * 읽기(-w)는 표준 출력으로만 받는다.
 */
export function macKeychain(exec: Exec = realExec, service = KEYCHAIN_SERVICE): Keychain {
  return {
    async get(account) {
      const r = await exec('security', ['find-generic-password', '-s', service, '-a', account, '-w'])
      return r.code === 0 && r.out.trim() ? r.out.trim() : null
    },
    async set(account, secret) {
      if (!SAFE_ACCOUNT.test(account) || !SAFE_SECRET.test(secret)) throw new DriveAuthError('키체인에 저장할 수 없는 문자가 있습니다')
      const r = await exec('security', ['-i'], `add-generic-password -U -s ${service} -a "${account}" -w "${secret}"\n`)
      if (r.code !== 0) throw new DriveAuthError('키체인에 저장하지 못했습니다')
    },
    async remove(account) {
      await exec('security', ['delete-generic-password', '-s', service, '-a', account])
    },
  }
}

// ---------- 액세스 토큰 ----------

export interface DriveAuthOptions {
  account: string
  client: OAuthClient
  keychain: Keychain
  fetch?: FetchFn
  now?: () => number
}

/** 액세스 토큰을 메모리에 캐시하고, 만료 직전·401 일 때 리프레시 토큰으로 새로 받는다. */
export class DriveAuth {
  readonly account: string
  private token: { value: string; exp: number } | null = null
  private inflight: Promise<string> | null = null
  private fetchFn: FetchFn
  private now: () => number
  constructor(private o: DriveAuthOptions) {
    this.account = o.account
    this.fetchFn = o.fetch ?? ((u, i) => fetch(u, i))
    this.now = o.now ?? Date.now
  }

  async accessToken(force = false): Promise<string> {
    if (!force && this.token && this.token.exp - 60_000 > this.now()) return this.token.value
    if (this.inflight) return this.inflight
    this.inflight = this.refresh().finally(() => { this.inflight = null })
    return this.inflight
  }

  private async refresh(): Promise<string> {
    const refresh = await this.o.keychain.get(this.account)
    if (!refresh) throw new DriveAuthError('구글 드라이브 로그인이 없습니다 (clipment drive login)')
    const r = await this.fetchFn(TOKEN_URL, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ client_id: this.o.client.client_id, client_secret: this.o.client.client_secret, refresh_token: refresh, grant_type: 'refresh_token' }).toString(),
    })
    if (!r.ok) {
      const status = r.status
      let err = ''
      try { err = String((await r.json())?.error ?? '') } catch {}
      if (status === 400 && err === 'invalid_grant') throw new DriveAuthError('구글 드라이브 로그인이 만료됐습니다 (clipment drive login)')
      throw Object.assign(new Error(`토큰 갱신 실패 (HTTP ${status})`), { status })
    }
    const j: any = await r.json()
    if (typeof j?.access_token !== 'string') throw new Error('토큰 갱신 응답이 이상합니다')
    this.token = { value: j.access_token, exp: this.now() + (Number(j.expires_in) > 0 ? Number(j.expires_in) : 3600) * 1000 }
    return this.token.value
  }

  /** 인증 헤더를 붙여 요청. 401 이면 토큰을 새로 받아 한 번만 다시 보낸다 (본문은 다시 보낼 수 있는 문자열·바이트여야 함). */
  async fetch(url: string, init: RequestInit = {}): Promise<Response> {
    const send = async (force: boolean) => {
      const t = await this.accessToken(force)
      return this.fetchFn(url, { ...init, headers: { ...(init.headers as Record<string, string> | undefined), authorization: `Bearer ${t}` } })
    }
    const r = await send(false)
    if (r.status !== 401) return r
    try { await r.arrayBuffer() } catch {}
    return send(true)
  }
}

// ---------- 로그인 (루프백 + PKCE) ----------

const b64url = (b: Buffer) => b.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
export const pkcePair = () => { const verifier = b64url(randomBytes(32)); return { verifier, challenge: b64url(createHash('sha256').update(verifier).digest()) } }

export function openBrowser(url: string): void {
  try { const p = spawn('open', [url], { stdio: 'ignore', detached: true }); p.on('error', () => {}); p.unref() } catch {}
}

export interface LoginOptions {
  client: OAuthClient
  keychain: Keychain
  fetch?: FetchFn
  open?: (url: string) => void
  print?: (msg: string) => void
  timeoutMs?: number
  accountFile?: string
}

/** 브라우저로 동의를 받고 리프레시 토큰을 키체인에, 계정(이메일)을 gdrive.json 에 저장한다. 계정을 돌려준다. */
export async function driveLogin(o: LoginOptions): Promise<string> {
  const f = o.fetch ?? ((u, i) => fetch(u, i))
  const { verifier, challenge } = pkcePair()
  const state = b64url(randomBytes(16))
  let done!: (code: string) => void
  let fail!: (e: Error) => void
  const codeP = new Promise<string>((res, rej) => { done = res; fail = rej })
  const server = createServer((req, res) => {
    const u = new URL(req.url ?? '/', 'http://127.0.0.1')
    if (u.pathname !== '/') { res.statusCode = 404; res.end(); return }
    const code = u.searchParams.get('code'), err = u.searchParams.get('error')
    res.setHeader('content-type', 'text/html; charset=utf-8')
    if (u.searchParams.get('state') !== state || (!code && !err)) { res.statusCode = 400; res.end('잘못된 요청입니다'); return }
    if (err || !code) { res.end('로그인이 취소됐습니다. 터미널로 돌아가세요.'); fail(new DriveAuthError('로그인이 취소됐습니다')); return }
    res.end('로그인되었습니다. 이 창을 닫고 터미널로 돌아가세요.')
    done(code)
  })
  await new Promise<void>((res, rej) => { server.once('error', rej); server.listen(0, '127.0.0.1', () => res()) })
  const timer = setTimeout(() => fail(new DriveAuthError('로그인 대기 시간이 지났습니다')), o.timeoutMs ?? 300_000)
  try {
    const port = (server.address() as { port: number }).port
    const redirect = `http://127.0.0.1:${port}`
    const url = `${AUTH_URL}?${new URLSearchParams({
      client_id: o.client.client_id, redirect_uri: redirect, response_type: 'code', scope: DRIVE_SCOPE,
      code_challenge: challenge, code_challenge_method: 'S256', access_type: 'offline', prompt: 'consent', state,
    })}`
    ;(o.print ?? console.log)('브라우저에서 구글 로그인을 마치세요. 열리지 않으면 아래 주소를 직접 여세요:\n' + url)
    ;(o.open ?? openBrowser)(url)
    const code = await codeP
    const r = await f(TOKEN_URL, {
      method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ client_id: o.client.client_id, client_secret: o.client.client_secret, code, code_verifier: verifier, redirect_uri: redirect, grant_type: 'authorization_code' }).toString(),
    })
    if (!r.ok) throw new DriveAuthError(`토큰 교환 실패 (HTTP ${r.status})`)
    const j: any = await r.json()
    if (typeof j?.access_token !== 'string') throw new DriveAuthError('토큰 응답이 이상합니다')
    if (typeof j?.refresh_token !== 'string' || !j.refresh_token) throw new DriveAuthError('리프레시 토큰을 받지 못했습니다. https://myaccount.google.com/permissions 에서 이 앱의 접근을 지우고 다시 로그인하세요')
    const about = await f(ABOUT_URL, { headers: { authorization: `Bearer ${j.access_token}` } })
    const email = about.ok ? String(((await about.json()) as any)?.user?.emailAddress ?? '') : ''
    if (!email) throw new DriveAuthError('계정 이메일을 알아내지 못했습니다')
    await o.keychain.set(email, j.refresh_token)
    writeAccount(email, o.accountFile)
    return email
  } finally {
    clearTimeout(timer)
    server.close()
  }
}

/** 로그아웃: 키체인 항목과 계정 파일을 지운다 (구글 쪽 접근 권한 취소는 하지 않음). */
export async function driveLogout(keychain: Keychain, accountFile = accountFilePath()): Promise<string | null> {
  const a = readAccount(accountFile)
  if (a) await keychain.remove(a)
  writeAccount(null, accountFile)
  return a
}
