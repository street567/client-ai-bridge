// 계약 1.19 (SPEC §21.6): 원본 촬영 시각(captured)·넣은 순서((created,id))·기초 구조 순서(captured|added)
import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { spawnSync } from 'node:child_process'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  addResource, addResources, baseTimeline, initTimeline, listResources, loadEditState, nextResourceCreated, sortSources, startTimelineFromSources,
  type Resource,
} from '../src/core/index.ts'
import { capturedFromProbe, parseExifDate, parseMetaDate, readCaptured } from '../src/core/edit/captured.ts'
import { iso, tempRoot, uid } from './helpers.ts'

const vectors = JSON.parse(readFileSync(join(import.meta.dir, '../spec/conformance/source-order.json'), 'utf8'))

describe('source-order.json 시험 벡터', () => {
  for (const c of vectors.cases) {
    test(c.name, () => {
      expect(sortSources(c.resources, 'captured').map((r: any) => r.id)).toEqual(c.captured)
      expect(sortSources(c.resources, 'added').map((r: any) => r.id)).toEqual(c.added)
    })
  }
  test('captured 는 문자열이 아니라 시점으로 비교 (시간대 다른 값)', () => {
    const rs = [
      { id: 'r-a', created: '2026-12-04T10:00:00.001Z', captured: '2026-11-30T09:00:00+09:00' }, // = 00:00Z
      { id: 'r-b', created: '2026-12-04T10:00:00.002Z', captured: '2026-11-30T01:00:00Z' },
    ]
    expect(sortSources(rs, 'captured').map(r => r.id)).toEqual(['r-a', 'r-b'])
  })
})

describe('촬영 시각 해석 (순수)', () => {
  test('메타데이터 날짜', () => {
    expect(parseMetaDate('2024-05-01T10:20:30+0900')).toBe('2024-05-01T01:20:30.000Z')
    expect(parseMetaDate('2024-05-01T01:20:30.000000Z')).toBe('2024-05-01T01:20:30.000Z')
    expect(parseMetaDate('2024-05-01 10:20:30 -0500')).toBe('2024-05-01T15:20:30.000Z')
    expect(parseMetaDate('1970-01-01T00:00:00.000000Z')).toBeUndefined() // 0 으로 채운 값은 모름
    expect(parseMetaDate('nope')).toBeUndefined()
  })
  test('EXIF DateTimeOriginal (+오프셋, 없으면 이 컴퓨터 시간대)', () => {
    expect(parseExifDate('2024:05:01 10:20:30', '+09:00')).toBe('2024-05-01T01:20:30.000Z')
    expect(parseExifDate('2024:05:01 10:20:30')).toBe(new Date(2024, 4, 1, 10, 20, 30).toISOString())
    expect(parseExifDate('0000:00:00 00:00:00')).toBeUndefined()
  })
  test('ffprobe 태그 우선순위: quicktime creationdate → format creation_time → stream creation_time', () => {
    expect(capturedFromProbe({ format: { tags: { creation_time: '2024-01-01T00:00:00Z', 'com.apple.quicktime.creationdate': '2024-05-01T10:00:00+0900' } } })).toBe('2024-05-01T01:00:00.000Z')
    expect(capturedFromProbe({ format: { tags: {} }, streams: [{ tags: { creation_time: '2024-02-02T02:02:02.000000Z' } }] })).toBe('2024-02-02T02:02:02.000Z')
    expect(capturedFromProbe({ format: {} })).toBeUndefined()
  })
})

const hasFfmpeg = spawnSync('ffmpeg', ['-version']).status === 0
const ff = (args: string[]) => {
  const r = spawnSync('ffmpeg', ['-v', 'error', '-y', ...args])
  if (r.status !== 0) throw new Error(String(r.stderr))
}

const saved = { ...process.env }
let root: string
let dir: string
beforeEach(() => {
  root = tempRoot()
  dir = join(root, '..', `src-${uid()}`)
  mkdirSync(dir, { recursive: true })
  process.env.CLIPMENT_HOME = join(root, '..', `home-${uid()}`)
  mkdirSync(join(root, 'p'), { recursive: true })
  writeFileSync(join(root, 'p', 'project.json'), JSON.stringify({ schema: 1, id: 'p', title: 'p', created: iso() }))
})
afterEach(() => { process.env = { ...saved } })

describe.skipIf(!hasFfmpeg)('captured 추출 (ffmpeg 로 만든 작은 영상)', () => {
  test('creation_time 메타가 있으면 captured, 없으면 생략(파일 시각을 쓰지 않음)', async () => {
    const a = join(dir, 'a.mp4'), b = join(dir, 'b.mp4'), q = join(dir, 'q.mov')
    ff(['-f', 'lavfi', '-i', 'testsrc=s=64x64:d=0.5:r=10', '-metadata', 'creation_time=2024-05-01T01:02:03Z', '-pix_fmt', 'yuv420p', a])
    ff(['-f', 'lavfi', '-i', 'testsrc=s=64x64:d=0.5:r=10', '-pix_fmt', 'yuv420p', b])
    ff(['-f', 'lavfi', '-i', 'testsrc=s=64x64:d=0.5:r=10', '-metadata', 'com.apple.quicktime.creationdate=2023-12-31T23:30:00+0900', '-movflags', 'use_metadata_tags', '-pix_fmt', 'yuv420p', q])
    const [ra, rb, rq] = await addResources('p', [a, b, q])
    expect(ra!.captured).toBe('2024-05-01T01:02:03.000Z')
    expect(rb!.captured).toBeUndefined()
    expect('captured' in rb!).toBe(false)
    expect(rq!.captured).toBe('2023-12-31T14:30:00.000Z')
    expect(ra!.duration).toBeGreaterThan(0)
    // 파일에도 그대로, 스키마 통과(listResources 는 스키마 검사 후 읽음)
    expect((await listResources('p')).map(r => r.captured)).toEqual([ra!.captured, undefined, rq!.captured])
  })

  test.skipIf(process.platform !== 'darwin')('사진 EXIF DateTimeOriginal (맥 ImageIO)', async () => {
    const plain = join(dir, 'plain.jpg'), shot = join(dir, 'shot.jpg')
    ff(['-f', 'lavfi', '-i', 'testsrc=s=64x64', '-frames:v', '1', plain])
    const w = `ObjC.import('Foundation'); ObjC.import('ImageIO')
function run(argv) {
  const src = $.CGImageSourceCreateWithURL($.NSURL.fileURLWithPath(argv[0]), $())
  const img = $.CGImageSourceCreateImageAtIndex(src, 0, $())
  const dst = $.CGImageDestinationCreateWithURL($.NSURL.fileURLWithPath(argv[1]), $('public.jpeg'), 1, $())
  const exif = $.NSMutableDictionary.dictionary
  exif.setObjectForKey($('2024:05:01 10:20:30'), $('DateTimeOriginal'))
  exif.setObjectForKey($('+09:00'), $('OffsetTimeOriginal'))
  const props = $.NSMutableDictionary.dictionary
  props.setObjectForKey(exif, $('{Exif}'))
  $.CGImageDestinationAddImage(dst, img, props)
  return String($.CGImageDestinationFinalize(dst))
}`
    expect(spawnSync('/usr/bin/osascript', ['-l', 'JavaScript', '-e', w, plain, shot]).status).toBe(0)
    expect(await readCaptured(shot, 'image')).toBe('2024-05-01T01:20:30.000Z')
    expect(await readCaptured(plain, 'image')).toBeUndefined()
    const r = await addResource('p', shot)
    expect(r).toMatchObject({ kind: 'image', captured: '2024-05-01T01:20:30.000Z' })
  })
})

// 이하 ffmpeg 없이: probe·capture 주입
const probe = async (f: string) => f.endsWith('.m4a')
  ? { duration: 4, hasVideo: false, hasAudio: true }
  : f.endsWith('.jpg') ? { width: 800, height: 600, hasVideo: true, hasAudio: false }
    : { duration: f.includes('long') ? 5.5 : 2.25, width: 1080, height: 1920, fps: 29.97, hasVideo: true, hasAudio: true }
const capturedBy = (m: Record<string, string>) => async (file: string) => m[file.split('/').pop()!]
const touch = (...names: string[]) => names.map(n => { const f = join(dir, n); writeFileSync(f, n); return f })

describe('넣은 순서 (created 엄격 증가)', () => {
  test('여러 개를 한 번에 넣으면 고른 순서대로 created 가 엄격히 증가', async () => {
    const rs = await addResources('p', touch('c.mp4', 'a.mp4', 'b.mp4'), { probe, capture: async () => undefined })
    const ts = rs.map(r => Date.parse(r.created))
    expect(ts[0]! < ts[1]! && ts[1]! < ts[2]!).toBe(true)
    expect(sortSources(await listResources('p'), 'added').map(r => r.name)).toEqual(['c.mp4', 'a.mp4', 'b.mp4'])
  })
  test('nextResourceCreated: 이미 있는 것(미래 시각 포함)보다 1ms 뒤', () => {
    expect(nextResourceCreated([{ created: '2026-12-04T10:00:00.005Z' }], Date.parse('2026-12-04T10:00:00.005Z'))).toBe('2026-12-04T10:00:00.006Z')
    expect(nextResourceCreated([], Date.parse('2026-12-04T10:00:00.000Z'))).toBe('2026-12-04T10:00:00.000Z')
  })
})

describe('timeline_init 원본 모드 (기초 구조)', () => {
  const caps = { 'long.mp4': '2026-11-30T09:00:00Z', 'photo.jpg': '2026-11-29T18:30:00Z' } // mid.mp4 는 촬영 시각 모름

  test('기본 captured: 촬영 시간순(모르면 넣은 시각), 영상 전체·사진 3초 빈틈없이, 소리만은 sound 트랙 0초부터', async () => {
    const r = await startTimelineFromSources('p', { files: touch('long.mp4', 'mid.mp4', 'photo.jpg', 'voice.m4a'), probe, capture: capturedBy(caps) })
    expect(r).toMatchObject({ existed: false, order: 'captured' })
    const rs = await listResources('p')
    const id = (n: string) => rs.find(x => x.name === n)!.id
    expect(r.added).toEqual(['long.mp4', 'mid.mp4', 'photo.jpg', 'voice.m4a'].map(id))
    expect(r.used).toEqual(['photo.jpg', 'long.mp4', 'mid.mp4', 'voice.m4a'].map(id))
    const tl = r.state.timeline
    expect(tl.canvas).toEqual({ width: 800, height: 600, fps: 30, background: '#000000' })
    expect(tl.tracks).toEqual([
      { id: 'main', kind: 'video', name: 'Main', items: [
        { id: 'clip-1', kind: 'image', src: id('photo.jpg'), start: 0, end: 3, name: 'photo.jpg', fit: 'contain' },
        { id: 'clip-2', kind: 'video', src: id('long.mp4'), start: 3, end: 8.5, name: 'long.mp4', sourceIn: 0, fit: 'contain' },
        { id: 'clip-3', kind: 'video', src: id('mid.mp4'), start: 8.5, end: 10.75, name: 'mid.mp4', sourceIn: 0, fit: 'contain' },
      ] },
      { id: 'sound', kind: 'audio', name: 'Sound', items: [
        { id: 'sound-1', kind: 'audio', src: id('voice.m4a'), start: 0, end: 4, name: 'voice.m4a', sourceIn: 0 },
      ] },
    ])
    expect(r.state.rev).toBe(0)
  })

  test('order=added: 넣은 순서, ids 로 일부만', async () => {
    const rs = await addResources('p', touch('long.mp4', 'mid.mp4', 'photo.jpg'), { probe, capture: capturedBy(caps) })
    const r = await startTimelineFromSources('p', { order: 'added', ids: [rs[2]!.id, rs[0]!.id] })
    expect(r.used).toEqual([rs[0]!.id, rs[2]!.id])
    expect(r.state.timeline.tracks[0]!.items.map(i => [i.src, i.start, i.end])).toEqual([[rs[0]!.id, 0, 5.5], [rs[2]!.id, 5.5, 8.5]])
    expect(r.state.timeline.canvas).toMatchObject({ width: 1080, height: 1920, fps: 30 })
  })

  test('벡터 순서 그대로 (source-order.json 첫 사례를 리소스로)', () => {
    const c = vectors.cases[0]
    const rs = c.resources.map((r: any) => ({ schema: 1, kind: 'video', path: `resources/${r.id}.mp4`, duration: 1, ...r })) as Resource[]
    for (const order of ['captured', 'added'] as const) {
      expect(baseTimeline(rs, order)!.tracks[0]!.items.map(i => i.src)).toEqual(c[order])
    }
  })

  test('이미 타임라인이 있으면 그대로, 영상·사진이 없으면 오류, 없는 id 는 오류', async () => {
    await expect(startTimelineFromSources('p', {})).rejects.toThrow('원본')
    await addResources('p', touch('voice.m4a'), { probe, capture: async () => undefined })
    await expect(startTimelineFromSources('p', {})).rejects.toThrow('원본')
    await expect(startTimelineFromSources('p', { ids: ['r-nope'] })).rejects.toThrow('r-nope')
    expect(await loadEditState('p')).toBeNull()
    const st = await initTimeline('p', { width: 90, height: 160, fps: 10 })
    const r = await startTimelineFromSources('p', { files: touch('mid.mp4'), probe })
    expect(r.existed).toBe(true)
    expect(r.state.snapshot).toBe(st.snapshot)
    expect((await listResources('p')).length).toBe(1) // 이미 있으면 파일도 넣지 않음
  })
})
