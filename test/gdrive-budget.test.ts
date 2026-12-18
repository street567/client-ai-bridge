// 드라이브 API 요청 예산 (0.21.1): 읽기는 로컬, 속도 제한(토큰 버킷)·쿼터 403 백오프·tick 당 요청 수 상한
import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { existsSync, mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DriveApi, DriveRateLimitError, isRateLimitBody } from '../src/core/gdrive/api.ts'
import { addWorkspace, setDriveSession, statusFile } from '../src/core/index.ts'
import { Daemon } from '../src/daemon/daemon.ts'
import { DEFAULT_CONFIG } from '../src/daemon/config.ts'
import { Logger } from '../src/daemon/util.ts'
import { FakeDrive, fakeSession } from './gdrive-helpers.ts'
import { appWrite, fakeEnv, iso, tempRoot, uid } from './helpers.ts'

const saved = { ...process.env }
let drive: FakeDrive
beforeEach(() => { drive = new FakeDrive(); delete process.env.CLIPMENT_GDRIVE })
afterEach(() => { setDriveSession(undefined); process.env = { ...saved } })

/** 가짜 시계: sleep 이 시계를 앞으로 보낸다 */
function clock() { const c = { t: 1_000_000, slept: [] as number[] }; return { c, now: () => c.t, sleep: async (ms: number) => { c.slept.push(ms); c.t += ms } } }
const api = (drive: FakeDrive, o: Parameters<typeof fakeSession>[1]) => fakeSession(drive, o).api

describe('토큰 버킷 (초당 5건)', () => {
  test('12건을 한꺼번에 보내도 초당 5건 이하로 퍼진다', async () => {
    const k = clock()
    const a = api(drive, { apiOpts: { rps: 5, now: k.now, sleep: k.sleep } })
    const start = k.c.t
    for (let i = 0; i < 12; i++) await a.startPageToken()
    expect(drive.calls.filter(c => c.includes('startPageToken')).length).toBe(12)
    expect(k.c.t - start).toBeGreaterThanOrEqual(1300) // 처음 5건은 바로, 나머지 7건은 초당 5건 → 1.4초
  })
})

describe('속도 제한 403/429', () => {
  test('rateLimitExceeded 판별: 403 은 이유가 쿼터일 때만', () => {
    expect(isRateLimitBody(403, '{"error":{"errors":[{"reason":"rateLimitExceeded"}]}}')).toBe(true)
    expect(isRateLimitBody(403, '{"error":{"errors":[{"reason":"forbidden"}]}}')).toBe(false)
    expect(isRateLimitBody(429, '')).toBe(true); expect(isRateLimitBody(500, 'rateLimitExceeded')).toBe(false)
  })
  test('403 쿼터 → 쉬는 동안은 네트워크를 부르지 않고, 지수로 늘어나며, 성공하면 되돌아온다', async () => {
    const k = clock()
    const a = api(drive, { apiOpts: { rps: 1_000_000, now: k.now, sleep: k.sleep, backoffFirstMs: 2000 } })
    drive.fail = () => 403
    await expect(a.startPageToken()).rejects.toBeInstanceOf(DriveRateLimitError)
    expect(a.blockedUntilMs).toBe(k.c.t + 2000)
    const n = drive.calls.length
    for (let i = 0; i < 20; i++) await expect(a.startPageToken()).rejects.toBeInstanceOf(DriveRateLimitError)
    expect(drive.calls.length).toBe(n) // 보내지 않았다
    k.c.t += 2001
    await expect(a.startPageToken()).rejects.toBeInstanceOf(DriveRateLimitError) // 또 거절 → 4초
    expect(a.blockedUntilMs).toBe(k.c.t + 4000)
    k.c.t += 4001; drive.fail = () => null
    expect((await a.startPageToken()).length).toBeGreaterThan(0)
    expect(a.blockedUntilMs).toBe(0)
    const c = a.takeCounts(); expect(c.sent).toBe(3); expect(c.limited).toBe(22) // 보낸 3건(거절 2 + 성공 1), 막힌/거절 22건
  })
  test('Retry-After 가 더 길면 그만큼 쉰다 · 상한은 5분', async () => {
    const k = clock()
    const a = api(drive, { apiOpts: { rps: 1_000_000, now: k.now, sleep: k.sleep, backoffFirstMs: 2000, backoffMaxMs: 300_000 } })
    drive.fail = () => 429; drive.retryAfter = 45
    await expect(a.startPageToken()).rejects.toBeInstanceOf(DriveRateLimitError)
    expect(a.blockedUntilMs).toBe(k.c.t + 45_000)
    let last = 0
    for (let i = 0; i < 12; i++) { k.c.t = a.blockedUntilMs + 1; drive.retryAfter = null; await a.startPageToken().catch(() => {}); last = a.blockedUntilMs - k.c.t }
    expect(last).toBe(300_000)
  })
})

describe('tick 당 요청 수', () => {
  function setup5(): { roots: string[]; d: Daemon } {
    const roots: string[] = []
    const first = tempRoot(); roots.push(first); delete process.env.CLIPREV_ROOT // 환경 지정이면 워크스페이스가 하나뿐이다
    process.env.CLIPMENT_HOME = mkdtempSync(join(tmpdir(), 'budget-home-'))
    for (let i = 1; i < 5; i++) roots.push(mkdtempSync(join(tmpdir(), `budget-ws${i}-`)))
    for (const [i, r] of roots.entries()) {
      for (let p = 0; p < 3; p++) {
        const slug = `p${p}`
        appWrite(r, slug, 'project.json', { schema: 1, id: slug, title: slug, created: iso() })
        for (let c = 0; c < 6; c++) {
          const cid = uid()
          appWrite(r, slug, `comments/${cid}.json`, { schema: 1, id: cid, version: 1, t: 1, text: 'x', author: 'user', created: iso() })
          appWrite(r, slug, `replies/${cid}/${uid()}.json`, { schema: 1, id: uid(), commentId: cid, author: 'ai', text: 'ok', created: iso() })
        }
        const rid = uid()
        appWrite(r, slug, `requests/${rid}.json`, { schema: 1, id: rid, type: 'apply_feedback', version: 1, commentIds: null, agent: '', message: 'm', created: iso(-60 * 60 * 24) })
        appWrite(r, slug, `progress/${rid}/${uid()}.json`, { schema: 1, id: uid(), requestId: rid, state: 'done', agent: 'claude', created: iso() })
      }
      void i
    }
    const d = new Daemon({ env: fakeEnv(), notifier: async () => {}, runner: async () => ({ code: 0, signal: null, timedOut: false, output: '' }), config: () => ({ ...DEFAULT_CONFIG, autoRun: 'off', renderTimeline: false }), noWatch: true, logger: new Logger(join(first, '..', 'budget.log')), appDir: process.cwd() })
    return { roots, d }
  }

  test('워크스페이스 5개 · 프로젝트 15개 · 파일 수백 개를 훑어도 요청은 상수 개 (읽기는 0건)', async () => {
    const { roots, d } = setup5()
    for (const r of roots) await addWorkspace(r, { allowLocal: true })
    drive.mkdirs('ws', '.clipment')
    const f = fakeSession(drive); setDriveSession({ ...f.session, matches: () => true })
    await d.tick(); await d.indexSched.flush()
    const firstTick = drive.calls.length
    const reads = drive.calls.filter(c => c === 'GET /files/:id').length
    expect(firstTick).toBeLessThanOrEqual(120) // 상태·렌더러·목차 쓰기와 폴더 id 찾기 정도
    drive.calls.length = 0
    await d.tick(); await d.tick(); await d.tick()
    expect(drive.calls.length).toBe(0) // 쓸 것이 없는 tick 은 드라이브를 부르지 않는다
    expect(reads).toBeLessThanOrEqual(15) // 쓰기 전 비교용 다운로드뿐 (코멘트·답글·진행은 읽지 않음)
  })

  test('속도 제한 403 이어도 tick 은 실패하지 않고 폴더로 계속하며, 막힌 뒤로는 요청을 보내지 않는다', async () => {
    const { roots, d } = setup5()
    for (const r of roots) await addWorkspace(r, { allowLocal: true })
    drive.mkdirs('ws', '.clipment')
    drive.fail = () => 403
    const f = fakeSession(drive); setDriveSession({ ...f.session, matches: () => true })
    await expect(d.tick()).resolves.toBeDefined()
    await d.indexSched.flush()
    const sent = drive.calls.length
    expect(sent).toBeLessThanOrEqual(3) // 첫 거절 뒤에는 쉬는 동안 보내지 않는다
    for (const r of roots) {
      const st = JSON.parse(readFileSync(statusFile(r, JSON.parse(readFileSync(join(r, '.clipment/workspace-index.json'), 'utf8')).machine), 'utf8'))
      expect(st.schema).toBe(1) // 상태 파일이 폴더로 써졌다
      expect(existsSync(join(r, '.clipment/workspace-index.json'))).toBe(true)
    }
    await d.tick()
    expect(drive.calls.length).toBe(sent)
  })
})
