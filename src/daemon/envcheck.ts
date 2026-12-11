// 이 컴퓨터가 요청을 처리할 수 있는지 점검 (SPEC §20 문제 code). 데몬 상태 파일·자동 처리 실행 전 점검·clipment doctor 가 같이 쓴다.
// 바깥 세계(which·실행·파일·디스크)는 모두 EnvDeps 로 주입한다 — 시험은 실제 claude/ffmpeg/디스크에 기대지 않는다.
import { spawn } from 'node:child_process'
import { existsSync, readdirSync, statfsSync } from '../core/nfs.ts'
import { currentPlatform, isCloudPath, whichBin, type Platform } from '../core/platform.ts'
import type { Problem, ProblemCode } from '../core/status.ts'
import type { AutoRun } from './autorun.ts'

export interface EnvDeps {
  platform: Platform
  which(name: string): string | null
  exec(cmd: string, args: string[], timeoutMs: number): Promise<{ code: number | null; out: string }>
  exists(path: string): boolean
  /** 폴더 안을 읽을 수 있는지 (클라우드 연결 확인) */
  canList(path: string): boolean
  /** 남은 공간(바이트). 모르면 null */
  freeBytes(path: string): number | null
  isCloud(path: string): boolean
}

export function realEnvDeps(p: Platform = currentPlatform()): EnvDeps {
  return {
    platform: p,
    which: name => whichBin(name, p),
    exec: (cmd, args, timeoutMs) => new Promise(resolve => {
      let out = ''
      let done = false
      const finish = (code: number | null, extra = '') => { if (done) return; done = true; clearTimeout(t); resolve({ code, out: out + extra }) }
      let child: ReturnType<typeof spawn>
      try { child = spawn(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'] }) } catch (e) { return finish(null, String(e)) }
      const t = setTimeout(() => { try { child.kill('SIGKILL') } catch {} finish(null, '\n(시간 초과)') }, timeoutMs)
      const take = (d: Buffer) => { out = (out + d.toString('utf8')).slice(-16_000) }
      child.stdout?.on('data', take); child.stderr?.on('data', take)
      child.on('error', e => finish(null, `\n${e.message}`))
      child.on('close', code => finish(code))
    }),
    exists: existsSync,
    canList: path => { try { readdirSync(path); return true } catch { return false } },
    freeBytes: path => { try { const s = statfsSync(path); return Number(s.bavail) * Number(s.bsize) } catch { return null } },
    isCloud: path => isCloudPath(path, p),
  }
}

/** 이보다 적게 남으면 cloud_full (새 버전 영상 몇 개를 쓸 여유) */
export const LOW_SPACE_BYTES = 1024 ** 3

// ---------- 로그인 만료 감지 ----------

const LOGIN_PATTERNS = [
  /please run \/login/i, /not logged in/i, /invalid api key/i, /oauth token (has )?expired/i, /token (has )?expired/i,
  /authentication_error/i, /\b401\b[^\n]{0,80}(unauthori[sz]ed|authentication)/i, /login (is )?required/i, /credentials? (are |is )?(invalid|expired)/i,
]

/** 작업 출력에 로그인 만료·인증 실패 흔적이 있는지 */
export function detectLoginFailure(output: string): boolean {
  return LOGIN_PATTERNS.some(re => re.test(output))
}

/**
 * 작업 출력에서 본 로그인 실패를 기억한다. 상태 파일에는 claude_login 으로 보이지만, 실행 전 점검을 막지는 않는다
 * (다시 로그인한 뒤 다음 작업이 성공하면 지워진다 — 막으면 영영 확인할 길이 없다). 오래되면(기본 6시간) 잊는다.
 */
export class LoginMemo {
  private failedAt: number | null = null
  constructor(private ttlMs = 6 * 3600_000) {}
  noteFailure(now = Date.now()) { this.failedAt = now }
  clear() { this.failedAt = null }
  active(now = Date.now()): boolean {
    if (this.failedAt === null) return false
    if (now - this.failedAt > this.ttlMs) { this.failedAt = null; return false }
    return true
  }
}

// ---------- 문제 문구 ----------

export function problem(code: ProblemCode, detail?: string): Problem {
  const T: Record<ProblemCode, [string, string?]> = {
    claude_missing: ['이 컴퓨터에 Claude Code(claude)가 설치되어 있지 않습니다', '설치 안내(https://claude.com/claude-code)대로 Claude Code 를 설치한 뒤 터미널에서 claude 를 한 번 실행해 로그인하세요'],
    claude_login: ['Claude 로그인이 안 되어 있거나 만료되었습니다', '컴퓨터에서 터미널을 열고 claude 를 실행해 /login 으로 다시 로그인하세요'],
    codex_missing: ['자동 처리가 codex 로 설정됐는데 codex 가 설치되어 있지 않습니다', 'codex 를 설치하거나 clipment daemon config --auto-run claude 로 바꾸세요'],
    ffmpeg_missing: ['ffmpeg 가 없어 새 버전 영상을 만들 수 없습니다', '맥: brew install ffmpeg · 윈도우: winget install ffmpeg'],
    cloud_not_cloud: ['워크스페이스가 클라우드 저장소 폴더가 아닙니다 — 폰에서 영상을 볼 수 없을 수 있습니다', 'iCloud Drive·Google Drive 등 클라우드 폴더로 옮긴 뒤 clipment workspaces add 로 다시 등록하세요'],
    cloud_offline: ['클라우드 폴더에 접근할 수 없습니다', 'iCloud Drive·Google Drive 앱이 로그인·동기화 중인지 확인하고 폴더가 그대로 있는지 확인하세요'],
    cloud_full: ['저장 공간이 부족합니다', '컴퓨터 디스크나 클라우드 요금제 용량을 비우거나 늘리세요'],
    autorun_off: ['자동 처리가 꺼져 있습니다 (Claude 채널 세션이 처리 중이면 괜찮습니다)', '켜려면: clipment daemon config --auto-run claude'],
  }
  const [message, fix] = T[code]
  return { code, message: detail ? `${message} (${detail})` : message, ...(fix ? { fix } : {}) }
}

// ---------- 점검 ----------

/** claude auth status 로 로그인 여부 (빠르고 네트워크를 거의 쓰지 않음). 판단 못 하면 null */
export async function claudeLoggedIn(deps: EnvDeps): Promise<boolean | null> {
  const r = await deps.exec('claude', ['auth', 'status'], 15_000)
  const m = /\{[\s\S]*\}/.exec(r.out)
  if (m) { try { const j = JSON.parse(m[0]); if (typeof j.loggedIn === 'boolean') return j.loggedIn } catch {} }
  if (r.code !== 0 && /not logged in|logged out|please run \/login/i.test(r.out)) return false
  return null // 옛 claude(명령 없음)·알 수 없는 출력 → 문제로 보지 않음
}

/** 컴퓨터 전체에 걸린 문제 (AI 도구·ffmpeg·자동 처리) */
export async function checkGlobal(autoRun: AutoRun, deps: EnvDeps, memo?: LoginMemo, now = Date.now()): Promise<Problem[]> {
  const out: Problem[] = []
  if (autoRun === 'codex') {
    if (!deps.which('codex')) out.push(problem('codex_missing'))
  } else if (!deps.which('claude')) {
    out.push(problem('claude_missing'))
  } else {
    const li = await claudeLoggedIn(deps).catch(() => null)
    if (li === false) out.push(problem('claude_login'))
    else if (memo?.active(now)) out.push(problem('claude_login', '최근 작업에서 인증 실패'))
  }
  if (!deps.which('ffmpeg')) out.push(problem('ffmpeg_missing'))
  if (autoRun === 'off') out.push(problem('autorun_off'))
  return out
}

/** 워크스페이스 한 곳의 문제 (클라우드 폴더·연결·공간) */
export function checkWorkspace(path: string, deps: EnvDeps): Problem[] {
  const out: Problem[] = []
  if (!deps.exists(path) || !deps.canList(path)) return [problem('cloud_offline')]
  if (!deps.isCloud(path)) out.push(problem('cloud_not_cloud'))
  const free = deps.freeBytes(path)
  if (free !== null && free < LOW_SPACE_BYTES) out.push(problem('cloud_full', `남은 공간 ${(free / 1024 ** 2).toFixed(0)}MB`))
  return out
}

/** 실행 전 점검에서 AI 를 띄우지 않을 문제 (cloud_not_cloud 는 경고, autorun_off 는 정보) */
export const BLOCKING: readonly ProblemCode[] = ['claude_missing', 'claude_login', 'codex_missing', 'ffmpeg_missing', 'cloud_offline', 'cloud_full']

/**
 * 자동 처리 실행 전 점검. 막는 문제가 있으면 첫 문제를 돌려준다(없으면 null).
 * 로그인 기억(LoginMemo)만으로는 막지 않는다 — claude auth status 가 로그인 안 됨이라고 할 때만.
 */
export async function preflight(kind: Exclude<AutoRun, 'off'>, wsPath: string, deps: EnvDeps): Promise<Problem | null> {
  const probs = [...await checkGlobal(kind, deps), ...checkWorkspace(wsPath, deps)]
  return probs.find(p => BLOCKING.includes(p.code)) ?? null
}

/** 사람이 읽는 실패 문구: 이유 + 해결 방법 (progress message) */
export const failureMessage = (p: Problem) => `자동 처리를 시작하지 못했습니다: ${p.message}${p.fix ? ` — 해결: ${p.fix}` : ''}`

/** clipment doctor 출력 */
export function formatProblems(global: Problem[], perWs: { name: string; path: string; problems: Problem[] }[]): string {
  const L: string[] = []
  const line = (p: Problem) => `  - [${p.code}] ${p.message}${p.fix ? `\n      해결: ${p.fix}` : ''}`
  L.push(global.length ? '이 컴퓨터:' : '이 컴퓨터: 문제 없음')
  for (const p of global) L.push(line(p))
  for (const w of perWs) {
    L.push(`워크스페이스 ${w.name} (${w.path}): ${w.problems.length ? '' : '문제 없음'}`)
    for (const p of w.problems) L.push(line(p))
  }
  return L.join('\n')
}
