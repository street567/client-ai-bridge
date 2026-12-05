// 영상 없는 버전 (SPEC §22, 계약 1.18): 게시(인코딩 없음)·프레임 합성·내보내기·render_timeline export
import { afterEach, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  addResource, buildRenderPlan, fromOtio, exportVersion, extractFrame, frameTimeline, getUploadInfo, handleRenderRequest, initTimeline, isValid,
  listVersions, liveMetaFields, publishLiveVersion, resolveUploadVersion, writeEdit, type EditTimeline, type VersionMeta,
} from '../src/core/index.ts'
import { iso, tempRoot, uid } from './helpers.ts'

const saved = { ...process.env }
let root: string
let media: string
const ff = (args: string[]) => { const r = spawnSync('ffmpeg', ['-v', 'error', '-y', ...args]); if (r.status !== 0) throw new Error(String(r.stderr)) }
const probeJson = (f: string) => JSON.parse(spawnSync('ffprobe', ['-v', 'error', '-print_format', 'json', '-show_streams', '-show_format', f]).stdout.toString())
const vectors = JSON.parse(readFileSync(join(import.meta.dir, '../spec/conformance/live-meta.json'), 'utf8'))

beforeAll(() => {
  media = mkdtempSync(join(tmpdir(), 'clipment-live-media-'))
  ff(['-f', 'lavfi', '-i', 'testsrc=size=160x284:rate=15:duration=2', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=2', '-shortest', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', join(media, 'clip.mp4')])
})
beforeEach(() => {
  root = tempRoot()
  process.env.CLIPMENT_HOME = join(root, '..', `home-${uid()}`)
  mkdirSync(join(root, 'p', 'versions'), { recursive: true })
  writeFileSync(join(root, 'p', 'project.json'), JSON.stringify({ schema: 1, id: 'p', title: 'p', created: iso() }))
})
afterEach(() => { process.env = { ...saved } })

describe('SPEC §22.1 meta 파생 시험 벡터 (spec/conformance/live-meta.json)', () => {
  for (const c of vectors.cases) {
    test(c.name, () => {
      expect(liveMetaFields(c.timeline, c.resources)).toEqual(c.expected)
    })
  }
})

describe('한 프레임 타임라인 (순수)', () => {
  const tl: EditTimeline = { canvas: { width: 100, height: 200, fps: 10 }, tracks: [
    { id: 'm', items: [
      { id: 'a', kind: 'video', src: 'r', start: 1, end: 5, sourceIn: 2, speed: 2, fadeIn: 2, transform: { opacity: 0.8 } },
      { id: 'b', kind: 'video', src: 'r', start: 5, end: 8 },
      { id: 'h', kind: 'image', src: 'i', start: 0, end: 8, hidden: true },
    ] },
    { id: 'aud', items: [{ id: 'm1', kind: 'music', src: 's', start: 0, end: 8 }] },
    { id: 'hid', hidden: true, items: [{ id: 'x', kind: 'color', start: 0, end: 8 }] },
  ] }
  test('그 시각에 보이는 화면 항목만, 원본 위치는 배속 반영, 페이드는 불투명도로', () => {
    const { timeline, at } = frameTimeline(tl, 2)
    expect(at).toBe(2)
    const items = timeline.tracks.flatMap(t => t.items)
    expect(items.map(i => i.id)).toEqual(['a'])
    expect(items[0]).toMatchObject({ start: 0, sourceIn: 4, speed: 2, transform: { opacity: 0.4 } })
    expect(items[0]!.fadeIn).toBeUndefined()
    expect(timeline.duration).toBe(0.2)
  })
  test('끝 시각은 마지막 프레임으로 당긴다', () => {
    const { at, timeline } = frameTimeline(tl, 99)
    expect(at).toBe(7.9)
    expect(timeline.tracks[0]!.items.map(i => i.id)).toEqual(['b'])
  })
  test('still 계획에는 소리가 없고 프레임 하나만', () => {
    const plan = buildRenderPlan(frameTimeline(tl, 2).timeline, new Map([['r', { path: '/x.mp4', width: 10, height: 10, hasVideo: true, hasAudio: true, duration: 9 }]]), new Map(), { still: true })
    expect(plan.filter).not.toContain('anullsrc')
    expect(plan.filter).not.toContain('[aout]')
    expect(plan.args).toContain('-frames:v')
  })
  test('color 항목 색: style.color → 항목 color → 검정 (§21.2)', () => {
    const mk = (it: Record<string, unknown>) => buildRenderPlan({ canvas: { width: 20, height: 20, fps: 10 }, tracks: [{ id: 't', items: [{ id: 'c', kind: 'color', start: 0, end: 1, ...it }] }] }, new Map(), new Map()).filter
    expect(mk({ style: { color: '#FF0000' } })).toContain('color=c=0xff0000@1')
    expect(mk({ color: '#00FF00' })).toContain('color=c=0x00ff00@1')
    expect(mk({}).split('\n')[1]).toContain('color=c=0x000000@1')
  })
})

async function setup() {
  await addResource('p', join(media, 'clip.mp4'), { id: 'r-clip' })
  await initTimeline('p', { width: 90, height: 160, fps: 10 })
  return writeEdit('p', [{ op: 'add_track', track: { id: 'm', items: [
    { id: 'a', kind: 'video', src: 'r-clip', start: 0, end: 1.5, fadeIn: 0.2 },
    { id: 'bg', kind: 'color', start: 1.5, end: 2, style: { color: '#204080' } },
  ] } }])
}

describe('영상 없는 버전 게시 · 프레임 · 내보내기 (실제 ffmpeg, 작은 합성 영상)', () => {
  test('게시: meta.live + timeline.json(edit) 만, 영상 없음, 같은 타임라인은 다시 만들지 않음', async () => {
    await setup()
    const r = await publishLiveVersion('p', { note: '첫 고정' })
    expect(r.reused).toBe(false)
    const vdir = join(root, 'p', 'versions', 'v001')
    expect(readdirSync(vdir).sort()).toEqual(['meta.json', 'timeline.json', 'timeline.otio'])
    // §23 표준 쌍둥이: 그 버전 edit 를 같은 규칙으로 옮긴 것
    const otio = JSON.parse(readFileSync(join(vdir, 'timeline.otio'), 'utf8'))
    expect(isValid('otio', otio)).toBe(true)
    const { rev: _rv, snapshot: _sn, head: _hd, ...pinned } = JSON.parse(readFileSync(join(vdir, 'timeline.json'), 'utf8')).edit
    expect(fromOtio(otio).timeline).toEqual(pinned)
    expect(otio.metadata.clipment).toMatchObject({ version: 1, rev: 0 })
    expect(otio.tracks.children[0].children[0].media_references.DEFAULT_MEDIA.target_url).toMatch(/^resources\//)
    const meta = JSON.parse(readFileSync(join(vdir, 'meta.json'), 'utf8'))
    expect(isValid('meta', meta)).toBe(true)
    expect(meta).not.toHaveProperty('file')
    expect(meta).toMatchObject({ version: 1, width: 90, height: 160, fps: 10, duration: 2, live: { resources: ['r-clip'], rev: 0 } })
    expect(meta.live.bytes).toBeGreaterThan(0)
    const tl = JSON.parse(readFileSync(join(vdir, 'timeline.json'), 'utf8'))
    expect(isValid('timeline', tl)).toBe(true)
    expect(tl.edit.tracks[0].items.map((i: any) => i.id)).toEqual(['a', 'bg'])
    expect(tl.items.map((i: any) => i.id)).toEqual(['a', 'bg'])
    expect(tl.render).toBeUndefined()
    const vs = await listVersions('p')
    expect(vs[0]!.live?.resources).toEqual(['r-clip'])
    expect(vs[0]!.file).toBe('')
    // 같은 타임라인 → 재사용, 고치면 새 버전
    expect((await publishLiveVersion('p')).reused).toBe(true)
    await writeEdit('p', [{ op: 'update_item', item: 'bg', set: { 'style.color': '#FF0000' } }])
    const r2 = await publishLiveVersion('p')
    expect(r2).toMatchObject({ reused: false, meta: { version: 2 } })
  }, 60_000)

  test('get_frame: 고정된 타임라인에서 한 프레임만 합성(영역 포함), 버전에 고정된 값 사용', async () => {
    await setup()
    await publishLiveVersion('p')
    await writeEdit('p', [{ op: 'update_item', item: 'bg', set: { 'style.color': '#FF0000' } }]) // 현재 상태는 바뀌어도 v1 은 그대로
    const jpg = await extractFrame('p', 1, 1.8, { rasterizer: null })
    expect(jpg.subarray(0, 2).toString('hex')).toBe('ffd8')
    const out = join(root, 'f.jpg'); writeFileSync(out, jpg)
    // 1.8초 = 단색(#204080) 구간: 가운데 픽셀이 파란 계열
    const px = spawnSync('ffmpeg', ['-v', 'error', '-i', out, '-vf', 'crop=2:2:44:80,scale=1:1', '-f', 'rawvideo', '-pix_fmt', 'rgb24', 'pipe:1']).stdout
    expect(px[2]!).toBeGreaterThan(px[0]!)
    const v = probeJson(out).streams[0]
    expect(v).toMatchObject({ width: 90, height: 160 })
    const boxed = await extractFrame('p', 1, 0.5, { rasterizer: null, regions: [{ x: 0.25, y: 0.25, w: 0.5, h: 0.5 }] })
    expect(boxed.equals(await extractFrame('p', 1, 0.5, { rasterizer: null }))).toBe(false)
  }, 60_000)

  test('내보내기: exports/<id>.mp4 + <id>.json, 업로드용 지정, quality 축소', async () => {
    await setup()
    await publishLiveVersion('p')
    const ex = await exportVersion('p', 1, { upload: true, rasterizer: null })
    const dir = join(root, 'p', 'versions', 'v001', 'exports')
    expect(readdirSync(dir).sort()).toEqual([`${ex.info.id}.json`, `${ex.info.id}.mp4`].sort())
    const info = JSON.parse(readFileSync(join(dir, `${ex.info.id}.json`), 'utf8'))
    expect(isValid('export', info)).toBe(true)
    expect(info).toMatchObject({ version: 1, file: `${ex.info.id}.mp4`, width: 90, height: 160, codec: 'h264', renderer: 'ffmpeg', via: 'mac' })
    const j = probeJson(join(dir, info.file))
    expect(Math.abs(Number(j.format.duration) - 2)).toBeLessThan(0.15)
    const up = await getUploadInfo('p')
    expect(up).toMatchObject({ version: 1, designated: true })
    expect((await listVersions('p'))[0]!.export?.id).toBe(ex.info.id)
    const small = await exportVersion('p', 1, { quality: '360p', rasterizer: null })
    expect(small.info.quality).toBe('360p')
    // 현재 내보내기 = 가장 최근
    expect((await listVersions('p'))[0]!.export?.id).toBe(small.info.id)
  }, 120_000)

  test('업로드용 기본 규칙 ②: 내보내기 있는 버전도 "원본 있는 버전"으로 본다', () => {
    const m = (v: number, o: Partial<VersionMeta> = {}) => ({ version: v, ...o }) as VersionMeta
    expect(resolveUploadVersion([m(1, { export: { id: 'x' } as any }), m(2, { live: { resources: [], bytes: 0 } })], null)!.version).toBe(1)
    expect(resolveUploadVersion([m(1), m(2)], null)!.version).toBe(2)
  })

  test('render_timeline export 요청: 맡아서 내보내고 done, 이미 맡은 요청은 건너뜀, edit 없는 버전은 failed', async () => {
    await setup()
    await publishLiveVersion('p')
    mkdirSync(join(root, 'p', 'requests'), { recursive: true })
    const req = (version: number) => {
      const id = uid()
      writeFileSync(join(root, 'p', 'requests', id + '.json'), JSON.stringify({ schema: 1, id, type: 'render_timeline', version, export: true, upload: true, commentIds: null, agent: '', message: '', created: iso() }))
      return id
    }
    const rid = req(1)
    const r = await handleRenderRequest({ ref: 'p', id: rid }, { agent: 'daemon-render', rasterizer: null })
    expect(r.outcome).toBe('done')
    expect(r.exported!.info).toMatchObject({ version: 1, requestId: rid })
    expect(existsSync(join(root, 'p', 'versions', 'v002'))).toBe(false) // 새 버전을 만들지 않는다
    expect((await handleRenderRequest({ ref: 'p', id: rid }, { agent: 'other', rasterizer: null })).outcome).toBe('skipped')
    // 영상 버전(edit 없음)
    mkdirSync(join(root, 'p', 'versions', 'v002'))
    writeFileSync(join(root, 'p', 'versions', 'v002', 'meta.json'), JSON.stringify({ schema: 1, version: 2, file: 'preview.mp4', created: iso() }))
    const bad = await handleRenderRequest({ ref: 'p', id: req(2) }, { agent: 'daemon-render', rasterizer: null })
    expect(bad.outcome).toBe('failed')
  }, 120_000)
})
