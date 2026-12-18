// 구글 드라이브 REST 저장소 전송(2단계). 작은 계약 파일(코멘트·답글·요청·진행·잠금·제안·상태)만 다룬다.
// 쓰기 전 검증(스키마 §18, 불변 파일 규칙)은 폴더 전송과 같은 함수를 쓴다. 영상·편집 모델·프로젝트 만들기는 이 전송을 타지 않는다.
import { CloudReadError } from '../fsutil.ts'
import { assertValidFile } from '../validate.ts'
import type { Workspace } from '../paths.ts'
import { DriveHttpError, FOLDER_MIME, md5Of, type DriveApi } from '../gdrive/api.ts'
import { DriveAuthError } from '../gdrive/auth.ts'
import type { DriveLocator } from '../gdrive/locate.ts'
import { FallbackTransport } from './fallback.ts'
import { FolderTransport } from './folder.ts'
import { relSegments, resolveInWorkspace } from './path.ts'
import type { CloudTransport, ListOptions } from './types.ts'
import { noteWrite } from './stats.ts'

/** 이 상대 경로(파일)를 API 로 다룰 수 있는가 — 폰과 맥이 주고받는 작은 JSON */
export function apiFileEligible(rel: string): boolean {
  let s: string[]
  try { s = relSegments(rel) } catch { return false }
  const j = (x: string) => x.endsWith('.json') && !x.startsWith('.')
  const proj = (x: string) => !x.startsWith('.')
  if (s.length === 3 && proj(s[0]!) && ['comments', 'requests', 'locks'].includes(s[1]!)) return j(s[2]!)
  if (s.length === 4 && proj(s[0]!) && ['replies', 'progress'].includes(s[1]!)) return j(s[3]!)
  if (s.length === 3 && s[0] === '.clipment' && ['proposals', 'status'].includes(s[1]!)) return j(s[2]!)
  if (s.length === 2 && s[0] === '.clipment' && s[1] === 'workspace-index.json') return true // 워크스페이스 목차 (SPEC §28)
  return false
}
/** 폴더(나열)용 */
export function apiDirEligible(relDir: string): boolean {
  let s: string[]
  try { s = relSegments(relDir, true) } catch { return false }
  const proj = (x: string) => !x.startsWith('.')
  if (s.length === 2 && proj(s[0]!) && ['comments', 'requests', 'locks', 'replies', 'progress'].includes(s[1]!)) return true
  if (s.length === 3 && proj(s[0]!) && ['replies', 'progress'].includes(s[1]!)) return true
  if (s.length === 2 && s[0] === '.clipment' && ['proposals', 'status'].includes(s[1]!)) return true
  return false
}
/** 데몬 변경 감시가 반응하는 종류 (진행·상태는 맥이 쓰는 것이라 제외) */
export type ChangeKind = 'comment' | 'reply' | 'request' | 'lock' | 'proposal'
export function changeKindOf(rel: string): ChangeKind | null {
  if (!apiFileEligible(rel)) return null
  const s = relSegments(rel)
  if (s[0] === '.clipment') return s[1] === 'proposals' ? 'proposal' : null
  return ({ comments: 'comment', replies: 'reply', requests: 'request', locks: 'lock' } as Record<string, ChangeKind | undefined>)[s[1]!] ?? null
}

const bytesOf = (d: string | Uint8Array) => (typeof d === 'string' ? Buffer.from(d, 'utf8') : d)
const mimeOf = (rel: string) => (rel.endsWith('.json') ? 'application/json' : 'application/octet-stream')

function cloudErr(path: string, e: unknown): Error {
  if (e instanceof DriveHttpError) return new CloudReadError(path, `HTTP_${e.status}`, e)
  if (e instanceof DriveAuthError) return e
  return new CloudReadError(path, 'ENETWORK', e)
}

export class GDriveApiTransport implements CloudTransport {
  readonly kind = 'gdrive-api' as const
  constructor(private api: DriveApi, private loc: DriveLocator) {}

  private split(rel: string) { const segs = relSegments(rel); return { segs, name: segs[segs.length - 1]!, dir: segs.slice(0, -1) } }
  private is404 = (e: unknown) => e instanceof DriveHttpError && e.status === 404

  async writeNew(ws: Workspace, rel: string, data: string | Uint8Array): Promise<void> {
    const abs = resolveInWorkspace(ws, rel)
    assertValidFile(abs, data)
    const { segs, name, dir } = this.split(rel)
    let parent = await this.loc.ensureDir(ws, dir)
    for (let attempt = 0; ; attempt++) {
      try {
        if (await this.loc.child(parent, name)) throw new Error(`이미 존재(불변 파일): ${abs}`)
        const f = await this.api.createFile(parent, name, bytesOf(data), mimeOf(rel))
        this.loc.remember(ws, segs, f.id, mimeOf(rel))
        noteWrite()
        return
      } catch (e) {
        if (!this.is404(e) || attempt > 0) throw e
        this.loc.forget(ws, dir); parent = await this.loc.ensureDir(ws, dir) // 캐시된 폴더가 사라졌다
      }
    }
  }

  private async put(ws: Workspace, rel: string, data: string | Uint8Array, opts: { skipUnchanged?: boolean } = {}): Promise<boolean> {
    const abs = resolveInWorkspace(ws, rel)
    const { segs, name, dir } = this.split(rel)
    const buf = bytesOf(data)
    for (let attempt = 0; ; attempt++) {
      try {
        const cur = await this.loc.lookup(ws, segs)
        let prev: string | null = null
        if (cur && cur.mimeType !== FOLDER_MIME) prev = Buffer.from(await this.api.download(cur.id)).toString('utf8') // 404 면 아래 catch 가 캐시를 비우고 한 번 다시
        assertValidFile(abs, data, prev)
        if (cur && prev !== null) {
          if (opts.skipUnchanged && md5Of(Buffer.from(prev, 'utf8')) === md5Of(buf)) return false
          await this.api.updateFile(cur.id, buf, mimeOf(rel))
          noteWrite()
          return true
        }
        const parent = await this.loc.ensureDir(ws, dir)
        const f = await this.api.createFile(parent, name, buf, mimeOf(rel))
        this.loc.remember(ws, segs, f.id, mimeOf(rel))
        noteWrite()
        return true
      } catch (e) {
        if (!this.is404(e) || attempt > 0) throw e
        this.loc.forget(ws, segs)
      }
    }
  }
  writeReplace(ws: Workspace, rel: string, data: string | Uint8Array) { return this.put(ws, rel, data).then(() => undefined) }
  writeInPlace(ws: Workspace, rel: string, data: string | Uint8Array, opts?: { skipUnchanged?: boolean }) { return this.put(ws, rel, data, opts) }

  private async fetch(ws: Workspace, rel: string): Promise<Uint8Array | null> {
    const abs = resolveInWorkspace(ws, rel)
    const { segs } = this.split(rel)
    try {
      for (let attempt = 0; ; attempt++) {
        const cur = await this.loc.lookup(ws, segs)
        if (!cur || cur.mimeType === FOLDER_MIME) return null
        try { return await this.api.download(cur.id) } catch (e) {
          if (!this.is404(e)) throw e
          this.loc.forget(ws, segs)
          if (attempt > 0) return null
        }
      }
    } catch (e) {
      throw cloudErr(abs, e)
    }
  }
  read(ws: Workspace, rel: string) { return this.fetch(ws, rel) }
  readStrict(ws: Workspace, rel: string) { return this.fetch(ws, rel) }

  async list(ws: Workspace, relDir: string, _opts: ListOptions = {}): Promise<string[]> {
    const abs = resolveInWorkspace(ws, relDir, true)
    const segs = relSegments(relDir, true)
    try {
      const dir = await this.loc.lookup(ws, segs)
      if (!dir || dir.mimeType !== FOLDER_MIME) return []
      const l = await this.api.list(`'${dir.id.replace(/'/g, "\\'")}' in parents and trashed = false`, 'id,name,mimeType')
      return l.map(f => f.name ?? '').filter(n => n && !n.startsWith('.'))
    } catch (e) {
      throw cloudErr(abs, e)
    }
  }

  async exists(ws: Workspace, rel: string): Promise<boolean> {
    const abs = resolveInWorkspace(ws, rel)
    try { return !!(await this.loc.lookup(ws, relSegments(rel))) } catch (e) { throw cloudErr(abs, e) }
  }
}

/**
 * 워크스페이스 하나의 전송 (0.21.1): **읽기·나열·존재 확인은 로컬 폴더가 먼저** — 드라이브 API 로 매번 읽으면 요청 한도(쿼터)를 넘는다.
 * API 는 (1) 계약 파일 쓰기(API → 실패 시 폴더), (2) 변경 감시(changes)가 "방금 바뀌었다"고 알려 준 파일(hot, 폴더에 아직 안 내려온 동안만) 읽기에만 쓴다.
 * hot 파일은 폴더에 나타나면 더 API 로 읽지 않는다. API 가 속도 제한이면 폴더만으로 계속한다(틱이 실패하지 않음).
 */
export class RoutedTransport implements CloudTransport {
  private fb: FallbackTransport
  private hot = new Map<string, number>() // 워크스페이스 상대 경로 → 만료 시각
  constructor(private api: CloudTransport, private folder: CloudTransport = new FolderTransport(), onFallback?: (op: string, err: unknown) => void, private hotMs = 10 * 60_000, private now: () => number = Date.now) {
    this.fb = new FallbackTransport(api, folder, onFallback)
  }
  get kind() { return this.api.kind }
  private pick(rel: string): CloudTransport { return apiFileEligible(rel) ? this.fb : this.folder }

  private isHot(rel: string): boolean {
    const t = this.hot.get(rel)
    if (t === undefined) return false
    if (t < this.now()) { this.hot.delete(rel); return false }
    return true
  }
  /** 변경 감시가 알려 준 파일: 폴더에 오기 전까지 API 로 읽는다. 읽은 내용(없으면 null)을 돌려준다 */
  async fetchChanged(ws: Workspace, rel: string): Promise<Uint8Array | null> {
    if (this.hot.size > 2000) for (const [k, t] of this.hot) if (t < this.now()) this.hot.delete(k)
    this.hot.set(rel, this.now() + this.hotMs)
    return this.api.readStrict(ws, rel)
  }

  /** 드라이브 API 로 쓴 파일은 로컬 폴더에 늦게 오므로, 폴더에 올 때까지는 우리가 쓴 것을 API 로 읽을 수 있게 hot 으로 표시 */
  private async wrote<T>(rel: string, p: Promise<T>): Promise<T> {
    const r = await p
    if (apiFileEligible(rel)) this.hot.set(rel, this.now() + this.hotMs)
    return r
  }
  writeNew(ws: Workspace, rel: string, data: string | Uint8Array) { return this.wrote(rel, this.pick(rel).writeNew(ws, rel, data)) }
  writeReplace(ws: Workspace, rel: string, data: string | Uint8Array) { return this.wrote(rel, this.pick(rel).writeReplace(ws, rel, data)) }
  writeInPlace(ws: Workspace, rel: string, data: string | Uint8Array, opts?: { skipUnchanged?: boolean }) { return this.wrote(rel, this.pick(rel).writeInPlace(ws, rel, data, opts)) }

  private async readLocalFirst(ws: Workspace, rel: string, strict: boolean): Promise<Uint8Array | null> {
    const local = await (strict ? this.folder.readStrict(ws, rel) : this.folder.read(ws, rel))
    if (local !== null || !this.isHot(rel)) return local
    try { return await (strict ? this.api.readStrict(ws, rel) : this.api.read(ws, rel)) } catch (e) { this.fb.noteFallback('read', e); return null }
  }
  read(ws: Workspace, rel: string) { return this.readLocalFirst(ws, rel, false) }
  readStrict(ws: Workspace, rel: string) { return this.readLocalFirst(ws, rel, true) }
  async exists(ws: Workspace, rel: string) {
    if (await this.folder.exists(ws, rel)) return true
    return this.isHot(rel)
  }
  async list(ws: Workspace, relDir: string, opts?: ListOptions): Promise<string[]> {
    const local = await this.folder.list(ws, relDir, opts)
    if (!apiDirEligible(relDir) || this.hot.size === 0) return local
    const prefix = relDir === '.' || relDir === '' ? '' : relDir.replace(/\/+$/, '') + '/'
    const names = new Set(local)
    for (const rel of this.hot.keys()) {
      if (!rel.startsWith(prefix) || !this.isHot(rel)) continue
      const first = rel.slice(prefix.length).split('/')[0]
      if (first && !first.startsWith('.')) names.add(first)
    }
    return [...names]
  }
}
