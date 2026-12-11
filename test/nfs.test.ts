import { expect, test } from 'bun:test'
import { memoryUsage } from 'bun:jsc'
import { mkdtempSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import * as nfs from '../src/core/nfs.ts'
import { footprintMB, shouldRestart } from '../src/core/footprint.ts'

const dir = () => { const d = join(mkdtempSync(join(tmpdir(), 'nfs-')), '내 드라이브', 'x'.repeat(100)); nfs.mkdirSync(d, { recursive: true }); return d }

test('한글 경로에서 node:fs 와 같은 결과', () => {
  const d = dir(), f = join(d, '메모.json'), g = join(d, '둘.json')
  nfs.writeFileSync(f, '{"a":1}')
  expect(readFileSync(f, 'utf8')).toBe('{"a":1}')
  expect(nfs.readFileSync(f, 'utf8')).toBe('{"a":1}')
  nfs.copyFileSync(f, g)
  expect(nfs.readdirSync(d).sort()).toEqual(readdirSync(d).sort())
  expect(nfs.readdirSync(d, { withFileTypes: true }).every(e => typeof e.name === 'string' && e.isFile())).toBe(true)
  expect(typeof nfs.realpathSync(f)).toBe('string')
  nfs.unlinkSync(g)
  expect(nfs.existsSync(g)).toBe(false)
  expect(nfs.statSync(g, { throwIfNoEntry: false })).toBeUndefined()
  expect(() => nfs.readFileSync(g)).toThrow('ENOENT')
})

test('한글 경로를 반복 확인해도 메모리가 늘지 않는다 (Bun 1.3.12 문자열 경로는 약 280~400바이트/호출)', () => {
  // 같은 문자열 객체를 다시 쓰면 새지 않으므로 실제 코드처럼 매번 경로를 새로 만든다
  const d = dir(), N = 60_000
  const run = () => {
    for (let i = 0; i < N; i++) { nfs.existsSync(join(d, `없음${i % 50}.json`)); nfs.statSync(join(d, `없음${i % 50}`), { throwIfNoEntry: false }) }
    Bun.gc(true); return memoryUsage().current
  }
  run()
  const a = run(), b = run()
  expect((b - a) / (N * 2)).toBeLessThan(80)
})

test('src 는 동기 fs 함수를 nfs.ts 에서만 가져온다', () => {
  const names = new Set(Object.keys(nfs)), bad: string[] = []
  for (const rel of new Bun.Glob('**/*.ts').scanSync(join(import.meta.dir, '../src'))) {
    if (rel === 'core/nfs.ts' || rel.startsWith('relay/')) continue
    const s = readFileSync(join(import.meta.dir, '../src', rel), 'utf8')
    for (const m of s.matchAll(/import\s*\{([^}]*)\}\s*from\s*['"](?:node:)?fs['"]/g))
      for (const n of m[1]!.split(',').map(x => x.trim().split(/\s+/)[0]!)) if (names.has(n)) bad.push(`${rel}: ${n}`)
    if (/import\s+(\*\s+as\s+)?\w+\s+from\s*['"](node:)?fs['"]/.test(s)) bad.push(`${rel}: 통째 import`)
  }
  expect(bad).toEqual([])
})

test('footprint: 양수, 한도 판정', () => {
  expect(footprintMB()).toBeGreaterThan(1)
  expect(shouldRestart(300, false, 400, 1000)).toBe(false)
  expect(shouldRestart(500, true, 400, 1000)).toBe(false)
  expect(shouldRestart(500, false, 400, 1000)).toBe(true)
  expect(shouldRestart(1100, true, 400, 1000)).toBe(true)
})

test('데스크톱 확장 번들(Node)에 bun: 모듈이 정적으로 들어가지 않는다', async () => {
  const out = await Bun.build({ entrypoints: [join(import.meta.dir, '../src/server.ts')], target: 'node' })
  expect(out.success).toBe(true)
  expect((await out.outputs[0]!.text()).match(/from\s*["']bun:[^"']*["']|import\s*["']bun:/g)).toBeNull()
})

test.if(process.platform === 'darwin')('맥에서는 RSS 가 아니라 phys_footprint 를 읽는다', () => {
  const top = Number(Bun.spawnSync(['footprint', '-p', String(process.pid), '-f', 'bytes']).stdout.toString().match(/phys_footprint: (\d+)/)?.[1] ?? 0) / 1048576
  if (top) expect(Math.abs(footprintMB() - top)).toBeLessThan(30)
})
