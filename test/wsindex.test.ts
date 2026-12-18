// 워크스페이스 목차 (SPEC §28, 계약 1.26): 시험 벡터 + 내용·md5 캐시·seq·숨김 제외·디바운스·전송 경로
import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, statSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  IndexScheduler, WorkspaceIndexer, addWorkspace, assertValid, statusFile, takeWrites, writeRendererCaps, setDriveSession, workspaceIndexListed, writeComputerStatus, type ComputerStatus, type Workspace,
} from '../src/core/index.ts'
import { Daemon } from '../src/daemon/daemon.ts'
import { DEFAULT_CONFIG } from '../src/daemon/config.ts'
import { Logger } from '../src/daemon/util.ts'
import { FakeDrive, fakeSession } from './gdrive-helpers.ts'
import { fakeEnv, iso, tempRoot, uid } from './helpers.ts'

const saved = { ...process.env }
beforeEach(() => { delete process.env.CLIPMENT_GDRIVE })
afterEach(() => { setDriveSession(undefined); process.env = { ...saved } })

const vectors = JSON.parse(readFileSync(join(import.meta.dir, '../spec/conformance/workspace-index.json'), 'utf8'))
describe('workspace-index.json 시험 벡터 (SPEC §28.2)', () => {
  for (const c of vectors.cases) test(`${c.listed ? '싣는다' : '안 싣는다'}: ${c.path} (${c.note})`, () => expect(workspaceIndexListed(c.path)).toBe(c.listed))
})

const md5 = (s: string | Buffer) => createHash('md5').update(s).digest('hex')
const status = (over: Partial<ComputerStatus> = {}): ComputerStatus => ({ schema: 1, machine: 'Test Mac', updated: iso(), heartbeatSec: 300, autoRun: 'off', agentVersion: '0.21.0', problems: [], ...over })
function put(root: string, rel: string, data: string | Buffer) {
  const p = join(root, rel); mkdirSync(join(p, '..'), { recursive: true }); writeFileSync(p, data); return p
}
function fixture(root: string) {
  const cid = uid()
  put(root, 'workspace.json', '{"schema":1,"name":"x"}')
  put(root, 'demo/project.json', '{"schema":1}')
  put(root, 'demo/versions/v001/meta.json', '{"schema":1}')
  put(root, 'demo/versions/v001/preview.mp4', Buffer.alloc(4096, 7))
  put(root, 'demo/versions/v001/original.mov', Buffer.alloc(4096, 9)) // 요청 시 받기 → 제외
  put(root, 'demo/versions/v001/.v002.tmp', 'tmp') // 숨김 임시 → 제외
  put(root, `demo/comments/${cid}.json`, '{"schema":1}')
  put(root, `demo/comments/.${cid}.json.tmp`, 'tmp')
  put(root, 'demo/resources/clip.mov', Buffer.alloc(100)) // 제외
  put(root, '.clipment/status/Test Mac.json', '{"schema":1}')
  put(root, '.clipment/index.json', '{"workspaces":[]}') // 루트 인덱스 → 제외
  put(root, '.DS_Store', 'x')
  return { cid }
}

describe('목차 내용', () => {
  test('고정 폴더: 규칙에 맞는 파일만, md5·size·modified 가 맞고 스키마를 통과', async () => {
    const root = tempRoot(); const { cid } = fixture(root)
    const ix = new WorkspaceIndexer()
    const idx = await ix.build(root, 'Test Mac')
    expect(Object.keys(idx.files).sort()).toEqual([
      '.clipment/status/Test Mac.json', `demo/comments/${cid}.json`, 'demo/project.json', 'demo/versions/v001/meta.json', 'demo/versions/v001/preview.mp4', 'workspace.json',
    ].sort())
    expect(idx.files['demo/versions/v001/preview.mp4']).toMatchObject({ md5: md5(Buffer.alloc(4096, 7)), size: 4096 })
    expect(idx.files['workspace.json']!.md5).toBe(md5('{"schema":1,"name":"x"}'))
    expect(idx.files['workspace.json']!.modified).toMatch(/^\d{4}-\d\d-\d\dT.*Z$/)
    expect(idx.machine).toBe('Test Mac'); expect((idx as any).status).toBeUndefined()
    expect(() => assertValid('workspaceIndex', idx)).not.toThrow()
  })
  test('md5 캐시: 크기·수정 시각이 같으면 다시 해시하지 않고, 바뀌면 다시', async () => {
    const root = tempRoot(); fixture(root)
    const ix = new WorkspaceIndexer()
    await ix.build(root, 'Test Mac')
    const n = ix.hashed
    expect(n).toBe(6)
    await ix.build(root, 'Test Mac')
    expect(ix.hashed).toBe(n)
    const p = join(root, 'demo/project.json'); writeFileSync(p, '{"schema":1,"a":2}')
    const idx = await ix.build(root, 'Test Mac')
    expect(ix.hashed).toBe(n + 1)
    expect(idx.files['demo/project.json']!.md5).toBe(md5('{"schema":1,"a":2}'))
    // 내용이 같은 길이로 바뀌어도 수정 시각이 다르면 다시
    writeFileSync(p, '{"schema":1,"a":3}'); const t = new Date(Date.now() + 5000); utimesSync(p, t, t)
    expect((await ix.build(root, 'Test Mac')).files['demo/project.json']!.md5).toBe(md5('{"schema":1,"a":3}'))
  })
  test('seq 는 시계가 멈춰도 엄격히 커진다', async () => {
    const root = tempRoot(); fixture(root)
    const ix = new WorkspaceIndexer({ now: () => 1000 })
    const a = (await ix.build(root, 'Test Mac')).seq, b = (await ix.build(root, 'Test Mac')).seq, c = (await ix.build(root, 'Test Mac')).seq
    expect(a).toBe(1000); expect(b).toBe(1001); expect(c).toBe(1002)
    expect(new WorkspaceIndexer().nextSeq()).toBeGreaterThan(1_700_000_000_000)
  })
  test('지워진 파일은 다음 목차에서 빠진다', async () => {
    const root = tempRoot(); fixture(root)
    const ix = new WorkspaceIndexer()
    expect(Object.keys((await ix.build(root, 'Test Mac')).files)).toContain('demo/project.json')
    const { rmSync } = await import('node:fs'); rmSync(join(root, 'demo/project.json'))
    expect(Object.keys((await ix.build(root, 'Test Mac')).files)).not.toContain('demo/project.json')
  })
})

describe('디바운스·쓰기 경로', () => {
  const ws: Workspace = { name: 'w', path: '/x' }
  test('mark 를 연달아 불러도 한 번만, now 는 바로', async () => {
    const ran: string[] = []
    const s = new IndexScheduler(async w => { ran.push(w.path) }, undefined, 40)
    s.mark(ws); s.mark(ws); s.mark(ws)
    await new Promise(r => setTimeout(r, 15)); expect(ran.length).toBe(0)
    s.mark(ws) // 다시 예약 → 40ms 뒤
    await new Promise(r => setTimeout(r, 60)); await s.flush()
    expect(ran).toEqual(['/x'])
    s.now(ws); await s.flush(); expect(ran.length).toBe(2)
  })
  test('쓰기 실패는 삼키고 다음 쓰기는 계속', async () => {
    const logs: string[] = []; let n = 0
    const s = new IndexScheduler(async () => { if (n++ === 0) throw new Error('boom') }, m => logs.push(m), 10)
    s.now(ws); s.now(ws); await s.flush()
    expect(n).toBe(2); expect(logs.length).toBe(1)
  })
  test('폴더 전송: 목차 파일이 스키마에 맞게 써진다 (임시 파일 없음)', async () => {
    const root = tempRoot(); fixture(root)
    const w: Workspace = { name: 'w', path: root }
    const { idx, written } = await new WorkspaceIndexer().write(w, 'Test Mac')
    expect(written).toBe(true)
    const disk = JSON.parse(readFileSync(join(root, '.clipment/workspace-index.json'), 'utf8'))
    expect(disk.seq).toBe(idx.seq); expect(() => assertValid('workspaceIndex', disk)).not.toThrow()
    expect(Object.keys(disk.files)).not.toContain('.clipment/workspace-index.json')
  })
  test('드라이브 로그인이 있으면 목차는 API 로 쓴다 (같은 파일 id 를 덮어씀)', async () => {
    const root = tempRoot(); fixture(root)
    const drive = new FakeDrive(); drive.mkdirs('ws', '.clipment')
    const f = fakeSession(drive); setDriveSession({ ...f.session, matches: () => true })
    const w: Workspace = { name: 'w', path: root }
    const ix = new WorkspaceIndexer()
    await ix.write(w, 'Test Mac')
    const hit = drive.find(['ws', '.clipment', 'workspace-index.json'])
    expect(hit).toBeDefined() // 드라이브의 <ws>/.clipment/workspace-index.json
    expect(drive.calls.some(c => c.startsWith('POST') || c.startsWith('PATCH'))).toBe(true)
    const created = [...drive.files.values()].find(x => x.name === 'workspace-index.json')
    expect(created).toBeDefined()
    const id = created!.id
    expect((await ix.write(w, 'Test Mac')).written).toBe(false) // files 가 같으면 다시 쓰지 않는다
    put(root, 'demo/project.json', '{"schema":1,"changed":true}')
    expect((await ix.write(w, 'Test Mac')).written).toBe(true) // 바뀌면 같은 파일 id 에 덮어씀
    expect([...drive.files.values()].filter(x => x.name === 'workspace-index.json').length).toBe(1)
    expect([...drive.files.values()].find(x => x.name === 'workspace-index.json')!.id).toBe(id)
    expect(() => assertValid('workspaceIndex', JSON.parse(created!.data!.toString('utf8')))).not.toThrow()
  })
})

describe('데몬 연결', () => {
  test('heartbeat 가 목차를 쓰되 files 가 같으면 다시 쓰지 않고, 상태 파일도 내용이 같으면 건너뛴다', async () => {
    const root = tempRoot(); fixture(root)
    process.env.CLIPMENT_HOME = mkdtempSync(join(tmpdir(), 'ws-home-'))
    await addWorkspace(root, { name: 'w', allowLocal: true })
    const d = new Daemon({ env: fakeEnv(), notifier: async () => {}, runner: async () => ({ code: 0, signal: null, timedOut: false, output: '' }), config: () => ({ ...DEFAULT_CONFIG, autoRun: 'off', renderTimeline: false }), noWatch: true, logger: new Logger(join(root, '..', 'd.log')), appDir: process.cwd() })
    await d.writeStatuses(); await d.indexSched.flush()
    const ixFile = join(root, '.clipment/workspace-index.json')
    const idx = JSON.parse(readFileSync(ixFile, 'utf8'))
    expect(idx.status).toBeUndefined()
    const st = JSON.parse(readFileSync(statusFile(root, idx.machine), 'utf8'))
    expect(idx.machine).toBe(st.machine)
    const before = { ix: readFileSync(ixFile, 'utf8'), st: readFileSync(statusFile(root, idx.machine), 'utf8'), m: statSync(ixFile).mtimeMs, ms: statSync(statusFile(root, idx.machine)).mtimeMs }
    takeWrites()
    await d.writeStatuses(); await d.indexSched.flush()
    expect(readFileSync(ixFile, 'utf8')).toBe(before.ix) // 목차는 그대로 (updated·seq 도)
    expect(readFileSync(statusFile(root, idx.machine), 'utf8')).toBe(before.st) // 상태도 내용이 같으면 건너뜀
    expect(statSync(ixFile).mtimeMs).toBe(before.m); expect(statSync(statusFile(root, idx.machine)).mtimeMs).toBe(before.ms)
    expect(takeWrites()).toBe(0)
    // 파일이 바뀌면 목차만 다시 쓴다 (seq·updated 오름)
    put(root, 'demo/project.json', '{"schema":1,"x":1}')
    await d.writeStatuses(); await d.indexSched.flush()
    const idx2 = JSON.parse(readFileSync(ixFile, 'utf8'))
    expect(idx2.seq).toBeGreaterThan(idx.seq)
    expect(idx2.files['demo/project.json'].md5).toBe(md5('{"schema":1,"x":1}'))
  })
  test('상태 파일: 내용이 바뀌면 바로, 같아도 heartbeat 절반이 지나면 updated 를 새로 쓴다', async () => {
    const root = tempRoot()
    const o = { autoRun: 'off' as const, heartbeatSec: 1800, problems: [], machine: 'M' }
    const t0 = new Date('2026-12-18T00:00:00Z')
    expect((await writeComputerStatus(root, { ...o, now: t0 }))!.updated).toBe(t0.toISOString())
    const f = statusFile(root, 'M'); const m0 = readFileSync(f, 'utf8')
    await writeComputerStatus(root, { ...o, now: new Date(t0.getTime() + 10 * 60_000) })
    expect(readFileSync(f, 'utf8')).toBe(m0) // 10분: 같음 → 안 씀
    await writeComputerStatus(root, { ...o, problems: [{ code: 'autorun_off', message: 'm' }], now: new Date(t0.getTime() + 11 * 60_000) })
    expect(readFileSync(f, 'utf8')).not.toBe(m0) // 내용이 바뀜 → 씀
    await writeComputerStatus(root, { ...o, problems: [{ code: 'autorun_off', message: 'm' }], now: new Date(t0.getTime() + 30 * 60_000) })
    expect(JSON.parse(readFileSync(f, 'utf8')).updated).toBe(new Date(t0.getTime() + 30 * 60_000).toISOString()) // 19분 지남(>15분) → 새로 씀
  })
  test('렌더러 능력 파일: 내용(updated 제외)이 같으면 다시 쓰지 않는다', async () => {
    const root = tempRoot()
    expect(await writeRendererCaps(root, { machine: 'M', text: false, now: new Date('2026-12-18T00:00:00Z') })).toBe(true)
    expect(await writeRendererCaps(root, { machine: 'M', text: false, now: new Date('2026-12-18T05:00:00Z') })).toBe(false)
    expect(await writeRendererCaps(root, { machine: 'M', text: true, now: new Date('2026-12-18T06:00:00Z') })).toBe(true) // 능력이 바뀜
  })
})
