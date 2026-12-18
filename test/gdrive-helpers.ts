// 가짜 구글 드라이브: 주입하는 fetch 로 files create/update/get/list, changes, 토큰 엔드포인트를 흉내 낸다 (네트워크·키체인 없음)
import { createHash } from 'node:crypto'
import { DriveApi } from '../src/core/gdrive/api.ts'
import { DriveAuth, type Keychain } from '../src/core/gdrive/auth.ts'
import { makeSession } from '../src/core/gdrive/session.ts'

interface F { id: string; name: string; parents: string[]; mimeType: string; trashed: boolean; data?: Buffer }
const FOLDER = 'application/vnd.google-apps.folder'
const md5 = (b: Buffer) => createHash('md5').update(b).digest('hex')

export class FakeDrive {
  files = new Map<string, F>()
  seq = 0
  changeLog: string[] = []           // 바뀐 파일 id (changes 토큰 = 로그 인덱스)
  calls: string[] = []               // "METHOD route"
  tokenCalls = 0
  validToken = 'AT0'
  inflight = 0
  maxInflight = 0
  delayMs = 0
  /** 403/429 응답에 붙일 Retry-After 초 */
  retryAfter: number | null = null
  /** route(예: 'GET changes')에 대해 상태코드(숫자)나 'network' 를 돌려주면 실패시킨다 */
  fail: (route: string) => number | 'network' | null = () => null
  constructor() { this.files.set('root-id', { id: 'root-id', name: 'My Drive', parents: [], mimeType: FOLDER, trashed: false }) }

  mkdirs(...names: string[]): string {
    let parent = 'root-id'
    for (const n of names) {
      const hit = [...this.files.values()].find(f => f.parents[0] === parent && f.name === n && f.mimeType === FOLDER)
      parent = hit ? hit.id : this.add(n, parent, FOLDER)
    }
    return parent
  }
  add(name: string, parent: string, mimeType = 'application/json', data?: Buffer): string {
    const id = `id${++this.seq}`
    this.files.set(id, { id, name, parents: [parent], mimeType, trashed: false, data })
    this.changeLog.push(id)
    return id
  }
  /** 폰이 올린 것처럼 경로에 파일을 둔다 (폴더는 만들어 둠) */
  put(path: string[], text: string): string {
    const dir = this.mkdirs(...path.slice(0, -1))
    const name = path[path.length - 1]!
    const hit = [...this.files.values()].find(f => f.parents[0] === dir && f.name === name && !f.trashed)
    if (hit) { hit.data = Buffer.from(text); this.changeLog.push(hit.id); return hit.id }
    return this.add(name, dir, 'application/json', Buffer.from(text))
  }
  find(path: string[]): F | undefined {
    let parent = 'root-id'
    let cur: F | undefined
    for (const n of path) { cur = [...this.files.values()].find(f => f.parents[0] === parent && f.name === n && !f.trashed); if (!cur) return undefined; parent = cur.id }
    return cur
  }
  text(path: string[]): string | null { return this.find(path)?.data?.toString('utf8') ?? null }
  count(route: string) { return this.calls.filter(c => c === route).length }

  private json(o: unknown, status = 200) { return new Response(JSON.stringify(o), { status, headers: { 'content-type': 'application/json' } }) }
  private view(f: F, fields?: string | null) { return { id: f.id, name: f.name, parents: f.parents, mimeType: f.mimeType, trashed: f.trashed, md5Checksum: f.data ? md5(f.data) : undefined } }

  fetch = async (url: string, init: RequestInit = {}): Promise<Response> => {
    const u = new URL(url)
    const method = (init.method ?? 'GET').toUpperCase()
    const headers = new Headers(init.headers as any)
    this.inflight++; this.maxInflight = Math.max(this.maxInflight, this.inflight)
    try {
      if (this.delayMs) await new Promise(r => setTimeout(r, this.delayMs))
      if (u.origin === 'https://oauth2.googleapis.com') {
        this.tokenCalls++
        const p = new URLSearchParams(String(init.body))
        if (p.get('refresh_token') !== 'RT') return this.json({ error: 'invalid_grant' }, 400)
        this.validToken = `AT${this.tokenCalls}`
        return this.json({ access_token: this.validToken, expires_in: 3600 })
      }
      const path = u.pathname.replace('/upload', '').replace('/drive/v3', '')
      const route = `${method} ${path.startsWith('/files/') ? '/files/:id' : path}`
      this.calls.push(route)
      const f0 = this.fail(route)
      if (f0 === 'network') throw new TypeError('fetch failed')
      if (headers.get('authorization') !== `Bearer ${this.validToken}`) return this.json({ error: 'unauth' }, 401)
      if (f0) {
        const r = this.json(f0 === 403 ? { error: { code: 403, message: 'Quota exceeded', errors: [{ domain: 'usageLimits', reason: 'rateLimitExceeded' }] } } : { error: 'x' }, f0)
        if (this.retryAfter !== null && (f0 === 403 || f0 === 429)) r.headers.set('retry-after', String(this.retryAfter))
        return r
      }
      const q = u.searchParams
      if (path === '/changes/startPageToken') return this.json({ startPageToken: String(this.changeLog.length) })
      if (path === '/changes') {
        const from = Number(q.get('pageToken')), page = this.changeLog.slice(from, from + 2)
        const changes = page.map(id => { const f = this.files.get(id)!; return { fileId: id, removed: false, file: { id, name: f.name, parents: f.parents, mimeType: f.mimeType, trashed: f.trashed } } })
        const end = from + page.length
        return this.json(end < this.changeLog.length ? { nextPageToken: String(end), changes } : { newStartPageToken: String(end), changes })
      }
      if (path === '/drives') return this.json({ drives: [] })
      if (path === '/files' && method === 'GET') {
        const query = q.get('q') ?? ''
        const parent = /'([^']+)' in parents/.exec(query)?.[1]
        const name = /name = '((?:[^'\\]|\\.)*)'/.exec(query)?.[1]?.replace(/\\(.)/g, '$1')
        const list = [...this.files.values()].filter(f => !f.trashed && (!parent || f.parents[0] === parent) && (name === undefined || f.name === name))
        return this.json({ files: list.map(f => this.view(f)) })
      }
      if (path === '/files' && method === 'POST') {
        if (u.pathname.startsWith('/upload')) { const { meta, data } = parseMultipart(init.body as Buffer, headers.get('content-type')!); return this.json(this.view(this.files.get(this.add(meta.name, meta.parents[0], 'application/json', data))!)) }
        const b = JSON.parse(String(init.body))
        return this.json({ id: this.add(b.name, b.parents[0], b.mimeType) })
      }
      const m = /^\/files\/([^/]+)$/.exec(path)
      if (m) {
        const f = this.files.get(decodeURIComponent(m[1]!)) ?? (m[1] === 'root' ? this.files.get('root-id') : undefined)
        if (!f) return this.json({ error: 'nf' }, 404)
        if (method === 'GET') return q.get('alt') === 'media' ? new Response(new Uint8Array(f!.data ?? Buffer.alloc(0))) : this.json(this.view(f!))
        if (method === 'PATCH') { const { data } = parseMultipart(init.body as Buffer, headers.get('content-type')!); f!.data = data; this.changeLog.push(f!.id); return this.json(this.view(f!)) }
      }
      return this.json({ error: 'unhandled ' + route }, 500)
    } finally { this.inflight-- }
  }
}

function parseMultipart(body: Buffer, type: string): { meta: any; data: Buffer } {
  const boundary = /boundary=(.+)$/.exec(type)![1]!
  const s = Buffer.from(body).toString('latin1')
  const parts = s.split(`--${boundary}`).filter(p => p && p !== '--')
  const grab = (p: string) => p.slice(p.indexOf('\r\n\r\n') + 4).replace(/\r\n$/, '')
  const meta = JSON.parse(Buffer.from(grab(parts[0]!), 'latin1').toString('utf8'))
  const data = Buffer.from(grab(parts[1]!).replace(/--$/, ''), 'latin1')
  return { meta, data }
}

export class MemKeychain implements Keychain {
  m = new Map<string, string>()
  async get(a: string) { return this.m.get(a) ?? null }
  async set(a: string, s: string) { this.m.set(a, s) }
  async remove(a: string) { this.m.delete(a) }
}

export function fakeSession(drive: FakeDrive, over: { xattr?: (p: string) => Promise<string | null>; parts?: string[]; account?: string; apiOpts?: import('../src/core/gdrive/api.ts').DriveApiOpts } = {}) {
  const kc = new MemKeychain(); kc.m.set(over.account ?? 'me@x.com', 'RT')
  const auth = new DriveAuth({ account: over.account ?? 'me@x.com', client: { client_id: 'cid', client_secret: 'sec' }, keychain: kc, fetch: drive.fetch })
  const api = new DriveApi(auth, { rps: 1_000_000, ...over.apiOpts })
  const session = makeSession({ account: over.account ?? 'me@x.com', api, locatorDeps: { xattr: over.xattr ?? (async () => null), partsOf: () => over.parts ?? ['My Drive', 'ws'] }, matches: () => true })
  return { session, api, auth, kc }
}
