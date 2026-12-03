import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'
import {
  activityFile, addComment, addReply, addProgress, agentInfoFile, assertValid, assertValidFile, atomicWriteNew, atomicWriteReplace, initProject,
  kindForPath, logActivity, machineFileName, PLUGIN_VERSION, proposeProject, publishVersion, ROTATE_BYTES, setLock, setProjectQuality, setScriptLines,
  settleProposals, touchAgentInfo, ValidationError, writeJsonNew, writePost, setUploadVersion,
} from '../src/core/index.ts'
import { Daemon } from '../src/daemon/daemon.ts'
import { appWrite, iso, tempRoot, uid, fakeEnv } from './helpers.ts'

const SPEC = join(import.meta.dir, '../spec')
const saved = { ...process.env }
let base: string, A: string
beforeEach(() => {
  base = tempRoot()
  A = join(base, 'alpha'); mkdirSync(A, { recursive: true })
  delete process.env.CLIPREV_ROOT
  writeFileSync(process.env.CLIPREV_CONFIG!, JSON.stringify({ workspaces: [{ name: 'alpha', path: A }] }))
  process.env.CLIPMENT_MACHINE = 'Studio Mac'
  process.env.CLIPREV_AGENT = 'claude'
  process.env.CLIPMENT_SESSION_ID = 'sess-1'
})
afterEach(() => { for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k]; Object.assign(process.env, saved) })

const lines = (ws = A): any[] => {
  const f = activityFile(ws)
  return existsSync(f) ? readFileSync(f, 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l)) : []
}
const actions = (ws = A) => lines(ws).map(l => l.action)
const mkProject = async (slug = 'demo') => { await initProject(`alpha/${slug}`, slug); return `alpha/${slug}` }

describe('계약 스키마 시험 (spec/validate.sh 의 ajv-cli 대신)', () => {
  test('모든 예시는 통과, fixtures/invalid 는 모두 실패', () => {
    const c = JSON.parse(readFileSync(join(SPEC, 'contract.json'), 'utf8'))
    for (const [kind, rel] of Object.entries<string>(c.files)) {
      const fx = JSON.parse(readFileSync(join(SPEC, 'fixtures', rel.split('/').pop()!.replace('.schema.json', '.json')), 'utf8'))
      expect(() => assertValid(kind as any, fx, kind)).not.toThrow()
    }
    for (const f of readdirSync(join(SPEC, 'fixtures/invalid'))) {
      const name = f.split('.')[0]!
      const kind = Object.entries<string>(c.files).find(([, rel]) => rel.endsWith(`/${name}.schema.json`))![0]
      expect(() => assertValid(kind as any, JSON.parse(readFileSync(join(SPEC, 'fixtures/invalid', f), 'utf8')), f)).toThrow(ValidationError)
    }
  })
  test('kindForPath 는 경로로 종류를 정한다', () => {
    expect(kindForPath('/w/p/versions/v003/meta.json')).toBe('meta')
    expect(kindForPath('/w/p/replies/abc/def.json')).toBe('reply')
    expect(kindForPath('/w/p/comments/abc.json')).toBe('comment')
    expect(kindForPath('/w/p/progress/r/e.json')).toBe('progress')
    expect(kindForPath('/w/p/script/script.json')).toBe('script')
    expect(kindForPath('/w/p/.clipment/posts/yt/ai.json')).toBe('postAi')
    expect(kindForPath('/w/p/.clipment/posts/targets.json')).toBe('postTargets')
    expect(kindForPath('/w/.clipment/proposals/x.json')).toBe('proposal')
    expect(kindForPath('/w/.clipment/proposals/x.handled.json')).toBe('proposalHandled')
    expect(kindForPath('/w/.clipment/activity/Mac.jsonl')).toBe('activity')
    expect(kindForPath('/w/.clipment/agents/Mac.json')).toBe('agentInfo')
    expect(kindForPath('/w/workspace.json')).toBe('workspace')
    expect(kindForPath('/w/p/project.json')).toBe('project')
    expect(kindForPath('/w/p/notes.json')).toBeNull()
  })
})

describe('쓰기 전 검증 (SPEC §18)', () => {
  test('스키마에 안 맞는 새 파일은 쓰지 않고 오류 (tmp 도 안 남음)', async () => {
    await mkProject()
    const dir = join(A, 'demo', 'replies', uid())
    await expect(writeJsonNew(join(dir, uid() + '.json'), { schema: 1, id: 'x', author: 'claude' })).rejects.toThrow(ValidationError)
    expect(existsSync(dir)).toBe(false)
    await expect(atomicWriteNew(join(A, 'demo', 'versions', 'v001', 'meta.json'), JSON.stringify({ version: 'one' }))).rejects.toThrow('스키마')
    expect(existsSync(join(A, 'demo', 'versions', 'v001'))).toBe(false)
  })
  test('고쳐 쓰기: 잘못된 값은 거부하고 기존 파일은 그대로', async () => {
    await mkProject()
    const f = join(A, 'demo', '.clipment', 'quality.json')
    await atomicWriteReplace(f, JSON.stringify({ schema: 1, quality: '720p', author: 'claude', via: 'mac', updated: iso() }))
    const before = readFileSync(f, 'utf8')
    await expect(atomicWriteReplace(f, JSON.stringify({ schema: 1, quality: '9999p', author: 'claude', via: 'mac', updated: iso() }))).rejects.toThrow(ValidationError)
    expect(readFileSync(f, 'utf8')).toBe(before)
    expect(readdirSync(join(A, 'demo', '.clipment')).filter(n => n.endsWith('.tmp'))).toEqual([])
  })
  test('이미 있던 결함은 그대로 두고, 이번에 새로 생긴 결함만 막는다', () => {
    const f = join(A, 'demo', 'script', 'script.json')
    const old = JSON.stringify({ lines: [{ id: 'x', note: 'phone wrote this' }] })
    expect(() => assertValidFile(f, old, old)).not.toThrow()                                     // 그대로
    const worse = JSON.stringify({ lines: [{ id: 'x', note: 'phone wrote this' }, { id: 'y', start: -3, text: 't' }] })
    expect(() => assertValidFile(f, worse, old)).toThrow(ValidationError)                          // 새 결함
  })
  test('알 수 없는 파일·JSON 이 아닌 바이트는 검증하지 않는다', () => {
    expect(() => assertValidFile('/w/p/notes.json', '{"anything":1}')).not.toThrow()
    expect(() => assertValidFile('/w/p/versions/v001/meta.json', new Uint8Array([1, 2]))).not.toThrow()
    expect(() => assertValidFile('/w/p/versions/v001/meta.json', 'not json')).toThrow('JSON')
  })
  test('실제 쓰기 경로는 유효한 파일을 만든다 (답글·코멘트·잠금·대본)', async () => {
    const ref = await mkProject()
    const c = await addComment(ref, { text: '자막 고쳐줘', version: 0 })
    const r = await addReply(ref, c.id, { text: '고쳤어요', author: 'claude', status: 'done', fixedIn: 1, fixedAt: 1.5 })
    expect(r.status).toBe('done')
    await setScriptLines(ref, [{ text: 'hello', start: 0 }], { author: 'claude', language: 'en' })
    await setLock(ref, 'locked', { author: 'claude', note: 'x' })
  })
})

describe('활동 기록 (SPEC §18) — 도구가 스스로 남긴다', () => {
  test('machineFileName: 안전한 파일 이름', () => {
    expect(machineFileName('Studio Mac')).toBe('Studio-Mac')
    expect(machineFileName('../../etc/passwd')).toBe('etc-passwd')
    expect(machineFileName('개미의 맥북')).toBe('개미의-맥북')
    expect(machineFileName('///')).toBe('mac')
    expect(machineFileName('a'.repeat(100)).length).toBe(64)
  })

  test('제안 → 승인 → 프로젝트 생성이 활동으로 남고, 버전 파일이 만들어진다', async () => {
    const r = await proposeProject('alpha/slide', { title: '슬라이드' })
    if (r.status !== 'proposed') throw new Error()
    expect(actions()).toEqual(['propose_project'])
    expect(lines()[0]).toMatchObject({ machine: 'Studio Mac', agent: 'claude', session: 'sess-1', project: 'slide' })
    const agent = JSON.parse(readFileSync(agentInfoFile(A), 'utf8'))
    expect(agent).toMatchObject({ schema: 1, machine: 'Studio Mac', version: PLUGIN_VERSION, agent: 'client-ai-bridge' })
    expect(() => assertValid('agentInfo', agent)).not.toThrow()
    mkdirSync(join(A, '.clipment', 'proposals'), { recursive: true })
    writeFileSync(join(A, '.clipment', 'proposals', `${r.id}.decision.json`), JSON.stringify({ schema: 1, decision: 'approved', decidedBy: 'iPhone', decided: new Date().toISOString() }))
    await settleProposals()
    expect(actions()).toEqual(['propose_project', 'create_project'])
  })

  test('쓰기 작업마다 한 줄: 코멘트·답글·진행·잠금·대본·화질', async () => {
    const ref = await mkProject()
    const c = await addComment(ref, { text: '고쳐줘', version: 0 })
    await addReply(ref, c.id, { text: '고침', author: 'claude', status: 'done', fixedIn: 2 })
    const reqId = uid()
    appWrite(A, 'demo', `requests/${reqId}.json`, { schema: 1, id: reqId, type: 'apply_feedback', version: 1, commentIds: null, agent: '', authorName: '개미', message: '', created: iso() })
    await addProgress(ref, reqId, 'working', '작업 중', 'claude')
    await setLock(ref, 'locked', { author: 'claude', note: '끝' })
    await setLock(ref, 'unlocked', { author: 'claude' })
    await setScriptLines(ref, [{ text: 'one', start: 0 }, { text: 'two', start: 2 }], { author: 'claude', language: 'en' })
    await setProjectQuality(ref, '540p', { author: 'claude' })
    expect(actions()).toEqual(['add_comment', 'reply', 'progress', 'lock', 'lock', 'script_set', 'quality'])
    const l = lines()
    expect(l.every(x => x.project === 'demo' && x.machine === 'Studio Mac' && x.agent === 'claude' && typeof x.at === 'string')).toBe(true)
    expect(l[1].version).toBe(2)
    expect(l[5].summary).toContain('2줄')
    for (const x of l) expect(() => assertValid('activity', x)).not.toThrow()
  })

  test('업로드 지정·글 쓰기·거부된 쓰기(잠금)는 각각 기록/무기록', async () => {
    const ref = await mkProject()
    appWrite(A, 'demo', 'versions/v001/meta.json', { schema: 1, version: 1, label: 'v001', file: 'preview.mp4', duration: 1, fps: 30, width: 10, height: 10, note: '', source: 'a.mp4', created: iso() })
    await setUploadVersion(ref, 1, { author: 'claude' })
    await writePost(ref, 'youtube', { version: 1, title: 'T' }, { author: 'claude' })
    expect(actions()).toEqual(['upload', 'write_post'])
    await setLock(ref, 'locked', { author: 'claude' })
    const n = lines().length
    await expect(addComment(ref, { text: 'x' })).rejects.toThrow('잠긴')
    expect(lines().length).toBe(n + 0 - 0)
  })

  test('게시(publish)도 기록한다', async () => {
    const ff = '/opt/homebrew/bin/ffmpeg'
    const clip = join(base, 'c.mp4')
    expect(spawnSync(ff, ['-y', '-v', 'error', '-f', 'lavfi', '-i', 'testsrc=size=320x180:rate=30:duration=1', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', clip]).status).toBe(0)
    const ref = await mkProject()
    await publishVersion(ref, clip, { note: '첫 컷', noOriginal: true })
    const l = lines().find(x => x.action === 'publish')
    expect(l).toMatchObject({ project: 'demo', version: 1 })
    expect(l.summary).toContain('v1')
  })

  test('잘못된 줄은 쓰지 않는다 · 기록 실패가 작업을 막지 않는다', async () => {
    expect(await logActivity(A, { action: 'Bad Action!', summary: 'x' })).toBe(false)
    expect(existsSync(activityFile(A))).toBe(false)
    expect(await logActivity(A, { action: 'publish', summary: '\u0001\n제어문자 정리  ' + 'x'.repeat(5000) })).toBe(true)
    const l = lines()[0]
    expect(l.summary.includes('\n')).toBe(false)
    expect(Buffer.byteLength(JSON.stringify(l))).toBeLessThanOrEqual(2000)
  })

  test('append-only: 기존 줄은 그대로, 크기를 넘으면 새 파일로 넘어간다 (지우지 않음)', async () => {
    await logActivity(A, { action: 'publish', summary: 'one' })
    const f = activityFile(A)
    writeFileSync(f, readFileSync(f, 'utf8') + ('{"junk":' + 'x'.repeat(100) + '}\n').repeat(Math.ceil(ROTATE_BYTES / 100)))
    expect(statSync(f).size).toBeGreaterThan(ROTATE_BYTES)
    await logActivity(A, { action: 'reply', summary: 'two' })
    const names = readdirSync(join(A, '.clipment', 'activity'))
    expect(names.length).toBe(2)
    expect(statSync(f).size).toBeLessThan(1000)
    expect(lines().map(x => x.summary)).toEqual(['two'])
    expect(readFileSync(join(A, '.clipment', 'activity', names.find(n => n !== 'Studio-Mac.jsonl')!), 'utf8')).toContain('"one"')
  })

  test('더 새 MAJOR 워크스페이스에는 기록도 버전 파일도 쓰지 않는다', async () => {
    writeFileSync(join(A, 'workspace.json'), JSON.stringify({ schema: 1, contract: '2.0', name: 'alpha', created: iso() }))
    expect(await logActivity(A, { action: 'publish', summary: 'x' })).toBe(false)
    expect(existsSync(join(A, '.clipment', 'activity'))).toBe(false)
    expect(await touchAgentInfo(A)).toBe(false)
  })
})

describe('플러그인 버전 파일 (SPEC §18)', () => {
  test('데몬은 tick 마다(처음 한 번) 모든 워크스페이스에 자기 버전을 남긴다', async () => {
    const d = new Daemon({ env: fakeEnv(), logger: { log: () => {} } as any, noWatch: true, notifier: async () => {}, config: () => ({ notify: false, autoRun: 'off' } as any) })
    await d.tick()
    expect(JSON.parse(readFileSync(agentInfoFile(A), 'utf8'))).toMatchObject({ version: PLUGIN_VERSION, machine: 'Studio Mac' })
  })
  test('같은 버전이면 다시 쓰지 않고, 옛 버전이면 교체한다', async () => {
    mkdirSync(join(A, '.clipment', 'agents'), { recursive: true })
    const f = agentInfoFile(A)
    writeFileSync(f, JSON.stringify({ schema: 1, machine: 'Studio Mac', agent: 'client-ai-bridge', version: '0.9.1', contract: '1.13', updated: '2026-01-01T00:00:00.000Z' }))
    expect(await touchAgentInfo(A, { force: true })).toBe(true)
    expect(JSON.parse(readFileSync(f, 'utf8')).version).toBe(PLUGIN_VERSION)
    const m = statSync(f).mtimeMs
    expect(await touchAgentInfo(A, { force: true })).toBe(false)
    expect(statSync(f).mtimeMs).toBe(m)
  })
  test('버전은 package.json 과 같다', () => {
    expect(PLUGIN_VERSION).toBe(JSON.parse(readFileSync(join(import.meta.dir, '../package.json'), 'utf8')).version)
  })
})
