// 편집 타임라인 (SPEC §21, 1.17): 스냅샷 + 불변 편집 묶음 → 현재 타임라인. 이 파일은 순수 함수만 (파일 입출력 없음).
// 규칙(§21.4)이 바뀌면 spec/conformance/edit-apply.json 과 test/edit-model.test.ts 가 함께 깨진다 — 폰(AVFoundation)과 같은 결과를 내야 한다.
import { checkEditDef } from '../validate.ts'

export interface EditCanvas { width: number; height: number; fps: number; background?: string; [k: string]: unknown }
export interface EditItem {
  id: string; kind: string; start: number; end: number
  src?: string; sourceIn?: number; sourceOut?: number; speed?: number; volume?: number
  fadeIn?: number; fadeOut?: number; fit?: string; text?: string
  transform?: Record<string, unknown>; style?: Record<string, unknown>; keyframes?: Record<string, unknown>
  effects?: { type: string; params?: Record<string, unknown>; enabled?: boolean }[]
  muted?: boolean; hidden?: boolean
  [k: string]: unknown
}
export interface EditTrack { id: string; kind?: string; muted?: boolean; hidden?: boolean; volume?: number; items: EditItem[]; [k: string]: unknown }
export interface EditTimeline { canvas: EditCanvas; duration?: number; tracks: EditTrack[]; [k: string]: unknown }

export interface Snapshot {
  schema: number; id: string; rev: number; parent?: string | null; folded?: string[]
  created: string; author: string; authorName?: string; via?: string; device?: string
  timeline: EditTimeline; [k: string]: unknown
}
export type Op = { op: string; [k: string]: unknown }
export interface EditFile {
  schema: number; id: string; created: string; author: string; authorName?: string; via?: string; device?: string
  baseRev?: number; prev?: string | null; requestId?: string; note?: string; ops: Op[]; [k: string]: unknown
}

export type SkipReason = 'not_found' | 'duplicate_id' | 'bad_path' | 'invalid_result' | 'unknown_op' | 'bad_op'
export interface Skip { edit: string; index: number; op: string; reason: SkipReason }
export interface Overwrite { edit: string; previous: string; item: string; path: string }

export const KNOWN_OPS = ['add_track', 'update_track', 'remove_track', 'move_track', 'add_item', 'update_item', 'remove_item', 'move_item', 'split_item', 'set_timeline'] as const
export const AUDIO_KINDS = ['audio', 'narration', 'music', 'sfx'] as const

/** 시각 계산 결과는 소수 3자리로 (§21.2) */
export const round3 = (x: number) => Math.round(x * 1000) / 1000
const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)
const clone = <T>(v: T): T => structuredClone(v)
const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0)
const BAD_SEGMENTS = new Set(['__proto__', 'constructor', 'prototype'])

/** 편집 정렬 키 (created, id) — 문자열 비교 */
export const editOrder = (a: Pick<EditFile, 'created' | 'id'>, b: Pick<EditFile, 'created' | 'id'>) => cmp(a.created, b.created) || cmp(a.id, b.id)

/** 실제 배속: speed 가 있으면 그것, 없으면 sourceOut 으로 계산, 그 외 1 (§21.2) */
export function effectiveSpeed(it: EditItem): number {
  if (typeof it.speed === 'number' && it.speed > 0) return it.speed
  if (typeof it.sourceOut === 'number' && typeof it.sourceIn === 'number' && it.end > it.start) {
    const s = (it.sourceOut - it.sourceIn) / (it.end - it.start)
    if (Number.isFinite(s) && s > 0) return s
  }
  return 1
}

/** 타임라인 길이: duration 이 있으면 그것, 없으면 보이는/들리는 항목 end 의 최댓값 */
export function timelineDuration(tl: EditTimeline): number {
  if (typeof tl.duration === 'number' && tl.duration > 0) return tl.duration
  let d = 0
  for (const t of tl.tracks) for (const it of t.items) if (it.end > d) d = it.end
  return d
}

// ---------- 점 경로 ----------

type PathResult = 'ok' | 'bad_path'
function segments(path: string): string[] | null {
  const segs = path.split('.')
  if (!segs.length || segs.length > 4 || segs.some(s => !/^[A-Za-z][A-Za-z0-9_]{0,31}$/.test(s) || BAD_SEGMENTS.has(s))) return null
  return segs
}
function setPath(root: Record<string, unknown>, path: string, value: unknown): PathResult {
  const segs = segments(path)
  if (!segs) return 'bad_path'
  let o = root
  for (const s of segs.slice(0, -1)) {
    if (!Object.prototype.hasOwnProperty.call(o, s) || o[s] === undefined) o[s] = {}
    const next = o[s]
    if (!isObj(next)) return 'bad_path'
    o = next
  }
  o[segs[segs.length - 1]!] = clone(value)
  return 'ok'
}
function unsetPath(root: Record<string, unknown>, path: string): PathResult {
  const segs = segments(path)
  if (!segs) return 'bad_path'
  let o = root
  for (const s of segs.slice(0, -1)) {
    if (!Object.prototype.hasOwnProperty.call(o, s)) return 'ok' // 없는 경로는 그냥 넘어감
    const next = o[s]
    if (!isObj(next)) return 'bad_path'
    o = next
  }
  delete o[segs[segs.length - 1]!]
  return 'ok'
}
/** 한 연산의 set/unset 적용: unset 먼저, 그다음 set 을 키 문자열 오름차순 (§21.3) */
function patch(target: Record<string, unknown>, set: unknown, unset: unknown, forbidSet: string[], forbidUnset: string[]): PathResult | 'bad_op' {
  if (set !== undefined && !isObj(set)) return 'bad_op'
  if (unset !== undefined && !(Array.isArray(unset) && unset.every(p => typeof p === 'string'))) return 'bad_op'
  for (const p of (unset as string[] | undefined) ?? []) {
    if (forbidUnset.includes(p)) return 'bad_op'
    if (unsetPath(target, p) !== 'ok') return 'bad_path'
  }
  for (const k of Object.keys((set as Record<string, unknown>) ?? {}).sort(cmp)) {
    if (forbidSet.includes(k.split('.')[0]!)) return 'bad_op'
    if (setPath(target, k, (set as Record<string, unknown>)[k]) !== 'ok') return 'bad_path'
  }
  return 'ok'
}
const overlaps = (a: string, b: string) => a === b || a.startsWith(b + '.') || b.startsWith(a + '.')

// ---------- 검사 ----------

function validItem(it: unknown): it is EditItem {
  if (!checkEditDef('item', it)) return false
  const i = it as EditItem
  return Number.isFinite(i.start) && Number.isFinite(i.end) && i.end > i.start
}
const validTrack = (t: unknown): t is EditTrack => checkEditDef('track', t) && (t as EditTrack).items.every(validItem)
const validTimeline = (tl: unknown): tl is EditTimeline => checkEditDef('timeline', tl) && (tl as EditTimeline).tracks.every(validTrack)

function allItemIds(tl: EditTimeline): Set<string> {
  const s = new Set<string>()
  for (const t of tl.tracks) for (const it of t.items) s.add(it.id)
  return s
}
function uniqueIds(tl: EditTimeline): boolean {
  const tr = new Set<string>(), it = new Set<string>()
  for (const t of tl.tracks) {
    if (tr.has(t.id)) return false
    tr.add(t.id)
    for (const i of t.items) { if (it.has(i.id)) return false; it.add(i.id) }
  }
  return true
}
function findItem(tl: EditTimeline, id: unknown): { track: EditTrack; index: number; item: EditItem } | null {
  if (typeof id !== 'string') return null
  for (const track of tl.tracks) {
    const index = track.items.findIndex(i => i.id === id)
    if (index >= 0) return { track, index, item: track.items[index]! }
  }
  return null
}
const findTrack = (tl: EditTimeline, id: unknown) => (typeof id === 'string' ? tl.tracks.find(t => t.id === id) ?? null : null)

// ---------- 연산 하나 ----------

export interface OpOutcome { reason: SkipReason | null; writes: { item: string; paths: string[] }[]; removed: string[] }

/** tl 을 직접 바꾼다. 실패하면 tl 은 그대로(복사본에 적용 후 바꿔치기). reason=null 이면 성공. */
export function applyOp(tl: EditTimeline, op: Op): OpOutcome {
  const fail = (reason: SkipReason): OpOutcome => ({ reason, writes: [], removed: [] })
  if (!isObj(op) || typeof op.op !== 'string') return fail('bad_op')
  if (!(KNOWN_OPS as readonly string[]).includes(op.op)) return fail('unknown_op')
  const next = clone(tl)
  const writes: OpOutcome['writes'] = []
  const removed: string[] = []
  switch (op.op) {
    case 'add_track': {
      if (!isObj(op.track)) return fail('bad_op')
      const t = clone(op.track) as EditTrack
      if (typeof t.id === 'string' && findTrack(next, t.id)) return fail('duplicate_id')
      if (!validTrack(t)) return fail('invalid_result')
      const ids = allItemIds(next)
      if (t.items.some(i => ids.has(i.id))) return fail('duplicate_id')
      const idx = typeof op.index === 'number' && Number.isInteger(op.index) && op.index >= 0 ? Math.min(op.index, next.tracks.length) : next.tracks.length
      next.tracks.splice(idx, 0, t)
      break
    }
    case 'update_track': {
      const t = findTrack(next, op.track)
      if (!t) return fail('not_found')
      const r = patch(t, op.set, op.unset, ['id', 'items'], ['id', 'items'])
      if (r !== 'ok') return fail(r)
      break
    }
    case 'remove_track': {
      const i = next.tracks.findIndex(t => t.id === op.track)
      if (i < 0) return fail('not_found')
      removed.push(...next.tracks[i]!.items.map(x => x.id))
      next.tracks.splice(i, 1)
      break
    }
    case 'move_track': {
      const i = next.tracks.findIndex(t => t.id === op.track)
      if (i < 0) return fail('not_found')
      if (typeof op.index !== 'number' || !Number.isInteger(op.index) || op.index < 0) return fail('bad_op')
      const [t] = next.tracks.splice(i, 1)
      next.tracks.splice(Math.min(op.index, next.tracks.length), 0, t!)
      break
    }
    case 'add_item': {
      const t = findTrack(next, op.track)
      if (!t) return fail('not_found')
      if (!isObj(op.item)) return fail('bad_op')
      const it = clone(op.item) as EditItem
      if (typeof it.id === 'string' && allItemIds(next).has(it.id)) return fail('duplicate_id')
      t.items.push(it)
      break
    }
    case 'update_item': {
      const f = findItem(next, op.item)
      if (!f) return fail('not_found')
      const r = patch(f.item, op.set, op.unset, ['id'], ['id', 'kind', 'start', 'end'])
      if (r !== 'ok') return fail(r)
      // overwrites 보고 순서 = 적용 순서: unset 배열 순서 → set 키 오름차순 (§21.4, 1.18 명시)
      writes.push({ item: f.item.id, paths: [...(Array.isArray(op.unset) ? (op.unset as string[]) : []), ...Object.keys(isObj(op.set) ? op.set : {}).sort(cmp)] })
      break
    }
    case 'remove_item': {
      const f = findItem(next, op.item)
      if (!f) return fail('not_found')
      f.track.items.splice(f.index, 1)
      removed.push(f.item.id)
      break
    }
    case 'move_item': {
      const f = findItem(next, op.item)
      if (!f) return fail('not_found')
      if (op.track === undefined && op.start === undefined) return fail('bad_op')
      if (op.start !== undefined) {
        if (typeof op.start !== 'number' || !Number.isFinite(op.start) || op.start < 0) return fail('bad_op')
        const len = f.item.end - f.item.start
        f.item.start = round3(op.start)
        f.item.end = round3(op.start + len)
        writes.push({ item: f.item.id, paths: ['start', 'end'] })
      }
      if (op.track !== undefined) {
        const t = findTrack(next, op.track)
        if (!t) return fail('not_found')
        f.track.items.splice(f.index, 1)
        t.items.push(f.item)
      }
      break
    }
    case 'split_item': {
      const f = findItem(next, op.item)
      if (!f) return fail('not_found')
      if (typeof op.newId !== 'string') return fail('bad_op')
      if (allItemIds(next).has(op.newId)) return fail('duplicate_id')
      const at = op.at
      if (typeof at !== 'number' || !Number.isFinite(at)) return fail('bad_op')
      const it = f.item
      if (!(at > it.start && at < it.end)) return fail('invalid_result')
      const speed = effectiveSpeed(it)
      const offset = at - it.start
      const right = clone(it)
      right.id = op.newId
      right.start = round3(at)
      if (right.src !== undefined) right.sourceIn = round3((typeof it.sourceIn === 'number' ? it.sourceIn : 0) + offset * speed)
      delete right.fadeIn
      if (isObj(right.keyframes)) {
        for (const k of Object.keys(right.keyframes)) {
          const arr = right.keyframes[k]
          if (Array.isArray(arr)) for (const kf of arr) if (isObj(kf) && typeof kf.t === 'number') kf.t = round3(kf.t - offset)
        }
      }
      if (typeof it.sourceOut === 'number') it.sourceOut = round3((typeof it.sourceIn === 'number' ? it.sourceIn : 0) + offset * speed)
      it.end = round3(at)
      delete it.fadeOut
      f.track.items.splice(f.index + 1, 0, right)
      break
    }
    case 'set_timeline': {
      const r = patch(next, op.set, op.unset, ['tracks'], ['tracks', 'canvas', 'canvas.width', 'canvas.height', 'canvas.fps'])
      if (r !== 'ok') return fail(r)
      break
    }
  }
  // 결과 검사: 스키마·end > start·id 고유 (§21.3 invalid_result)
  if (!validTimeline(next) || !uniqueIds(next)) return fail('invalid_result')
  // 성공 → 바꿔치기 (호출자가 쥔 객체를 그대로 갱신)
  for (const k of Object.keys(tl)) delete (tl as Record<string, unknown>)[k]
  Object.assign(tl, next)
  return { reason: null, writes, removed }
}

// ---------- 스냅샷 고르기 · 적용 ----------

/** 사슬이 완전한 스냅샷 중 (rev, created, id) 최대. 접힌 편집 = 사슬 전체 folded 합집합 (§21.4 1·2) */
export function chooseSnapshot(snaps: Snapshot[]): { snapshot: Snapshot; folded: Set<string> } | null {
  const byId = new Map(snaps.map(s => [s.id, s]))
  const chainOf = (s: Snapshot): Snapshot[] | null => {
    const out: Snapshot[] = []
    const seen = new Set<string>()
    let cur: Snapshot | undefined = s
    while (cur) {
      if (seen.has(cur.id)) return null
      seen.add(cur.id); out.push(cur)
      if (cur.parent === undefined || cur.parent === null) return out
      cur = byId.get(cur.parent)
    }
    return null // 부모 파일이 없음 (아직 동기화 안 됨)
  }
  let best: { snapshot: Snapshot; chain: Snapshot[] } | null = null
  for (const s of snaps) {
    const chain = chainOf(s)
    if (!chain) continue
    if (!best || s.rev > best.snapshot.rev || (s.rev === best.snapshot.rev && (cmp(s.created, best.snapshot.created) || cmp(s.id, best.snapshot.id)) > 0)) best = { snapshot: s, chain }
  }
  if (!best) return null
  const folded = new Set<string>()
  for (const s of best.chain) for (const f of s.folded ?? []) folded.add(f)
  return { snapshot: best.snapshot, folded }
}

export interface Materialized {
  snapshot: string; rev: number; head: string | null
  timeline: EditTimeline
  skipped: Skip[]; overwrites: Overwrite[]
  /** 적용한(남은) 편집 id, 순서대로 */
  applied: string[]
  /** head 를 아직 못 찾음 (동기화 대기) */
  notReady?: boolean
}

/** 남은 편집을 순서대로 적용 (§21.4 3·4). allEdits 는 prev 찾기용(접힌 것 포함 모든 편집) */
export function applyEdits(base: EditTimeline, pending: EditFile[], allEdits: EditFile[] = pending): Pick<Materialized, 'timeline' | 'skipped' | 'overwrites' | 'applied'> {
  const tl = clone(base)
  const skipped: Skip[] = []
  const overwrites: Overwrite[] = []
  const byId = new Map(allEdits.map(e => [e.id, e]))
  const who = (e: EditFile) => `${e.author}\u0000${e.device ?? ''}`
  // 항목별 쓰기 기록 (이번 계산 안에서만)
  const writes = new Map<string, { path: string; edit: EditFile }[]>()
  for (const e of pending) {
    const reported = new Set<string>()
    e.ops.forEach((op, index) => {
      const r = applyOp(tl, op)
      if (r.reason) { skipped.push({ edit: e.id, index, op: typeof op?.op === 'string' ? op.op : '', reason: r.reason }); return }
      for (const id of r.removed) writes.delete(id)
      for (const w of r.writes) {
        const list = writes.get(w.item) ?? []
        for (const path of w.paths) {
          const prevWrite = [...list].reverse().find(x => x.edit.id !== e.id && overlaps(x.path, path))
          if (prevWrite && who(prevWrite.edit) !== who(e) && typeof e.prev === 'string' && !reported.has(path)) {
            const known = byId.get(e.prev)
            if (known && editOrder(known, prevWrite.edit) < 0) {
              overwrites.push({ edit: e.id, previous: prevWrite.edit.id, item: w.item, path })
              reported.add(path)
            }
          }
          list.push({ path, edit: e })
        }
        writes.set(w.item, list)
      }
    })
  }
  return { timeline: tl, skipped, overwrites, applied: pending.map(e => e.id) }
}

/** 스냅샷·편집 묶음(이미 스키마 검사를 통과한 것) → 현재 타임라인. 스냅샷이 없으면 null (편집 모델 아님) */
export function materializeTimeline(snaps: Snapshot[], edits: EditFile[], o: { head?: string | null } = {}): Materialized | null {
  const chosen = chooseSnapshot(snaps)
  if (!chosen) return null
  let pending = edits.filter(e => !chosen.folded.has(e.id)).sort(editOrder)
  let notReady = false
  if (o.head) {
    if (chosen.folded.has(o.head)) pending = []
    else {
      const i = pending.findIndex(e => e.id === o.head)
      if (i < 0) notReady = true
      else pending = pending.slice(0, i + 1)
    }
  }
  if (notReady) {
    return { snapshot: chosen.snapshot.id, rev: chosen.snapshot.rev, head: null, timeline: clone(chosen.snapshot.timeline), skipped: [], overwrites: [], applied: [], notReady: true }
  }
  const r = applyEdits(chosen.snapshot.timeline, pending, edits)
  return { snapshot: chosen.snapshot.id, rev: chosen.snapshot.rev, head: pending.length ? pending[pending.length - 1]!.id : null, ...r }
}

// ---------- 기초 구조 원본 순서 (§21.6, 1.19) — spec/conformance/source-order.json 과 같아야 함 ----------

export type SourceOrder = 'captured' | 'added'
export const SOURCE_ORDERS = ['captured', 'added'] as const
export interface OrderableResource { id: string; created: string; captured?: string; [k: string]: unknown }

/** 정렬 기준 시각(밀리초). captured 순이면 captured(없으면 created), added 순이면 created. 해석 못 하면 맨 뒤 */
function orderTime(r: OrderableResource, order: SourceOrder): number {
  const s = order === 'captured' ? (typeof r.captured === 'string' ? r.captured : r.created) : r.created
  const t = Date.parse(s)
  return Number.isFinite(t) ? t : Number.POSITIVE_INFINITY
}

/** captured = 촬영 시점 오름차순(없으면 created 대신, 문자열이 아니라 시점 비교), 같으면 id. added = (created, id) */
export function sortSources<T extends OrderableResource>(rs: readonly T[], order: SourceOrder): T[] {
  return [...rs].sort((a, b) => {
    const x = orderTime(a, order), y = orderTime(b, order)
    return x !== y ? (x < y ? -1 : 1) : cmp(a.id, b.id)
  })
}
