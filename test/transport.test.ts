// 저장소 전송 계층: 경로 검사, FolderTransport 왕복, FallbackTransport(가짜 전송), 팩토리 바꿔 끼우기, 경로 기반 JSON 도우미 연결
import { afterEach, describe, expect, test } from 'bun:test'
import { existsSync, mkdirSync, readFileSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  CloudReadError, FallbackTransport, FolderTransport, ValidationError, readJson, readJsonStrict, listJsonStems, setStrictIo, setTransportFactory, transportFor,
  writeJsonNew, writeInPlace, type CloudTransport, type Workspace,
} from '../src/core/index.ts'
import { appWrite, tempRoot, uid } from './helpers.ts'

afterEach(() => { setTransportFactory(null); setStrictIo(null) })
const wsOf = (path: string): Workspace => ({ name: 'w', path })
const dec = (b: Uint8Array | null) => (b ? Buffer.from(b).toString('utf8') : null)

describe('경로 검사', () => {
  const ws = wsOf(tempRoot())
  const t = new FolderTransport()
  test('절대 경로·.. ·빈 값·역슬래시·NUL 거부', async () => {
    for (const bad of ['/etc/passwd', '../x', 'a/../../x', 'a/..', '', 'a\\b', 'a\0b', 'C:/x'])
      await expect(t.writeNew(ws, bad, 'x')).rejects.toThrow(ValidationError)
    await expect(t.read(ws, '../x')).rejects.toThrow(ValidationError)
    await expect(t.exists(ws, '/abs')).rejects.toThrow(ValidationError)
    await expect(t.list(ws, '../')).rejects.toThrow(ValidationError)
  })
  test('심볼릭 링크로 워크스페이스 밖을 가리키면 거부', async () => {
    const outside = mkdtempSync(join(tmpdir(), 'outside-'))
    symlinkSync(outside, join(ws.path, 'esc'))
    await expect(t.writeNew(ws, 'esc/a.txt', 'x')).rejects.toThrow(ValidationError)
    await expect(t.read(ws, 'esc/a.txt')).rejects.toThrow(ValidationError)
    expect(existsSync(join(outside, 'a.txt'))).toBe(false)
  })
})

describe('FolderTransport 왕복', () => {
  test('writeNew 는 있으면 실패, writeReplace 는 교체, 임시 파일 안 남김', async () => {
    const ws = wsOf(tempRoot()); const t = new FolderTransport()
    expect(t.kind).toBe('folder')
    await t.writeNew(ws, 'a/b/c.txt', 'one')
    expect(dec(await t.read(ws, 'a/b/c.txt'))).toBe('one')
    await expect(t.writeNew(ws, 'a/b/c.txt', 'two')).rejects.toThrow('이미 존재')
    await t.writeReplace(ws, 'a/b/c.txt', 'two')
    expect(dec(await t.read(ws, 'a/b/c.txt'))).toBe('two')
    expect(await t.list(ws, 'a/b')).toEqual(['c.txt'])
  })
  test('writeInPlace 는 같은 inode, skipUnchanged', async () => {
    const ws = wsOf(tempRoot()); const t = new FolderTransport()
    expect(await t.writeInPlace(ws, 'x/s.txt', 'aaaa')).toBe(true)
    const ino = statSync(join(ws.path, 'x/s.txt')).ino
    expect(await t.writeInPlace(ws, 'x/s.txt', 'aaaa', { skipUnchanged: true })).toBe(false)
    expect(await t.writeInPlace(ws, 'x/s.txt', 'bb')).toBe(true)
    expect(statSync(join(ws.path, 'x/s.txt')).ino).toBe(ino)
    expect(readFileSync(join(ws.path, 'x/s.txt'), 'utf8')).toBe('bb')
  })
  test('read: 없음 null, exists, list: 점 파일·없는 폴더', async () => {
    const ws = wsOf(tempRoot()); const t = new FolderTransport()
    expect(await t.read(ws, 'none.txt')).toBeNull()
    expect(await t.exists(ws, 'none.txt')).toBe(false)
    expect(await t.list(ws, 'nodir')).toEqual([])
    mkdirSync(join(ws.path, 'd')); writeFileSync(join(ws.path, 'd/.hid.tmp'), ''); writeFileSync(join(ws.path, 'd/v.json'), '{}')
    expect(await t.list(ws, 'd')).toEqual(['v.json'])
    expect(await t.exists(ws, 'd/v.json')).toBe(true)
  })
  test('readStrict: 없음 null, 입출력 오류는 CloudReadError, strict list 도 같다', async () => {
    const ws = wsOf(tempRoot()); const t = new FolderTransport()
    expect(await t.readStrict(ws, 'none.json')).toBeNull()
    await t.writeNew(ws, 'k.json', '{"a":1}')
    expect(dec(await t.readStrict(ws, 'k.json'))).toBe('{"a":1}')
    setStrictIo({ readFile: async () => { throw Object.assign(new Error('x'), { code: 'EDEADLK' }) }, readdir: async () => { throw Object.assign(new Error('x'), { code: 'EIO' }) } })
    await expect(t.readStrict(ws, 'k.json')).rejects.toBeInstanceOf(CloudReadError)
    await expect(t.list(ws, '.', { strict: true })).rejects.toBeInstanceOf(CloudReadError)
  })
})

/** 호출 기록 + 실패 주입이 되는 가짜 전송 */
function fake(kind: 'folder' | 'gdrive-api', over: Partial<Record<keyof CloudTransport, any>> = {}) {
  const calls: string[] = []
  const t: any = {
    kind, calls,
    writeNew: async (_w: any, r: string) => { calls.push('writeNew ' + r) },
    writeReplace: async (_w: any, r: string) => { calls.push('writeReplace ' + r) },
    writeInPlace: async (_w: any, r: string) => { calls.push('writeInPlace ' + r); return true },
    read: async () => { calls.push('read'); return null },
    readStrict: async () => { calls.push('readStrict'); return null },
    list: async () => { calls.push('list'); return [] },
    exists: async () => { calls.push('exists'); return false },
    ...over,
  }
  return t as CloudTransport & { calls: string[] }
}
const boom = async () => { throw new Error('api down') }

describe('FallbackTransport', () => {
  const ws = wsOf('/x')
  test('주 전송이 되면 보조는 건드리지 않는다', async () => {
    const a = fake('gdrive-api'), b = fake('folder')
    const f = new FallbackTransport(a, b, () => {})
    expect(f.kind).toBe('gdrive-api')
    await f.writeNew(ws, 'a.json', 'x'); await f.writeReplace(ws, 'a.json', 'x'); await f.writeInPlace(ws, 'a.json', 'x')
    expect(a.calls.length).toBe(3); expect(b.calls).toEqual([])
  })
  test('쓰기 실패 → 보조로 쓰고 알림은 한 번만', async () => {
    const a = fake('gdrive-api', { writeNew: boom, writeReplace: boom, writeInPlace: boom }), b = fake('folder')
    const seen: string[] = []
    const f = new FallbackTransport(a, b, (op) => seen.push(op))
    await f.writeNew(ws, 'a.json', 'x'); await f.writeReplace(ws, 'b.json', 'x')
    expect(await f.writeInPlace(ws, 'c.json', 'x')).toBe(true)
    expect(b.calls).toEqual(['writeNew a.json', 'writeReplace b.json', 'writeInPlace c.json'])
    expect(seen).toEqual(['writeNew'])
  })
  test('둘 다 실패하면 보조의 오류', async () => {
    const f = new FallbackTransport(fake('gdrive-api', { writeNew: boom }), fake('folder', { writeNew: async () => { throw new Error('disk full') } }), () => {})
    await expect(f.writeNew(ws, 'a', 'x')).rejects.toThrow('disk full')
  })
  test('읽기: 주가 null 이면 보조, 주가 던지면 보조, 보조도 null 이면 주의 오류를 숨기지 않는다', async () => {
    const data = Buffer.from('hi')
    const f1 = new FallbackTransport(fake('gdrive-api'), fake('folder', { read: async () => data }), () => {})
    expect(dec(await f1.read(ws, 'a'))).toBe('hi')
    const f2 = new FallbackTransport(fake('gdrive-api', { readStrict: boom }), fake('folder', { readStrict: async () => data }), () => {})
    expect(dec(await f2.readStrict(ws, 'a'))).toBe('hi')
    const f3 = new FallbackTransport(fake('gdrive-api', { readStrict: boom }), fake('folder'), () => {})
    await expect(f3.readStrict(ws, 'a')).rejects.toThrow('api down')
    const f4 = new FallbackTransport(fake('gdrive-api', { read: async () => data }), fake('folder', { read: boom }), () => {})
    expect(dec(await f4.read(ws, 'a'))).toBe('hi')   // 주가 읽으면 보조는 부르지 않음
  })
  test('list 는 던질 때만 보조, exists 는 둘 중 하나라도 true', async () => {
    const f = new FallbackTransport(fake('gdrive-api', { list: boom, exists: boom }), fake('folder', { list: async () => ['a.json'], exists: async () => true }), () => {})
    expect(await f.list(ws, 'd')).toEqual(['a.json'])
    expect(await f.exists(ws, 'd/a')).toBe(true)
  })
})

describe('팩토리와 경로 기반 JSON 도우미', () => {
  test('기본은 공유 FolderTransport, 팩토리를 바꾸면 모든 JSON 읽기·쓰기가 그 전송을 거친다', async () => {
    const root = tempRoot()
    expect(transportFor(wsOf(root)).kind).toBe('folder')
    expect(transportFor(wsOf(root))).toBe(transportFor(wsOf('/other')))
    const seen: string[] = []
    const rec = fake('gdrive-api', {
      writeNew: async (_w: any, r: string) => { seen.push('new ' + r) },
      writeInPlace: async (_w: any, r: string) => { seen.push('inplace ' + r); return true },
      read: async (_w: any, r: string) => { seen.push('read ' + r); return Buffer.from('{"ok":1}') },
      readStrict: async (_w: any, r: string) => { seen.push('strict ' + r); return Buffer.from('{"s":1}') },
      list: async (_w: any, r: string) => { seen.push('list ' + r); return ['a.json', 'b.txt', 'c.json'] },
    })
    setTransportFactory(() => rec)
    const file = join(root, 'p', 'comments', 'c1.json')   // CLIPREV_ROOT = root (tempRoot) → 상대 경로 p/comments/c1.json
    expect(await readJson(file)).toEqual({ ok: 1 })
    expect(await readJsonStrict(file)).toEqual({ s: 1 })
    expect(await listJsonStems(join(root, 'p', 'comments'))).toEqual(['a', 'c'])
    await writeInPlace(join(root, '.clipment', 'status', 'm.json'), '{}')
    await expect(writeJsonNew(join(root, 'workspace.json'), { schema: 1, name: 'w' })).resolves.toBeUndefined()
    expect(seen).toEqual(['read p/comments/c1.json', 'strict p/comments/c1.json', 'list p/comments', 'inplace .clipment/status/m.json', 'new workspace.json'])
  })
  test('실제 폴더 전송에서 코멘트 파일 왕복', async () => {
    const root = tempRoot(); const id = uid()
    appWrite(root, 'p', `comments/${id}.json`, { schema: 1, id })
    expect((await readJson(join(root, 'p', 'comments', `${id}.json`))).id).toBe(id)
    expect(await listJsonStems(join(root, 'p', 'comments'))).toEqual([id])
  })
})
