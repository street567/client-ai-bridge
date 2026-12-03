// 타임라인 시작 (SPEC §21) — 폰 EditStart 와 같은 규칙으로 첫 스냅샷을 만든다.
// 2026-12: 폰은 직접 편집하지 않으므로(코멘트만) 타임라인은 AI 가 시작한다.
// - 최신 버전 timeline.json 에 edit(타임라인으로 만든 버전)가 있으면 그대로
// - 아니면 그 버전 영상 하나를 리소스로 → main 트랙 clip-1 (원본(meta.original)이 있으면 원본, 없으면 미리보기)
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { ValidationError, versionDir, versionLabel } from '../paths.ts'
import { isPlaceholder } from '../fsutil.ts'
import { getVersion } from '../store.ts'
import { versionEdit } from '../render/live.ts'
import { addResource, initTimeline, latestVersionNumber, loadEditState, type EditState, type Prober } from './store.ts'
import type { EditTimeline } from './model.ts'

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
