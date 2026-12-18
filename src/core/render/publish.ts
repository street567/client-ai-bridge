// 타임라인 렌더 → 새 버전 게시 (SPEC §21.7, 요청 render_timeline) · 렌더러 능력 파일(.clipment/renderers/<machine>.json).
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { ValidationError, isId, requestsDir, versionDir } from '../paths.ts'
import { isPlaceholder } from '../fsutil.ts'
import { atomicWriteReplace, readJson, writeInPlace } from '../transport/jsonio.ts'
import { assertValid } from '../validate.ts'
import { readWorkspaceContract, CONTRACT_STAMP } from '../contract.ts'
import { machineFileName, proposalMachine, logProjectActivity } from '../activity.ts'
import { PLUGIN_VERSION } from '../version.ts'
import { publishVersion } from '../media.ts'
import { addProgress, getVersion, listProgress } from '../store.ts'
import type { TimelineItem } from '../timeline.ts'
import type { Quality, VersionMeta } from '../types.ts'
import { loadEditState, listResources, projectOtioText, resourceFile, type EditState, type Resource } from '../edit/store.ts'
import { AUDIO_KINDS, type EditTimeline } from '../edit/model.ts'
import { capabilityFields, FFMPEG_CAPS, renderTimelineFile, type RenderResult, type Unsupported } from './ffmpeg.ts'
import { defaultTextRasterizer, type TextRasterizer } from './text.ts'
import { exportVersion, missingResources, versionEdit, type ExportResult } from './live.ts'

export interface RenderDeps { rasterizer?: TextRasterizer | null }

/** 렌더러 능력 파일 내용 (§21.7) */
export function rendererCaps(o: { machine?: string; text: boolean; now?: Date }) {
  return {
    schema: 1, machine: o.machine ?? proposalMachine(), renderer: FFMPEG_CAPS.renderer, agentVersion: PLUGIN_VERSION, contract: CONTRACT_STAMP,
    updated: (o.now ?? new Date()).toISOString(),
    kinds: FFMPEG_CAPS.kinds.filter(k => o.text || k !== 'text'), fields: capabilityFields(), effects: [...FFMPEG_CAPS.effects],
    text: o.text ? 'png' : 'none',
    notes: ['keyframes 는 아직 지원하지 않음 (지원 안 함 목록으로 보고)', '모르는 필드·효과는 빼고 렌더하며 지원 안 함 목록으로 보고'],
  }
}
export const rendererFile = (wsPath: string, machine = proposalMachine()) => join(wsPath, '.clipment', 'renderers', `${machineFileName(machine)}.json`)

/** 렌더러 능력 파일을 쓴다(데몬이 상태 파일과 함께). 읽기 전용 워크스페이스는 건너뜀. 제자리 덮어쓰기, 내용이 같으면 쓰지 않음(false) */
export async function writeRendererCaps(wsPath: string, o: { machine?: string; text?: boolean; now?: Date } = {}): Promise<boolean> {
  if ((await readWorkspaceContract(wsPath)).readOnly) return false
  const caps = rendererCaps({ machine: o.machine, text: o.text ?? !!defaultTextRasterizer(), now: o.now })
  assertValid('renderer', caps, 'renderers/' + machineFileName(caps.machine) + '.json')
  // 내용(updated 제외)이 같으면 쓰지 않는다 — updated 는 "내용이 마지막으로 바뀐 때"
  const prev = await readJson(rendererFile(wsPath, caps.machine)).catch(() => null)
  if (prev) { const { updated: _a, ...a } = prev, { updated: _b, ...b } = caps; if (JSON.stringify(a) === JSON.stringify(b)) return false }
  return await writeInPlace(rendererFile(wsPath, caps.machine), JSON.stringify(caps, null, 2) + '\n', { skipUnchanged: true })
}

/** §19 items[] (옛 리더용) — 렌더에 실제로 쓴 항목. name = 리소스 파일 이름 또는 글자 */
export function deriveVersionItems(tl: EditTimeline, used: string[], resources: Map<string, Resource>): TimelineItem[] {
  const usedSet = new Set(used)
  const out: TimelineItem[] = []
  const map: Record<string, string> = { video: 'video', overlay: 'overlay', image: 'image', text: 'text', narration: 'narration', music: 'music', sfx: 'sfx' }
  for (const t of tl.tracks) for (const it of t.items) {
    if (!usedSet.has(it.id) || out.length >= 500) continue
    const res = typeof it.src === 'string' ? resources.get(it.src) : undefined
    let name = (typeof it.name === 'string' && it.name.trim()) || res?.name || (res ? basename(res.path) : '') || (it.kind === 'text' ? String(it.text ?? '') : it.kind)
    name = name.replace(/[\/\\]/g, '_').replace(/\s+/g, ' ').trim().slice(0, 200) || it.kind
    const ti: TimelineItem = { id: it.id, kind: map[it.kind] ?? ((AUDIO_KINDS as readonly string[]).includes(it.kind) ? 'sfx' : 'other'), name, start: it.start, end: it.end }
    if (typeof it.sourceIn === 'number' && it.src) ti.sourceIn = it.sourceIn
    if (typeof it.role === 'string' && it.role) ti.role = it.role.slice(0, 40)
    if (typeof it.note === 'string' && it.note) ti.note = it.note.slice(0, 200)
    if (ti.end > ti.start) out.push(ti)
  }
  return out
}

export interface RenderOutcome extends RenderResult { state: EditState }

/** 현재(또는 head 까지의) 타임라인을 파일로 렌더한다. 게시하지 않음 */
export async function renderProjectTimeline(ref: string, out: string, o: { head?: string | null; mode?: 'preview' | 'final' } & RenderDeps = {}): Promise<RenderOutcome> {
  const state = await loadEditState(ref, { head: o.head })
  if (!state) throw new ValidationError(`편집 타임라인이 없는 프로젝트입니다: ${ref}`)
  if (state.notReady) throw new ValidationError(`요청한 편집(head ${o.head})이 아직 이 컴퓨터에 동기화되지 않았습니다 — 잠시 뒤 다시 시도`)
  const resources = new Map((await listResources(ref)).map(r => [r.id, r]))
  const rasterizer = o.rasterizer === undefined ? defaultTextRasterizer() : o.rasterizer
  const r = await renderTimelineFile(state.timeline, out, {
    mode: o.mode, rasterizer,
    resolve: rid => { const res = resources.get(rid); return res ? resourceFile(ref, res) : null },
  })
  return { ...r, state }
}

export interface PublishTimelineResult { meta: VersionMeta; unsupported: Unsupported[]; rev: number; head: string | null; snapshot: string }

/** 렌더 → 새 버전 게시 (§19 timeline.json 에 items + edit + render). 원본(original)은 렌더 결과(최종 화질) */
export async function renderAndPublish(ref: string, o: { head?: string | null; quality?: Quality; upload?: boolean; note?: string; force?: boolean } & RenderDeps = {}): Promise<PublishTimelineResult> {
  const work = await mkdtemp(join(tmpdir(), 'clipment-timeline-'))
  try {
    const out = join(work, 'render.mp4')
    const r = await renderProjectTimeline(ref, out, { head: o.head, mode: 'final', rasterizer: o.rasterizer })
    const resources = new Map((await listResources(ref)).map(x => [x.id, x]))
    const items = deriveVersionItems(r.state.timeline, r.used, resources)
    const meta = await publishVersion(ref, out, {
      note: o.note ?? `타임라인 렌더 (rev ${r.state.rev}${r.state.head ? `, ${r.state.applied.length}개 편집` : ''})`,
      quality: o.quality, upload: o.upload, force: o.force, timeline: items,
      timelineExtra: {
        edit: { rev: r.state.rev, snapshot: r.state.snapshot, head: r.state.head, canvas: r.state.timeline.canvas, duration: r.duration, tracks: r.state.timeline.tracks },
        render: { renderer: 'ffmpeg', machine: proposalMachine(), unsupported: r.unsupported.slice(0, 500) },
      },
      timelineOtio: n => projectOtioText(ref, { canvas: r.state.timeline.canvas, duration: r.duration, tracks: r.state.timeline.tracks }, { rev: r.state.rev, snapshot: r.state.snapshot, head: r.state.head, version: n }),
    })
    await logProjectActivity(ref, { action: 'render', version: meta.version, summary: `타임라인 렌더 → v${meta.version}${r.unsupported.length ? ` (지원 안 함 ${r.unsupported.length}건)` : ''}` })
    return { meta, unsupported: r.unsupported, rev: r.state.rev, head: r.state.head, snapshot: r.state.snapshot }
  } finally { await rm(work, { recursive: true, force: true }) }
}

/** 요청을 이 쪽이 맡는다: 진행 이벤트가 없을 때만 received 를 쓰고, 동시에 쓴 경우 가장 이른 것의 주인만 진행 */
export async function claimRenderRequest(ref: string, requestId: string, agent: string): Promise<boolean> {
  if ((await listProgress(ref, requestId)).length) return false
  const mine = await addProgress(ref, requestId, 'received', '타임라인 렌더를 시작합니다', agent)
  const first = (await listProgress(ref, requestId))[0]
  return !first || first.id === mine.id
}

/**
 * render_timeline 요청 하나를 처리 (데몬·MCP 공용, AI 없이). 맡지 못하면 'skipped', 아직 동기화 전이면 'not_ready'(맡지 않음).
 * 1.18 export=true: 요청 version 의 고정된 타임라인을 내보내기(versions/vNNN/exports/, §22.3). 아니면 1.17 방식(head 렌더 → 새 영상 버전).
 */
export async function handleRenderRequest(
  r: { ref: string; id: string; head?: string | null; quality?: Quality; upload?: boolean; export?: boolean; version?: number },
  o: { agent: string; force?: boolean } & RenderDeps,
): Promise<{ outcome: 'skipped' | 'not_ready' | 'done' | 'failed'; result?: PublishTimelineResult; exported?: ExportResult; error?: string }> {
  if (r.head === undefined || r.export === undefined || r.version === undefined) {
    // 넘기지 않은 값은 요청 파일의 값을 쓴다 (폰이 본 편집 상태·내보낼 버전)
    const j = await readJson(join(requestsDir(r.ref), r.id + '.json'))
    r = {
      ...r,
      head: r.head !== undefined ? r.head : isId(j?.head) ? j.head : null,
      export: r.export ?? j?.export === true,
      version: r.version ?? (Number.isInteger(j?.version) ? j.version : 0),
    }
  }
  if (r.export) return handleExportRequest(r as typeof r & { version: number }, o)
  const st = await loadEditState(r.ref, { head: r.head }).catch(() => null)
  if (st?.notReady) return { outcome: 'not_ready' }
  if (!(await claimRenderRequest(r.ref, r.id, o.agent))) return { outcome: 'skipped' }
  try {
    if (!st) throw new ValidationError('편집 타임라인이 없는 프로젝트입니다 (edit/snapshots 없음)')
    await addProgress(r.ref, r.id, 'working', `타임라인 렌더 중 (rev ${st.rev}, 편집 ${st.applied.length}개)`, o.agent)
    const res = await renderAndPublish(r.ref, { head: r.head, quality: r.quality, upload: r.upload, force: o.force, rasterizer: o.rasterizer })
    await addProgress(r.ref, r.id, 'done', `v${res.meta.version} 게시${unsupportedNote(res.unsupported)}`.slice(0, 1000), o.agent)
    return { outcome: 'done', result: res }
  } catch (e) {
    return failRender(r.ref, r.id, o.agent, e, '타임라인 렌더')
  }
}

const unsupportedNote = (u: Unsupported[]) => u.length ? ` · 지원 안 함 ${u.length}건: ${u.slice(0, 3).map(x => `${x.item ?? x.track ?? ''} ${x.field ?? x.effect ?? x.kind ?? ''} ${x.reason}`.trim()).join(' / ')}` : ''

async function failRender(ref: string, id: string, agent: string, e: unknown, what: string) {
  const msg = e instanceof Error ? e.message : String(e)
  const ffmpegMissing = /ENOENT|spawn .*ffmpeg|ffprobe 실패: $/.test(msg)
  await addProgress(ref, id, 'failed', `${what} 실패: ${msg.slice(0, 600)} — 해결: ${ffmpegMissing ? 'ffmpeg 를 설치하세요 (brew install ffmpeg)' : '편집 내용·리소스 파일을 확인한 뒤 다시 요청하세요'}`, agent, { code: ffmpegMissing ? 'ffmpeg_missing' : 'job_error' }).catch(() => {})
  return { outcome: 'failed' as const, error: msg }
}

/** 내보내기 요청 (§22.3): 버전 폴더·timeline.json·리소스 실물이 아직 동기화 전이면 맡지 않고 기다린다 */
async function handleExportRequest(
  r: { ref: string; id: string; quality?: Quality; upload?: boolean; version: number },
  o: { agent: string; force?: boolean } & RenderDeps,
): Promise<{ outcome: 'skipped' | 'not_ready' | 'done' | 'failed'; exported?: ExportResult; error?: string }> {
  const meta = r.version >= 1 ? await getVersion(r.ref, r.version).catch(() => null) : null
  const edit = meta ? await versionEdit(r.ref, r.version) : null
  const tlFile = r.version >= 1 ? join(versionDir(r.ref, r.version), 'timeline.json') : ''
  if (meta && !edit && tlFile && isPlaceholder(tlFile)) return { outcome: 'not_ready' }
  if (edit && (await missingResources(r.ref, r.version)).length) return { outcome: 'not_ready' }
  if (!(await claimRenderRequest(r.ref, r.id, o.agent))) return { outcome: 'skipped' }
  try {
    if (!meta) throw new ValidationError(`내보낼 버전 v${r.version} 이(가) 없습니다`)
    if (!edit) throw new ValidationError(`v${r.version} 에는 고정된 타임라인(timeline.json 의 edit)이 없어 내보낼 수 없습니다`)
    await addProgress(r.ref, r.id, 'working', `v${r.version} 내보내기 렌더 중${r.quality ? ` (${r.quality})` : ''}`, o.agent)
    const ex = await exportVersion(r.ref, r.version, { quality: r.quality, upload: r.upload, requestId: r.id, force: o.force, rasterizer: o.rasterizer, author: o.agent })
    await addProgress(r.ref, r.id, 'done', `v${r.version} 내보내기 완료 (${ex.info.width}x${ex.info.height}, ${(ex.info.bytes / 1e6).toFixed(1)}MB${r.upload ? ', 업로드용 지정' : ''})${unsupportedNote(ex.unsupported)}`.slice(0, 1000), o.agent)
    return { outcome: 'done', exported: ex }
  } catch (e) {
    return failRender(r.ref, r.id, o.agent, e, '내보내기')
  }
}
