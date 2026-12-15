// AI 활동 기록 + 플러그인 버전 표시 (SPEC §18). 맥의 CLI·MCP·데몬이 쓰기 작업마다 스스로 남긴다 (지침이 아니라 도구가 강제).
//   <워크스페이스>/.clipment/activity/<machine>.jsonl   줄 단위로 덧붙이기만 (이 기기만 씀)
//   <워크스페이스>/.clipment/agents/<machine>.json       플러그인 버전 (이 기기만 씀, 고쳐 쓰기)
import { appendFile, mkdir, rename, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { readWorkspaceContract, CONTRACT_STAMP } from './contract.ts'
import { readJson, writeInPlace } from './transport/jsonio.ts'
import { resolveProject } from './paths.ts'
import { assertValid } from './validate.ts'
import { PLUGIN_AGENT_ID, PLUGIN_VERSION } from './version.ts'
import { hostname } from 'node:os'
import { resolveMachineName } from '../kanban/core/lane.ts'

/** 이 컴퓨터의 이름 (CLIPMENT_MACHINE > 칸반과 같은 규칙) */
export function proposalMachine(): string {
  return process.env.CLIPMENT_MACHINE?.trim() || resolveMachineName(undefined, undefined, hostname).name
}
const agentName = () => process.env.CLIPREV_AGENT?.trim() || 'claude' // wait.ts 의 agentName 과 같은 규칙 (순환 import 피함)

/** 이 크기를 넘으면 현재 파일을 날짜 붙은 이름으로 옮기고 새로 시작한다 (지우지 않음; 앱은 최근 파일들만 읽음) */
export const ROTATE_BYTES = 512 * 1024
export const MAX_LINE_BYTES = 2000

/** 기기 이름 → 파일 이름 (`[\p{L}\p{N}_-]` 밖은 `-`, 앞뒤 `-` 제거, 64자, 비면 mac) */
export function machineFileName(machine: string): string {
  const s = machine.normalize('NFC').replace(/[^\p{L}\p{N}_-]+/gu, '-').replace(/^-+|-+$/g, '').slice(0, 64).replace(/^-+|-+$/g, '')
  return s || 'mac'
}
export const activityFile = (wsPath: string, machine = proposalMachine()) => join(wsPath, '.clipment', 'activity', `${machineFileName(machine)}.jsonl`)
export const agentInfoFile = (wsPath: string, machine = proposalMachine()) => join(wsPath, '.clipment', 'agents', `${machineFileName(machine)}.json`)

export interface ActivityInput { action: string; summary: string; project?: string; version?: number; agent?: string; session?: string; machine?: string; now?: Date }

const clean = (s: string, max: number) => s.replace(/[\u0000-\u001f\u007f\u2028\u2029]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max)

function lineFor(input: ActivityInput): Record<string, unknown> {
  const session = clean(input.session ?? process.env.CLIPMENT_SESSION_ID ?? process.env.CLIPREV_SESSION ?? '', 128)
  let summary = clean(input.summary, 380) || input.action
  const line = {
    at: (input.now ?? new Date()).toISOString(),
    machine: clean(input.machine ?? proposalMachine(), 64) || 'computer',
    agent: clean(input.agent ?? agentName(), 64) || 'claude',
    ...(session ? { session } : {}),
    action: input.action,
    ...(input.project ? { project: input.project } : {}),
    ...(input.version !== undefined ? { version: input.version } : {}),
    summary,
  }
  while (Buffer.byteLength(JSON.stringify(line)) > MAX_LINE_BYTES && summary.length > 20) { summary = summary.slice(0, Math.floor(summary.length * 0.8)); line.summary = summary }
  return line
}

const touched = new Set<string>()
/** 플러그인 버전 파일을 이 워크스페이스에 맞춰 둔다 (버전·계약이 같으면 쓰지 않는다). 읽기 전용 워크스페이스는 건드리지 않음. */
export async function touchAgentInfo(wsPath: string, o: { machine?: string; force?: boolean } = {}): Promise<boolean> {
  const machine = o.machine ?? proposalMachine()
  const key = `${wsPath}|${machine}|${PLUGIN_VERSION}`
  if (!o.force && touched.has(key)) return false
  if ((await readWorkspaceContract(wsPath)).readOnly) return false
  const file = agentInfoFile(wsPath, machine)
  const cur = await readJson(file)
  touched.add(key)
  if (cur && cur.version === PLUGIN_VERSION && cur.contract === CONTRACT_STAMP && cur.machine === machine) return false
  const info = { schema: 1, machine, agent: PLUGIN_AGENT_ID, version: PLUGIN_VERSION, contract: CONTRACT_STAMP, updated: new Date().toISOString() }
  assertValid('agentInfo', info, 'agents/' + machineFileName(machine) + '.json')
  // 제자리 덮어쓰기(구글 드라이브에서 파일 id 유지), 바이트가 같으면 쓰지 않음
  return await writeInPlace(file, JSON.stringify(info, null, 2) + '\n', { skipUnchanged: true })
}

/**
 * 활동 한 줄을 덧붙인다. 이미 끝난 쓰기 작업 뒤에 부르므로 기록 실패가 작업을 되돌리지는 않는다(stderr 로 알림).
 * 스키마에 맞지 않는 줄은 쓰지 않는다. 읽기 전용(더 새 MAJOR) 워크스페이스에는 쓰지 않는다.
 */
export async function logActivity(wsPath: string, input: ActivityInput): Promise<boolean> {
  try {
    if ((await readWorkspaceContract(wsPath)).readOnly) return false
    const line = lineFor(input)
    assertValid('activity', line, 'activity 줄')
    const file = activityFile(wsPath, line.machine as string)
    await mkdir(join(wsPath, '.clipment', 'activity'), { recursive: true })
    const size = await stat(file).then(s => s.size, () => 0)
    if (size > ROTATE_BYTES) {
      const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14)
      await rename(file, file.replace(/\.jsonl$/, `-${stamp}.jsonl`)).catch(() => {})
    }
    await appendFile(file, JSON.stringify(line) + '\n')
    await touchAgentInfo(wsPath, { machine: line.machine as string }).catch(e => process.stderr.write(`clipment: 버전 파일 쓰기 실패: ${e}\n`))
    return true
  } catch (e) {
    process.stderr.write(`clipment: 활동 기록 실패(작업은 완료됨): ${e instanceof Error ? e.message : e}\n`)
    return false
  }
}

/** 프로젝트 참조("워크스페이스/슬러그")로 그 워크스페이스에 기록 */
export async function logProjectActivity(ref: string, input: Omit<ActivityInput, 'project'>): Promise<boolean> {
  try {
    const { slug, workspace } = resolveProject(ref, { allowMissing: true })
    return await logActivity(workspace.path, { ...input, project: slug })
  } catch (e) {
    process.stderr.write(`clipment: 활동 기록 실패: ${e instanceof Error ? e.message : e}\n`)
    return false
  }
}
