// 라이트 모드 · 처리 주체 (SPEC §24, 계약 1.21): workspace.json aiMode=lite 면 맥은 그 워크스페이스 요청을 가져가지 않는다
import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  initProject, isValid, LITE_AGENT, macHandlesRequests, parseAiMode, pendingRequests, pickProcessor, readWorkspaceAiMode, waitForRequests, workspaceStatuses,
} from '../src/core/index.ts'
import { buildHealthReport, writeHeartbeat } from '../src/daemon/health.ts'
import { Daemon } from '../src/daemon/daemon.ts'
import { DEFAULT_CONFIG } from '../src/daemon/config.ts'
import { Logger } from '../src/daemon/util.ts'
import { appWrite, fakeEnv, iso, tempRoot, uid } from './helpers.ts'

const vectors = JSON.parse(readFileSync(join(import.meta.dir, '../spec/conformance/ai-mode.json'), 'utf8'))
const saved = { ...process.env }
let root: string
let home: string
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'clipment-aimode-'))
  process.env.CLIPMENT_HOME = home
  process.env.CLIPMENT_DAEMON_CONFIG = join(home, 'daemon.json')
  root = tempRoot()
})
afterEach(() => { process.env = { ...saved } })

const setMode = (mode?: string) => {
  const f = join(root, 'workspace.json')
  const cur = JSON.parse(readFileSync(f, 'utf8'))
  if (mode === undefined) delete cur.aiMode; else cur.aiMode = mode
  writeFileSync(f, JSON.stringify(cur))
}
/** 1.24 이전에 만든 프로젝트처럼 ai.json 이 없는 프로젝트 (initProject 는 이제 mac 으로 고정해 만든다) */
async function initLegacy(ref: string) {
  await initProject(ref)
  rmSync(join(root, ref, 'ai.json'), { force: true })
}
async function withRequest(created = iso(-11 * 60), type = 'apply_feedback') {
  await initLegacy('demo')
  const id = uid()
  appWrite(root, 'demo', `requests/${id}.json`, { schema: 1, type, version: 1, commentIds: null, agent: '', message: '', created })
  return id
}

describe('SPEC §24.2 처리 주체 시험 벡터 (spec/conformance/ai-mode.json)', () => {
  for (const c of vectors.cases) {
    test(c.name, () => {
      expect(pickProcessor(c.aiMode, c.status, Date.parse(c.now))).toEqual(c.expected)
      expect(macHandlesRequests(parseAiMode(c.aiMode))).toBe(c.expected.macHandlesRequests)
    })
  }
  test('값 해석: 없음·모르는 값 = auto, 라이트 작성자 값', () => {
    expect(parseAiMode(undefined)).toBe('auto')
    expect(parseAiMode('LITE')).toBe('auto')
    expect(parseAiMode('lite')).toBe('lite')
    expect(LITE_AGENT).toBe('gemini-lite')
    expect(isValid('workspace', { name: 'x', aiMode: 'lite' })).toBe(true)
    expect(isValid('workspace', { name: 'x', aiMode: 'gemini' })).toBe(false)
  })
})

describe('lite 워크스페이스: 맥은 요청을 가져가지 않는다', () => {
  test('요청 대기(pendingRequests·wait_for_requests)에서 빠지고, auto·mac 은 그대로', async () => {
    const id = await withRequest()
    expect((await pendingRequests(undefined, null)).map(r => r.id)).toEqual([id])
    setMode('lite')
    expect(await readWorkspaceAiMode(root)).toBe('lite')
    expect(await pendingRequests(undefined, null)).toEqual([])
    expect(await pendingRequests('demo', null)).toEqual([])
    expect(await waitForRequests({ timeoutSec: 0 })).toEqual([])
    setMode('mac')
    expect((await pendingRequests(undefined, null)).map(r => r.id)).toEqual([id])
    setMode('auto')
    expect((await pendingRequests(undefined, null)).map(r => r.id)).toEqual([id])
  })

  test('health: 미처리 요청·stale 코멘트 집계에서 빠진다', async () => {
    await withRequest(iso(-5 * 60), 'answer') // answer 요청은 코멘트를 덮지 않음 → 코멘트는 stale
    appWrite(root, 'demo', `comments/${uid()}.json`, { schema: 1, version: 1, t: 1, end: null, tag: 'cut', text: '컷', author: 'user', created: iso(-40 * 60) })
    writeHeartbeat({ pid: process.pid, cwd: '/w', startedAt: iso(), lastBeat: iso() })
    const daemon = { installed: true, loaded: true, running: true, pid: 1 }
    let r = await buildHealthReport({ daemon })
    expect(r.unclaimed.length).toBe(1)
    expect(r.staleComments.length).toBe(1)
    setMode('lite')
    r = await buildHealthReport({ daemon })
    expect(r.unclaimed).toEqual([])
    expect(r.staleComments).toEqual([])
  })

  test('데몬: 알림·재알림을 보내지 않고, 업데이트 한가함 판단에서도 빠진다', async () => {
    await withRequest(iso(-30))
    setMode('lite')
    const notes: string[] = []
    const d = new Daemon({ env: fakeEnv(), notifier: async (_t, b) => { notes.push(b) }, config: () => ({ ...DEFAULT_CONFIG, autoRun: 'off' }), noWatch: true, logger: new Logger(join(home, 'd.log')), appDir: process.cwd() })
    await d.tick()
    await d.healthCheck(Date.now() + 30 * 60_000)
    expect(notes).toEqual([])
    expect(await d.isIdle()).toBe(true)
    setMode(undefined)
    expect(await d.isIdle()).toBe(false)
    // 대조: auto 면 같은 요청을 알린다
    const d2 = new Daemon({ env: fakeEnv(), notifier: async (_t, b) => { notes.push(b) }, config: () => ({ ...DEFAULT_CONFIG, autoRun: 'off' }), noWatch: true, logger: new Logger(join(home, 'd2.log')), appDir: process.cwd() })
    await d2.tick()
    expect(notes.length).toBeGreaterThan(0)
  })

  test('워크스페이스 목록·CLI 에 처리 모드 표시', async () => {
    await initLegacy('demo')
    setMode('lite')
    expect((await workspaceStatuses())[0]).toMatchObject({ aiMode: 'lite' })
    const env = { ...process.env }
    const out = spawnSync('bun', [join(import.meta.dir, '../src/cli.ts'), 'workspaces'], { env, encoding: 'utf8' })
    expect(out.status).toBe(0)
    expect(out.stdout).toContain('처리: 라이트')
    const req = spawnSync('bun', [join(import.meta.dir, '../src/cli.ts'), 'requests', 'demo', '--json'], { env, encoding: 'utf8' })
    expect(JSON.parse(req.stdout)).toEqual([])
  })
})

// ---------- 프로젝트 처리 주체 고정 (SPEC §25, 1.22) ----------
import { historyMode, projectAiMode, resolveProjectAiMode, setProjectAiMode } from '../src/core/index.ts'
const pvectors = JSON.parse(readFileSync(join(import.meta.dir, '../spec/conformance/project-ai-mode.json'), 'utf8'))

describe('SPEC §25.2 프로젝트 처리 주체 시험 벡터 (spec/conformance/project-ai-mode.json)', () => {
  for (const c of pvectors.cases) {
    test(c.name, () => {
      expect(resolveProjectAiMode(c.project, c.workspace, c.history)).toEqual(c.expected)
    })
  }
  test('기록: 영상 없는 버전·사람 답글만이면 기록 없음', () => {
    expect(historyMode({ versions: [{ file: '', live: { rev: 0 }, by: 'phone' }], replies: [{ author: 'user' }] })).toBeNull()
  })
})

describe('프로젝트 ai.json · 기록 (파일)', () => {
  const writeAi = (mode: string) => writeFileSync(join(root, 'demo', 'ai.json'), JSON.stringify({ schema: 1, aiMode: mode, set: iso(), by: 'app' }))
  test('ai.json lite → 맥은 그 프로젝트 요청을 가져가지 않음, mac 이면 워크스페이스 lite 보다 우선', async () => {
    const id = await withRequest()
    expect((await pendingRequests(undefined, null))[0]).toMatchObject({ id, aiMode: { aiMode: 'auto', source: 'auto' } })
    writeAi('lite')
    expect(await projectAiMode('demo')).toEqual({ aiMode: 'lite', source: 'project', macHandlesRequests: false })
    expect(await pendingRequests(undefined, null)).toEqual([])
    setMode('lite'); writeAi('mac')
    expect((await pendingRequests(undefined, null)).map(r => r.id)).toEqual([id])
  })
  test('auto 프로젝트: Claude 답글이 있으면 mac(기록), Gemini Lite 답글만이면 lite(기록) → 요청 제외', async () => {
    const id = await withRequest()
    const cid = uid()
    appWrite(root, 'demo', `replies/${cid}/${uid()}.json`, { schema: 1, commentId: cid, author: 'gemini-lite', text: 'x', status: 'done', created: iso() })
    expect(await projectAiMode('demo')).toMatchObject({ aiMode: 'lite', source: 'history' })
    expect(await pendingRequests(undefined, null)).toEqual([])
    appWrite(root, 'demo', `replies/${cid}/${uid()}.json`, { schema: 1, commentId: cid, author: 'claude', text: 'y', created: iso() })
    expect(await projectAiMode('demo')).toMatchObject({ aiMode: 'mac', source: 'history' })
    expect((await pendingRequests(undefined, null)).map(r => r.id)).toEqual([id])
  })
  test('lite 프로젝트는 health stale 코멘트·데몬 한가함에서도 빠진다', async () => {
    await withRequest(iso(-5 * 60), 'answer')
    appWrite(root, 'demo', `comments/${uid()}.json`, { schema: 1, version: 1, t: 1, end: null, tag: 'cut', text: '컷', author: 'user', created: iso(-40 * 60) })
    writeAi('lite')
    const r = await buildHealthReport({ daemon: { installed: true, loaded: true, running: true, pid: 1 } })
    expect(r.unclaimed).toEqual([])
    expect(r.staleComments).toEqual([])
    const d = new Daemon({ env: fakeEnv(), notifier: async () => {}, config: () => ({ ...DEFAULT_CONFIG, autoRun: 'off' }), noWatch: true, logger: new Logger(join(home, 'd.log')), appDir: process.cwd() })
    expect(await d.isIdle()).toBe(true)
  })
  test('사람용 CLI: clipment ai 고정·해제(by mac, 스키마 검증), projects 에 모드 열', async () => {
    await initLegacy('demo')
    const cli = (...a: string[]) => spawnSync('bun', [join(import.meta.dir, '../src/cli.ts'), ...a], { env: { ...process.env }, encoding: 'utf8' })
    let out = cli('ai', 'demo', 'lite', '--json')
    expect(JSON.parse(out.stdout)).toEqual({ aiMode: 'lite', source: 'project', macHandlesRequests: false })
    const f = JSON.parse(readFileSync(join(root, 'demo', 'ai.json'), 'utf8'))
    expect(f).toMatchObject({ schema: 1, aiMode: 'lite', by: 'mac' })
    expect(isValid('projectAi', f)).toBe(true)
    expect(cli('projects').stdout).toContain('처리: lite(프로젝트 지정)')
    expect(cli('ai', 'demo', 'gemini').status).not.toBe(0)
    out = cli('ai', 'demo', '--clear', '--json')
    expect(JSON.parse(out.stdout)).toMatchObject({ aiMode: 'auto', source: 'auto' })
    await setProjectAiMode('demo', 'mac')
    expect(await projectAiMode('demo')).toMatchObject({ aiMode: 'mac', source: 'project' })
  })
})
