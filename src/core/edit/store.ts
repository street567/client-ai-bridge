// 편집 타임라인 파일 (SPEC §21): <프로젝트>/edit/{snapshots,ops,resources}/ — 모두 불변 파일, 누구나 씀.
// 맥은 쓰기 전에 스키마로 검증하고(§18), 폰이 쓴 파일은 관대하게 읽되 스키마에 안 맞으면 그 파일만 무시한다.
import { createHash, randomUUID } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { existsSync, realpathSync, statSync } from '../nfs.ts'
import { copyFile, mkdir, rename, rm } from 'node:fs/promises'
import { basename, extname, join, relative, sep } from 'node:path'
import { isId, projectDir, resolveProject, safeJoin, ValidationError } from '../paths.ts'
import { isPlaceholder } from '../fsutil.ts'
import { atomicWriteNew, listJsonStems, readJson, writeJsonNew } from '../transport/jsonio.ts'
import { assertValid, isValid } from '../validate.ts'
import { assertWorkspaceWritable } from '../contract.ts'
import { assertUnlocked, getProject, listVersions } from '../store.ts'
import { logProjectActivity, proposalMachine } from '../activity.ts'
import { agentName } from '../wait.ts'
import { probeMedia } from '../render/ffmpeg.ts'
import { readCaptured, type CaptureReader } from './captured.ts'
import { otioText, type OtioState } from './otio.ts'
import { applyEdits, editOrder, materializeTimeline, timelineDuration, type EditCanvas, type EditFile, type EditTimeline, type Materialized, type Op, type Snapshot } from './model.ts'

export const editDir = (ref: string) => safeJoin(projectDir(ref), 'edit')
const snapshotsDir = (ref: string) => join(editDir(ref), 'snapshots')
const opsDir = (ref: string) => join(editDir(ref), 'ops')
const resourcesMetaDir = (ref: string) => join(editDir(ref), 'resources')

/** 압축 기준 (§21.5): 남은 편집이 이만큼 쌓이면 접는다. 접는 것은 created 가 10분 지난 접두사만 */
export const COMPACT_MIN_PENDING = 50
export const COMPACT_MIN_AGE_MS = 10 * 60_000

export interface InvalidFile { file: string; reason: string }

async function readAll<T>(dir: string, kind: 'editSnapshot' | 'editOp', idOk: (s: string) => boolean): Promise<{ items: T[]; invalid: InvalidFile[] }> {
  const items: T[] = []
  const invalid: InvalidFile[] = []
  for (const stem of await listJsonStems(dir)) {
    if (!idOk(stem)) continue
    const j = await readJson(join(dir, stem + '.json'))
    if (j === null) continue // 내려받는 중이거나 쓰는 중
    if (!isValid(kind, j)) { invalid.push({ file: `${stem}.json`, reason: '계약 스키마에 맞지 않음' }); continue }
    if (j.id !== stem) { invalid.push({ file: `${stem}.json`, reason: '파일 이름과 id 가 다름' }); continue }
    items.push(j as T)
  }
  return { items, invalid }
}

export interface EditState extends Materialized {
  ref: string
  snapshots: Snapshot[]
  edits: EditFile[]
  invalidFiles: InvalidFile[]
  /** 아직 접히지 않은 편집 수 */
  pendingCount: number
  duration: number
}

/** edit/ 가 있는(스냅샷이 하나라도 있는) 프로젝트 = 편집 모델 프로젝트 */
export async function isEditProject(ref: string): Promise<boolean> {
  return (await listJsonStems(snapshotsDir(ref))).some(s => isId(s))
}

/** 현재 타임라인 (§21.4). 스냅샷이 없으면 null */
export async function loadEditState(ref: string, o: { head?: string | null } = {}): Promise<EditState | null> {
  resolveProject(ref)
  const snaps = await readAll<Snapshot>(snapshotsDir(ref), 'editSnapshot', isId)
  if (!snaps.items.length) return null
  const edits = await readAll<EditFile>(opsDir(ref), 'editOp', isId)
  const m = materializeTimeline(snaps.items, edits.items, { head: o.head })
  if (!m) return null
  return {
    ...m, ref, snapshots: snaps.items, edits: edits.items, invalidFiles: [...snaps.invalid, ...edits.invalid],
    pendingCount: m.applied.length, duration: timelineDuration(m.timeline),
  }
}

async function writable(ref: string, force?: boolean) {
  await assertWorkspaceWritable(resolveProject(ref).workspace.path)
  if (!force) await assertUnlocked(ref)
}
const deviceName = () => proposalMachine()

/** 첫 스냅샷(rev 0)을 만든다. 이미 있으면 그대로 둔다 */
export async function initTimeline(ref: string, canvas: EditCanvas, o: { force?: boolean; timeline?: Partial<EditTimeline> } = {}): Promise<EditState> {
  await writable(ref, o.force)
  const cur = await loadEditState(ref)
  if (cur) return cur
  const id = randomUUID()
  const snap: Snapshot = {
    schema: 1, id, rev: 0, parent: null, folded: [], created: new Date().toISOString(),
    author: agentName(), via: 'mac', device: deviceName(),
    timeline: { ...(o.timeline ?? {}), canvas, tracks: o.timeline?.tracks ?? [] } as EditTimeline,
  }
  await writeJsonNew(join(snapshotsDir(ref), id + '.json'), snap)
  await writeSnapshotOtio(ref, snap)
  await logProjectActivity(ref, { action: 'timeline_edit', summary: `편집 타임라인 시작 (${canvas.width}×${canvas.height} ${canvas.fps}fps)` })
  return (await loadEditState(ref))!
}

export interface WriteEditResult { edit: EditFile; state: EditState }

/**
 * 편집 묶음 하나를 쓴다 (불변 파일). 쓰기 전에 ① 스키마 검사 ② 현재 타임라인에 미리 적용해 보고
 * 건너뛰는 연산이 하나라도 있으면 거부한다(AI 는 고쳐 다시 호출). prev = 지금 head, baseRev = 지금 스냅샷 rev.
 */
export async function writeEdit(ref: string, ops: Op[], o: { note?: string; requestId?: string; force?: boolean; author?: string; authorName?: string } = {}): Promise<WriteEditResult> {
  await writable(ref, o.force)
  const cur = await loadEditState(ref)
  if (!cur) throw new ValidationError('편집 타임라인이 없습니다 — 먼저 canvas 를 주어 타임라인을 시작하세요 (timeline_apply 의 canvas)')
  if (!Array.isArray(ops) || !ops.length) throw new ValidationError('ops 가 비어 있습니다')
  // created: 지금 남은 편집의 마지막보다 반드시 뒤 (정렬 순서상 head 다음)
  let t = Date.now()
  for (const e of cur.edits) { const pt = Date.parse(e.created); if (Number.isFinite(pt) && pt >= t) t = pt + 1 }
  const edit: EditFile = {
    schema: 1, id: randomUUID(), created: new Date(t).toISOString(), author: o.author ?? agentName(), via: 'mac', device: deviceName(),
    baseRev: cur.rev, prev: [...cur.edits].sort(editOrder).at(-1)?.id ?? null, ops, // prev = 알고 있던 마지막 편집(접힌 것 포함)
    ...(o.authorName?.trim() ? { authorName: o.authorName.trim().slice(0, 64) } : {}),
    ...(o.requestId ? { requestId: o.requestId.slice(0, 64) } : {}),
    ...(o.note ? { note: o.note.slice(0, 500) } : {}),
  }
  assertValid('editOp', edit, '편집 묶음') // writeJsonNew 도 검증하지만, 미리 해서 자세한 이유를 돌려준다
  const trial = applyEdits(cur.timeline, [edit], [...cur.edits, edit])
  if (trial.skipped.length) {
    const why = trial.skipped.map(s => `ops[${s.index}] ${s.op}: ${s.reason}`).join('; ')
    throw new ValidationError(`적용할 수 없는 연산이 있어 쓰지 않았습니다 — ${why} (not_found=대상 없음, duplicate_id=같은 id, invalid_result=결과가 무효(end<=start 등), bad_path=경로 오류, bad_op=형식 오류, unknown_op=모르는 연산)`)
  }
  await writeJsonNew(join(opsDir(ref), edit.id + '.json'), edit)
  await logProjectActivity(ref, { action: 'timeline_edit', summary: `타임라인 편집 ${ops.length}개${o.note ? `: ${o.note}` : ''}` })
  return { edit, state: (await loadEditState(ref))! }
}

/**
 * 접기 (§21.5): 남은 편집이 minPending 이상이면, created 가 minAgeMs 지난 접두사를 새 스냅샷으로 접는다.
 * 아무 파일도 지우지 않는다. 접었으면 새 스냅샷, 아니면 null.
 */
export async function compactTimeline(ref: string, o: { minPending?: number; minAgeMs?: number; now?: number; force?: boolean } = {}): Promise<Snapshot | null> {
  const cur = await loadEditState(ref)
  if (!cur) return null
  const minPending = o.minPending ?? COMPACT_MIN_PENDING
  if (cur.pendingCount < minPending) return null
  await writable(ref, o.force)
  const cutoff = (o.now ?? Date.now()) - (o.minAgeMs ?? COMPACT_MIN_AGE_MS)
  const chosen = cur.snapshots.find(s => s.id === cur.snapshot)!
  const folded = new Set<string>()
  // 고른 스냅샷 사슬의 folded 를 다시 계산하지 않고, "남은 편집" 을 정렬 순서로 다시 구해 접두사만 취한다
  const appliedSet = new Set(cur.applied)
  const pending = cur.edits.filter(e => appliedSet.has(e.id)).sort(editOrder)
  const prefix: EditFile[] = []
  for (const e of pending) {
    const ct = Date.parse(e.created)
    if (!Number.isFinite(ct) || ct > cutoff) break
    prefix.push(e); folded.add(e.id)
  }
  if (!prefix.length) return null
  const r = applyEdits(chosen.timeline, prefix, cur.edits)
  const snap: Snapshot = {
    schema: 1, id: randomUUID(), rev: chosen.rev + 1, parent: chosen.id, folded: [...folded],
    created: new Date().toISOString(), author: agentName(), via: 'mac', device: deviceName(), timeline: r.timeline,
  }
  await writeJsonNew(join(snapshotsDir(ref), snap.id + '.json'), snap)
  await writeSnapshotOtio(ref, snap)
  await logProjectActivity(ref, { action: 'timeline_edit', summary: `타임라인 접기: 편집 ${prefix.length}개 → rev ${snap.rev}` })
  return snap
}

// ---------- 표준 타임라인 쌍둥이 (§23) ----------

/** 이 프로젝트의 리소스 정보·제목으로 만든 timeline.otio 텍스트 (스키마 검증 후). 마커(코멘트)는 넣지 않는다 */
export async function projectOtioText(ref: string, timeline: EditTimeline, state: OtioState): Promise<string> {
  const resources = await listResources(ref)
  const name = (await getProject(ref))?.title || resolveProject(ref).slug
  const text = otioText({ timeline, resources, name, state })
  assertValid('otio', JSON.parse(text), 'timeline.otio')
  return text
}

/** 스냅샷 .json 을 쓴 뒤 같은 이름의 .otio (선택 파일 — 실패해도 스냅샷은 그대로) */
async function writeSnapshotOtio(ref: string, snap: Snapshot): Promise<void> {
  try {
    await atomicWriteNew(join(snapshotsDir(ref), snap.id + '.otio'), await projectOtioText(ref, snap.timeline, { rev: snap.rev, snapshot: snap.id }))
  } catch { /* 선택 파일: 원본은 .json */ }
}

// ---------- 리소스 (§21.6) ----------

export interface Resource {
  schema: number; id: string; kind: string; path: string; name?: string; bytes?: number; hash?: string
  duration?: number; width?: number; height?: number; fps?: number; hasVideo?: boolean; hasAudio?: boolean
  created: string; captured?: string; author?: string; via?: string; note?: string; [k: string]: unknown
}
export const RESOURCE_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/

export async function listResources(ref: string): Promise<Resource[]> {
  resolveProject(ref)
  const dir = resourcesMetaDir(ref)
  const out: Resource[] = []
  for (const stem of await listJsonStems(dir)) {
    if (!RESOURCE_ID.test(stem)) continue
    const j = await readJson(join(dir, stem + '.json'))
    if (!j || j.id !== stem || !isValid('editResource', j)) continue
    out.push(j as Resource)
  }
  return out.sort((a, b) => (a.created < b.created ? -1 : a.created > b.created ? 1 : a.id < b.id ? -1 : 1))
}

/** 서버로 보낼 수 있는 공개 메타 = path·name 을 뺀 것 (§21.6) */
export function publicResource(r: Resource): Omit<Resource, 'path' | 'name'> {
  const { path: _p, name: _n, ...rest } = r
  return rest
}

/**
 * 리소스 실물의 절대 경로. 프로젝트 폴더 밖(.. 나 심볼릭 링크로 나가는 경우)은 거부.
 * 없거나 내려받는 중이면 null.
 */
export function resourceFile(ref: string, r: Pick<Resource, 'path'>): string | null {
  const dir = projectDir(ref)
  if (!isValid('editResource', { schema: 1, id: 'x', kind: 'other', path: r.path, created: 'xxxxxxxxxx' })) return null
  const p = safeJoin(dir, ...r.path.split('/'))
  if (isPlaceholder(p) || !existsSync(p)) return null
  try {
    const real = realpathSync(p), realDir = realpathSync(dir)
    if (real !== realDir && !real.startsWith(realDir + sep)) return null
  } catch { return null }
  return p
}

async function sha256(file: string): Promise<string> {
  const h = createHash('sha256')
  await new Promise<void>((res, rej) => { const s = createReadStream(file); s.on('data', d => h.update(d)); s.on('end', () => res()); s.on('error', rej) })
  return 'sha256:' + h.digest('hex')
}

const KIND_BY_EXT: Record<string, string> = {
  mp4: 'video', mov: 'video', m4v: 'video', mkv: 'video', webm: 'video',
  mp3: 'audio', m4a: 'audio', wav: 'audio', aac: 'audio', aif: 'audio', aiff: 'audio', flac: 'audio', ogg: 'audio',
  png: 'image', jpg: 'image', jpeg: 'image', heic: 'image', webp: 'image', gif: 'image',
  ttf: 'font', otf: 'font',
}
const randomSuffix = () => randomUUID().replace(/-/g, '').slice(0, 8)

export interface MediaProbe { duration?: number; width?: number; height?: number; fps?: number; hasVideo: boolean; hasAudio: boolean }
export type Prober = (file: string) => Promise<MediaProbe>

/**
 * 리소스 추가: 로컬 파일을 <프로젝트>/resources/ 로 복사(이미 프로젝트 안 resources/·versions/ 에 있으면 복사하지 않음)하고
 * edit/resources/<id>.json 을 쓴다. id 는 주지 않으면 "r-<무작위 8자>".
 */
export interface AddResourceOptions { id?: string; kind?: string; note?: string; force?: boolean; probe?: Prober; capture?: CaptureReader }

/**
 * 새 리소스의 created (§21.6 넣은 순서 = (created, id)): 지금, 단 이미 있는 리소스의 created 보다 반드시 1ms 뒤.
 * 여러 개를 한 번에 넣으면 넣은 순서대로 엄격히 증가한다.
 */
export function nextResourceCreated(known: readonly Pick<Resource, 'created'>[], now = Date.now()): string {
  let t = now
  for (const r of known) { const pt = Date.parse(r.created); if (Number.isFinite(pt) && pt >= t) t = pt + 1 }
  return new Date(t).toISOString()
}

/** 여러 파일을 주어진 순서대로 넣는다 (created 엄격 증가). 하나라도 실패하면 거기서 멈추고 오류 — 이미 넣은 것은 남는다 */
export async function addResources(ref: string, files: string[], o: Omit<AddResourceOptions, 'id'> = {}): Promise<Resource[]> {
  if (!files.length) throw new ValidationError('파일이 없습니다')
  const out: Resource[] = []
  for (const f of files) out.push(await addResource(ref, f, o))
  return out
}

export async function addResource(ref: string, file: string, o: AddResourceOptions = {}): Promise<Resource> {
  await writable(ref, o.force)
  if (!existsSync(file) || !statSync(file).isFile()) throw new ValidationError(`파일 없음: ${file}`)
  if (isPlaceholder(file)) throw new ValidationError(`아직 내려받는 중입니다: ${file}`)
  const id = o.id ?? `r-${randomSuffix()}`
  if (!RESOURCE_ID.test(id)) throw new ValidationError(`잘못된 리소스 id: ${id} ([A-Za-z0-9][A-Za-z0-9._-] 1~64자)`)
  const metaPath = join(resourcesMetaDir(ref), id + '.json')
  if (existsSync(metaPath)) throw new ValidationError(`이미 있는 리소스 id: ${id}`)
  const dir = projectDir(ref)
  let rel: string | null = null
  const realDir = realpathSync(dir)
  const realFile = realpathSync(file)
  if (realFile.startsWith(realDir + sep)) {
    const r = relative(realDir, realFile).split(sep).join('/')
    if (/^resources\/[^/]/.test(r) || /^versions\/v\d{3}\/[^/]+$/.test(r)) rel = r
  }
  if (!rel) {
    const ext = extname(file).toLowerCase()
    const stem = basename(file, extname(file)).replace(/[\/\\\0]/g, '_').slice(0, 80) || 'file'
    let name = `${stem}${ext}`
    const resDir = safeJoin(dir, 'resources')
    await mkdir(resDir, { recursive: true })
    if (existsSync(join(resDir, name))) name = `${stem}-${randomSuffix()}${ext}`
    const tmp = join(resDir, `.${name}.tmp`)
    await copyFile(file, tmp)
    try { await rename(tmp, join(resDir, name)) } catch (e) { await rm(tmp, { force: true }); throw e }
    rel = `resources/${name}`
  }
  const abs = safeJoin(dir, ...rel.split('/'))
  const ext = extname(abs).slice(1).toLowerCase()
  const kind = o.kind ?? KIND_BY_EXT[ext] ?? 'other'
  let pr: MediaProbe | null = null
  if (kind !== 'font' && kind !== 'other') pr = await (o.probe ?? defaultProbe)(abs).catch(() => null)
  // 촬영 시각: 원본 메타데이터에서만 (모르면 생략 — 파일 시각으로 지어내지 않음)
  const captured = kind === 'video' || kind === 'audio' || kind === 'image' ? await (o.capture ?? readCaptured)(abs, kind).catch(() => undefined) : undefined
  const res: Resource = {
    schema: 1, id, kind, path: rel, name: basename(abs), bytes: statSync(abs).size, hash: await sha256(abs),
    ...(pr?.duration !== undefined ? { duration: Math.round(pr.duration * 1000) / 1000 } : {}),
    ...(pr?.width ? { width: pr.width } : {}), ...(pr?.height ? { height: pr.height } : {}),
    ...(pr?.fps ? { fps: Math.round(pr.fps * 100) / 100 } : {}),
    ...(pr ? { hasVideo: pr.hasVideo, hasAudio: pr.hasAudio } : {}),
    created: nextResourceCreated(await listResources(ref)), ...(captured ? { captured } : {}), author: agentName(), via: 'mac',
    ...(o.note ? { note: o.note.slice(0, 500) } : {}),
  }
  await writeJsonNew(metaPath, res)
  await logProjectActivity(ref, { action: 'resource_add', summary: `리소스 추가 ${id} (${kind}, ${res.name})` })
  return res
}

const defaultProbe: Prober = async file => {
  const m = await probeMedia(file)
  return { duration: m.duration, ...(m.width ? { width: m.width, height: m.height } : {}), hasVideo: m.hasVideo, hasAudio: m.hasAudio }
}

/** 최신 버전 번호 (요청 version 등 참고용) */
export async function latestVersionNumber(ref: string): Promise<number> {
  const v = await listVersions(ref)
  return v.length ? v[v.length - 1]!.version : 0
}
