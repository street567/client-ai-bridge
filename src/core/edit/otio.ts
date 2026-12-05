// 표준 타임라인 (SPEC §23, 계약 1.20): 편집 타임라인(§21.2) ↔ OpenTimelineIO JSON(.otio). 이 파일은 순수 함수만 (파일 입출력 없음).
// 외부 라이브러리 없이 직접 JSON 을 만든다. 규칙이 바뀌면 spec/conformance/otio.json 과 test/otio.test.ts 가 함께 깨진다 — 폰과 같은 결과여야 한다.
// - 시각: RationalTime(rate = canvas.fps, 없거나 잘못되면 30), value = 정수 프레임 floor(초×fps + 0.5)
// - 트랙: 화면 항목 → kind "Video", 소리 항목(audio·narration·music·sfx) → kind "Audio". 같은 트랙 안 겹치는 항목은 레인(OTIO 트랙)을 더 만든다.
// - 영상 항목의 원본 소리는 "· sound" Audio 트랙(mirror)으로 함께 둔다(편집기에서 소리가 빠지지 않게). 되읽을 때는 무시.
// - OTIO 에 대응이 없는 것(글자·단색·효과·변형·페이드·키프레임·스타일…)은 metadata.clipment.item 에 항목 전체를 보존 → 되읽으면 원래 타임라인.
import { AUDIO_KINDS, effectiveSpeed, type EditItem, type EditTimeline, type EditTrack } from './model.ts'

export const OTIO_NS = 'clipment'
export const OTIO_DEFAULT_FPS = 30
const MEDIA_KEY = 'DEFAULT_MEDIA'

export interface OtioResource { id: string; kind?: string; path?: string; name?: string; duration?: number; hasAudio?: boolean }
export interface OtioComment { id: string; t: number; end?: number; text: string; tag?: string; author?: string; authorName?: string }
export interface OtioState { rev?: number; snapshot?: string; head?: string | null; version?: number }
export interface OtioInput {
  timeline: EditTimeline
  /** edit/resources 정보 (없는 리소스는 MissingReference) */
  resources?: readonly OtioResource[]
  /** Timeline.name (기본 "Clipment") */
  name?: string
  /** 어느 편집 상태인지 (metadata.clipment 에 기록) */
  state?: OtioState
  /** 코멘트 → Marker (게시 때 쓰는 불변 파일에는 넣지 않는다 — 내보내기용) */
  comments?: readonly OtioComment[]
}

type Json = Record<string, unknown>
const isObj = (v: unknown): v is Json => !!v && typeof v === 'object' && !Array.isArray(v)
const isAudioKind = (k: unknown) => (AUDIO_KINDS as readonly string[]).includes(k as string)
const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0)

/** 타임라인 fps (§23: canvas.fps 가 양수면 그것, 아니면 30) */
export function otioRate(tl: Pick<EditTimeline, 'canvas'>): number {
  const f = tl.canvas?.fps
  return typeof f === 'number' && Number.isFinite(f) && f > 0 ? f : OTIO_DEFAULT_FPS
}
/** 초 → 정수 프레임 (가장 가까운 프레임, .5 는 올림) */
export const toFrames = (sec: number, rate: number) => Math.floor(sec * rate + 0.5)

const rt = (value: number, rate: number) => ({ OTIO_SCHEMA: 'RationalTime.1', rate, value })
const range = (start: number, duration: number, rate: number) => ({ OTIO_SCHEMA: 'TimeRange.1', duration: rt(duration, rate), start_time: rt(start, rate) })
const gap = (frames: number, rate: number, metadata: Json = {}, enabled = true) => ({
  OTIO_SCHEMA: 'Gap.1', metadata, name: '', source_range: range(0, frames, rate), effects: [], markers: [], enabled,
})

/** 코멘트 tag → Marker 색 (§23) */
export const MARKER_COLORS: Record<string, string> = {
  cut: 'RED', subtitle: 'YELLOW', broll_swap: 'CYAN', broll_remove: 'BLUE', layout: 'PURPLE', audio: 'GREEN', other: 'ORANGE',
}

interface Placed { item: EditItem; index: number; s: number; e: number }

/** 레인 나누기 (§23): 배열 순서대로, 앞서 겹친 항목들의 가장 높은 레인 + 1 (겹침이 없으면 0) — 위아래 순서 보존 */
function lanes(items: Placed[]): Placed[][] {
  const out: Placed[][] = []
  const laneOf: number[] = []
  items.forEach((p, k) => {
    let lane = 0
    for (let j = 0; j < k; j++) { const q = items[j]!; if (q.s < p.e && p.s < q.e) lane = Math.max(lane, laneOf[j]! + 1) }
    laneOf.push(lane)
    ;(out[lane] ??= []).push(p)
  })
  return out.map(l => [...l].sort((a, b) => a.s - b.s || a.index - b.index))
}

function mediaRef(src: string, res: OtioResource | undefined, rate: number) {
  if (!res || typeof res.path !== 'string' || !res.path) {
    return { OTIO_SCHEMA: 'MissingReference.1', metadata: { [OTIO_NS]: { resource: src } }, name: src, available_range: null, available_image_bounds: null }
  }
  const meta: Json = { resource: res.id }
  if (res.kind !== undefined) meta.kind = res.kind
  if (typeof res.duration === 'number') meta.duration = res.duration
  if (typeof res.hasAudio === 'boolean') meta.hasAudio = res.hasAudio
  const dur = typeof res.duration === 'number' && res.duration > 0 && res.kind !== 'image' ? toFrames(res.duration, rate) : 0
  return {
    OTIO_SCHEMA: 'ExternalReference.1', metadata: { [OTIO_NS]: meta }, name: res.name ?? '',
    available_range: dur > 0 ? range(0, dur, rate) : null, available_image_bounds: null, target_url: res.path,
  }
}

function clipOf(p: Placed, rate: number, res: Map<string, OtioResource>, o: { mirror?: boolean; enabled: boolean }) {
  const it = p.item
  const src = it.src as string
  const r = res.get(src)
  const speed = effectiveSpeed(it)
  const sourceIn = it.kind === 'image' ? 0 : toFrames(typeof it.sourceIn === 'number' ? it.sourceIn : 0, rate)
  return {
    OTIO_SCHEMA: 'Clip.2',
    metadata: { [OTIO_NS]: o.mirror ? { mirror: it.id } : { item: it, index: p.index } },
    name: typeof it.name === 'string' && it.name ? it.name : r?.name ?? it.id,
    source_range: range(sourceIn, p.e - p.s, rate),
    effects: speed !== 1 ? [{ OTIO_SCHEMA: 'LinearTimeWarp.1', metadata: {}, name: '', effect_name: 'LinearTimeWarp', time_scalar: speed }] : [],
    markers: [], enabled: o.enabled,
    media_references: { [MEDIA_KEY]: mediaRef(src, r, rate) }, active_media_reference_key: MEDIA_KEY,
  }
}

/** 한 레인의 children: 빈 구간은 Gap, src 있는 항목은 Clip, 글자·단색처럼 src 없는 항목은 metadata 를 품은 Gap */
function laneChildren(lane: Placed[], rate: number, res: Map<string, OtioResource>, audio: boolean, mirror: boolean): unknown[] {
  const out: unknown[] = []
  let cursor = 0
  for (const p of lane) {
    if (p.s > cursor) out.push(gap(p.s - cursor, rate))
    const it = p.item
    const off = it.hidden === true || (audio && (it.muted === true || (mirror && it.volume === 0)))
    if (typeof it.src === 'string' && it.src) out.push(clipOf(p, rate, res, { mirror, enabled: !off }))
    else out.push({ ...gap(p.e - p.s, rate, { [OTIO_NS]: { item: it, index: p.index } }, !off), name: typeof it.name === 'string' ? it.name : it.id })
    cursor = p.e
  }
  return out
}

function otioTrack(name: string, kind: 'Video' | 'Audio', meta: Json, enabled: boolean, children: unknown[]) {
  return { OTIO_SCHEMA: 'Track.1', metadata: { [OTIO_NS]: meta }, name, source_range: null, effects: [], markers: [], enabled, children, kind }
}

/** 영상 항목의 원본 소리를 함께 둘지: video 이고 src 가 있고 리소스가 소리 없음으로 알려지지 않았을 때 */
const hasSourceSound = (it: EditItem, res: Map<string, OtioResource>) =>
  it.kind === 'video' && typeof it.src === 'string' && !!it.src && res.get(it.src)?.hasAudio !== false

/** 편집 타임라인 → OTIO Timeline.1 (JSON 객체). 같은 입력이면 같은 결과 */
export function toOtio(input: OtioInput): Json {
  const tl = input.timeline
  const rate = otioRate(tl)
  const res = new Map((input.resources ?? []).map(r => [r.id, r]))
  const children: unknown[] = []
  for (const track of tl.tracks) {
    const { items: _items, ...fields } = track
    const base = typeof track.name === 'string' && track.name ? track.name : track.id
    const placed: Placed[] = []
    track.items.forEach((item, index) => {
      if (!(Number.isFinite(item.start) && Number.isFinite(item.end) && item.end > item.start)) return
      const s = toFrames(item.start, rate)
      placed.push({ item, index, s, e: Math.max(toFrames(item.end, rate), s + 1) })
    })
    const visual = lanes(placed.filter(p => !isAudioKind(p.item.kind)))
    const audio = lanes(placed.filter(p => isAudioKind(p.item.kind)))
    const hidden = track.hidden === true
    const quiet = hidden || track.muted === true
    let first = true
    const meta = (role: string, lane: number): Json => {
      const m: Json = { track: track.id, role, lane }
      if (first) { m.fields = fields; first = false }
      return m
    }
    if (!visual.length && !audio.length) {
      const kind = isAudioKind(track.kind) ? 'Audio' : 'Video'
      children.push(otioTrack(base, kind, meta(kind === 'Audio' ? 'audio' : 'visual', 0), !(kind === 'Audio' ? quiet : hidden), []))
      continue
    }
    const visualName = (n: number) => (n ? `${base} #${n + 1}` : base)
    visual.forEach((lane, n) => children.push(otioTrack(visualName(n), 'Video', meta('visual', n), !hidden, laneChildren(lane, rate, res, false, false))))
    visual.forEach((lane, n) => {
      const sounding = lane.filter(p => hasSourceSound(p.item, res))
      if (sounding.length) children.push(otioTrack(`${visualName(n)} · sound`, 'Audio', meta('sound', n), !quiet, laneChildren(sounding, rate, res, true, true)))
    })
    audio.forEach((lane, n) => {
      const name = (visual.length ? `${base} · audio` : base) + (n ? ` #${n + 1}` : '')
      children.push(otioTrack(name, 'Audio', meta('audio', n), !quiet, laneChildren(lane, rate, res, true, false)))
    })
  }

  const markers = [...(input.comments ?? [])]
    .filter(c => Number.isFinite(c.t) && c.t >= 0)
    .map(c => {
      const s = toFrames(c.t, rate)
      const e = typeof c.end === 'number' && Number.isFinite(c.end) ? Math.max(toFrames(c.end, rate), s) : s
      const kept: Json = { id: c.id, t: c.t }
      if (c.end !== undefined) kept.end = c.end
      if (c.tag !== undefined) kept.tag = c.tag
      if (c.author !== undefined) kept.author = c.author
      if (c.authorName !== undefined) kept.authorName = c.authorName
      return { s, id: c.id, m: {
        OTIO_SCHEMA: 'Marker.2', metadata: { [OTIO_NS]: { comment: kept } }, name: c.authorName ?? c.author ?? '',
        color: MARKER_COLORS[c.tag ?? 'other'] ?? MARKER_COLORS.other, marked_range: range(s, e - s, rate), comment: c.text,
      } }
    })
    .sort((a, b) => a.s - b.s || cmp(a.id, b.id))
    .map(x => x.m)

  const { tracks: _tracks, ...tlFields } = tl
  const meta: Json = { schema: 1, timeline: tlFields }
  const st = input.state ?? {}
  if (st.rev !== undefined) meta.rev = st.rev
  if (st.snapshot !== undefined) meta.snapshot = st.snapshot
  if (st.head !== undefined) meta.head = st.head
  if (st.version !== undefined) meta.version = st.version
  return {
    OTIO_SCHEMA: 'Timeline.1', metadata: { [OTIO_NS]: meta }, name: input.name ?? 'Clipment', global_start_time: rt(0, rate),
    tracks: { OTIO_SCHEMA: 'Stack.1', metadata: {}, name: 'tracks', source_range: null, effects: [], markers, enabled: true, children },
  }
}

/** 파일로 쓰는 문자열 (2칸 들여쓰기 + 줄바꿈). 같은 입력이면 같은 바이트 */
export const otioText = (input: OtioInput) => JSON.stringify(toOtio(input), null, 2) + '\n'

// ---------- 되읽기 (OTIO → 편집 타임라인) ----------

export interface FromOtio { timeline: EditTimeline; resources: OtioResource[]; comments: OtioComment[]; state: OtioState; name: string; foreign: number }

const frames = (v: unknown): number => (isObj(v) && typeof v.value === 'number' ? v.value : 0)
const fRate = (v: unknown, fallback: number): number => (isObj(v) && typeof v.rate === 'number' && v.rate > 0 ? v.rate : fallback)
const r3 = (x: number) => Math.round(x * 1000) / 1000

/**
 * OTIO Timeline → 편집 타임라인. 이 구현이 쓴 파일(metadata.clipment 있음)은 원래 타임라인 그대로 돌아온다.
 * metadata 가 없는 클립(다른 편집기에서 추가한 것)은 위치·원본 구간만으로 항목을 만든다(foreign 개수).
 */
export function fromOtio(doc: unknown): FromOtio {
  if (!isObj(doc) || doc.OTIO_SCHEMA !== 'Timeline.1') throw new Error('OTIO Timeline.1 이 아닙니다')
  const meta = (isObj(doc.metadata) && isObj(doc.metadata[OTIO_NS]) ? doc.metadata[OTIO_NS] : {}) as Json
  const tlFields = (isObj(meta.timeline) ? meta.timeline : {}) as Json
  const stack = isObj(doc.tracks) ? doc.tracks : {}
  const rate0 = typeof (tlFields.canvas as Json | undefined)?.fps === 'number' && ((tlFields.canvas as Json).fps as number) > 0 ? (tlFields.canvas as Json).fps as number : fRate(doc.global_start_time, OTIO_DEFAULT_FPS)

  const order: string[] = []
  const groups = new Map<string, { fields?: Json; items: { index: number; item: EditItem }[]; kind: string }>()
  const resources = new Map<string, OtioResource>()
  let foreign = 0
  const kids = Array.isArray(stack.children) ? stack.children : []
  kids.forEach((t, ti) => {
    if (!isObj(t) || t.OTIO_SCHEMA !== 'Track.1') return
    const tm = (isObj(t.metadata) && isObj(t.metadata[OTIO_NS]) ? t.metadata[OTIO_NS] : null) as Json | null
    const tid = typeof tm?.track === 'string' ? tm.track : `otio-${ti + 1}`
    if (!groups.has(tid)) { groups.set(tid, { items: [], kind: t.kind === 'Audio' ? 'audio' : 'video' }); order.push(tid) }
    const g = groups.get(tid)!
    if (isObj(tm?.fields)) g.fields = tm.fields as Json
    if (tm?.role === 'sound') { collectResources(t, resources); return }
    let cursor = 0
    const children = Array.isArray(t.children) ? t.children : []
    children.forEach((c, ci) => {
      if (!isObj(c)) return
      const sr = isObj(c.source_range) ? c.source_range : null
      const rate = fRate(sr?.duration, rate0)
      const dur = frames(sr?.duration)
      const cm = (isObj(c.metadata) && isObj(c.metadata[OTIO_NS]) ? c.metadata[OTIO_NS] : null) as Json | null
      if (c.OTIO_SCHEMA === 'Transition.1') return
      if (isObj(cm?.item)) g.items.push({ index: typeof cm.index === 'number' ? cm.index : g.items.length, item: cm.item as EditItem })
      else if (c.OTIO_SCHEMA === 'Clip.2' || c.OTIO_SCHEMA === 'Clip.1') {
        foreign++
        const ref = activeRef(c)
        const rm = (isObj(ref?.metadata) && isObj(ref.metadata[OTIO_NS]) ? ref.metadata[OTIO_NS] : null) as Json | null
        const src = typeof rm?.resource === 'string' ? rm.resource : typeof ref?.target_url === 'string' ? ref.target_url : ''
        const warp = Array.isArray(c.effects) ? c.effects.find(e => isObj(e) && e.OTIO_SCHEMA?.toString().startsWith('LinearTimeWarp')) as Json | undefined : undefined
        const item: EditItem = { id: `otio-${ti + 1}-${ci + 1}`, kind: g.kind, start: r3(cursor / rate), end: r3((cursor + dur) / rate) }
        if (src) item.src = src
        const sin = frames(sr?.start_time) / fRate(sr?.start_time, rate)
        if (sin) item.sourceIn = r3(sin)
        if (warp && typeof warp.time_scalar === 'number' && warp.time_scalar > 0 && warp.time_scalar !== 1) item.speed = warp.time_scalar
        if (c.enabled === false) item.hidden = true
        if (typeof c.name === 'string' && c.name) item.name = c.name
        g.items.push({ index: 1e9 + g.items.length, item })
      }
      if (c.OTIO_SCHEMA !== 'Transition.1') cursor += dur
    })
    collectResources(t, resources)
  })

  const tracks: EditTrack[] = order.map(id => {
    const g = groups.get(id)!
    const items = [...g.items].sort((a, b) => a.index - b.index).map(x => x.item)
    return { ...(g.fields ?? { id, kind: g.kind }), items } as EditTrack
  })
  const comments: OtioComment[] = []
  for (const m of Array.isArray(stack.markers) ? stack.markers : []) {
    if (!isObj(m)) continue
    const mm = (isObj(m.metadata) && isObj(m.metadata[OTIO_NS]) ? m.metadata[OTIO_NS] : null) as Json | null
    const kept = isObj(mm?.comment) ? mm.comment as Json : null
    if (!kept || typeof kept.id !== 'string') continue
    comments.push({ ...(kept as unknown as OtioComment), text: typeof m.comment === 'string' ? m.comment : '' })
  }
  const state: OtioState = {}
  if (typeof meta.rev === 'number') state.rev = meta.rev
  if (typeof meta.snapshot === 'string') state.snapshot = meta.snapshot
  if (meta.head !== undefined) state.head = meta.head as string | null
  if (typeof meta.version === 'number') state.version = meta.version
  const canvas = isObj(tlFields.canvas) ? tlFields.canvas : { width: 1920, height: 1080, fps: rate0 }
  return {
    timeline: { ...tlFields, canvas, tracks } as EditTimeline,
    resources: [...resources.values()].sort((a, b) => cmp(a.id, b.id)),
    comments, state, name: typeof doc.name === 'string' ? doc.name : '', foreign,
  }
}

function activeRef(c: Json): Json | null {
  if (isObj(c.media_references)) {
    const key = typeof c.active_media_reference_key === 'string' ? c.active_media_reference_key : MEDIA_KEY
    const r = c.media_references[key]
    return isObj(r) ? r : null
  }
  return isObj(c.media_reference) ? c.media_reference : null // Clip.1
}

function collectResources(t: Json, out: Map<string, OtioResource>) {
  for (const c of Array.isArray(t.children) ? t.children : []) {
    if (!isObj(c)) continue
    const ref = activeRef(c)
    if (!ref || ref.OTIO_SCHEMA !== 'ExternalReference.1') continue
    const rm = (isObj(ref.metadata) && isObj(ref.metadata[OTIO_NS]) ? ref.metadata[OTIO_NS] : null) as Json | null
    if (typeof rm?.resource !== 'string' || out.has(rm.resource)) continue
    const r: OtioResource = { id: rm.resource }
    if (typeof rm.kind === 'string') r.kind = rm.kind
    if (typeof ref.target_url === 'string') r.path = ref.target_url
    if (typeof ref.name === 'string' && ref.name) r.name = ref.name
    if (typeof rm.duration === 'number') r.duration = rm.duration
    if (typeof rm.hasAudio === 'boolean') r.hasAudio = rm.hasAudio
    out.set(r.id, r)
  }
}
