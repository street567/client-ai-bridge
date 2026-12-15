// 지난 버전 영상 정리 (SPEC §27, 계약 1.25): 순수 규칙(시험 벡터) + 게시 흐름
import { afterEach, beforeAll, describe, expect, test } from 'bun:test'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  FolderTransport, assertValid, initProject, pickPrunable, pruneOldVideos, publishVersion, setTransportFactory, setUploadVersion, setDownloader,
  type CloudTransport,
} from '../src/core/index.ts'
import { tempRoot } from './helpers.ts'

const FF = '/opt/homebrew/bin/ffmpeg'
let video: string
beforeAll(() => {
  video = join(mkdtempSync(join(tmpdir(), 'cliprev-prune-')), 'v.mp4')
  const r = spawnSync(FF, ['-y', '-v', 'error', '-f', 'lavfi', '-i', 'testsrc=size=320x180:rate=15:duration=1', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=1',
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', video])
  expect(r.status).toBe(0)
})
afterEach(() => setTransportFactory(null))

const vectors = JSON.parse(readFileSync(join(import.meta.dir, '../spec/conformance/prune.json'), 'utf8'))
describe('prune.json 시험 벡터', () => {
  for (const c of vectors.cases) {
    test(c.name, () => {
      expect(pickPrunable({ keepOldVideos: c.keepOldVideos, since: c.since, uploadVersion: c.uploadVersion, versions: c.versions })).toEqual(c.expected)
    })
  }
})

const readJ = (p: string) => JSON.parse(readFileSync(p, 'utf8'))
const setWs = (root: string, patch: Record<string, unknown>) => {
  const f = join(root, 'workspace.json')
  const cur = existsSync(f) ? readJ(f) : { schema: 1, name: 'ws' }
  writeFileSync(f, JSON.stringify({ ...cur, ...patch }))
}
const vd = (root: string, slug: string, n: number) => join(root, slug, 'versions', `v${String(n).padStart(3, '0')}`)
const has = (root: string, slug: string, n: number, f: string) => existsSync(join(vd(root, slug, n), f))
async function setup(slug: string) { const root = tempRoot(); setDownloader(null); await initProject(slug); return root }

describe('게시 뒤 정리', () => {
  test('기본(필드 없음)이면 지난 버전의 영상만 지우고 기록은 남김, 최신은 그대로, pruned.json 은 스키마를 통과', async () => {
    const root = await setup('pr1')
    await publishVersion('pr1', video)
    expect(has(root, 'pr1', 1, 'preview.mp4')).toBe(true) // 첫 게시: 지울 이전 버전 없음
    await publishVersion('pr1', video)
    expect(has(root, 'pr1', 1, 'preview.mp4')).toBe(false)
    expect(has(root, 'pr1', 1, 'original.mp4')).toBe(false)
    expect(has(root, 'pr1', 1, 'meta.json')).toBe(true)
    expect(has(root, 'pr1', 2, 'preview.mp4') && has(root, 'pr1', 2, 'original.mp4')).toBe(true)
    const marker = readJ(join(vd(root, 'pr1', 1), 'pruned.json'))
    expect(() => assertValid('pruned', marker)).not.toThrow()
    expect(marker.files).toEqual(['preview.mp4', 'original.mp4'])
    expect(has(root, 'pr1', 2, 'pruned.json')).toBe(false)
    expect(() => assertValid('pruneSince', readJ(join(root, '.clipment', 'prune-since.json')))).not.toThrow()
    await publishVersion('pr1', video)
    expect(has(root, 'pr1', 2, 'preview.mp4')).toBe(false)
    expect(has(root, 'pr1', 3, 'preview.mp4')).toBe(true)
  })

  test('keepOldVideos true 면 지우지 않고, false 로 되돌리면 다음 게시에서 지운다', async () => {
    const root = await setup('pr2')
    setWs(root, { keepOldVideos: true })
    await publishVersion('pr2', video); await publishVersion('pr2', video)
    expect(has(root, 'pr2', 1, 'preview.mp4')).toBe(true)
    expect(has(root, 'pr2', 1, 'pruned.json')).toBe(false)
    setWs(root, { keepOldVideos: false })
    await publishVersion('pr2', video)
    expect(has(root, 'pr2', 1, 'preview.mp4')).toBe(false)
    expect(has(root, 'pr2', 2, 'preview.mp4')).toBe(false)
  })

  test('기능이 켜지기 전(since 이전)에 만든 버전은 지우지 않는다', async () => {
    const root = await setup('pr3')
    await publishVersion('pr3', video)
    writeFileSync(join(root, '.clipment', 'prune-since.json'), JSON.stringify({ schema: 1, since: new Date(Date.now() + 60_000).toISOString(), by: 'x' }))
    await publishVersion('pr3', video)
    expect(has(root, 'pr3', 1, 'preview.mp4')).toBe(true)
    expect(has(root, 'pr3', 1, 'pruned.json')).toBe(false)
  })

  test('since 파일이 없으면 지우지 않고(옛 워크스페이스에서 직접 호출), 게시가 한 번 만들어 둔다', async () => {
    const root = await setup('pr4')
    await publishVersion('pr4', video); await publishVersion('pr4', video)
    expect(existsSync(join(root, '.clipment', 'prune-since.json'))).toBe(true)
    rmSyncSafe(join(root, '.clipment', 'prune-since.json'))
    expect((await pruneOldVideos('pr4')).pruned).toEqual([]) // since 없음 = 아무도 안 지움
    expect(has(root, 'pr4', 2, 'preview.mp4')).toBe(true)
  })

  test('게시가 실패하면 아무것도 지우지 않는다', async () => {
    const root = await setup('pr5')
    await publishVersion('pr5', video)
    await expect(publishVersion('pr5', video, { copyOriginal: async () => { throw new Error('boom') } })).rejects.toThrow()
    expect(has(root, 'pr5', 1, 'preview.mp4')).toBe(true)
    expect(has(root, 'pr5', 1, 'original.mp4')).toBe(true)
    expect(has(root, 'pr5', 1, 'pruned.json')).toBe(false)
    await expect(publishVersion('pr5', '/nope/x.mp4')).rejects.toThrow()
    expect(has(root, 'pr5', 1, 'preview.mp4')).toBe(true)
  })

  test('pruned.json 은 영상 파일을 지우기 전에 쓰인다', async () => {
    const root = await setup('pr6')
    const base = new FolderTransport()
    const seen: { rel: string; previewStillThere: boolean; originalStillThere: boolean }[] = []
    const wrap: CloudTransport = Object.create(base, {
      writeNew: { value: async (ws: any, rel: string, data: any) => {
        if (rel.endsWith('/pruned.json')) {
          const dir = rel.slice(0, -'pruned.json'.length)
          seen.push({ rel, previewStillThere: existsSync(join(ws.path, dir, 'preview.mp4')), originalStillThere: existsSync(join(ws.path, dir, 'original.mp4')) })
        }
        return base.writeNew(ws, rel, data)
      } },
    })
    await publishVersion('pr6', video)
    setTransportFactory(() => wrap)
    await publishVersion('pr6', video)
    expect(seen).toHaveLength(1)
    expect(seen[0]!.previewStillThere && seen[0]!.originalStillThere).toBe(true)
    expect(has(root, 'pr6', 1, 'preview.mp4')).toBe(false)
  })

  test('표시를 쓰지 못하면 그 버전의 영상은 지우지 않고 게시는 성공한다', async () => {
    const root = await setup('pr7')
    const base = new FolderTransport()
    const wrap: CloudTransport = Object.create(base, {
      writeNew: { value: async (ws: any, rel: string, data: any) => { if (rel.endsWith('/pruned.json')) throw new Error('disk'); return base.writeNew(ws, rel, data) } },
    })
    await publishVersion('pr7', video)
    setTransportFactory(() => wrap)
    const m = await publishVersion('pr7', video)
    expect(m.version).toBe(2)
    expect(has(root, 'pr7', 1, 'preview.mp4')).toBe(true)
  })

  test('업로드용으로 지정한 버전은 지우지 않는다', async () => {
    const root = await setup('pr8')
    await publishVersion('pr8', video)
    await setUploadVersion('pr8', 1, { author: 'user' })
    await publishVersion('pr8', video); await publishVersion('pr8', video)
    expect(has(root, 'pr8', 1, 'original.mp4')).toBe(true)
    expect(has(root, 'pr8', 2, 'preview.mp4')).toBe(false)
  })

  test('최신 버전은 직접 호출해도 지우지 않고, 두 번째 실행은 변화가 없다(멱등)', async () => {
    const root = await setup('pr9')
    await publishVersion('pr9', video); await publishVersion('pr9', video)
    const again = await pruneOldVideos('pr9')
    expect(again.pruned).toEqual([])
    expect(has(root, 'pr9', 2, 'preview.mp4')).toBe(true)
    const before = readFileSync(join(vd(root, 'pr9', 1), 'pruned.json'), 'utf8')
    await pruneOldVideos('pr9')
    expect(readFileSync(join(vd(root, 'pr9', 1), 'pruned.json'), 'utf8')).toBe(before)
  })

  test('표시만 있고 영상이 남은 버전(지우다 멈춤)은 새 표시 없이 마저 지운다', async () => {
    const root = await setup('pr10')
    await publishVersion('pr10', video); await publishVersion('pr10', video)
    writeFileSync(join(vd(root, 'pr10', 2), 'pruned.json'), JSON.stringify({ schema: 1, at: new Date().toISOString(), files: ['preview.mp4'], by: 'x' }))
    await publishVersion('pr10', video)
    expect(has(root, 'pr10', 2, 'preview.mp4')).toBe(false)
    expect(readJ(join(vd(root, 'pr10', 2), 'pruned.json')).files).toEqual(['preview.mp4']) // 그대로
  })
})

import { rmSync } from 'node:fs'
function rmSyncSafe(p: string) { rmSync(p, { force: true }) }
