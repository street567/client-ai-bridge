// 영상 없는 버전 (SPEC §22, 계약 1.18) — 편집 모델 프로젝트의 새 버전은 타임라인만 고정하고 영상을 인코딩하지 않는다.
// 폰은 리소스 원본을 받아 그 버전의 timeline.json `edit` 로 실시간 합성 재생한다. 인코딩은 내보내기(exports/) 때만.
// - publishLiveVersion: meta.json(live) + timeline.json(edit·옛 items) (+ script.json) 를 stage 폴더째 공개
// - exportVersion: 버전에 고정된 edit 를 렌더 → versions/vNNN/exports/<id>.mp4 + <id>.json (영상 먼저, 정보 나중)
// - extractFrame: 영상 없는 버전이면 그 시각 한 프레임만 합성(전체 렌더 금지), 아니면 preview.mp4 에서
import { randomUUID } from 'node:crypto'
import { existsSync, statSync } from '../nfs.ts'
import { copyFile, mkdir, mkdtemp, rename, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ValidationError, projectDir, resolveProject, safeJoin, versionDir, versionLabel } from '../paths.ts'
import { isPlaceholder } from '../fsutil.ts'
import { atomicWriteReplace, readJson } from '../transport/jsonio.ts'
import { assertValid } from '../validate.ts'
import { assertWorkspaceWritable } from '../contract.ts'
import { logProjectActivity, proposalMachine } from '../activity.ts'
import { requireProjectForPublish } from '../proposals.ts'
import { assertUnlocked, exportsDir, getVersion, listVersions, nextVersionNumber } from '../store.ts'
import { buildTimeline } from '../timeline.ts'
import { writeUploadDesignation } from '../upload.ts'
import { agentName } from '../wait.ts'
import { buildDrawboxFilter } from '../regions.ts'
import { QUALITY_PRESETS, extractPreviewFrame, probe } from '../media.ts'
import { round3, timelineDuration, type EditTimeline } from '../edit/model.ts'
import { listResources, loadEditState, projectOtioText, resourceFile, type Resource } from '../edit/store.ts'
import { renderTimelineFile, renderTimelineFrame, type Unsupported } from './ffmpeg.ts'
import { defaultTextRasterizer, type TextRasterizer } from './text.ts'
import { deriveVersionItems } from './publish.ts'
import type { ExportInfo, Quality, Region, VersionMeta } from '../types.ts'

const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0)

/**
 * 영상 없는 버전 meta 의 파생 값 (§22.1, 순수 — spec/conformance/live-meta.json 과 같아야 함).
 * resources = 모든 트랙·항목(숨김 포함)의 src 를 중복 없이 문자열 오름차순, bytes = 그 리소스 정보 bytes 합(없으면 0).
 */
export function liveMetaFields(tl: EditTimeline, resources: Pick<Resource, 'id' | 'bytes'>[]) {
  const ids = new Set<string>()
  for (const t of tl.tracks) for (const it of t.items) if (typeof it.src === 'string' && it.src) ids.add(it.src)
  const sorted = [...ids].sort(cmp)
  const byId = new Map(resources.map(r => [r.id, r]))
  let bytes = 0
  for (const id of sorted) { const b = byId.get(id)?.bytes; if (typeof b === 'number' && Number.isFinite(b) && b > 0) bytes += b }
  return { resources: sorted, bytes, duration: round3(timelineDuration(tl)), width: tl.canvas.width, height: tl.canvas.height, fps: tl.canvas.fps }
}

/** 버전에 고정된 타임라인 (timeline.json 의 edit). 없거나 모양이 이상하면 null */
export async function versionEdit(ref: string, version: number): Promise<(EditTimeline & { rev?: number; snapshot?: string; head?: string | null }) | null> {
  const file = join(versionDir(ref, version), 'timeline.json')
  if (isPlaceholder(file)) return null
  const j = await readJson(file)
  const e = j?.edit
  if (!e || typeof e !== 'object' || !Array.isArray(e.tracks)) return null
  const c = e.canvas
  if (!c || typeof c.width !== 'number' || typeof c.height !== 'number' || typeof c.fps !== 'number' || !(c.width > 0 && c.height > 0 && c.fps > 0)) return null
  return e
}

/** 버전 기록에서 타임라인 부분만 (rev·snapshot·head 뺌) */
function timelineOf(e: EditTimeline & { rev?: unknown; snapshot?: unknown; head?: unknown }): EditTimeline {
  const { rev: _r, snapshot: _s, head: _h, ...tl } = e
  return tl as EditTimeline
}

const sameJson = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b)

export interface LivePublishResult { meta: VersionMeta; reused: boolean; rev: number; head: string | null; snapshot: string; resources: string[]; bytes: number }

/**
 * 현재(또는 head 까지의) 타임라인을 영상 없는 새 버전으로 게시한다 (§22.1). 인코딩 없음.
 * 마지막 버전이 같은 타임라인을 고정한 영상 없는 버전이면 새로 만들지 않고 그 버전을 돌려준다(reused).
 */
export async function publishLiveVersion(ref: string, o: { head?: string | null; note?: string; force?: boolean } = {}): Promise<LivePublishResult> {
  await requireProjectForPublish(ref)
  await assertWorkspaceWritable(resolveProject(ref).workspace.path)
  if (!o.force) await assertUnlocked(ref)
  const st = await loadEditState(ref, { head: o.head })
  if (!st) throw new ValidationError(`편집 타임라인이 없는 프로젝트입니다: ${ref}`)
  if (st.notReady) throw new ValidationError(`요청한 편집(head ${o.head})이 아직 이 컴퓨터에 동기화되지 않았습니다 — 잠시 뒤 다시 시도`)
  const resources = await listResources(ref)
  const f = liveMetaFields(st.timeline, resources)
  const edit = { rev: st.rev, snapshot: st.snapshot, head: st.head, ...st.timeline, duration: f.duration }

  const versions = await listVersions(ref)
  const last = versions[versions.length - 1]
  if (last?.live) {
    const prev = await versionEdit(ref, last.version)
    if (prev && sameJson(timelineOf(prev), timelineOf(edit))) return { meta: last, reused: true, rev: st.rev, head: st.head, snapshot: st.snapshot, resources: f.resources, bytes: f.bytes }
  }

  // §19 옛 리더용 items: 숨기지 않은 트랙의 숨기지 않은 항목
  const shown: string[] = []
  for (const t of st.timeline.tracks) if (!t.hidden) for (const it of t.items) if (!it.hidden) shown.push(it.id)
  const items = deriveVersionItems(st.timeline, shown, new Map(resources.map(r => [r.id, r])))

  const n = await nextVersionNumber(ref)
  const meta: VersionMeta & Record<string, unknown> = {
    schema: 1, version: n, label: versionLabel(n), file: '',
    duration: f.duration, fps: f.fps, width: f.width, height: f.height,
    note: o.note ?? `타임라인 고정 (rev ${st.rev}${st.head ? `, 편집 ${st.applied.length}개` : ''})`, source: '', created: new Date().toISOString(),
    by: 'mac', // 계약 1.24 §25.2: 맥이 게시한 영상 없는 버전 (폰은 "phone")
    live: { rev: st.rev, snapshot: st.snapshot, head: st.head, resources: f.resources, bytes: f.bytes },
  }
  // 파일에는 file·source 를 쓰지 않는다 (영상 없음)
  const { file: _file, source: _source, ...onDisk } = meta
  assertValid('meta', onDisk, `v${n} meta.json`)
  const tl = buildTimeline(n, items, { edit })
  const otio = await projectOtioText(ref, timelineOf(edit), { rev: st.rev, snapshot: st.snapshot, head: st.head, version: n }) // §23 표준 쌍둥이

  const finalDir = versionDir(ref, n)
  const stage = safeJoin(projectDir(ref), 'versions', `.${versionLabel(n)}.tmp`)
  await rm(stage, { recursive: true, force: true })
  await mkdir(stage, { recursive: true })
  try {
    await writeFile(join(stage, 'timeline.json'), JSON.stringify(tl, null, 2) + '\n')
    await writeFile(join(stage, 'timeline.otio'), otio)
    const scriptFile = join(projectDir(ref), 'script', 'script.json')
    if (existsSync(scriptFile) && !isPlaceholder(scriptFile)) await copyFile(scriptFile, join(stage, 'script.json'))
    await writeFile(join(stage, 'meta.json'), JSON.stringify(onDisk, null, 2) + '\n')
    await rename(stage, finalDir) // 폴더째 원자적 공개 (§4)
  } catch (e) { await rm(stage, { recursive: true, force: true }); throw e }
  await logProjectActivity(ref, { action: 'publish', version: n, summary: `v${n} 게시 (영상 없음·타임라인 rev ${st.rev}, 리소스 ${f.resources.length}개)` })
  const { live, ...rest } = meta
  return { meta: { ...rest, live: live as VersionMeta['live'] }, reused: false, rev: st.rev, head: st.head, snapshot: st.snapshot, resources: f.resources, bytes: f.bytes }
}

export interface ExportResult { info: ExportInfo; path: string; unsupported: Unsupported[] }

/**
 * 버전에 고정된 타임라인을 업로드용으로 렌더해 versions/vNNN/exports/<id>.mp4 + <id>.json 에 쓴다 (§22.3).
 * quality 가 있으면 그 긴 변으로 줄인다(키우지 않음). upload 면 그 버전을 업로드용으로 지정.
 */
export async function exportVersion(
  ref: string, version: number,
  o: { quality?: Quality; upload?: boolean; requestId?: string; force?: boolean; rasterizer?: TextRasterizer | null; author?: string } = {},
): Promise<ExportResult> {
  await assertWorkspaceWritable(resolveProject(ref).workspace.path)
  if (!o.force) await assertUnlocked(ref)
  const meta = await getVersion(ref, version)
  if (!meta) throw new ValidationError(`버전 ${version} 을(를) 찾을 수 없습니다`)
  const e = await versionEdit(ref, version)
  if (!e) throw new ValidationError(`v${version} 에는 고정된 타임라인(timeline.json 의 edit)이 없어 내보낼 수 없습니다`)
  const tl = timelineOf(e)
  const resources = new Map((await listResources(ref)).map(r => [r.id, r]))
  const rasterizer = o.rasterizer === undefined ? defaultTextRasterizer() : o.rasterizer
  const work = await mkdtemp(join(tmpdir(), 'clipment-export-'))
  try {
    const tmpOut = join(work, 'export.mp4')
    const r = await renderTimelineFile(tl, tmpOut, {
      mode: 'final', rasterizer, longEdge: o.quality ? QUALITY_PRESETS[o.quality].longEdge : undefined,
      resolve: rid => { const res = resources.get(rid); return res ? resourceFile(ref, res) : null },
    })
    const p = await probe(tmpOut)
    const id = randomUUID()
    const dir = exportsDir(ref, version)
    await mkdir(dir, { recursive: true })
    const file = `${id}.mp4`
    // 영상 먼저(숨김 임시 이름 → rename), 정보 파일은 그 뒤 (§22.3)
    const tmpVideo = join(dir, `.${file}.tmp`)
    try { await copyFile(tmpOut, tmpVideo); await rename(tmpVideo, join(dir, file)) } catch (err) { await rm(tmpVideo, { force: true }); throw err }
    const info: ExportInfo = {
      schema: 1, id, version, file, bytes: statSync(join(dir, file)).size,
      width: p.width, height: p.height, fps: Math.round(p.fps * 100) / 100, duration: Math.round(p.duration * 1000) / 1000, codec: 'h264',
      ...(o.quality ? { quality: o.quality } : {}),
      ...(typeof e.rev === 'number' ? { rev: e.rev } : {}), ...(e.head === null || typeof e.head === 'string' ? { head: e.head } : {}),
      renderer: 'ffmpeg', machine: proposalMachine(), unsupported: r.unsupported.slice(0, 500),
      ...(o.requestId ? { requestId: o.requestId } : {}),
      created: new Date().toISOString(), author: o.author ?? agentName(), via: 'mac',
      ...(process.env.CLIPREV_AGENT_NAME?.trim() ? { authorName: process.env.CLIPREV_AGENT_NAME.trim().slice(0, 64) } : {}),
    }
    assertValid('export', info, `v${version} exports/${id}.json`)
    await atomicWriteReplace(join(dir, `${id}.json`), JSON.stringify(info, null, 2) + '\n')
    if (o.upload) {
      await writeUploadDesignation(projectDir(ref), {
        schema: 1, version, author: o.author ?? agentName(), via: 'mac', updated: new Date().toISOString(),
        ...(process.env.CLIPREV_AGENT_NAME?.trim() ? { authorName: process.env.CLIPREV_AGENT_NAME.trim().slice(0, 64) } : {}),
      })
    }
    await logProjectActivity(ref, { action: 'export', version, summary: `v${version} 내보내기 (${info.width}x${info.height}, ${(info.bytes / 1e6).toFixed(1)}MB${r.unsupported.length ? `, 지원 안 함 ${r.unsupported.length}건` : ''})` })
    return { info, path: join(dir, file), unsupported: r.unsupported }
  } finally { await rm(work, { recursive: true, force: true }) }
}

/**
 * 내보내기에 필요한 리소스 중 아직 내려받는 중(iCloud 자리표시자)인 것 (보이는 항목만, 내려받기 요청도 보냄).
 * 아예 없는 파일은 기다리지 않는다 — 렌더가 "리소스 없음"으로 보고한다.
 */
export async function missingResources(ref: string, version: number): Promise<string[]> {
  const e = await versionEdit(ref, version)
  if (!e) return []
  const resources = new Map((await listResources(ref)).map(r => [r.id, r]))
  const out = new Set<string>()
  for (const t of e.tracks) if (!t.hidden) for (const it of t.items) {
    if (it.hidden || typeof it.src !== 'string') continue
    const r = resources.get(it.src)
    if (!r || resourceFile(ref, r)) continue
    try { if (isPlaceholder(safeJoin(projectDir(ref), ...r.path.split('/')))) out.add(it.src) } catch { /* 이상한 경로는 기다리지 않음 */ }
  }
  return [...out].sort(cmp)
}

/**
 * 버전의 t 초 프레임(JPEG). 영상 없는 버전(§22.2)은 고정된 타임라인에서 그 시각 한 프레임만 합성하고(영역은 캔버스 기준),
 * 영상 버전은 preview.mp4 에서 뽑는다.
 */
export async function extractFrame(slug: string, version: number, t: number, opts: { regions?: Region[]; rasterizer?: TextRasterizer | null } = {}): Promise<Buffer> {
  const meta = await getVersion(slug, version)
  if (!meta) throw new ValidationError(`버전 ${version} 을(를) 찾을 수 없습니다`)
  if (!meta.live) return extractPreviewFrame(slug, version, t, opts)
  const e = await versionEdit(slug, version)
  if (!e) throw new ValidationError(`v${version} 의 timeline.json 이 아직 없거나 내려받는 중입니다 (영상 없는 버전)`)
  const resources = new Map((await listResources(slug)).map(r => [r.id, r]))
  const regions = opts.regions ?? []
  const r = await renderTimelineFrame(timelineOf(e), t, {
    rasterizer: opts.rasterizer === undefined ? defaultTextRasterizer() : opts.rasterizer,
    resolve: rid => { const res = resources.get(rid); return res ? resourceFile(slug, res) : null },
    postFilter: regions.length ? (w, h) => buildDrawboxFilter(regions, w, h) : undefined,
  })
  return r.jpg
}
