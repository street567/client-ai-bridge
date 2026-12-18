// 컴퓨터 상태 (SPEC §20): <워크스페이스>/.clipment/status/<machine>.json — 이 컴퓨터만 고쳐 쓰는 파일.
// 데몬이 시작 때와 heartbeatSec 마다 다시 써서 폰이 "연결됨 / 꺼져 있음 / 로그인 필요"와 문제·해결 방법을 보여 준다.
import { join } from 'node:path'
import { machineFileName, proposalMachine } from './activity.ts'
import { readWorkspaceContract } from './contract.ts'
import { readJson, writeInPlace } from './transport/jsonio.ts'
import { assertValid } from './validate.ts'
import { PLUGIN_VERSION } from './version.ts'

/** §20 문제 code. 앱은 모르는 code 면 message 를 그대로 보여 준다. */
export const PROBLEM_CODES = [
  'claude_missing', 'claude_login', 'codex_missing', 'ffmpeg_missing',
  'cloud_not_cloud', 'cloud_offline', 'cloud_full', 'autorun_off',
] as const
export type ProblemCode = (typeof PROBLEM_CODES)[number]
/** progress failed 의 code (§2): 문제 code + 시간 초과·작업 중 오류 */
export type FailureCode = ProblemCode | 'timeout' | 'job_error'

export interface Problem { code: ProblemCode; message: string; fix?: string }

export interface ComputerStatus {
  schema: 1; machine: string; updated: string; heartbeatSec: number
  autoRun: 'off' | 'claude' | 'codex'; agentVersion: string; problems: Problem[]
}

export const statusFile = (wsPath: string, machine = proposalMachine()) => join(wsPath, '.clipment', 'status', `${machineFileName(machine)}.json`)

/**
 * 상태 파일을 쓴다(내용이 같아도 updated 갱신을 위해 다시 쓴다). 제자리 덮어쓰기 — rename 은 구글 드라이브에서 파일 id 가 바뀐다(fsutil.writeInPlace). 쓰기 전에 스키마로 검증하고(§18), 읽기 전용(더 새 MAJOR) 워크스페이스는 건드리지 않는다.
 * 쓴 내용을 돌려준다(건너뛰었으면 null).
 */
export async function writeComputerStatus(
  wsPath: string, o: { autoRun: ComputerStatus['autoRun']; heartbeatSec: number; problems: Problem[]; machine?: string; now?: Date },
): Promise<ComputerStatus | null> {
  if ((await readWorkspaceContract(wsPath)).readOnly) return null
  const machine = o.machine ?? proposalMachine()
  const st: ComputerStatus = {
    schema: 1, machine, updated: (o.now ?? new Date()).toISOString(), heartbeatSec: Math.round(o.heartbeatSec),
    autoRun: o.autoRun, agentVersion: PLUGIN_VERSION,
    problems: o.problems.map(p => ({ code: p.code, message: p.message.slice(0, 500), ...(p.fix ? { fix: p.fix.slice(0, 500) } : {}) })),
  }
  assertValid('status', st, 'status/' + machineFileName(machine) + '.json')
  // 내용(updated 제외)이 같고 마지막으로 쓴 지 heartbeat 의 절반이 안 됐으면 다시 쓰지 않는다 (쓰는 양 줄이기)
  const prev = await readJson(statusFile(wsPath, machine)).catch(() => null)
  if (prev && typeof prev.updated === 'string') {
    const { updated: _a, ...a } = prev, { updated: _b, ...b } = st
    const age = (o.now ?? new Date()).getTime() - Date.parse(prev.updated)
    if (JSON.stringify(a) === JSON.stringify(b) && age >= 0 && age < st.heartbeatSec * 500) return prev as ComputerStatus
  }
  await writeInPlace(statusFile(wsPath, machine), JSON.stringify(st, null, 2) + '\n')
  return st
}

/** 앱 판정 규칙(§20)을 맥에서도 같은 방식으로 계산 (doctor 출력·시험용) */
export function judgeStatuses(list: Pick<ComputerStatus, 'updated' | 'heartbeatSec' | 'problems'>[], now = Date.now()):
  'not_connected' | 'off' | 'connected' | 'login_needed' | 'setup_needed' {
  if (!list.length) return 'not_connected'
  const fresh = list.filter(s => { const t = Date.parse(s.updated); return Number.isFinite(t) && now - t <= s.heartbeatSec * 3 * 1000 })
  if (!fresh.length) return 'off'
  const codes = new Set(fresh.flatMap(s => s.problems.map(p => p.code)))
  if (codes.has('claude_login')) return 'login_needed'
  if (codes.has('claude_missing')) return 'setup_needed'
  return 'connected'
}
