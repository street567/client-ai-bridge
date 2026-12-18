// 맥 직접 연결 (SPEC §29, 계약 1.27): 인증·경로 규칙(시험 벡터)·목차 일치·파일 상한·깨우기·속도 제한·CLI·데몬 연결
import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { WorkspaceIndexer, assertValid, linkFileAllowed, newSecret, readLinkState, type Workspace } from '../src/core/index.ts'
import { Daemon } from '../src/daemon/daemon.ts'
import { DEFAULT_CONFIG } from '../src/daemon/config.ts'
import { Logger } from '../src/daemon/util.ts'
import { LinkServer, MAX_FILE_BYTES, bearerOk, createLinkHandler } from '../src/daemon/linkserver.ts'
import { linkCmd } from '../src/linkcli.ts'
import { fakeEnv, tempRoot, uid } from './helpers.ts'

const saved = { ...process.env }
beforeEach(() => { delete process.env.CLIPMENT_GDRIVE; process.env.CLIPMENT_GDRIVE = '0' })
afterEach(() => { process.env = { ...saved } })

const SECRET = newSecret()
const U = '0b2a4f4e-1111-4222-8333-444455556666'
function put(root: string, rel: string, data: string | Buffer) { const p = join(root, rel); mkdirSync(join(p, '..'), { recursive: true }); writeFileSync(p, data); return p }
function setup(over: Partial<Parameters<typeof createLinkHandler>[0]> = {}) {
  const root = tempRoot()
  put(root, 'workspace.json', '{"schema":1,"name":"w"}')
  put(root, 'demo/project.json', '{"schema":1,"id":"demo"}')
  put(root, `demo/comments/${U}.json`, '{"schema":1}')
  put(root, 'demo/versions/v001/meta.json', '{"schema":1}')
  put(root, 'demo/versions/v001/preview.mp4', Buffer.alloc(4096, 1))
  put(root, '.clipment/link.json', '{"secret":"x"}')
  const ws: Workspace = { name: 'my ws', path: root }
  const indexer = new WorkspaceIndexer()
  const pokes: string[] = []
  let t = 1_000_000
  const handler = createLinkHandler({
    secret: () => SECRET, workspaces: () => [ws], machine: () => 'Test Mac', agentVersion: '9.9.9', indexer,
    status: async () => ({ schema: 1, machine: 'Test Mac' }), poke: w => { pokes.push(w.name) }, now: () => t, ...over,
  })
  const call = (path: string, init: RequestInit & { auth?: string | null; ip?: string } = {}) => {
    const headers = new Headers(init.headers)
    if (init.auth !== null) headers.set('authorization', init.auth ?? `Bearer ${SECRET}`)
    return handler(new Request('http://127.0.0.1:47820' + path, { method: init.method ?? 'GET', headers }), init.ip ?? '1.2.3.4')
  }
  return { root, ws, indexer, pokes, call, tick: (ms: number) => { t += ms } }
}
const enc = encodeURIComponent('my ws')

describe('인증', () => {
  test('Authorization 없으면·틀리면 401, 맞으면 200', async () => {
    const { call } = setup()
    expect((await call('/v1/health', { auth: null })).status).toBe(401)
    expect((await call('/v1/health', { auth: 'Bearer wrong' })).status).toBe(401)
    expect((await call('/v1/health', { auth: SECRET })).status).toBe(401) // Bearer 접두어 필요
    expect((await call('/v1/health', { auth: 'Bearer ' })).status).toBe(401)
    const ok = await call('/v1/health')
    expect(ok.status).toBe(200)
    const j: any = await ok.json()
    expect(j).toMatchObject({ machine: 'Test Mac', agentVersion: '9.9.9', status: { machine: 'Test Mac' } }); expect(typeof j.now).toBe('string')
  })
  test('모든 엔드포인트가 인증을 요구하고, 비밀이 없으면(꺼짐) 아무도 못 들어온다', async () => {
    const s = setup()
    for (const p of [`/v1/ws/${enc}/index`, `/v1/ws/${enc}/file?path=workspace.json`, `/v1/ws/${enc}/poke`, '/nope']) expect((await s.call(p, { auth: null, method: p.endsWith('poke') ? 'POST' : 'GET' })).status).toBe(401)
    expect(s.pokes.length).toBe(0)
    const off = setup({ secret: () => null })
    expect((await off.call('/v1/health')).status).toBe(401)
    expect(bearerOk('Bearer abc', null)).toBe(false); expect(bearerOk(null, 'abc')).toBe(false); expect(bearerOk('Bearer abc', 'abc')).toBe(true); expect(bearerOk('Bearer abcd', 'abc')).toBe(false)
  })
  test('IP 당 분당 요청 수 제한(429)과 인증 실패 누적 차단, 1분 뒤 풀림 · 다른 IP 는 영향 없음', async () => {
    const s = setup({ maxPerMin: 5, maxFailPerMin: 3 })
    for (let i = 0; i < 5; i++) expect((await s.call('/v1/health', { ip: '9.9.9.9' })).status).toBe(200)
    expect((await s.call('/v1/health', { ip: '9.9.9.9' })).status).toBe(429)
    expect((await s.call('/v1/health', { ip: '8.8.8.8' })).status).toBe(200)
    s.tick(61_000)
    expect((await s.call('/v1/health', { ip: '9.9.9.9' })).status).toBe(200)
    for (let i = 0; i < 3; i++) expect((await s.call('/v1/health', { ip: '7.7.7.7', auth: 'Bearer bad' })).status).toBe(401)
    expect((await s.call('/v1/health', { ip: '7.7.7.7' })).status).toBe(429) // 맞는 비밀로도 잠시 차단
    s.tick(61_000)
    expect((await s.call('/v1/health', { ip: '7.7.7.7' })).status).toBe(200)
  })
})

const vectors = JSON.parse(readFileSync(join(import.meta.dir, '../spec/conformance/link-file.json'), 'utf8'))
describe('file?path= (시험 벡터 conformance/link-file.json)', () => {
  for (const c of vectors.cases) test(`${c.served ? '준다' : '안 준다'}: ${JSON.stringify(c.path)} (${c.note})`, async () => {
    expect(linkFileAllowed(c.path)).toBe(c.served)
    const s = setup()
    // 허용 경로는 실제 파일을 만들어 둔다
    if (c.served) put(s.root, c.path, '{"schema":1}')
    const r = await s.call(`/v1/ws/${enc}/file?path=${encodeURIComponent(c.path)}`)
    expect(r.status).toBe(c.served ? 200 : 404)
    if (c.served) expect(await r.text()).toBe('{"schema":1}')
  })
  test('심볼릭 링크(파일·폴더)로 워크스페이스 밖을 가리키면 404', async () => {
    const s = setup(); const outside = mkdtempSync(join(tmpdir(), 'outside-'))
    writeFileSync(join(outside, 'secret.json'), '{"leak":true}')
    symlinkSync(join(outside, 'secret.json'), join(s.root, 'demo/ai.json'))
    mkdirSync(join(s.root, 'other'), { recursive: true }); symlinkSync(outside, join(s.root, 'other/comments'))
    expect((await s.call(`/v1/ws/${enc}/file?path=demo/ai.json`)).status).toBe(404)
    expect((await s.call(`/v1/ws/${enc}/file?path=${encodeURIComponent(`other/comments/${U}.json`)}`)).status).toBe(404)
  })
  test('목차에 있는 파일만 준다: 없는 파일 404 · 5MB 초과 413 · 모르는 워크스페이스 404 · 메서드 405', async () => {
    const s = setup()
    expect((await s.call(`/v1/ws/${enc}/file?path=demo/ai.json`)).status).toBe(404) // 규칙엔 맞지만 없음
    put(s.root, `demo/comments/${uid()}.json`, Buffer.alloc(MAX_FILE_BYTES + 1, 0x20))
    const big = (await s.indexer.snapshot(s.ws)).files
    const bigRel = Object.keys(big).find(k => big[k]!.size > MAX_FILE_BYTES)!
    expect((await s.call(`/v1/ws/${enc}/file?path=${encodeURIComponent(bigRel)}`)).status).toBe(413)
    expect((await s.call(`/v1/ws/nope/file?path=workspace.json`)).status).toBe(404)
    expect((await s.call(`/v1/ws/${enc}/file?path=workspace.json`, { method: 'POST' })).status).toBe(405)
    expect((await s.call(`/v1/ws/${enc}/index`, { method: 'POST' })).status).toBe(405)
    expect((await s.call(`/v1/ws/${enc}/poke`, { method: 'GET' })).status).toBe(405)
  })
})

describe('index · poke', () => {
  test('index 는 디스크의 workspace-index.json 과 같은 내용 (파일이 바뀌면 새 seq)', async () => {
    const s = setup()
    await s.indexer.write(s.ws, 'Test Mac')
    const disk = JSON.parse(readFileSync(join(s.root, '.clipment/workspace-index.json'), 'utf8'))
    const live: any = await (await s.call(`/v1/ws/${enc}/index`)).json()
    expect(live).toEqual(disk)
    expect(() => assertValid('workspaceIndex', live)).not.toThrow()
    expect(Object.keys(live.files)).not.toContain('.clipment/workspace-index.json')
    put(s.root, 'demo/project.json', '{"schema":1,"x":1}')
    const live2: any = await (await s.call(`/v1/ws/${enc}/index`)).json()
    expect(live2.seq).toBeGreaterThan(disk.seq); expect(live2.files['demo/project.json'].md5).not.toBe(disk.files['demo/project.json'].md5)
  })
  test('poke 는 깨우기를 부르고 쓰기·명령은 없다', async () => {
    const s = setup()
    const r = await s.call(`/v1/ws/${enc}/poke`, { method: 'POST' })
    expect(r.status).toBe(200); expect(await r.json()).toEqual({ ok: true })
    expect(s.pokes).toEqual(['my ws'])
  })
})

describe('실제 HTTP 서버 (127.0.0.1)', () => {
  test('열고 닫고, 헤더로 인증하며 index 를 받는다', async () => {
    const s = setup()
    const srv = new LinkServer(createLinkHandler({ secret: () => SECRET, workspaces: () => [s.ws], machine: () => 'Test Mac', agentVersion: '1', indexer: s.indexer, status: async () => null, poke: () => {} }))
    srv.start(0)
    try {
      const base = `http://127.0.0.1:${srv.port}`
      expect((await fetch(`${base}/v1/health`)).status).toBe(401)
      const r = await fetch(`${base}/v1/ws/${enc}/index`, { headers: { authorization: `Bearer ${SECRET}` } })
      expect(r.status).toBe(200); expect(Object.keys(((await r.json()) as any).files)).toContain('demo/project.json')
    } finally { srv.stop() }
    expect(srv.running).toBe(false)
  })
})

describe('CLI link on|off|status|rotate', () => {
  function cli() {
    const root = tempRoot(); const statePath = join(mkdtempSync(join(tmpdir(), 'link-state-')), 'link-state.json')
    const ws: Workspace[] = [{ name: 'a', path: root }, { name: 'b', path: mkdtempSync(join(tmpdir(), 'wsb-')) }]
    const calls: string[][] = []
    const exec = (_c: string, a: string[]) => {
      calls.push(a)
      if (a[0] === 'status') return { status: 0, stdout: JSON.stringify({ BackendState: 'Running', Self: { DNSName: 'runner.tail1.ts.net.' } }), stderr: '' }
      return { status: 0, stdout: '', stderr: '' }
    }
    const lines: string[] = []
    const run = (sub: string, o: { port?: string } = {}) => linkCmd(sub, o, { exec, findBin: () => '/bin/tailscale', workspaces: () => ws, out: s => lines.push(s), statePath, probe: async () => true })
    return { root, ws, statePath, calls, lines, run }
  }
  test('on: funnel 켬 · 상태 저장 · link.json(스키마 통과) · 비밀 출력 안 함 / off: 끄고 link.json 지움', async () => {
    const c = cli()
    expect(await c.run('on')).toBe(0)
    expect(c.calls.find(a => a[0] === 'funnel')).toEqual(['funnel', '--bg', '--yes', '--https=443', '47820'])
    const st = readLinkState(c.statePath)!
    expect(st).toMatchObject({ enabled: true, port: 47820, url: 'https://runner.tail1.ts.net' })
    for (const w of c.ws) {
      const f = JSON.parse(readFileSync(join(w.path, '.clipment/link.json'), 'utf8'))
      expect(() => assertValid('link', f)).not.toThrow()
      expect(f).toMatchObject({ url: st.url, secret: st.secret })
    }
    expect(c.lines.join('\n')).not.toContain(st.secret)
    c.lines.length = 0; await c.run('status'); expect(c.lines.join('\n')).not.toContain(st.secret); expect(c.lines.join('\n')).toContain('켜짐')
    expect(await c.run('off')).toBe(0)
    expect(c.calls.some(a => a.join(' ') === 'funnel --https=443 off')).toBe(true)
    expect(readLinkState(c.statePath)!.enabled).toBe(false)
    for (const w of c.ws) expect(existsSync(join(w.path, '.clipment/link.json'))).toBe(false)
  })
  test('rotate: 비밀이 바뀌고 모든 link.json 이 새로 써진다 · 꺼진 상태에서는 파일을 만들지 않는다', async () => {
    const c = cli()
    expect(await c.run('rotate')).toBe(1) // 켠 적 없음
    await c.run('on'); const a = readLinkState(c.statePath)!.secret
    await c.run('rotate'); const b = readLinkState(c.statePath)!.secret
    expect(b).not.toBe(a)
    expect(JSON.parse(readFileSync(join(c.ws[0]!.path, '.clipment/link.json'), 'utf8')).secret).toBe(b)
    expect(c.lines.join('\n')).not.toContain(a); expect(c.lines.join('\n')).not.toContain(b)
    await c.run('off'); await c.run('rotate')
    expect(existsSync(join(c.ws[0]!.path, '.clipment/link.json'))).toBe(false)
  })
  test('Tailscale 이 없거나 꺼져 있으면 아무것도 켜지 않는다', async () => {
    const lines: string[] = []; const statePath = join(mkdtempSync(join(tmpdir(), 'ls-')), 's.json')
    expect(await linkCmd('on', {}, { findBin: () => null, out: s => lines.push(s), statePath, workspaces: () => [] })).toBe(1)
    expect(await linkCmd('on', {}, { findBin: () => '/x', exec: () => ({ status: 0, stdout: JSON.stringify({ BackendState: 'Stopped' }), stderr: '' }), out: s => lines.push(s), statePath, workspaces: () => [] })).toBe(1)
    expect(readLinkState(statePath)).toBeNull()
  })
})

describe('데몬 연결', () => {
  test('상태 파일이 켜져 있으면 서버를 열고 link.json 을 쓰고, poke 가 tick 을 깨우며, 끄면 닫고 지운다', async () => {
    const root = tempRoot(); delete process.env.CLIPREV_ROOT; process.env.CLIPREV_ROOT = root
    process.env.CLIPMENT_HOME = mkdtempSync(join(tmpdir(), 'link-home-'))
    put(root, 'workspace.json', '{"schema":1,"name":"w"}')
    const port = 47900 + Math.floor(Math.random() * 90)
    const { writeLinkState: wls } = await import('../src/core/index.ts')
    const secret = newSecret()
    wls({ schema: 1, enabled: true, port, secret, url: 'https://runner.tail1.ts.net', machine: 'M', updated: new Date().toISOString() })
    const d = new Daemon({ env: fakeEnv(), notifier: async () => {}, runner: async () => ({ code: 0, signal: null, timedOut: false, output: '' }), config: () => ({ ...DEFAULT_CONFIG, autoRun: 'off', renderTimeline: false }), noWatch: true, noLink: false, logger: new Logger(join(root, '..', 'link.log')), appDir: process.cwd() })
    await d.tick()
    try {
      expect(JSON.parse(readFileSync(join(root, '.clipment/link.json'), 'utf8'))).toMatchObject({ secret, url: 'https://runner.tail1.ts.net' })
      const name = root.split('/').pop()!
      let woke = 0; const orig = d.wake; d.wake = () => { woke++; orig() }
      const r = await fetch(`http://127.0.0.1:${port}/v1/ws/${encodeURIComponent(name)}/poke`, { method: 'POST', headers: { authorization: `Bearer ${secret}` } })
      expect(r.status).toBe(200); expect(woke).toBe(1)
      expect((await fetch(`http://127.0.0.1:${port}/v1/health`)).status).toBe(401)
      // 끄기
      wls({ schema: 1, enabled: false, port, secret, url: 'https://runner.tail1.ts.net', machine: 'M', updated: new Date().toISOString() })
      await d.tick()
      expect(existsSync(join(root, '.clipment/link.json'))).toBe(false)
      await expect(fetch(`http://127.0.0.1:${port}/v1/health`, { headers: { authorization: `Bearer ${secret}` } })).rejects.toBeDefined()
    } finally { d.stop() }
  })
})
