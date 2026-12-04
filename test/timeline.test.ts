import { beforeAll, describe, expect, test } from 'bun:test'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { initProject, listComments, publishVersion, setDownloader } from '../src/core/index.ts'
import { readAutoUpdate } from '../src/relay/lib.ts'
import { assertTimelineItems } from '../src/core/timeline.ts'
import { SUPPORTED } from '../src/core/contract.ts'
import { appWrite, iso, tempRoot, uid } from './helpers.ts'

const FF = '/opt/homebrew/bin/ffmpeg'
let clip: string
beforeAll(() => {
  const d = mkdtempSync(join(tmpdir(), 'cliprev-tl-'))
  clip = join(d, 'c.mp4')
  expect(spawnSync(FF, ['-y', '-v', 'error', '-f', 'lavfi', '-i', 'testsrc=size=320x180:rate=30:duration=1', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', clip]).status).toBe(0)
})
const items = [
  { id: 'bg-01', kind: 'video', name: 'temples_clouds.mp4', start: 0, end: 0.8, sourceIn: 4, role: '배경', note: '구름 낀 사찰' },
  { id: 'bgm', kind: 'music', name: 'calm.mp3', start: 0, end: 1 },
]
const versionsDir = (slug: string) => join(process.env.CLIPREV_ROOT!, slug, 'versions')

describe('publish timeline (SPEC §19)', () => {
  test('timeline 을 주면 versions/v001/timeline.json 이 유효하게 쓰이고 활동 기록에 리소스 개수', async () => {
    tempRoot(); setDownloader(null)
    await initProject('tl')
    await publishVersion('tl', clip, { noOriginal: true, timeline: items })
    const f = join(versionsDir('tl'), 'v001', 'timeline.json')
    const t = JSON.parse(readFileSync(f, 'utf8'))
    expect(t).toMatchObject({ schema: 1, version: 1 })
    expect(t.items).toEqual(items)
    expect(readdirSync(join(versionsDir('tl'), 'v001')).filter(n => n.startsWith('.'))).toEqual([])
    const act = readFileSync(join(process.env.CLIPREV_ROOT!, '.clipment/activity', readdirSync(join(process.env.CLIPREV_ROOT!, '.clipment/activity'))[0]!), 'utf8')
    expect(act).toContain('리소스 2개')
  })
  test('timeline 없으면 파일을 만들지 않는다', async () => {
    tempRoot(); setDownloader(null)
    await initProject('tl')
    await publishVersion('tl', clip, { noOriginal: true })
    expect(existsSync(join(versionsDir('tl'), 'v001', 'timeline.json'))).toBe(false)
  })
  test('잘못된 timeline(이름에 경로, end 없음, id 중복, end<=start)은 게시 전체를 거절하고 아무것도 만들지 않는다', async () => {
    tempRoot(); setDownloader(null)
    await initProject('tl')
    const bad: any[] = [
      [{ id: 'a', kind: 'video', name: '/Users/x/a.mp4', start: 0, end: 1 }],
      [{ id: 'a', kind: 'video', name: 'a.mp4', start: 0 }],
      [{ id: 'a', kind: 'video', name: 'a.mp4', start: 0, end: 1 }, { id: 'a', kind: 'image', name: 'b.png', start: 0, end: 1 }],
      [{ id: 'a', kind: 'video', name: 'a.mp4', start: 2, end: 1 }],
      'nope',
    ]
    for (const tl of bad) await expect(publishVersion('tl', clip, { noOriginal: true, timeline: tl })).rejects.toThrow()
    expect(existsSync(versionsDir('tl')) ? readdirSync(versionsDir('tl')) : []).toEqual([])
    expect(() => assertTimelineItems(items)).not.toThrow()
  })
})

describe('resource 코멘트 통과 / 계약 1.15', () => {
  test('list_comments 가 resource 를 그대로 싣는다', async () => {
    const root = tempRoot(); setDownloader(null)
    await initProject('rs')
    const id = uid()
    appWrite(root, 'rs', `comments/${id}.json`, { schema: 1, id, version: 1, t: 1, end: null, tag: 'other', text: '이거 바꿔줘', author: 'user', created: iso(),
      resource: { id: 'bg-03', name: 'temples_clouds.mp4', kind: 'video' } })
    const cs = await listComments('rs')
    expect(cs[0]!.resource).toEqual({ id: 'bg-03', name: 'temples_clouds.mp4', kind: 'video' })
  })
  test('SUPPORTED = 1.15 = spec/contract.json', () => {
    expect(SUPPORTED).toEqual({ major: 1, minor: 19 })
  })
})

describe('readAutoUpdate 기본값', () => {
  test('없는 파일·필드 → true, 명시적 false → false, 깨진 파일 → false', () => {
    const d = mkdtempSync(join(tmpdir(), 'cliprev-au-'))
    expect(readAutoUpdate(join(d, 'none.json'))).toBe(true)
    const f = join(d, 'c.json')
    writeFileSync(f, '{}'); expect(readAutoUpdate(f)).toBe(true)
    writeFileSync(f, '{"autoUpdate":false}'); expect(readAutoUpdate(f)).toBe(false)
    writeFileSync(f, '{bad'); expect(readAutoUpdate(f)).toBe(false)
  })
})
