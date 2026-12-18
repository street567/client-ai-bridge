// 워크스페이스 목차 (SPEC §28, 계약 1.26): <워크스페이스>/.clipment/workspace-index.json — 맥이 쓰고 폰은 읽기만.
// 폰이 파일 하나만 읽고 md5 가 다른 파일만 받도록 한다. 싣는 파일 규칙은 spec/conformance/workspace-index.json 과 같아야 한다.
import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { lstat, readdir, stat } from 'node:fs/promises'
import { join } from 'node:path'
import type { Workspace } from './paths.ts'
import { transportFor } from './transport/index.ts'
import { assertValid } from './validate.ts'
import { readJson } from './transport/jsonio.ts'
import { proposalMachine } from './activity.ts'

export const WORKSPACE_INDEX_REL = '.clipment/workspace-index.json'

export interface IndexEntry { md5: string; size: number; modified: string }
export interface WorkspaceIndex {
  schema: 1; machine: string; updated: string; seq: number; files: Record<string, IndexEntry>
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const SLUG = /^[a-z0-9][a-z0-9-]*$/
const VERSION = /^v[0-9]{1,6}$/
const TARGET = /^[a-z0-9][a-z0-9-]{0,39}$/
const uuidJson = (f: string) => f.endsWith('.json') && UUID.test(f.slice(0, -5))

/** SPEC §28.2: 이 상대 경로(파일)가 목차에 실리는가 (폰 DriveContract.fileRule 의 자동 받기·보기 대상) */
export function workspaceIndexListed(rel: string): boolean {
  if (!rel || rel.includes('\\') || rel.startsWith('/')) return false
  const c = rel.split('/')
  if (c.some(s => s === '' || s === '.' || s === '..')) return false
  // 숨김(임시) 항목은 `.clipment` 폴더(워크스페이스 바로 아래, 또는 프로젝트 바로 아래)만 허용
  for (let i = 0; i < c.length; i++) if (c[i]!.startsWith('.') && !(c[i] === '.clipment' && i <= 1)) return false
  if (c.length === 1) return c[0] === 'workspace.json'
  if (c[0] === '.clipment') {
    const f = c[c.length - 1]!
    if (c.length === 2) return (f.endsWith('.json') || f.endsWith('.md')) && f !== 'index.json' && f !== 'workspace-index.json'
    if (c.length !== 3) return false
    switch (c[1]) {
      case 'proposals': return /^[0-9a-f-]{36}(\.decision|\.handled)?\.json$/i.test(f) && UUID.test(f.split('.')[0]!)
      case 'activity': return f.endsWith('.jsonl')
      case 'agents': case 'status': return f.endsWith('.json')
      default: return false
    }
  }
  if (!SLUG.test(c[0]!)) return false
  const r = c.slice(1)
  const [a, b, d, e] = r
  switch (r.length) {
    case 1: return a === 'project.json' || a === 'ai.json'
    case 2:
      if (a === 'comments' || a === 'requests' || a === 'locks') return uuidJson(b!)
      if (a === '.clipment') return b === 'preferences.md' || b === 'upload.json' || b === 'quality.json'
      if (a === 'script') return b === 'script.json'
      return false
    case 3:
      if (a === 'versions') return VERSION.test(b!) && ['meta.json', 'script.json', 'timeline.json', 'pruned.json', 'preview.mp4'].includes(d!)
      if (a === 'replies' || a === 'progress') return UUID.test(b!) && uuidJson(d!)
      if (a === '.clipment') return b === 'posts' && d === 'targets.json'
      if (a === 'edit') return (b === 'snapshots' || b === 'ops') ? uuidJson(d!) : b === 'resources' ? d!.endsWith('.json') : false
      return false
    case 4: return a === '.clipment' && b === 'posts' && TARGET.test(d!) && (e === 'ai.json' || e === 'user.json')
    default: return false
  }
}

// 훑을 때 들어가 볼 필요 없는 폴더 (큰 원본·프록시·내보내기·렌더러 능력)
const SKIP_DIRS = new Set(['resources', 'exports', 'renderers', 'node_modules'])

async function md5File(abs: string): Promise<string> {
  const h = createHash('md5')
  await new Promise<void>((res, rej) => {
    const s = createReadStream(abs)
    s.on('data', c => h.update(c)); s.on('error', rej); s.on('end', () => res())
  })
  return h.digest('hex')
}

export interface IndexerDeps { now?: () => number; hash?: (abs: string) => Promise<string> }

export class WorkspaceIndexer {
  private cache = new Map<string, { size: number; mtimeMs: number; md5: string }>()
  private lastSeq = 0
  /** 시험용: 실제로 해시한 횟수 */
  hashed = 0
  constructor(private deps: IndexerDeps = {}) {}
  private now() { return this.deps.now ? this.deps.now() : Date.now() }

  /** 엄격히 커지는 정수 (시계 기반, 다시 시작해도 줄지 않음) */
  nextSeq(): number { this.lastSeq = Math.max(this.lastSeq + 1, this.now()); return this.lastSeq }

  /** 워크스페이스를 훑어 files 를 만든다. md5 는 (경로, 크기, 수정 시각)이 같으면 재사용한다 */
  async scan(wsPath: string): Promise<Record<string, IndexEntry>> {
    const files: Record<string, IndexEntry> = {}
    const seen = new Set<string>()
    const walk = async (rel: string): Promise<void> => {
      let ents
      try { ents = await readdir(rel ? join(wsPath, rel) : wsPath, { withFileTypes: true }) } catch { return }
      for (const d of ents) {
        const r = rel ? `${rel}/${d.name}` : d.name
        if (d.isSymbolicLink()) continue
        if (d.isDirectory()) {
          if (SKIP_DIRS.has(d.name) || (d.name.startsWith('.') && d.name !== '.clipment')) continue
          await walk(r); continue
        }
        if (!d.isFile() || !workspaceIndexListed(r)) continue
        const abs = join(wsPath, r)
        try {
          const st = await stat(abs)
          // 내용이 아직 이 맥에 없는(dataless) 파일은 읽으면 내려받으므로 건너뛴다 (목차에 없다고 지워진 것이 아님)
          if (st.size > 0 && st.blocks === 0) continue
          seen.add(abs)
          let md5: string
          const hit = this.cache.get(abs)
          if (hit && hit.size === st.size && hit.mtimeMs === st.mtimeMs) md5 = hit.md5
          else {
            md5 = await (this.deps.hash ?? md5File)(abs); this.hashed++
            const after = await stat(abs)
            if (after.size === st.size && after.mtimeMs === st.mtimeMs) this.cache.set(abs, { size: st.size, mtimeMs: st.mtimeMs, md5 })
            else continue // 해시하는 동안 바뀜 — 다음에 다시
          }
          files[r] = { md5, size: st.size, modified: new Date(st.mtimeMs).toISOString() }
        } catch { /* 읽을 수 없는 파일은 싣지 않는다 */ }
      }
    }
    await walk('')
    for (const k of this.cache.keys()) if (k.startsWith(wsPath) && !seen.has(k)) this.cache.delete(k)
    return files
  }

  async build(wsPath: string, machine: string = proposalMachine(), now = new Date(this.now())): Promise<WorkspaceIndex> {
    const files = await this.scan(wsPath)
    return { schema: 1, machine, updated: now.toISOString(), seq: this.nextSeq(), files }
  }

  /** 지금 이 순간의 목차(SPEC §29.2 index): files 가 마지막으로 쓴 것과 같으면 그 updated·seq, 다르면 지금 시각·새 seq (쓰지는 않는다) */
  async snapshot(ws: Workspace, machine: string = proposalMachine()): Promise<WorkspaceIndex> {
    const files = await this.scan(ws.path)
    const c = this.last.get(ws.path)
    if (c && c.files === JSON.stringify(files)) return { schema: 1, machine, updated: c.updated, seq: c.seq, files }
    return { schema: 1, machine, updated: new Date(this.now()).toISOString(), seq: this.nextSeq(), files }
  }

  /** 지금까지 쓴(또는 디스크에서 읽은) 목차 — files 가 같으면 다시 쓰지 않는다 */
  private last = new Map<string, { files: string; seq: number; updated: string }>()

  /**
   * 목차를 만들어 `files` 가 지난번과 같으면 쓰지 않는다(updated·seq 도 그대로). 달라졌으면 스키마 검증 후 전송 계층(드라이브 API → 폴더)으로 쓴다.
   * 처음 보는 워크스페이스는 디스크의 목차와 비교한다(다시 시작해도 같은 내용을 또 쓰지 않음).
   */
  async write(ws: Workspace, machine: string = proposalMachine()): Promise<{ idx: WorkspaceIndex; written: boolean }> {
    const files = await this.scan(ws.path)
    const key = JSON.stringify(files)
    let cached = this.last.get(ws.path)
    if (!cached) {
      const disk = await readJson(join(ws.path, WORKSPACE_INDEX_REL)).catch(() => null)
      if (disk && typeof disk.seq === 'number' && disk.machine === machine && disk.files) {
        cached = { files: JSON.stringify(disk.files), seq: disk.seq, updated: String(disk.updated ?? '') }
        this.lastSeq = Math.max(this.lastSeq, disk.seq)
        this.last.set(ws.path, cached)
      }
    }
    if (cached && cached.files === key) return { idx: { schema: 1, machine, updated: cached.updated, seq: cached.seq, files }, written: false }
    const idx: WorkspaceIndex = { schema: 1, machine, updated: new Date(this.now()).toISOString(), seq: this.nextSeq(), files }
    assertValid('workspaceIndex', idx, WORKSPACE_INDEX_REL)
    await transportFor(ws).writeReplace(ws, WORKSPACE_INDEX_REL, JSON.stringify(idx, null, 1) + '\n')
    this.last.set(ws.path, { files: key, seq: idx.seq, updated: idx.updated })
    return { idx, written: true }
  }
}

/**
 * 쓰기 예약: mark = 약 2초 모아서 한 번(디바운스), now = 바로. 한 번에 하나씩 차례로 돌고 실패는 log 만(게시를 막지 않는다).
 */
export class IndexScheduler {
  private timers = new Map<string, ReturnType<typeof setTimeout>>()
  private chain: Promise<void> = Promise.resolve()
  constructor(private run: (ws: Workspace) => Promise<void>, private log: (msg: string, data?: unknown) => void = () => {}, private delayMs = 2000) {}
  mark(ws: Workspace) {
    const old = this.timers.get(ws.path); if (old) clearTimeout(old)
    const t = setTimeout(() => { this.timers.delete(ws.path); this.now(ws) }, this.delayMs)
    ;(t as { unref?: () => void }).unref?.()
    this.timers.set(ws.path, t)
  }
  now(ws: Workspace) {
    this.chain = this.chain.then(() => this.run(ws)).catch(e => this.log('목차 쓰기 실패', { ws: ws.name, err: String(e) }))
  }
  pending() { return this.timers.size }
  cancel() { for (const t of this.timers.values()) clearTimeout(t); this.timers.clear() }
  /** 예약된 것을 모두 돌리고 끝날 때까지 기다린다 (시험·종료용) */
  async flush() { await this.chain }
}
