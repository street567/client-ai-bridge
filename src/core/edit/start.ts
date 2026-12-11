// 타임라인 시작 (SPEC §21) — 폰 EditStart 와 같은 규칙으로 첫 스냅샷을 만든다.
// 2026-12: 폰은 직접 편집하지 않으므로(코멘트만) 타임라인은 AI 가 시작한다.
// - 최신 버전 timeline.json 에 edit(타임라인으로 만든 버전)가 있으면 그대로
// - 아니면 그 버전 영상 하나를 리소스로 → main 트랙 clip-1 (원본(meta.original)이 있으면 원본, 없으면 미리보기)
import { existsSync } from '../nfs.ts'
import { join } from 'node:path'
import { ValidationError, versionDir, versionLabel } from '../paths.ts'
import { isPlaceholder } from '../fsutil.ts'
import { getVersion } from '../store.ts'
import { versionEdit } from '../render/live.ts'
import { addResource, addResources, initTimeline, latestVersionNumber, listResources, loadEditState, type EditState, type Prober, type Resource } from './store.ts'
import { round3 as r3, sortSources, type EditItem, type EditTimeline, type SourceOrder } from './model.ts'
import type { CaptureReader } from './captured.ts'

export interface StartFromVersionResult {
  state: EditState
  /** 이미 타임라인이 있어 아무것도 하지 않음 */
  existed: boolean
  version?: number
  /** edit = 버전에 고정된 타임라인을 이어받음, original | preview = 그 영상 파일 하나로 시작 */
  from?: 'edit' | 'original' | 'preview'
  resource?: string
}

const clampDim = (n: number | undefined, d: number) => Math.min(8192, Math.max(16, Math.round(n && n > 0 ? n : d)))
const round3 = (n: number) => Math.round(n * 1000) / 1000

/** 버전(기본 최신)으로 타임라인을 시작한다. 이미 타임라인이 있으면 그대로 둔다 */
export async function startTimelineFromVersion(ref: string, o: { version?: number; force?: boolean; probe?: Prober } = {}): Promise<StartFromVersionResult> {
  const cur = await loadEditState(ref)
  if (cur) return { state: cur, existed: true }
  const n = o.version ?? await latestVersionNumber(ref)
  if (!n) throw new ValidationError('영상 버전이 없어 이어받을 수 없습니다 — canvas{width,height,fps} 로 빈 타임라인을 시작하고 resource_add 로 소스를 넣으세요')
  const meta = await getVersion(ref, n)
  if (!meta) throw new ValidationError(`${versionLabel(n)} 이 없거나 아직 내려받는 중입니다`)

  const e = await versionEdit(ref, n)
  if (e) {
    const { rev: _r, snapshot: _s, head: _h, ...tl } = e
    const state = await initTimeline(ref, tl.canvas, { force: o.force, timeline: tl as EditTimeline })
    return { state, existed: false, version: n, from: 'edit' }
  }

  const dir = versionDir(ref, n)
  const ready = (f: string | undefined) => !!f && !isPlaceholder(join(dir, f)) && existsSync(join(dir, f))
  const useOriginal = !!meta.original && ready(meta.original.file)
  const file = useOriginal ? meta.original!.file : meta.file
  if (!ready(file)) throw new ValidationError(`${versionLabel(n)} 의 영상(${file || '없음'})이 아직 없거나 내려받는 중입니다`)
  const res = await addResource(ref, join(dir, file), { kind: 'video', force: o.force, probe: o.probe, note: `${versionLabel(n)} ${useOriginal ? 'original' : 'preview'}` })
  const w = res.width ?? (useOriginal ? meta.original!.width : undefined) ?? meta.width
  const h = res.height ?? (useOriginal ? meta.original!.height : undefined) ?? meta.height
  const fps = res.fps ?? (useOriginal ? meta.original!.fps : undefined) ?? meta.fps
  const dur = res.duration ?? (useOriginal ? meta.original!.duration : undefined) ?? meta.duration
  if (!(dur > 0)) throw new ValidationError(`${versionLabel(n)} 영상 길이를 알 수 없습니다`)
  const canvas = { width: clampDim(w, 1080), height: clampDim(h, 1920), fps: Math.min(240, Math.max(1, Math.round(fps || 30))), background: '#000000' }
  const tl: EditTimeline = {
    canvas,
    tracks: [{ id: 'main', kind: 'video', name: 'Main', items: [{ id: 'clip-1', kind: 'video', src: res.id, start: 0, end: round3(dur), sourceIn: 0, fit: 'contain', name: meta.label || versionLabel(n) }] }],
  }
  const state = await initTimeline(ref, canvas, { force: o.force, timeline: tl })
  return { state, existed: false, version: n, from: useOriginal ? 'original' : 'preview', resource: res.id }
}

// ---------- 기초 구조 (§21.6, 1.19): 원본들을 고른 순서로 영상 트랙 하나에 빈틈없이 이어 붙인 첫 스냅샷 — 폰 BaseStructure 와 같은 규칙 ----------

/** 사진 한 장의 길이(초) */
export const BASE_IMAGE_SECONDS = 3

/** 이어 붙일 수 있는 원본: 영상·소리(길이를 아는 것)·사진. 글꼴·기타는 빠진다 */
export const baseUsable = (r: Pick<Resource, 'kind' | 'duration'>) =>
  ((r.kind === 'video' || r.kind === 'audio') && (r.duration ?? 0) > 0) || r.kind === 'image'

/**
 * 원본 → 기초 구조 타임라인 (순수). 영상·사진은 main 트랙에 순서대로(영상 = 전체 길이, 사진 = 3초),
 * 소리만 있는 원본은 sound 트랙에 0초부터. 캔버스는 첫 영상·사진 크기(16~8192, 모르면 1080×1920), fps 는 첫 영상(1~240, 기본 30).
 * 영상·사진이 없으면 null.
 */
export function baseTimeline(rs: readonly Resource[], order: SourceOrder): EditTimeline | null {
  const list = sortSources(rs, order).filter(baseUsable)
  const visual = list.filter(r => r.kind !== 'audio'), sound = list.filter(r => r.kind === 'audio')
  const first = visual[0]
  if (!first) return null
  const lane = (xs: Resource[], prefix: string): EditItem[] => {
    let t = 0
    return xs.map((r, i) => {
      const len = r.kind === 'image' ? BASE_IMAGE_SECONDS : r3(r.duration ?? BASE_IMAGE_SECONDS)
      const it: EditItem = { id: `${prefix}-${i + 1}`, kind: r.kind, src: r.id, start: r3(t), end: r3(t + len), name: String(r.name ?? r.path.split('/').pop() ?? r.id).slice(0, 200) }
      if (r.kind !== 'image') it.sourceIn = 0
      if (r.kind !== 'audio') it.fit = 'contain'
      t = r3(t + len)
      return it
    })
  }
  const fps = visual.find(r => r.kind === 'video')?.fps ?? first.fps ?? 30
  const canvas = {
    width: Math.min(8192, Math.max(16, Math.round(first.width ?? 1080))), height: Math.min(8192, Math.max(16, Math.round(first.height ?? 1920))),
    fps: Math.min(240, Math.max(1, Math.round(fps))), background: '#000000',
  }
  const tracks: EditTimeline['tracks'] = [{ id: 'main', kind: 'video', name: 'Main', items: lane(visual, 'clip') }]
  if (sound.length) tracks.push({ id: 'sound', kind: 'audio', name: 'Sound', items: lane(sound, 'sound') })
  return { canvas, tracks }
}

export interface StartFromSourcesResult {
  state: EditState
  existed: boolean
  order?: SourceOrder
  /** 이번에 넣은 리소스 id (files 를 준 경우) */
  added?: string[]
  /** 기초 구조에 쓴 리소스 id (정렬된 순서) */
  used?: string[]
}

/**
 * 원본으로 기초 구조를 만든다 (타임라인이 없는 프로젝트만). files 를 주면 먼저 그 순서대로 리소스로 넣는다(created 엄격 증가).
 * ids 를 주면 그 리소스만, 아니면 프로젝트의 모든 리소스 중 쓸 수 있는 것. 이미 타임라인이 있으면 아무것도 바꾸지 않는다.
 */
export async function startTimelineFromSources(ref: string, o: { order?: SourceOrder; files?: string[]; ids?: string[]; force?: boolean; probe?: Prober; capture?: CaptureReader } = {}): Promise<StartFromSourcesResult> {
  const cur = await loadEditState(ref)
  if (cur) return { state: cur, existed: true }
  const order = o.order ?? 'captured'
  const added = o.files?.length ? (await addResources(ref, o.files, { force: o.force, probe: o.probe, capture: o.capture })).map(r => r.id) : undefined
  let rs = await listResources(ref)
  if (o.ids?.length) {
    const want = new Set(o.ids)
    const missing = o.ids.filter(id => !rs.some(r => r.id === id))
    if (missing.length) throw new ValidationError(`없는 리소스 id: ${missing.join(', ')}`)
    rs = rs.filter(r => want.has(r.id))
  }
  const tl = baseTimeline(rs, order)
  if (!tl) throw new ValidationError('이어 붙일 영상·사진 원본이 없습니다 — resource_add 로 원본을 먼저 넣으세요(영상·소리는 길이를 알아야 함)')
  const state = await initTimeline(ref, tl.canvas, { force: o.force, timeline: tl })
  const used = sortSources(rs, order).filter(baseUsable).map(r => r.id)
  return { state, existed: false, order, ...(added ? { added } : {}), used }
}
