import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { mkdirSync, readdirSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  addResource, compactTimeline, initTimeline, isEditProject, listResources, loadEditState, resourceFile, writeEdit, setLock, kindForPath,
} from '../src/core/index.ts'
import { Daemon } from '../src/daemon/daemon.ts'
import { Logger } from '../src/daemon/util.ts'
import { DEFAULT_CONFIG } from '../src/daemon/config.ts'
import { apiExecutor, cliExecutor, createExecutor, type ApiModelClient, type ToolHost } from '../src/daemon/executors.ts'
import { runJob } from '../src/daemon/autorun.ts'
import { appWrite, fakeEnv, iso, tempRoot, uid } from './helpers.ts'

const saved = { ...process.env }
let root: string
beforeEach(() => {
  root = tempRoot()
  process.env.CLIPMENT_HOME = join(root, '..', `home-${uid()}`)
  mkdirSync(join(root, 'p', 'versions'), { recursive: true })
  writeFileSync(join(root, 'p', 'project.json'), JSON.stringify({ schema: 1, id: 'p', title: 'p', created: iso() }))
})
afterEach(() => { process.env = { ...saved } })

const canvas = { width: 720, height: 1280, fps: 30 }

describe('편집 파일 (SPEC §21)', () => {
  test('경로 → 스키마 종류', () => {
    expect(kindForPath('/w/p/edit/ops/x.json')).toBe('editOp')
    expect(kindForPath('/w/p/edit/snapshots/x.json')).toBe('editSnapshot')
    expect(kindForPath('/w/p/edit/resources/r-1.json')).toBe('editResource')
    expect(kindForPath('/w/.clipment/renderers/Mac.json')).toBe('renderer')
  })

  test('폰이 쓴 편집과 합쳐지고, 스키마에 안 맞는 파일은 그 파일만 무시', async () => {
    expect(await isEditProject('p')).toBe(false)
    const st0 = await initTimeline('p', canvas)
    expect(await isEditProject('p')).toBe(true)
    const { edit } = await writeEdit('p', [{ op: 'add_track', track: { id: 'm', items: [{ id: 't', kind: 'text', start: 0, end: 2, text: 'A' }] } }])
    expect(edit).toMatchObject({ prev: null, baseRev: 0, via: 'mac' })
    // 폰이 같은 항목을 고침 (나중 created)
    const phone = uid()
    appWrite(root, 'p', `edit/ops/${phone}.json`, { schema: 1, id: phone, created: new Date(Date.now() + 5000).toISOString(), author: 'user', device: 'iPhone', via: 'app', prev: edit.id, ops: [{ op: 'update_item', item: 't', set: { text: 'B' } }] })
    // 깨진 파일·이름과 id 가 다른 파일
    const junk = uid()
    appWrite(root, 'p', `edit/ops/${junk}.json`, { schema: 1, id: junk, created: iso(), author: 'user', ops: [] })
    const other = uid()
    appWrite(root, 'p', `edit/ops/${other}.json`, { schema: 1, id: uid(), created: iso(), author: 'user', ops: [{ op: 'remove_item', item: 't' }] })
    const st = (await loadEditState('p'))!
    expect(st.snapshot).toBe(st0.snapshot)
    expect(st.timeline.tracks[0]!.items[0]!.text).toBe('B')
    expect(st.head).toBe(phone)
    expect(st.invalidFiles.map(f => f.file).sort()).toEqual([`${junk}.json`, `${other}.json`].sort())
    // 맥의 다음 편집은 폰 편집 뒤에 정렬되고 prev = 폰 편집
    const next = await writeEdit('p', [{ op: 'update_item', item: 't', set: { 'style.color': '#FF0000' } }])
    expect(next.edit.prev).toBe(phone)
    expect(next.edit.created > new Date(Date.now() + 4000).toISOString()).toBe(true)
  })

  test('잠긴 프로젝트에는 쓰지 않는다', async () => {
    await initTimeline('p', canvas)
    await setLock('p', 'locked', { author: 'user' })
    await expect(writeEdit('p', [{ op: 'set_timeline', set: { duration: 3 } }])).rejects.toThrow('잠긴')
  })

  test('접기: 오래된 접두사만, 파일은 지우지 않음, 결과는 같다', async () => {
    await initTimeline('p', canvas)
    await writeEdit('p', [{ op: 'add_track', track: { id: 'm', items: [] } }])
    for (let i = 0; i < 4; i++) await writeEdit('p', [{ op: 'add_item', track: 'm', item: { id: `c${i}`, kind: 'color', start: i, end: i + 1 } }])
    const before = (await loadEditState('p'))!
    expect(await compactTimeline('p', { minPending: 10 })).toBeNull() // 기준 미달
    expect(await compactTimeline('p', { minPending: 2 })).toBeNull() // 10분 안 지남
    const snap = (await compactTimeline('p', { minPending: 2, minAgeMs: 0, now: Date.now() + 1000 }))!
    expect(snap.rev).toBe(1)
    expect(snap.folded!.length).toBe(5)
    const after = (await loadEditState('p'))!
    expect(after.snapshot).toBe(snap.id)
    expect(after.pendingCount).toBe(0)
    expect(after.timeline).toEqual(before.timeline)
    expect(readdirSync(join(root, 'p', 'edit', 'ops')).filter(f => f.endsWith('.json')).length).toBe(5)
    expect(readdirSync(join(root, 'p', 'edit', 'snapshots')).filter(f => f.endsWith('.json')).length).toBe(2)
  })

  test('리소스: 프로젝트 안 파일은 복사하지 않고, 밖을 가리키는 링크는 거부', async () => {
    mkdirSync(join(root, 'p', 'resources'), { recursive: true })
    writeFileSync(join(root, 'p', 'resources', 'a.png'), 'x')
    const r = await addResource('p', join(root, 'p', 'resources', 'a.png'), { probe: async () => ({ hasVideo: true, hasAudio: false, width: 4, height: 4 }) })
    expect(r).toMatchObject({ path: 'resources/a.png', kind: 'image', width: 4 })
    expect(r.id).toMatch(/^r-[0-9a-f]{8}$/)
    await expect(addResource('p', join(root, 'p', 'resources', 'a.png'), { id: r.id })).rejects.toThrow('이미 있는')
    writeFileSync(join(root, 'secret.txt'), 's')
    symlinkSync(join(root, 'secret.txt'), join(root, 'p', 'resources', 'link.txt'))
    expect(resourceFile('p', { path: 'resources/link.txt' })).toBeNull()
    expect(resourceFile('p', { path: '../secret.txt' })).toBeNull()
    expect(resourceFile('p', { path: 'resources/a.png' })).toBe(join(root, 'p', 'resources', 'a.png'))
    expect((await listResources('p')).length).toBe(1)
  })
})

describe('데몬 render_timeline', () => {
  test('agent 가 비었거나 daemon 인 대기 요청만 렌더 함수에 넘긴다', async () => {
    const calls: string[] = []
    const d = new Daemon({
      env: fakeEnv(), notifier: async () => {}, noWatch: true, logger: new Logger(join(root, '..', `d-${uid()}.log`)), config: () => ({ ...DEFAULT_CONFIG }),
      renderRequest: async r => { calls.push(r.id); return { outcome: 'done' } },
    })
    const base = { ref: 'p', project: 'p', workspace: 'w', version: 0, commentIds: null, message: '', created: iso(), schema: 1 } as any
    const out = await d.renderPass([
      { ...base, id: 'a', type: 'render_timeline', agent: '', state: 'pending' },
      { ...base, id: 'b', type: 'render_timeline', agent: 'codex', state: 'pending' },
      { ...base, id: 'c', type: 'render_timeline', agent: '', state: 'received' },
      { ...base, id: 'd', type: 'apply_feedback', agent: '', state: 'pending' },
      { ...base, id: 'e', type: 'render_timeline', agent: 'daemon', state: 'pending' },
    ])
    expect(calls).toEqual(['a', 'e'])
    expect(out.map(o => o.outcome)).toEqual(['done', 'done'])
  })
})

describe('AI 실행기', () => {
  const req = { id: uid(), ref: 'w/p', project: 'p', workspace: 'w', type: 'apply_feedback', version: 1, commentIds: null, agent: '', message: '', created: iso(), schema: 1, state: 'pending' } as any
  const ctx = (run: any = async () => ({ code: 0, signal: null, timedOut: false, output: '' })) => ({ run, appDir: '/app', bun: '/bun', workDir: '/w', timeoutMs: 60_000 })

  test('CLI 실행기는 지금의 claude/codex 명령을 그대로 띄운다', async () => {
    const seen: string[] = []
    await cliExecutor('codex').execute(req, ctx(async (cmd: string, args: string[]) => { seen.push(cmd, args[0]!); return { code: 0, signal: null, timedOut: false, output: '' } }))
    expect(seen).toEqual(['codex', 'exec'])
    expect(createExecutor('claude').id).toBe('claude')
    expect(() => createExecutor('api')).toThrow('서버 전용')
  })

  test('API 실행기(가짜 모델): 허용 도구만 부르고, 끝나면 code 0', async () => {
    const called: string[] = []
    const host: ToolHost = {
      specs: () => ['timeline_get', 'timeline_apply', 'report_progress', 'publish_version'].map(name => ({ name, description: name, inputSchema: {} })),
      call: async (name) => { called.push(name); return { ok: true, text: '{}' } },
    }
    const script = [
      { toolCalls: [{ id: '1', name: 'timeline_get', input: { project: 'w/p' } }], stop: false },
      { toolCalls: [{ id: '2', name: 'timeline_apply', input: {} }, { id: '3', name: 'publish_version', input: {} }], stop: false },
      { text: '끝', toolCalls: [], stop: true },
    ]
    const seenTools: string[][] = []
    const client: ApiModelClient = { model: 'fake', next: async conv => { seenTools.push(conv.tools.map(t => t.name)); return script.shift()! } }
    const res = await apiExecutor(client, host).execute(req, ctx())
    expect(res.code).toBe(0)
    expect(called).toEqual(['timeline_get', 'timeline_apply'])
    expect(seenTools[0]).not.toContain('publish_version')
    expect(res.output).toContain('거부된 도구: publish_version')
  })

  test('API 실행기: 턴 한도·모델 오류·시간 초과는 실패', async () => {
    const host: ToolHost = { specs: () => [], call: async () => ({ ok: true, text: '' }) }
    const loop: ApiModelClient = { model: 'x', next: async () => ({ toolCalls: [], stop: false }) }
    expect((await apiExecutor(loop, host, { maxSteps: 3 }).execute(req, ctx())).code).toBe(1)
    const boom: ApiModelClient = { model: 'x', next: async () => { throw new Error('network') } }
    expect((await apiExecutor(boom, host).execute(req, ctx())).output).toContain('network')
    let t = 0
    const slow = apiExecutor(loop, host, { now: () => (t += 100_000) })
    expect((await slow.execute(req, ctx())).timedOut).toBe(true)
  })

  test('runJob 은 주입한 실행기로 처리한다', async () => {
    mkdirSync(join(root, 'p', 'requests'), { recursive: true })
    const id = uid()
    writeFileSync(join(root, 'p', 'requests', id + '.json'), JSON.stringify({ schema: 1, id, type: 'apply_feedback', version: 1, commentIds: null, agent: '', message: '', created: iso() }))
    let ran = false
    const out = await runJob({ ...req, id, ref: 'p' }, 'claude', {
      run: async () => { throw new Error('CLI 를 띄우면 안 됨') }, appDir: '/a', bun: '/b', workDir: root, timeoutMs: 1000, log: () => {},
      executor: { id: 'api:fake', kind: 'api', execute: async () => { ran = true; return { code: 0, signal: null, timedOut: false, output: '' } } },
    })
    expect(ran).toBe(true)
    expect(out).toBe('failed') // done 보고 없이 끝남 → job_error
  })
})
