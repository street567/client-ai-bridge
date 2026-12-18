// 구글 드라이브 REST v3 의 얇은 겉싸개. 오류: 404 등 HTTP 오류는 DriveHttpError(status), 네트워크 오류는 그대로 던진다.
import { createHash } from 'node:crypto'
import type { DriveAuth } from './auth.ts'

export const API = 'https://www.googleapis.com/drive/v3'
export const UPLOAD = 'https://www.googleapis.com/upload/drive/v3'
export const FOLDER_MIME = 'application/vnd.google-apps.folder'
const SHARED = 'supportsAllDrives=true&includeItemsFromAllDrives=true'

export class DriveHttpError extends Error {
  constructor(readonly status: number, what: string) {
    super(`구글 드라이브 HTTP ${status} (${what})`)
    this.name = 'DriveHttpError'
  }
}

/** 속도 제한(쿼터) 때문에 보내지 않았거나 거절당함. status 는 429 (재시도 시각 = retryAtMs). 호출한 쪽은 폴더 전송으로 넘어가면 된다 */
export class DriveRateLimitError extends DriveHttpError {
  constructor(what: string, readonly retryAtMs: number) {
    super(429, what + ' — 속도 제한')
    this.name = 'DriveRateLimitError'
  }
}

/** 이 응답이 쿼터·속도 제한인가 (403 은 이유가 rate/quota 일 때만 — 권한 오류와 구별) */
export function isRateLimitBody(status: number, body: string): boolean {
  if (status === 429) return true
  if (status !== 403) return false
  return /rateLimitExceeded|userRateLimitExceeded|quotaExceeded|dailyLimitExceeded|RESOURCE_EXHAUSTED/.test(body)
}

export interface DriveApiOpts {
  timeoutMs?: number
  /** 초당 요청 상한 (토큰 버킷, 기본 5) */
  rps?: number
  /** 속도 제한 뒤 첫 대기(ms, 기본 2000)·상한(기본 5분) */
  backoffFirstMs?: number
  backoffMaxMs?: number
  now?: () => number
  sleep?: (ms: number) => Promise<void>
}

export interface DriveFile { id: string; name?: string; mimeType?: string; trashed?: boolean; md5Checksum?: string; parents?: string[]; modifiedTime?: string }
export interface DriveChange { fileId: string; removed?: boolean; file?: DriveFile }
export interface ChangesPage { nextPageToken?: string; newStartPageToken?: string; changes: DriveChange[] }

/** Drive q 문자열 안의 작은따옴표·역슬래시 이스케이프 */
export const qq = (s: string) => s.replace(/\\/g, '\\\\').replace(/'/g, "\\'")
export const md5Of = (b: Uint8Array | string) => createHash('md5').update(typeof b === 'string' ? Buffer.from(b, 'utf8') : b).digest('hex')

export interface Requester { fetch(url: string, init?: RequestInit): Promise<Response> }

export class DriveApi {
  private timeoutMs: number
  private rps: number
  private backoffFirst: number
  private backoffMax: number
  private now: () => number
  private sleep: (ms: number) => Promise<void>
  private tokens: number
  private refilled: number
  private blockedUntil = 0
  private failures = 0
  private sent = 0
  private byWhat = new Map<string, number>()
  private limited = 0
  constructor(private auth: Pick<DriveAuth, 'fetch'> | Requester, o: number | DriveApiOpts = {}) {
    const opts = typeof o === 'number' ? { timeoutMs: o } : o
    this.timeoutMs = opts.timeoutMs ?? 30_000
    this.rps = opts.rps ?? 5
    this.backoffFirst = opts.backoffFirstMs ?? 2000
    this.backoffMax = opts.backoffMaxMs ?? 300_000
    this.now = opts.now ?? Date.now
    this.sleep = opts.sleep ?? (ms => new Promise(r => setTimeout(r, ms)))
    this.tokens = this.rps; this.refilled = this.now()
  }

  /** 마지막 호출 이후 실제로 보낸 요청 수와 속도 제한으로 막힌(보내지 않은·거절당한) 수. 읽으면 0 으로 돌아간다 */
  takeCounts(): { sent: number; limited: number; byWhat: Record<string, number> } {
    const c = { sent: this.sent, limited: this.limited, byWhat: Object.fromEntries(this.byWhat) }
    this.sent = 0; this.limited = 0; this.byWhat.clear(); return c
  }
  /** 속도 제한으로 쉬는 중이면 다시 보낼 수 있는 시각(ms), 아니면 0 */
  get blockedUntilMs() { return this.blockedUntil > this.now() ? this.blockedUntil : 0 }

  /** 토큰 버킷: 초당 rps 건을 넘지 않게 필요하면 기다린다 */
  private async take(): Promise<void> {
    for (;;) {
      const t = this.now()
      this.tokens = Math.min(this.rps, this.tokens + ((t - this.refilled) / 1000) * this.rps); this.refilled = t
      if (this.tokens >= 1) { this.tokens -= 1; return }
      await this.sleep(Math.ceil(((1 - this.tokens) / this.rps) * 1000))
    }
  }

  private async req(method: string, url: string, what: string, init: RequestInit = {}): Promise<Response> {
    if (this.blockedUntil > this.now()) { this.limited++; throw new DriveRateLimitError(what, this.blockedUntil) } // 쉬는 중 — 보내지 않는다
    await this.take()
    this.sent++; this.byWhat.set(what, (this.byWhat.get(what) ?? 0) + 1)
    const r = await this.auth.fetch(url, { ...init, method, signal: init.signal ?? AbortSignal.timeout(this.timeoutMs) })
    if (r.ok) { this.failures = 0; return r }
    let body = ''
    try { body = await r.text() } catch {}
    if (isRateLimitBody(r.status, body)) {
      this.failures++; this.limited++
      const ra = Number(r.headers?.get?.('retry-after'))
      const wait = Math.max(Number.isFinite(ra) && ra > 0 ? ra * 1000 : 0, Math.min(this.backoffMax, this.backoffFirst * 2 ** (this.failures - 1)))
      this.blockedUntil = this.now() + wait
      throw new DriveRateLimitError(what, this.blockedUntil)
    }
    throw new DriveHttpError(r.status, what)
  }

  async meta(id: string, fields = 'id,name,mimeType,trashed,md5Checksum,parents'): Promise<DriveFile> {
    return (await this.req('GET', `${API}/files/${encodeURIComponent(id)}?fields=${encodeURIComponent(fields)}&supportsAllDrives=true`, 'files.get')).json() as Promise<DriveFile>
  }

  async download(id: string): Promise<Uint8Array> {
    const r = await this.req('GET', `${API}/files/${encodeURIComponent(id)}?alt=media&supportsAllDrives=true`, 'files.get media')
    return new Uint8Array(await r.arrayBuffer())
  }

  /** 모든 쪽을 이어 받는다 */
  async list(q: string, fields = 'id,name,mimeType,md5Checksum,parents', o: { orderBy?: string; driveId?: string } = {}): Promise<DriveFile[]> {
    const out: DriveFile[] = []
    let token: string | undefined
    for (let i = 0; i < 200; i++) {
      const u = `${API}/files?q=${encodeURIComponent(q)}&fields=${encodeURIComponent(`nextPageToken,files(${fields})`)}&pageSize=1000&spaces=drive&${SHARED}`
        + (o.orderBy ? `&orderBy=${encodeURIComponent(o.orderBy)}` : '')
        + (o.driveId ? `&corpora=drive&driveId=${encodeURIComponent(o.driveId)}` : '&corpora=allDrives')
        + (token ? `&pageToken=${encodeURIComponent(token)}` : '')
      const j: any = await (await this.req('GET', u, 'files.list')).json()
      out.push(...(Array.isArray(j?.files) ? j.files : []))
      token = typeof j?.nextPageToken === 'string' ? j.nextPageToken : undefined
      if (!token) break
    }
    return out
  }

  async sharedDrives(): Promise<{ id: string; name: string }[]> {
    const out: { id: string; name: string }[] = []
    let token: string | undefined
    for (let i = 0; i < 50; i++) {
      const j: any = await (await this.req('GET', `${API}/drives?pageSize=100&fields=${encodeURIComponent('nextPageToken,drives(id,name)')}${token ? `&pageToken=${encodeURIComponent(token)}` : ''}`, 'drives.list')).json()
      out.push(...(Array.isArray(j?.drives) ? j.drives : []))
      token = typeof j?.nextPageToken === 'string' ? j.nextPageToken : undefined
      if (!token) break
    }
    return out
  }

  async createFolder(parent: string, name: string): Promise<string> {
    const r = await this.req('POST', `${API}/files?fields=id&supportsAllDrives=true`, 'files.create folder', {
      headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name, mimeType: FOLDER_MIME, parents: [parent] }),
    })
    return ((await r.json()) as DriveFile).id
  }

  private multipart(meta: object, data: Uint8Array, mime: string): { body: Buffer<ArrayBuffer>; type: string } {
    const boundary = 'clipment' + Math.random().toString(36).slice(2) + Date.now().toString(36)
    const head = Buffer.from(`--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(meta)}\r\n--${boundary}\r\nContent-Type: ${mime}\r\n\r\n`, 'utf8')
    const tail = Buffer.from(`\r\n--${boundary}--`, 'utf8')
    return { body: Buffer.concat([head, Buffer.from(data), tail]) as Buffer<ArrayBuffer>, type: `multipart/related; boundary=${boundary}` }
  }

  /** uploadType=multipart 로 새 파일. 만든 파일 정보를 돌려준다 */
  async createFile(parent: string, name: string, data: Uint8Array, mime: string): Promise<DriveFile> {
    const m = this.multipart({ name, parents: [parent] }, data, mime)
    const r = await this.req('POST', `${UPLOAD}/files?uploadType=multipart&fields=id,md5Checksum&supportsAllDrives=true`, 'files.create', { headers: { 'content-type': m.type }, body: m.body })
    return (await r.json()) as DriveFile
  }

  /** 같은 파일 id 의 내용만 바꾼다 (id 유지) */
  async updateFile(id: string, data: Uint8Array, mime: string): Promise<DriveFile> {
    const m = this.multipart({}, data, mime)
    const r = await this.req('PATCH', `${UPLOAD}/files/${encodeURIComponent(id)}?uploadType=multipart&fields=id,md5Checksum&supportsAllDrives=true`, 'files.update', { headers: { 'content-type': m.type }, body: m.body })
    return (await r.json()) as DriveFile
  }

  async startPageToken(): Promise<string> {
    const j: any = await (await this.req('GET', `${API}/changes/startPageToken?supportsAllDrives=true`, 'changes.getStartPageToken')).json()
    if (typeof j?.startPageToken !== 'string') throw new Error('시작 페이지 토큰 응답이 이상합니다')
    return j.startPageToken
  }

  async changes(pageToken: string): Promise<ChangesPage> {
    const fields = 'nextPageToken,newStartPageToken,changes(fileId,removed,file(id,name,parents,mimeType,trashed))'
    const j: any = await (await this.req('GET', `${API}/changes?pageToken=${encodeURIComponent(pageToken)}&fields=${encodeURIComponent(fields)}&includeRemoved=true&spaces=drive&pageSize=100&${SHARED}`, 'changes.list')).json()
    return { nextPageToken: j?.nextPageToken, newStartPageToken: j?.newStartPageToken, changes: Array.isArray(j?.changes) ? j.changes : [] }
  }
}
