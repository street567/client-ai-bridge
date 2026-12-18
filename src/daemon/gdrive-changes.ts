// 구글 드라이브 변경 감시 (3단계 빠른 읽기). 데스크톱 앱이 파일을 내려받기를 기다리지 않고 changes API 로
// 폰이 올린 코멘트·답글·요청·제안 결정을 바로 알아챈다. 폴더 감시(fs.watch)는 그대로 두고 보조로 남는다.
// 규칙: 호출은 한 번에 하나(끝난 뒤 5초 쉬고 다음), 실패하면 30초·60초·120초… 최대 5분 뒤, 페이지 토큰은 처리가 끝난 뒤에만 앞으로 간다.
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from '../core/nfs.ts'
import { join } from 'node:path'
import { DriveHttpError, FOLDER_MIME, type DriveChange } from '../core/gdrive/api.ts'
import type { DriveSession } from '../core/gdrive/session.ts'
import { changeKindOf, type ChangeKind } from '../core/transport/gdrive.ts'
import type { Workspace } from '../core/paths.ts'
import { clipmentHome } from './util.ts'

export const POLL_MS = 5000
export const BACKOFF_FIRST_MS = 30_000
export const BACKOFF_MAX_MS = 300_000
/** 연속 실패 n(1부터)번째 뒤의 대기: 30s, 60s, 120s … 최대 5분 */
export const backoffMs = (failures: number) => Math.min(BACKOFF_MAX_MS, BACKOFF_FIRST_MS * 2 ** Math.max(0, failures - 1))

export interface PageTokenStore { get(account: string): string | null; set(account: string, token: string): void }
export function filePageTokenStore(dir = join(clipmentHome(), 'gdrive-changes')): PageTokenStore {
  const file = (a: string) => join(dir, a.replace(/[^A-Za-z0-9@._-]/g, '_') + '.json')
  return {
    get(a) { try { const t = JSON.parse(readFileSync(file(a), 'utf8'))?.pageToken; return typeof t === 'string' && t ? t : null } catch { return null } },
    set(a, token) {
      mkdirSync(dir, { recursive: true })
      writeFileSync(file(a) + '.tmp', JSON.stringify({ pageToken: token, updated: new Date().toISOString() }) + '\n')
      renameSync(file(a) + '.tmp', file(a))
    },
  }
}

export interface DriveChangeEvent { ws: Workspace; rel: string; kind: ChangeKind; fileId: string }
export interface ChangeLoopDeps {
  session: DriveSession
  workspaces: () => Workspace[]
  /** 관련 파일이 바뀌었을 때. 던지면 그 묶음은 처리 안 된 것으로 보고 토큰을 앞으로 보내지 않는다 */
  onChange: (ev: DriveChangeEvent) => Promise<void>
  tokens?: PageTokenStore
  /** 시험용: 기다리기 교체 (stop 이 와도 풀려야 함) */
  sleep?: (ms: number) => Promise<void>
  log?: (level: 'info' | 'warn', msg: string, data?: Record<string, unknown>) => void
  pollMs?: number
}

type Resolved = { ws: Workspace; segs: string[] } | null

export class GDriveChangeLoop {
  private stopped = false
  private failures = 0
  private wakeSleep: (() => void) | null = null
  private folders = new Map<string, Resolved>() // 폴더 id → (워크스페이스, 그 안 경로) 또는 밖(null)
  private rootFail = new Map<string, number>()
  private tokens: PageTokenStore
  private log: NonNullable<ChangeLoopDeps['log']>
  constructor(private d: ChangeLoopDeps) {
    this.tokens = d.tokens ?? filePageTokenStore()
    this.log = d.log ?? (() => {})
  }

  stop() { this.stopped = true; this.wakeSleep?.() }
  get nextWaitMs() { return this.failures ? backoffMs(this.failures) : (this.d.pollMs ?? POLL_MS) }

  private wait(ms: number): Promise<void> {
    if (this.d.sleep) return this.d.sleep(ms)
    return new Promise(res => { const t = setTimeout(() => { this.wakeSleep = null; res() }, ms); this.wakeSleep = () => { clearTimeout(t); this.wakeSleep = null; res() } })
  }

  /** 끝날 때까지 한 번에 한 단계씩 (겹치지 않음) */
  async run(): Promise<void> {
    while (!this.stopped) {
      try { await this.step(); if (this.failures) this.log('info', '드라이브 변경 감시 복구'); this.failures = 0 }
      catch (e) {
        this.failures++
        this.log('warn', '드라이브 변경 감시 실패 — 늦춰서 다시', { err: e instanceof Error ? e.message : String(e), waitSec: Math.round(backoffMs(this.failures) / 1000) })
      }
      if (this.stopped) break
      await this.wait(this.nextWaitMs)
    }
  }

  /** 변경 한 묶음(모든 쪽)을 가져와 처리. 오류는 던진다 */
  async step(): Promise<void> {
    const { api, account } = this.d.session
    let token = this.tokens.get(account)
    if (!token) { this.tokens.set(account, await api.startPageToken()); this.log('info', '드라이브 변경 감시 시작', { account }); return }
    for (let pages = 0; pages < 1000 && !this.stopped; pages++) {
      let page
      try { page = await api.changes(token) } catch (e) {
        if (e instanceof DriveHttpError && e.status === 410) { // 토큰이 너무 오래됨 — 새로 시작 (놓친 것은 폴더 감시가 맡음)
          this.tokens.set(account, await api.startPageToken()); this.log('warn', '페이지 토큰 만료 — 새로 시작'); return
        }
        throw e
      }
      for (const c of page.changes) await this.handle(c)
      const next = page.nextPageToken ?? page.newStartPageToken
      if (next) { this.tokens.set(account, next); token = next }
      if (!page.nextPageToken) return
    }
  }

  private async roots(): Promise<Map<string, Workspace>> {
    const out = new Map<string, Workspace>()
    const now = Date.now()
    for (const ws of this.d.workspaces()) {
      if (!this.d.session.matches(ws)) continue
      if ((this.rootFail.get(ws.path) ?? 0) > now) continue
      try { out.set(await this.d.session.locator.rootId(ws), ws) } catch (e) {
        this.rootFail.set(ws.path, now + 10 * 60_000)
        if (e instanceof DriveHttpError && e.status >= 500) throw e
        this.log('warn', '워크스페이스 폴더 id 를 못 찾음 — 10분 뒤 다시', { ws: ws.name })
      }
    }
    return out
  }

  /** 폴더 id → 워크스페이스 안 경로 (부모를 거슬러 올라가며, 결과를 기억) */
  private async folderPath(id: string, roots: Map<string, Workspace>, depth = 0): Promise<Resolved> {
    const ws = roots.get(id)
    if (ws) return { ws, segs: [] }
    if (this.folders.has(id)) return this.folders.get(id)!
    if (depth > 8) return null
    let m
    try { m = await this.d.session.api.meta(id, 'id,name,parents') } catch (e) {
      if (e instanceof DriveHttpError && (e.status === 404 || e.status === 403)) { this.folders.set(id, null); return null }
      throw e
    }
    const parent = m.parents?.[0]
    let r: Resolved = null
    if (parent && m.name) { const up = await this.folderPath(parent, roots, depth + 1); if (up) r = { ws: up.ws, segs: [...up.segs, m.name] } }
    if (this.folders.size > 5000) this.folders.clear()
    this.folders.set(id, r)
    return r
  }

  private async handle(c: DriveChange): Promise<void> {
    const f = c.file
    if (c.removed || !f || f.trashed || f.mimeType === FOLDER_MIME || !f.name || !f.name.endsWith('.json') || f.name.startsWith('.')) return
    const parent = f.parents?.[0]
    if (!parent) return
    const roots = await this.roots()
    if (roots.size === 0) return
    const dir = await this.folderPath(parent, roots)
    if (!dir) return
    const rel = [...dir.segs, f.name].join('/')
    const kind = changeKindOf(rel)
    if (!kind) return
    await this.d.onChange({ ws: dir.ws, rel, kind, fileId: f.id })
  }
}
