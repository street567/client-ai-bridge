// 라이트 모드 · 처리 주체 (SPEC §24, 계약 1.21): workspace.json 의 aiMode (auto | lite | mac).
// lite 워크스페이스의 요청은 맥이 가져가지 않는다 — 대기·채널 알림·재알림·자동 처리·미처리 집계에서 모두 뺀다(옛 앱이 써도).
// 맥은 aiMode 를 바꾸지 않는다(사람이 앱에서 정함). 판단 시점은 맥이 읽는 때.
import { join } from 'node:path'
import { readJson } from './fsutil.ts'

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
