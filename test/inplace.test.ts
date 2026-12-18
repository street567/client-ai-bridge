// 주기 파일 제자리 덮어쓰기: 구글 드라이브는 rename 을 "옛 파일 휴지통 + 새 id 파일"로 올려 폰이 옛 사본에 머문다.
// 상태(§20)·렌더러 능력(§21.7)·버전 파일(§18)은 같은 파일(inode)을 덮어쓰고, 뒤의 둘은 내용이 같으면 쓰지 않는다.
import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { mkdtempSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { agentInfoFile, rendererFile, statusFile, touchAgentInfo, writeComputerStatus, writeInPlace, writeRendererCaps } from '../src/core/index.ts'
import { tempRoot } from './helpers.ts'

const saved = { ...process.env }
beforeEach(() => {
  process.env.CLIPMENT_HOME = mkdtempSync(join(tmpdir(), 'clipment-inplace-'))
  process.env.CLIPMENT_MACHINE = 'Test Mac'
})
afterEach(() => { process.env = { ...saved } })

const status = (root: string, at: string, msg = 'x') =>
  writeComputerStatus(root, { autoRun: 'off', heartbeatSec: 300, problems: [{ code: 'autorun_off', message: msg }], now: new Date(at) })

describe('writeInPlace', () => {
  test('없으면 폴더째 만들고, 있으면 같은 inode 를 덮어씀 — 짧아져도 꼬리 없음, 임시 파일 없음', async () => {
    const root = tempRoot()
    await status(root, '2026-12-14T00:00:00Z', 'x'.repeat(300))
    const f = statusFile(root)
    const ino = statSync(f).ino
    await status(root, '2026-12-14T00:05:00Z', 'y')
    expect(statSync(f).ino).toBe(ino)
    const j = JSON.parse(readFileSync(f, 'utf8'))
    expect(j.updated).toBe('2026-12-14T00:05:00.000Z')
    expect(j.problems[0].message).toBe('y')
    expect(readdirSync(dirname(f))).toEqual(['Test-Mac.json'])
  })

  test('검증은 그대로: 스키마에 안 맞으면 쓰지 않고 기존 파일도 그대로', async () => {
    const root = tempRoot()
    await status(root, '2026-12-14T00:00:00Z')
    const f = statusFile(root)
    const before = readFileSync(f, 'utf8')
    await expect(writeInPlace(f, JSON.stringify({ schema: 1, machine: 'Test Mac' }))).rejects.toThrow()
    await expect(writeInPlace(f, 'not json')).rejects.toThrow('JSON')
    expect(readFileSync(f, 'utf8')).toBe(before)
  })

  test('skipUnchanged: 바이트가 같으면 쓰지 않는다(false), 다르면 쓴다(true)', async () => {
    const d = mkdtempSync(join(tmpdir(), 'inplace-')), f = join(d, 'a', 'x.txt')
    expect(await writeInPlace(f, 'hello', { skipUnchanged: true })).toBe(true)
    const m = statSync(f).mtimeMs
    await Bun.sleep(15)
    expect(await writeInPlace(f, 'hello', { skipUnchanged: true })).toBe(false)
    expect(statSync(f).mtimeMs).toBe(m)
    expect(await writeInPlace(f, 'hi', { skipUnchanged: true })).toBe(true)
    expect(readFileSync(f, 'utf8')).toBe('hi')
  })
})

describe('주기 파일', () => {
  test('렌더러 능력: 같은 inode, 내용이 같으면 건너뜀', async () => {
    const root = tempRoot()
    const now = new Date('2026-12-14T00:00:00Z')
    expect(await writeRendererCaps(root, { machine: 'Test Mac', text: false, now })).toBe(true)
    const f = rendererFile(root, 'Test Mac')
    const ino = statSync(f).ino, m = statSync(f).mtimeMs
    await Bun.sleep(15)
    expect(await writeRendererCaps(root, { machine: 'Test Mac', text: false, now })).toBe(false)
    expect(statSync(f).mtimeMs).toBe(m)
    expect(await writeRendererCaps(root, { machine: 'Test Mac', text: false, now: new Date('2026-12-14T00:05:00Z') })).toBe(false) // updated 만 다르면 안 씀 (0.21.2)
    expect(await writeRendererCaps(root, { machine: 'Test Mac', text: true, now: new Date('2026-12-14T00:06:00Z') })).toBe(true)
    expect(statSync(f).ino).toBe(ino)
    expect(readdirSync(dirname(f))).toEqual(['Test-Mac.json'])
  })

  test('버전 파일: 옛 버전을 같은 inode 로 고쳐 쓰고, 같으면 건너뜀', async () => {
    const root = tempRoot()
    const f = agentInfoFile(root)
    expect(await touchAgentInfo(root, { force: true })).toBe(true)
    const ino = statSync(f).ino
    // 옛 버전으로 되돌려 둔 뒤 다시 → 제자리 교체
    const old = JSON.parse(readFileSync(f, 'utf8'))
    writeFileSync(f, JSON.stringify({ ...old, version: '0.0.1' }, null, 2) + '\n')
    expect(await touchAgentInfo(root, { force: true })).toBe(true)
    expect(statSync(f).ino).toBe(ino)
    const m = statSync(f).mtimeMs
    await Bun.sleep(15)
    expect(await touchAgentInfo(root, { force: true })).toBe(false)
    expect(statSync(f).mtimeMs).toBe(m)
  })
})
