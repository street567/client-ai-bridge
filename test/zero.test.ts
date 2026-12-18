// 제로 터미널 1단계(+2단계 준비): 컴퓨터 상태(SPEC §20), 실행 전 점검, 클라우드 폴더 강제, 플랫폼 계층
import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  addWorkspace, assertValid, binDirs, cloudRoots, defaultClipmentHome, defaultTtsEngineFor, findBin, initProject, isCloudPath, judgeStatuses, listProgress,
  notifierKindFor, pendingRequests, resolveTtsEngineName, serviceKindFor, statusFile, whichBin, writeComputerStatus, type Platform,
} from '../src/core/index.ts'
import { sapiArgs } from '../src/core/tts.ts'
import { AUTO_TYPES, buildPrompt, runJob } from '../src/daemon/autorun.ts'
import { checkGlobal, checkWorkspace, claudeLoggedIn, detectLoginFailure, LoginMemo, preflight, problem } from '../src/daemon/envcheck.ts'
import { Daemon, heartbeatSecOf } from '../src/daemon/daemon.ts'
import { DEFAULT_CONFIG, loadDaemonConfig, type DaemonConfig } from '../src/daemon/config.ts'
import { Logger } from '../src/daemon/util.ts'
import { platformNotifier, powershellNotifyArgs } from '../src/daemon/notify.ts'
import { serviceBackend, UnsupportedServiceError } from '../src/daemon/service.ts'
import type { Runner } from '../src/daemon/runner.ts'
import { appWrite, fakeEnv, iso, tempRoot, uid } from './helpers.ts'

const saved = { ...process.env }
let home: string
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'clipment-zero-'))
  process.env.CLIPMENT_HOME = home
  process.env.CLIPMENT_DAEMON_CONFIG = join(home, 'daemon.json')
  process.env.CLIPMENT_MACHINE = 'Test Mac'
})
afterEach(() => { process.env = { ...saved } })

const mac: Platform = { os: 'darwin', home: '/Users/t', env: {} }
const win: Platform = { os: 'win32', home: 'C:\\Users\\t', env: { LOCALAPPDATA: 'C:\\Users\\t\\AppData\\Local', OneDrive: 'C:\\Users\\t\\OneDrive', PATH: 'C:\\bin' } }
const id = (s: string) => s

describe('플랫폼 계층', () => {
  test('클라우드 폴더 판정 (맥)', () => {
    expect(isCloudPath('/Users/t/Library/Mobile Documents/com~apple~CloudDocs/ClipReview', mac, id)).toBe(true)
    expect(isCloudPath('/Users/t/Library/CloudStorage/GoogleDrive-a@b.com/My Drive/x', mac, id)).toBe(true)
    expect(isCloudPath('/Users/t/Movies/ClipReview', mac, id)).toBe(false)
    expect(isCloudPath('/Users/t/Library/Mobile DocumentsX/y', mac, id)).toBe(false)
    // 심볼릭 링크는 실제 경로로
    expect(isCloudPath('/Users/t/iCloud/ClipReview', mac, p => p.replace('/Users/t/iCloud', '/Users/t/Library/Mobile Documents/com~apple~CloudDocs'))).toBe(true)
  })
  test('클라우드 폴더 판정 (윈도우)', () => {
    expect(isCloudPath('C:\\Users\\t\\OneDrive\\ClipReview', win, id)).toBe(true)
    expect(isCloudPath('c:/users/t/dropbox/clip', win, id)).toBe(true)
    expect(isCloudPath('G:\\My Drive\\ClipReview', win, id)).toBe(true)
    expect(isCloudPath('G:\\내 드라이브', win, id)).toBe(true)
    expect(isCloudPath('D:\\Videos\\clip', win, id)).toBe(false)
    expect(cloudRoots(win).some(r => r.provider === 'icloud')).toBe(true)
  })
  test('ffmpeg 찾기: 맥은 예전 폴더 그대로, 윈도우는 .exe 와 winget/scoop/choco', () => {
    expect(binDirs(mac)).toEqual(['/opt/homebrew/bin', '/usr/local/bin'])
    expect(findBin('ffmpeg', mac, f => f === '/usr/local/bin/ffmpeg')).toBe('/usr/local/bin/ffmpeg')
    expect(findBin('ffmpeg', mac, () => false)).toBe('ffmpeg')
    const wf = 'C:\\Users\\t\\AppData\\Local\\Microsoft\\WinGet\\Links\\ffmpeg.exe'
    expect(findBin('ffmpeg', win, f => f === wf)).toBe(wf)
    expect(whichBin('claude', win, f => f === 'C:\\bin\\claude.cmd')).toBe('C:\\bin\\claude.cmd')
    expect(whichBin('nope', win, () => false)).toBeNull()
  })
  test('음성·알림·서비스·홈 분기', () => {
    expect(defaultTtsEngineFor(mac)).toBe('say'); expect(defaultTtsEngineFor(win)).toBe('sapi')
    expect(resolveTtsEngineName('', mac)).toBe('say'); expect(resolveTtsEngineName('', win)).toBe('sapi')
    expect(notifierKindFor(mac)).toBe('osascript'); expect(notifierKindFor(win)).toBe('powershell')
    expect(serviceKindFor(mac)).toBe('launchd'); expect(serviceKindFor(win)).toBe('schtasks')
    expect(defaultClipmentHome(mac)).toBe('/Users/t/.clipment')
    expect(defaultClipmentHome(win)).toBe('C:\\Users\\t\\AppData\\Local\\Clipment')
  })
  test('SAPI 인자: 텍스트는 파일로, 작은따옴표 이스케이프', () => {
    const a = sapiArgs("C:\\t\\it's.txt", 'C:\\t\\v.wav', 'ko')
    expect(a.slice(0, 4)).toEqual(['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass'])
    expect(a[5]).toContain("'C:\\t\\it''s.txt'")
    expect(a[5]).toContain("'ko-KR'")
    expect(sapiArgs('t', 'w', 'en', 'Microsoft Zira')[5]).toContain("SelectVoice('Microsoft Zira')")
  })
  test('윈도우 알림은 powershell, 맥은 osascript', async () => {
    const calls: string[] = []
    const run: Runner = async (cmd) => { calls.push(cmd); return { code: 0, signal: null, timedOut: false, output: '' } }
    await platformNotifier(run, win)('제목', "본문 it's"); await platformNotifier(run, mac)('a', 'b')
    expect(calls).toEqual(['powershell.exe', 'osascript'])
    expect(powershellNotifyArgs('t', "it's\nx")[5]).toContain("'it''s x'")
  })
  test('윈도우 서비스 백엔드는 지원하지 않는다고 분명히 알림', () => {
    const b = serviceBackend(win)
    expect(b.supported).toBe(false)
    expect(b.unsupportedMessage).toContain('윈도우')
    expect(() => b.install({ bun: 'b', cli: 'c' })).toThrow(UnsupportedServiceError)
    expect(b.status().installed).toBe(false)
    expect(serviceBackend(mac).supported).toBe(true)
  })
})

describe('환경 점검', () => {
  test('claude 설치·로그인, codex, ffmpeg, autorun_off', async () => {
    const codes = async (autoRun: DaemonConfig['autoRun'], env = fakeEnv(), memo?: LoginMemo) => (await checkGlobal(autoRun, env, memo)).map(p => p.code)
    expect(await codes('claude')).toEqual([])
    expect(await codes('off')).toEqual(['autorun_off'])
    expect(await codes('claude', fakeEnv({ missing: ['claude', 'ffmpeg'] }))).toEqual(['claude_missing', 'ffmpeg_missing'])
    expect(await codes('claude', fakeEnv({ loggedIn: false }))).toEqual(['claude_login'])
    expect(await codes('claude', fakeEnv({ loggedIn: null }))).toEqual([]) // 판단 못 하면 문제로 보지 않음
    expect(await codes('codex', fakeEnv({ missing: ['codex', 'claude'] }))).toEqual(['codex_missing'])
    const memo = new LoginMemo(); memo.noteFailure()
    expect(await codes('claude', fakeEnv(), memo)).toEqual(['claude_login'])
    memo.clear()
    expect(await codes('claude', fakeEnv(), memo)).toEqual([])
    const old = new LoginMemo(1000); old.noteFailure(0)
    expect(old.active(5000)).toBe(false)
  })
  test('claude auth status 출력 해석', async () => {
    const e = (code: number, out: string) => fakeEnv({ exec: async () => ({ code, out }) })
    expect(await claudeLoggedIn(e(0, '{\n "loggedIn": true }'))).toBe(true)
    expect(await claudeLoggedIn(e(1, '{"loggedIn": false}'))).toBe(false)
    expect(await claudeLoggedIn(e(1, 'Not logged in. Please run /login'))).toBe(false)
    expect(await claudeLoggedIn(e(1, "error: unknown command 'auth'"))).toBeNull()
  })
  test('워크스페이스: 클라우드 아님 경고 / 접근 불가 / 공간 부족', () => {
    expect(checkWorkspace('/x', fakeEnv()).length).toBe(0)
    expect(checkWorkspace('/x', fakeEnv({ isCloud: () => false })).map(p => p.code)).toEqual(['cloud_not_cloud'])
    expect(checkWorkspace('/x', fakeEnv({ exists: () => false })).map(p => p.code)).toEqual(['cloud_offline'])
    const full = checkWorkspace('/x', fakeEnv({ freeBytes: () => 10 * 1024 ** 2 }))
    expect(full.map(p => p.code)).toEqual(['cloud_full']); expect(full[0]!.message).toContain('10MB')
  })
  test('로그인 만료 출력 감지', () => {
    expect(detectLoginFailure('Invalid API key · Please run /login')).toBe(true)
    expect(detectLoginFailure('API Error: 401 {"type":"error","error":{"type":"authentication_error"}}')).toBe(true)
    expect(detectLoginFailure('OAuth token has expired')).toBe(true)
    expect(detectLoginFailure('반영 완료, v3 게시')).toBe(false)
  })
  test('실행 전 점검: 막는 문제만 (클라우드 아님·autorun_off 는 막지 않음)', async () => {
    expect(await preflight('claude', '/x', fakeEnv({ isCloud: () => false }))).toBeNull()
    expect((await preflight('claude', '/x', fakeEnv({ loggedIn: false })))!.code).toBe('claude_login')
    expect((await preflight('claude', '/x', fakeEnv({ missing: ['ffmpeg'] })))!.code).toBe('ffmpeg_missing')
    expect((await preflight('codex', '/x', fakeEnv({ exists: () => false })))!.code).toBe('cloud_offline')
  })
})

describe('컴퓨터 상태 파일 (SPEC §20)', () => {
  test('쓰기 전 검증 · 앱 판정 규칙', async () => {
    const root = tempRoot()
    const st = await writeComputerStatus(root, { autoRun: 'off', heartbeatSec: 300, problems: [problem('autorun_off')] })
    expect(st!.machine).toBe('Test Mac')
    const f = statusFile(root)
    expect(f).toBe(join(root, '.clipment', 'status', 'Test-Mac.json'))
    const j = JSON.parse(readFileSync(f, 'utf8'))
    expect(() => assertValid('status', j)).not.toThrow()
    expect(j.agentVersion).toMatch(/^\d+\.\d+\.\d+$/)
    await expect(writeComputerStatus(root, { autoRun: 'off', heartbeatSec: 300, problems: [{ code: 'Bad Code' as any, message: 'x' }] })).rejects.toThrow('스키마')
    const now = Date.parse('2026-12-03T05:00:00Z')
    const s = (ago: number, codes: string[] = []) => ({ updated: new Date(now - ago * 1000).toISOString(), heartbeatSec: 300, problems: codes.map(c => problem(c as any)) })
    expect(judgeStatuses([], now)).toBe('not_connected')
    expect(judgeStatuses([s(1000)], now)).toBe('off')
    expect(judgeStatuses([s(1000), s(10, ['autorun_off'])], now)).toBe('connected')
    expect(judgeStatuses([s(10, ['claude_login'])], now)).toBe('login_needed')
    expect(judgeStatuses([s(10, ['claude_missing'])], now)).toBe('setup_needed')
  })
  test('데몬: 시작 때 쓰고 heartbeatSec 마다 다시 씀, 설정 없으면 1800초', async () => {
    const root = tempRoot(); await initProject('demo')
    let cfg: DaemonConfig = { ...DEFAULT_CONFIG, heartbeatSec: 60 }
    const d = new Daemon({ env: fakeEnv({ isCloud: () => false }), config: () => cfg, noWatch: true, notifier: async () => {}, logger: new Logger(join(home, 'd.log')), appDir: process.cwd() })
    const t0 = Date.now()
    await d.tick(t0)
    const f = statusFile(root)
    const a = JSON.parse(readFileSync(f, 'utf8'))
    expect(a.heartbeatSec).toBe(60)
    expect(a.problems.map((p: any) => p.code)).toEqual(['autorun_off', 'cloud_not_cloud'])
    await d.tick(t0 + 30_000)
    expect(JSON.parse(readFileSync(f, 'utf8')).updated).toBe(a.updated)
    await d.tick(t0 + 61_000)
    expect(Date.parse(JSON.parse(readFileSync(f, 'utf8')).updated)).toBe(t0 + 61_000)
    d.stop()
    expect(heartbeatSecOf({} as any)).toBe(1800)
    expect(loadDaemonConfig().heartbeatSec).toBe(1800)
  })
})

describe('자동 처리 (실행 전 점검 · 실패 이유 code · apply_script)', () => {
  const base = (over: Record<string, unknown> = {}) => ({ appDir: '/app', bun: '/bin/bun', workDir: home, timeoutMs: 60_000, log: () => {}, ...over })
  const mkReq = (root: string, over: Record<string, unknown> = {}) => {
    const rid = uid()
    appWrite(root, 'demo', `requests/${rid}.json`, { schema: 1, type: 'apply_feedback', version: 1, commentIds: null, agent: '', message: 'm', created: iso(), ...over })
    return rid
  }
  test('점검 실패면 claude 를 띄우지 않고 failed(code + 해결 방법)', async () => {
    const root = tempRoot(); await initProject('demo')
    const rid = mkReq(root)
    const r = (await pendingRequests(undefined, null))[0]!
    const calls: string[] = []
    const run: Runner = async (cmd) => { calls.push(cmd); return { code: 0, signal: null, timedOut: false, output: '' } }
    expect(await runJob(r, 'claude', { ...base(), run, preflight: async () => problem('ffmpeg_missing') })).toBe('blocked')
    expect(calls).toEqual([])
    const ev = await listProgress(r.ref, rid)
    expect(ev.map(e => [e.state, e.code])).toEqual([['failed', 'ffmpeg_missing']])
    expect(ev[0]!.message).toContain('해결')
    // 이미 이벤트가 있으면 또 쓰지 않는다
    expect(await runJob(r, 'claude', { ...base(), run, preflight: async () => problem('ffmpeg_missing') })).toBe('skipped')
  })
  test('작업 출력에서 로그인 만료를 알아채면 claude_login, 시간 초과는 timeout', async () => {
    const root = tempRoot(); await initProject('demo')
    const memo = new LoginMemo()
    const a = mkReq(root)
    let r = (await pendingRequests(undefined, null)).find(x => x.id === a)!
    const expired: Runner = async () => ({ code: 1, signal: null, timedOut: false, output: 'Invalid API key · Please run /login' })
    expect(await runJob(r, 'claude', { ...base(), run: expired, loginMemo: memo })).toBe('failed')
    expect((await listProgress(r.ref, a)).at(-1)!.code).toBe('claude_login')
    expect(memo.active()).toBe(true)
    const b = mkReq(root)
    r = (await pendingRequests(undefined, null)).find(x => x.id === b)!
    const slow: Runner = async () => ({ code: null, signal: 'SIGTERM', timedOut: true, output: '' })
    await runJob(r, 'claude', { ...base(), run: slow, loginMemo: memo })
    expect((await listProgress(r.ref, b)).at(-1)!.code).toBe('timeout')
    const c = mkReq(root)
    r = (await pendingRequests(undefined, null)).find(x => x.id === c)!
    const fine: Runner = async () => ({ code: 0, signal: null, timedOut: false, output: 'ok' })
    await runJob(r, 'claude', { ...base(), run: fine, loginMemo: memo })
    expect(memo.active()).toBe(false) // 다음 작업이 성공하면 잊는다
    expect((await listProgress(r.ref, c)).at(-1)!.code).toBe('job_error') // 완료 보고 없이 끝남
  })
  test('apply_script 는 자동 처리 대상, write_post 는 아님. 초안 프롬프트는 영상 만들지 않기', async () => {
    expect(AUTO_TYPES).toContain('apply_script')
    expect(AUTO_TYPES as readonly string[]).not.toContain('write_post')
    const root = tempRoot(); await initProject('demo')
    mkReq(root, { type: 'apply_script', draft: true })
    const r = (await pendingRequests(undefined, null))[0]!
    expect(buildPrompt(r)).toContain('script_set')
    expect(buildPrompt(r)).toContain('영상은 만들지 않고')
    expect(buildPrompt({ ...r, draft: false })).toContain('voice_generate')
  })
  test('데몬 autoRun: 로그인 안 됨이면 AI 를 띄우지 않고 failed claude_login', async () => {
    const root = tempRoot(); await initProject('demo')
    const jobs: string[] = []
    const runner: Runner = async (cmd) => { jobs.push(cmd); return { code: 0, signal: null, timedOut: false, output: '' } }
    const d = new Daemon({ env: fakeEnv({ loggedIn: false }), runner, config: () => ({ ...DEFAULT_CONFIG, autoRun: 'claude' }), noWatch: true, notifier: async () => {}, logger: new Logger(join(home, 'd.log')), appDir: process.cwd() })
    await d.tick()
    const rid = mkReq(root, { type: 'apply_script' })
    await d.tick(); await Bun.sleep(100)
    expect(jobs).toEqual([])
    expect((await listProgress('demo', rid)).map(e => e.code)).toEqual(['claude_login'])
    d.stop()
  })
})

describe('워크스페이스 추가: 클라우드 폴더만 (SPEC §7)', () => {
  test('로컬 폴더는 거부, --allow-local / CLIPMENT_ALLOW_LOCAL=1 이면 허용', async () => {
    tempRoot()
    delete process.env.CLIPMENT_ALLOW_LOCAL
    const local = mkdtempSync(join(tmpdir(), 'clipment-local-'))
    await expect(addWorkspace(local, { name: 'loc' })).rejects.toThrow('클라우드 저장소 폴더가 아닙니다')
    expect(existsSync(join(local, 'workspace.json'))).toBe(false) // 거부하면 아무것도 쓰지 않는다
    expect((await addWorkspace(local, { name: 'loc', allowLocal: true })).name).toBe('loc')
    const other = mkdtempSync(join(tmpdir(), 'clipment-local-'))
    process.env.CLIPMENT_ALLOW_LOCAL = '1'
    expect((await addWorkspace(other, { name: 'loc2' })).name).toBe('loc2')
  })
  test('클라우드 폴더(CLIPREV_CLOUDSTORAGE_DIR 아래)는 그대로 허용', async () => {
    tempRoot()
    delete process.env.CLIPMENT_ALLOW_LOCAL
    const cs = mkdtempSync(join(tmpdir(), 'clipment-cs-'))
    process.env.CLIPREV_CLOUDSTORAGE_DIR = cs
    const ws = join(cs, 'GoogleDrive-a@b.com', 'My Drive', 'ClipReview'); mkdirSync(ws, { recursive: true })
    expect((await addWorkspace(ws, { name: 'g' })).path).toBe(ws)
    expect(readdirSync(ws)).toContain('workspace.json')
  })
})
