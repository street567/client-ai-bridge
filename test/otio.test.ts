// 표준 타임라인 (SPEC §23, 계약 1.20): 편집 타임라인 ↔ OpenTimelineIO JSON
import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  compactTimeline, fromOtio, initTimeline, isValid, kindForPath, otioText, toFrames, toOtio, writeEdit,
  type EditTimeline, type OtioInput,
} from '../src/core/index.ts'
import { iso, tempRoot, uid } from './helpers.ts'

const vectors = JSON.parse(readFileSync(join(import.meta.dir, '../spec/conformance/otio.json'), 'utf8'))
const fixture = JSON.parse(readFileSync(join(import.meta.dir, '../spec/fixtures/otio.json'), 'utf8'))
const clipment = (o: any) => o.metadata.clipment

describe('SPEC §23 시험 벡터 (spec/conformance/otio.json)', () => {
  for (const c of vectors.cases) {
    test(c.name, () => {
      const out = toOtio(c.input)
      expect(out).toEqual(c.expected)
      expect(isValid('otio', out)).toBe(true)
    })
    test(`왕복: ${c.name}`, () => {
      const text = otioText(c.input)
      const back = fromOtio(JSON.parse(text))
      expect(back.timeline).toEqual(c.input.timeline) // 타임라인 → otio → 타임라인
      expect(back.foreign).toBe(0)
      // otio → 타임라인 → otio (같은 바이트)
      expect(otioText({ timeline: back.timeline, resources: back.resources, comments: back.comments, name: back.name, state: back.state })).toBe(text)
    })
  }
  test('예시 fixtures/otio.json 은 스키마에 맞고 첫 벡터의 결과와 같다', () => {
    expect(isValid('otio', fixture)).toBe(true)
    expect(fixture).toEqual(vectors.cases[0].expected)
  })
})

describe('매핑', () => {
  const tl: EditTimeline = { canvas: { width: 1080, height: 1920, fps: 30 }, tracks: [
    { id: 'main', kind: 'video', items: [
      { id: 'a', kind: 'video', src: 'r-a', start: 1, end: 3, sourceIn: 0.5, speed: 1.5 },
      { id: 'b', kind: 'video', src: 'r-a', start: 3, end: 4, sourceIn: 2, sourceOut: 4 },
    ] },
    { id: 'aud', kind: 'audio', items: [{ id: 'n', kind: 'narration', src: 'r-n', start: 0.5, end: 2, muted: true }] },
  ] }
  const res = [{ id: 'r-a', kind: 'video', path: 'resources/a.mp4', name: 'a.mp4', duration: 10, hasAudio: true }, { id: 'r-n', kind: 'audio', path: 'resources/n.m4a' }]
  const out: any = toOtio({ timeline: tl, resources: res })
  const tracks = out.tracks.children

  test('앞 빈 구간은 Gap, 클립 source_range 는 sourceIn 프레임 + 타임라인 길이', () => {
    const [g, a] = tracks[0].children
    expect(g.OTIO_SCHEMA).toBe('Gap.1')
    expect(g.source_range.duration).toEqual({ OTIO_SCHEMA: 'RationalTime.1', rate: 30, value: 30 })
    expect(a.OTIO_SCHEMA).toBe('Clip.2')
    expect(a.source_range.start_time.value).toBe(15)
    expect(a.source_range.duration.value).toBe(60)
  })
  test('배속 → LinearTimeWarp (speed 우선, 없으면 sourceOut 으로 계산)', () => {
    const [, a, b] = tracks[0].children
    expect(a.effects).toEqual([{ OTIO_SCHEMA: 'LinearTimeWarp.1', metadata: {}, name: '', effect_name: 'LinearTimeWarp', time_scalar: 1.5 }])
    expect(b.effects[0].time_scalar).toBe(2)
  })
  test('영상 원본 소리 사본(sound)과 나레이션은 Audio, 음소거는 enabled false', () => {
    expect(tracks.map((t: any) => [t.kind, t.name])).toEqual([['Video', 'main'], ['Audio', 'main · sound'], ['Audio', 'aud']])
    expect(clipment(tracks[1])).toEqual({ track: 'main', role: 'sound', lane: 0 })
    expect(clipment(tracks[1].children[1])).toEqual({ mirror: 'a' })
    const n = tracks[2].children[1]
    expect(n.enabled).toBe(false)
    expect(n.media_references.DEFAULT_MEDIA).toMatchObject({ OTIO_SCHEMA: 'ExternalReference.1', target_url: 'resources/n.m4a', available_range: null })
  })
  test('첫 OTIO 트랙에만 Clipment 트랙 필드, 항목 전체는 metadata.clipment.item', () => {
    expect(clipment(tracks[0]).fields).toEqual({ id: 'main', kind: 'video' })
    expect(clipment(tracks[0].children[1])).toEqual({ item: tl.tracks[0]!.items[0], index: 0 })
  })
  test('코멘트 → Marker (시각 순, tag 색, end 없으면 길이 0), 시각은 프레임 반올림', () => {
    const o: any = toOtio({ timeline: tl, comments: [
      { id: 'z', t: 2.01, text: '소리 작아', tag: 'audio' },
      { id: 'y', t: 0.5, end: 1, text: 'B롤 빼기', tag: 'broll_remove', authorName: '개미' },
      { id: 'x', t: -1, text: '무시' },
    ] })
    const m = o.tracks.markers
    expect(m.map((x: any) => [x.comment, x.color, x.name, x.marked_range.start_time.value, x.marked_range.duration.value]))
      .toEqual([['B롤 빼기', 'BLUE', '개미', 15, 15], ['소리 작아', 'GREEN', '', 60, 0]])
    expect(clipment(m[0])).toEqual({ comment: { id: 'y', t: 0.5, end: 1, tag: 'broll_remove', authorName: '개미' } })
  })
  test('fps 가 없거나 잘못되면 30, 프레임은 floor(x·fps+0.5)', () => {
    const o: any = toOtio({ timeline: { ...tl, canvas: { width: 1, height: 1, fps: 0 } } })
    expect(o.global_start_time.rate).toBe(30)
    expect(toFrames(1.25, 25)).toBe(31)
    expect(toFrames(0.02, 25)).toBe(1)
    expect(toFrames(0.019, 25)).toBe(0)
  })
  test('같은 입력이면 같은 바이트 (결정적)', () => {
    const input: OtioInput = { timeline: structuredClone(tl), resources: res }
    expect(otioText(input)).toBe(otioText({ timeline: structuredClone(tl), resources: [...res] }))
  })
  test('다른 편집기에서 추가한 클립(metadata 없음)은 위치·구간·배속으로 항목을 만든다', () => {
    const o: any = toOtio({ timeline: tl, resources: res })
    const added = structuredClone(o.tracks.children[0].children[1])
    added.metadata = {}
    added.name = 'from-resolve'
    o.tracks.children[0].children.push(added)
    const back = fromOtio(o)
    expect(back.foreign).toBe(1)
    const last = back.timeline.tracks[0]!.items.at(-1)!
    expect(last).toMatchObject({ kind: 'video', src: 'r-a', start: 4, end: 6, sourceIn: 0.5, speed: 1.5, name: 'from-resolve' })
  })
})

describe('파일 (스냅샷·버전 쌍둥이)', () => {
  const saved = { ...process.env }
  let root: string
  beforeEach(() => {
    root = tempRoot()
    process.env.CLIPMENT_HOME = join(root, '..', `home-${uid()}`)
    mkdirSync(join(root, 'p', 'versions'), { recursive: true })
    writeFileSync(join(root, 'p', 'project.json'), JSON.stringify({ schema: 1, id: 'p', title: 'My Drive', created: iso() }))
  })
  afterEach(() => { process.env = { ...saved } })

  test('경로로 스키마 종류를 안다 (쓰기 전 검증)', () => {
    expect(kindForPath('/w/p/versions/v003/timeline.otio')).toBe('otio')
    expect(kindForPath('/w/p/edit/snapshots/0b9b8f0e-8a4e-4c55-9a59-2f0a3c1d2e10.otio')).toBe('otio')
  })
  test('스냅샷을 쓰면 같은 이름 .otio 도 쓴다 (초기·접기), 스냅샷 고르기는 영향 없음', async () => {
    const st = await initTimeline('p', { width: 100, height: 100, fps: 24 })
    const dir = join(root, 'p', 'edit', 'snapshots')
    const f = join(dir, st.snapshot + '.otio')
    expect(existsSync(f)).toBe(true)
    const o = JSON.parse(readFileSync(f, 'utf8'))
    expect(isValid('otio', o)).toBe(true)
    expect(o.name).toBe('My Drive')
    expect(clipment(o)).toMatchObject({ rev: 0, snapshot: st.snapshot })
    await writeEdit('p', [{ op: 'add_track', track: { id: 't', items: [{ id: 'x', kind: 'text', start: 0, end: 1, text: 'hi' }] } }])
    const snap = await compactTimeline('p', { minPending: 1, minAgeMs: 0, now: Date.now() + 1000 })
    expect(snap).not.toBeNull()
    const o2 = JSON.parse(readFileSync(join(dir, snap!.id + '.otio'), 'utf8'))
    expect(fromOtio(o2).timeline).toEqual(snap!.timeline)
    expect(readdirSync(dir).filter(n => n.endsWith('.json')).length).toBe(2)
  })
})
