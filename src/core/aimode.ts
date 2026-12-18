// 라이트 모드 · 처리 주체 (SPEC §24, 계약 1.21): workspace.json 의 aiMode (auto | lite | mac).
// lite 워크스페이스의 요청은 맥이 가져가지 않는다 — 대기·채널 알림·재알림·자동 처리·미처리 집계에서 모두 뺀다(옛 앱이 써도).
// 맥은 aiMode 를 바꾸지 않는다(사람이 앱에서 정함). 판단 시점은 맥이 읽는 때.
import { existsSync } from './nfs.ts'
import { rm } from 'node:fs/promises'
import { join } from 'node:path'
import { isPlaceholder } from './fsutil.ts'
import { atomicWriteReplace, listNames, readJson, writeJsonNew } from './transport/jsonio.ts'
import { resolveProject, ValidationError } from './paths.ts'
import { assertWorkspaceWritable } from './contract.ts'
import { logProjectActivity } from './activity.ts'

export const AI_MODES = ['auto', 'lite', 'mac'] as const
export type AiMode = typeof AI_MODES[number]
/** 라이트(폰 → Gemini) 처리 결과의 작성자 값 (§24.4) */
export const LITE_AGENT = 'gemini-lite'
export const LITE_AUTHOR_NAME = 'Gemini Lite'

/** CLI·표시용 */
export const AI_MODE_LABEL: Record<AiMode, string> = { auto: '자동(맥 있으면 맥, 없으면 라이트)', lite: '라이트(폰, 맥은 요청 안 받음)', mac: '맥 전용' }

/** 없거나 모르는 값 = auto */
export const parseAiMode = (v: unknown): AiMode => ((AI_MODES as readonly unknown[]).includes(v) ? v as AiMode : 'auto')

export async function readWorkspaceAiMode(wsPath: string): Promise<AiMode> {
  return parseAiMode((await readJson(join(wsPath, 'workspace.json')))?.aiMode)
}

/** 맥이 이 워크스페이스의 requests/ 를 가져가는가 */
export const macHandlesRequests = (mode: AiMode) => mode !== 'lite'

/** 맥이 요청을 처리하는 워크스페이스인가 (workspace.json 을 읽음) */
export async function macHandlesWorkspace(wsPath: string): Promise<boolean> {
  return macHandlesRequests(await readWorkspaceAiMode(wsPath))
}

export interface StatusLike { updated?: unknown; heartbeatSec?: unknown; problems?: unknown }
const BLOCKING = new Set(['claude_login', 'claude_missing'])

/**
 * 처리 주체 (§24.2, 순수 — spec/conformance/ai-mode.json 과 같아야 함). 앱이 정하는 규칙이며 맥은 표시·시험용으로 같은 규칙을 갖는다.
 * auto: §20 상태 중 heartbeatSec×3 이내(경계 포함)이고 claude_login·claude_missing 이 없는 파일이 하나라도 있으면 mac, 아니면 lite.
 */
export function pickProcessor(aiMode: unknown, statuses: readonly StatusLike[], now: number): { processor: 'mac' | 'lite'; macHandlesRequests: boolean } {
  const mode = parseAiMode(aiMode)
  if (mode === 'lite') return { processor: 'lite', macHandlesRequests: false }
  if (mode === 'mac') return { processor: 'mac', macHandlesRequests: true }
  const alive = statuses.some(s => {
    const t = typeof s.updated === 'string' ? Date.parse(s.updated) : NaN
    const hb = typeof s.heartbeatSec === 'number' && s.heartbeatSec > 0 ? s.heartbeatSec : 300
    if (!Number.isFinite(t) || now - t > hb * 3 * 1000) return false
    const probs = Array.isArray(s.problems) ? s.problems : []
    return !probs.some(p => p && typeof p === 'object' && BLOCKING.has((p as { code?: string }).code ?? ''))
  })
  return { processor: alive ? 'mac' : 'lite', macHandlesRequests: true }
}

// ---------- 프로젝트 처리 주체 고정 (SPEC §25, 계약 1.22): <프로젝트>/ai.json > 워크스페이스 > 기록 > auto ----------

export type AiSource = 'project' | 'workspace' | 'history' | 'auto'
export interface ResolvedAiMode { aiMode: AiMode; source: AiSource; macHandlesRequests: boolean }
export interface AiHistory {
  versions?: readonly { file?: unknown; live?: unknown; by?: unknown }[]
  replies?: readonly { author?: unknown; kind?: unknown }[]
  edits?: readonly { author?: unknown; via?: unknown }[]
}
export const PROJECT_AI_FILE = 'ai.json'
export const AI_SOURCE_LABEL: Record<AiSource, string> = { project: '프로젝트 지정', workspace: '워크스페이스', history: '기록', auto: '자동' }

const fixed = (v: unknown): 'mac' | 'lite' | null => (v === 'mac' || v === 'lite' ? v : null)

/** 폰이 게시한 버전 표시 (계약 1.24: by "phone", 1.23 빌드는 "app"). by 가 없으면 폰이 아니다 */
const PHONE_BY = new Set(['phone', 'app'])

/** 맥 기록 = 영상 버전(file 있고 live 없음) · 폰이 게시하지 않은 영상 없는 버전(live 있고 by 가 phone/app 아님) · user/gemini-lite 가 아닌 답글 · via mac 편집. 라이트 기록 = gemini-lite 답글·편집 */
export function historyMode(h: AiHistory): 'mac' | 'lite' | null {
  const mac = (h.versions ?? []).some(v => (typeof v.file === 'string' && v.file !== '' && !v.live) || (!!v.live && !PHONE_BY.has(String(v.by ?? ''))))
    || (h.replies ?? []).some(r => typeof r.author === 'string' && r.author !== '' && r.author !== 'user' && r.author !== LITE_AGENT)
    || (h.edits ?? []).some(e => e.via === 'mac')
  if (mac) return 'mac'
  const lite = (h.replies ?? []).some(r => r.author === LITE_AGENT) || (h.edits ?? []).some(e => e.author === LITE_AGENT)
  return lite ? 'lite' : null
}

/** 순수 결정 (§25.2 — spec/conformance/project-ai-mode.json 과 같아야 함) */
export function resolveProjectAiMode(project: unknown, workspace: unknown, history: AiHistory): ResolvedAiMode {
  const done = (aiMode: AiMode, source: AiSource): ResolvedAiMode => ({ aiMode, source, macHandlesRequests: aiMode !== 'lite' })
  const p = fixed(project)
  if (p) return done(p, 'project')
  const w = fixed(workspace)
  if (w) return done(w, 'workspace')
  const h = historyMode(history)
  if (h) return done(h, 'history')
  return done('auto', 'auto')
}

/** ai.json 의 aiMode (없음·깨짐·모르는 값·자리표시자 = null) */
export async function readProjectAiFile(projectDirPath: string): Promise<'mac' | 'lite' | null> {
  const file = join(projectDirPath, PROJECT_AI_FILE)
  if (isPlaceholder(file)) return null
  return fixed((await readJson(file))?.aiMode)
}

async function jsonFiles(dir: string): Promise<string[]> {
  try { return (await listNames(dir)).filter(n => n.endsWith('.json') && !n.startsWith('.')).map(n => join(dir, n)) } catch { return [] }
}

/** 프로젝트 기록 (버전 meta·답글·편집 묶음·스냅샷의 작성자). 맥 기록을 찾으면 거기서 멈춘다 */
export async function readAiHistory(projectDirPath: string): Promise<AiHistory> {
  const versions: { file?: unknown; live?: unknown; by?: unknown }[] = []
  for (const v of await readdirSafe(join(projectDirPath, 'versions'))) {
    if (!/^v\d{3,}$/.test(v)) continue
    const m = await readJson(join(projectDirPath, 'versions', v, 'meta.json'))
    if (m) versions.push({ file: m.file, live: m.live, by: m.by })
  }
  if (historyMode({ versions }) === 'mac') return { versions }
  const replies: { author?: unknown; kind?: unknown }[] = []
  for (const c of await readdirSafe(join(projectDirPath, 'replies'))) {
    if (c.startsWith('.')) continue
    for (const f of await jsonFiles(join(projectDirPath, 'replies', c))) { const r = await readJson(f); if (r) replies.push({ author: r.author, kind: r.kind }) }
  }
  if (historyMode({ replies }) === 'mac') return { versions, replies }
  const edits: { author?: unknown; via?: unknown }[] = []
  for (const sub of ['ops', 'snapshots']) for (const f of await jsonFiles(join(projectDirPath, 'edit', sub))) { const e = await readJson(f); if (e) edits.push({ author: e.author, via: e.via }) }
  return { versions, replies, edits }
}
async function readdirSafe(dir: string): Promise<string[]> { try { return await listNames(dir) } catch { return [] } }

/** 프로젝트 처리 주체 (§25.2). ref = "<워크스페이스>/<프로젝트>" 또는 유일한 프로젝트 이름 */
export async function projectAiMode(ref: string): Promise<ResolvedAiMode> {
  const r = resolveProject(ref)
  const [p, w] = await Promise.all([readProjectAiFile(r.dir), readWorkspaceAiMode(r.workspace.path)])
  if (p || w !== 'auto') return resolveProjectAiMode(p, w, {})
  return resolveProjectAiMode(null, w, await readAiHistory(r.dir))
}

/**
 * 프로젝트를 만들 때 ai.json 을 가장 먼저 쓴다 (SPEC §25.6, 계약 1.24) — 맥이 만든(사람이 승인한 제안) 프로젝트는 mac 으로 고정.
 * 이미 있으면 건드리지 않는다(반쯤 만들어진 폴더 재시도·사람이 정한 값 보존). 스키마 검증은 writeJsonNew 가 한다.
 * 만든 쪽이 `initProject` 하나뿐이라 다른 경로에서 쓰지 않는다 (AI 가 임의로 쓰는 도구는 없음).
 */
export async function writeProjectAiOnCreate(projectDirPath: string, mode: 'mac' | 'lite' = 'mac'): Promise<boolean> {
  const file = join(projectDirPath, PROJECT_AI_FILE)
  if (existsSync(file)) return false
  await writeJsonNew(file, { schema: 1, aiMode: mode, set: new Date().toISOString(), by: 'mac' })
  return true
}

/**
 * 사람의 CLI 명령으로만 ai.json 을 쓴다 (by: "mac"). null = 해제(파일 삭제). AI 도구로 노출하지 않는다.
 */
export async function setProjectAiMode(ref: string, mode: 'mac' | 'lite' | null, o: { authorName?: string } = {}): Promise<ResolvedAiMode> {
  const r = resolveProject(ref)
  await assertWorkspaceWritable(r.workspace.path)
  const file = join(r.dir, PROJECT_AI_FILE)
  if (mode === null) await rm(file, { force: true })
  else {
    if (!fixed(mode)) throw new ValidationError(`잘못된 처리 방식: ${mode} (mac|lite)`)
    const body = { schema: 1, aiMode: mode, set: new Date().toISOString(), by: 'mac', ...(o.authorName?.trim() ? { authorName: o.authorName.trim().slice(0, 64) } : {}) }
    await atomicWriteReplace(file, JSON.stringify(body, null, 2) + '\n')
  }
  await logProjectActivity(ref, { action: 'ai_mode', summary: mode ? `처리 방식 고정: ${mode}` : '처리 방식 고정 해제' }).catch(() => {})
  return projectAiMode(ref)
}

/** 표시용: 값·출처만 (읽지 못하면 auto) */
export async function projectAiModeInfo(ref: string): Promise<{ aiMode: AiMode; source: AiSource }> {
  try { const m = await projectAiMode(ref); return { aiMode: m.aiMode, source: m.source } } catch { return { aiMode: 'auto', source: 'auto' } }
}
