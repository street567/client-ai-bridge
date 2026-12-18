// 맥 직접 연결 서버 (SPEC §29, 계약 1.27): 127.0.0.1 에서만 받는 HTTP. 터널(Tailscale Funnel)이 인터넷 쪽 HTTPS 를 맡는다.
// 읽기(목차·계약 파일)와 깨우기만 한다 — 쓰기·명령 실행·영상 전송 없음. 비밀은 로그에 남기지 않는다.
import { createHash, timingSafeEqual } from 'node:crypto'
import { lstat, readFile, stat } from 'node:fs/promises'
import { linkFileAllowed, resolveInWorkspace, type Workspace, type WorkspaceIndexer } from '../core/index.ts'

export const MAX_FILE_BYTES = 5 * 1024 * 1024

export interface LinkDeps {
  /** 지금 유효한 비밀 (없으면 모든 요청 거절) */
  secret: () => string | null
  workspaces: () => Workspace[]
  machine: () => string
  agentVersion: string
  indexer: WorkspaceIndexer
  /** 상태 파일(§20) 객체 */
  status: () => Promise<unknown>
  /** 깨우기 (워크스페이스) */
  poke: (ws: Workspace) => void
  now?: () => number
  /** IP 당 분당 요청 수 상한(기본 120)·인증 실패 상한(기본 10) */
  maxPerMin?: number
  maxFailPerMin?: number
  log?: (msg: string, data?: Record<string, unknown>) => void
}

const json = (o: unknown, status = 200) => new Response(JSON.stringify(o), { status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' } })
const sha = (s: string) => createHash('sha256').update(s).digest()

export function bearerOk(header: string | null, secret: string | null): boolean {
  if (!secret) return false
  const m = /^Bearer (.+)$/.exec(header ?? '')
  const given = m ? m[1]! : ''
  // 길이가 달라도 같은 시간이 들도록 해시끼리 상수 시간 비교
  return timingSafeEqual(sha(given), sha(secret)) && given.length > 0
}

export function createLinkHandler(d: LinkDeps): (req: Request, ip: string) => Promise<Response> {
  const now = d.now ?? Date.now
  const maxReq = d.maxPerMin ?? 120, maxFail = d.maxFailPerMin ?? 10
  const hits = new Map<string, number[]>()
  const fails = new Map<string, number[]>()
  const recent = (m: Map<string, number[]>, ip: string) => {
    const t = now(); const arr = (m.get(ip) ?? []).filter(x => t - x < 60_000); m.set(ip, arr)
    if (m.size > 5000) for (const [k, v] of m) if (!v.length || t - v[v.length - 1]! > 60_000) m.delete(k)
    return arr
  }

  return async (req, ip) => {
    const h = recent(hits, ip), f = recent(fails, ip)
    if (h.length >= maxReq || f.length >= maxFail) return json({ error: 'rate_limited' }, 429)
    h.push(now())
    if (!bearerOk(req.headers.get('authorization'), d.secret())) { f.push(now()); return json({ error: 'unauthorized' }, 401) }

    const url = new URL(req.url)
    const parts = url.pathname.split('/').filter(Boolean)
    if (parts[0] !== 'v1') return json({ error: 'not_found' }, 404)
    if (parts.length === 2 && parts[1] === 'health') {
      if (req.method !== 'GET') return json({ error: 'method_not_allowed' }, 405)
      return json({ machine: d.machine(), agentVersion: d.agentVersion, now: new Date(now()).toISOString(), status: await d.status().catch(() => null) })
    }
    if (parts.length === 4 && parts[1] === 'ws') {
      let name: string
      try { name = decodeURIComponent(parts[2]!) } catch { return json({ error: 'not_found' }, 404) }
      const ws = d.workspaces().find(w => w.name === name)
      if (!ws) return json({ error: 'not_found' }, 404)
      const op = parts[3]
      if (op === 'index') {
        if (req.method !== 'GET') return json({ error: 'method_not_allowed' }, 405)
        return json(await d.indexer.snapshot(ws, d.machine()))
      }
      if (op === 'poke') {
        if (req.method !== 'POST') return json({ error: 'method_not_allowed' }, 405)
        try { d.poke(ws) } catch (e) { d.log?.('poke 실패', { err: String(e) }) }
        return json({ ok: true })
      }
      if (op === 'file') {
        if (req.method !== 'GET') return json({ error: 'method_not_allowed' }, 405)
        const rel = url.searchParams.get('path') ?? ''
        if (!linkFileAllowed(rel)) return json({ error: 'not_found' }, 404) // 목차에 안 실리는 경로는 내용을 알리지 않는다
        let abs: string
        try { abs = resolveInWorkspace(ws, rel) } catch { return json({ error: 'not_found' }, 404) } // 심볼릭 링크로 밖을 가리킴 등
        try {
          const l = await lstat(abs)
          if (!l.isFile()) return json({ error: 'not_found' }, 404) // 파일 자체가 심볼릭 링크여도 거절
          if (l.size > MAX_FILE_BYTES) return json({ error: 'too_large' }, 413)
          if (l.size > 0 && (await stat(abs)).blocks === 0) return json({ error: 'not_found' }, 404) // 이 맥에 아직 내려오지 않은 파일
          const data = await readFile(abs)
          const type = rel.endsWith('.json') ? 'application/json; charset=utf-8' : rel.endsWith('.md') ? 'text/markdown; charset=utf-8' : 'application/octet-stream'
          return new Response(data, { status: 200, headers: { 'content-type': type, 'cache-control': 'no-store' } })
        } catch { return json({ error: 'not_found' }, 404) }
      }
    }
    return json({ error: 'not_found' }, 404)
  }
}

/** Bun.serve 로 127.0.0.1 에만 연다. 포트 0 이면 임의 포트(시험) */
export class LinkServer {
  private server: { port: number; stop: (force?: boolean) => void } | null = null
  private current: { port: number } | null = null
  constructor(private handler: (req: Request, ip: string) => Promise<Response>) {}
  get port() { return this.server?.port ?? 0 }
  get running() { return !!this.server }
  get wantedPort() { return this.current?.port ?? 0 }
  start(port: number): void {
    if (this.server) return
    const handler = this.handler
    const srv: any = (globalThis as any).Bun.serve({
      hostname: '127.0.0.1', port,
      async fetch(req: Request, s: any) {
        // 터널(로컬 프록시)이 붙이는 실제 클라이언트 주소를 쓴다. 헤더가 없으면 소켓 주소
        const xff = req.headers.get('x-forwarded-for')?.split(',').pop()?.trim() // 마지막 값 = 터널이 붙인 것 (앞쪽은 보내는 쪽이 꾸밀 수 있다)
        const ip = xff || s.requestIP(req)?.address || 'unknown'
        try { return await handler(req, ip) } catch { return new Response(JSON.stringify({ error: 'server_error' }), { status: 500, headers: { 'content-type': 'application/json' } }) }
      },
    })
    this.server = { port: srv.port, stop: (force?: boolean) => srv.stop(force) }
    this.current = { port }
  }
  stop() { try { this.server?.stop(true) } catch {} this.server = null; this.current = null }
}
