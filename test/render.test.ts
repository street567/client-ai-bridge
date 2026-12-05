import { afterEach, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  fromOtio,
  addResource, atempoChain, buildRenderPlan, checkSupport, initTimeline, jxaRasterizer, listResources, loadEditState, probeMedia,
  publicResource, renderAndPublish, writeEdit, handleRenderRequest, rendererCaps, writeRendererCaps, isValid, type EditTimeline, type TextRasterizer,
} from '../src/core/index.ts'
import { iso, tempRoot, uid } from './helpers.ts'

const saved = { ...process.env }
let root: string
let media: string
const ff = (args: string[]) => { const r = spawnSync('ffmpeg', ['-v', 'error', '-y', ...args]); if (r.status !== 0) throw new Error(String(r.stderr)) }

beforeAll(() => {
  // 아주 작은 합성 소스: 2초 영상(소리 포함)·이미지·음악
  media = mkdtempSync(join(tmpdir(), 'clipment-media-'))
  ff(['-f', 'lavfi', '-i', 'testsrc=size=160x284:rate=15:duration=2', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=2', '-shortest', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', join(media, 'clip.mp4')])
  ff(['-f', 'lavfi', '-i', 'color=red:size=64x64', '-frames:v', '1', join(media, 'logo.png')])
  ff(['-f', 'lavfi', '-i', 'sine=frequency=220:duration=4', join(media, 'bgm.wav')])
})
beforeEach(() => {
  root = tempRoot()
  process.env.CLIPMENT_HOME = join(root, '..', `home-${uid()}`)
  mkdirSync(join(root, 'p', 'versions'), { recursive: true })
  writeFileSync(join(root, 'p', 'project.json'), JSON.stringify({ schema: 1, id: 'p', title: 'p', created: iso() }))
})
afterEach(() => { process.env = { ...saved } })

/** 시험용 글자 래스터라이저: 글자 대신 흰 사각형 PNG */
const fakeText: TextRasterizer = async (spec, out) => {
  const w = Math.min(spec.maxWidth, spec.size * Math.max(1, spec.text.length)), h = spec.size + spec.pad * 2
  ff(['-f', 'lavfi', '-i', `color=white:size=${w}x${h}`, '-frames:v', '1', '-pix_fmt', 'rgba', out])
  return { width: w, height: h }
}

const probeJson = (f: string) => JSON.parse(spawnSync('ffprobe', ['-v', 'error', '-print_format', 'json', '-show_streams', '-show_format', f]).stdout.toString())

describe('타임라인 → ffmpeg 렌더 → 게시', () => {
  test('컷·자르기·배속·볼륨·페이드·이미지/글자/단색 겹치기·음악 섞기, 지원 안 함 보고', async () => {
    const clip = await addResource('p', join(media, 'clip.mp4'), { id: 'r-clip' })
    expect(clip).toMatchObject({ kind: 'video', path: 'resources/clip.mp4', width: 160, height: 284, hasVideo: true, hasAudio: true })
    expect(clip.hash).toMatch(/^sha256:[0-9a-f]{64}$/)
    expect(publicResource(clip)).not.toHaveProperty('path')
    await addResource('p', join(media, 'logo.png'), { id: 'r-logo' })
    await addResource('p', join(media, 'bgm.wav'), { id: 'r-bgm' })
    expect((await listResources('p')).map(r => r.id).sort()).toEqual(['r-bgm', 'r-clip', 'r-logo'])
    await initTimeline('p', { width: 180, height: 320, fps: 15 })
    await writeEdit('p', [
      { op: 'add_track', track: { id: 'main', kind: 'video', items: [
        { id: 'c1', kind: 'video', src: 'r-clip', start: 0, end: 1, sourceIn: 0.5, fit: 'cover', fadeIn: 0.2, volume: 0.8, effects: [{ type: 'color', params: { saturation: 1.5 } }, { type: 'glitch' }] },
        { id: 'c2', kind: 'video', src: 'r-clip', start: 1, end: 1.5, sourceIn: 0, speed: 2, transform: { crop: { x: 0, y: 0, w: 0.5, h: 0.5 } }, effects: [{ type: 'grayscale' }] },
        { id: 'bg', kind: 'color', start: 1.5, end: 3, style: { color: '#202060' } },
      ] } },
      { op: 'add_track', track: { id: 'ov', items: [
        { id: 'logo', kind: 'image', src: 'r-logo', start: 0, end: 3, fit: 'none', transform: { x: 0.8, y: 0.1, scale: 0.5, opacity: 0.7, rotation: 15 }, effects: [{ type: 'blur', params: { amount: 0.2 } }] },
        { id: 'title', kind: 'text', start: 0.2, end: 2, text: 'Hello', style: { size: 0.06, color: '#FFFF00' }, fadeOut: 0.3 },
        { id: 'ghost', kind: 'hologram', start: 0, end: 1 },
      ] } },
      { op: 'add_track', track: { id: 'music', kind: 'audio', volume: 0.5, items: [
        { id: 'bgm', kind: 'music', src: 'r-bgm', start: 0.5, end: 3, volume: 0.6, fadeOut: 1, keyframes: { volume: [{ t: 0, v: 1 }] } },
      ] } },
      { op: 'set_timeline', set: { duration: 3 } },
    ], { note: '시험 편집' })
    const res = await renderAndPublish('p', { rasterizer: fakeText })
    expect(res.meta.version).toBe(1)
    const reasons = res.unsupported.map(u => `${u.item}:${u.effect ?? u.field ?? u.kind}`)
    expect(reasons).toContain('c1:glitch')
    expect(reasons).toContain('bgm:keyframes')
    expect(reasons).toContain('ghost:hologram')
    // 결과 영상: 길이·스트림
    const vdir = join(root, 'p', 'versions', 'v001')
    const j = probeJson(join(vdir, 'original.mp4'))
    expect(Math.abs(Number(j.format.duration) - 3)).toBeLessThan(0.15)
    const v = j.streams.find((s: any) => s.codec_type === 'video')
    expect(v).toMatchObject({ codec_name: 'h264', width: 180, height: 320 })
    expect(j.streams.some((s: any) => s.codec_type === 'audio' && s.codec_name === 'aac')).toBe(true)
    // §19 timeline.json: 옛 items + edit + render
    const tl = JSON.parse(readFileSync(join(vdir, 'timeline.json'), 'utf8'))
    expect(isValid('timeline', tl)).toBe(true)
    expect(tl.items.map((i: any) => i.id).sort()).toEqual(['bg', 'bgm', 'c1', 'c2', 'logo', 'title'])
    expect(tl.items.find((i: any) => i.id === 'c1')).toMatchObject({ kind: 'video', name: 'clip.mp4', sourceIn: 0.5 })
    expect(tl.edit.tracks.length).toBe(3)
    expect(tl.render.renderer).toBe('ffmpeg')
    expect(tl.render.unsupported.length).toBe(res.unsupported.length)
    // §23 표준 쌍둥이: 1.17 렌더 버전도 timeline.otio (edit 와 왕복 같음)
    const otio = JSON.parse(readFileSync(join(vdir, 'timeline.otio'), 'utf8'))
    expect(isValid('otio', otio)).toBe(true)
    const { rev: _r, snapshot: _s, head: _h, ...pinned } = tl.edit
    expect(fromOtio(otio).timeline).toEqual(pinned)
    expect(otio.metadata.clipment.version).toBe(1)
  }, 180_000)

  test('render_timeline 요청: 맡아서 렌더·게시하고 done, 이미 맡은 요청은 건너뜀, head 가 없으면 기다림', async () => {
    await addResource('p', join(media, 'clip.mp4'), { id: 'r-clip' })
    await initTimeline('p', { width: 90, height: 160, fps: 10 })
    const { edit } = await writeEdit('p', [{ op: 'add_track', track: { id: 'm', items: [{ id: 'a', kind: 'video', src: 'r-clip', start: 0, end: 1 }] } }])
    const rid = uid()
    mkdirSync(join(root, 'p', 'requests'), { recursive: true })
    writeFileSync(join(root, 'p', 'requests', rid + '.json'), JSON.stringify({ schema: 1, id: rid, type: 'render_timeline', version: 0, head: edit.id, commentIds: null, agent: '', message: '', created: iso() }))
    const missing = await handleRenderRequest({ ref: 'p', id: rid, head: uid() }, { agent: 'daemon-render', rasterizer: null })
    expect(missing.outcome).toBe('not_ready')
    const r = await handleRenderRequest({ ref: 'p', id: rid, head: edit.id }, { agent: 'daemon-render', rasterizer: null })
    expect(r.outcome).toBe('done')
    expect(r.result!.meta.version).toBe(1)
    const again = await handleRenderRequest({ ref: 'p', id: rid, head: edit.id }, { agent: 'other', rasterizer: null })
    expect(again.outcome).toBe('skipped')
  }, 180_000)

  test('렌더러 능력 파일은 스키마에 맞다', async () => {
    expect(await writeRendererCaps(root, { machine: 'Test Mac', text: false })).toBe(true)
    const caps = JSON.parse(readFileSync(join(root, '.clipment', 'renderers', 'Test-Mac.json'), 'utf8'))
    expect(isValid('renderer', caps)).toBe(true)
    expect(caps.kinds).not.toContain('text')
    expect(rendererCaps({ text: true }).kinds).toContain('text')
  })
})

describe('계획만 (ffmpeg 없이)', () => {
  const tl: EditTimeline = { canvas: { width: 100, height: 200, fps: 30 }, tracks: [{ id: 't', items: [
    { id: 'a', kind: 'video', src: 'r', start: 0, end: 2, speed: 3, volume: 0.5 },
    { id: 'b', kind: 'text', start: 0, end: 1, text: 'x', style: { shadow: true } },
  ] }] }
  test('atempo 는 0.5~2 의 곱', () => {
    expect(atempoChain(3)).toEqual(['atempo=2', 'atempo=1.5'])
    expect(atempoChain(0.25)).toEqual(['atempo=0.5', 'atempo=0.5'])
    expect(atempoChain(1)).toEqual([])
  })
  test('지원 안 함: 글자 렌더 불가·모르는 style', () => {
    const u = checkSupport(tl, { text: false })
    expect(u.find(x => x.item === 'b')?.kind).toBe('text')
    expect(checkSupport(tl, { text: true }).find(x => x.field === 'style.shadow')).toBeTruthy()
  })
  test('리소스 파일이 없으면 항목을 빼고 보고, 소리는 배속(atempo)·볼륨 적용', () => {
    const p = buildRenderPlan(tl, new Map([['r', { path: '/x.mp4', width: 100, height: 200, hasVideo: true, hasAudio: true, duration: 10 }]]), new Map(), { textSupported: false })
    expect(p.filter).toContain('atempo=2,atempo=1.5')
    expect(p.filter).toContain('volume=0.5')
    expect(p.args).toContain('-ss')
    expect(p.args[p.args.indexOf('-t')+1]).toBe('6') // 원본 2초×3배속
    const p2 = buildRenderPlan(tl, new Map(), new Map(), { textSupported: false })
    expect(p2.unsupported.some(u => u.item === 'a' && u.field === 'src')).toBe(true)
    expect(p2.used).toEqual([])
  })
})

describe.if(process.platform === 'darwin' && existsSync('/usr/bin/osascript'))('맥 글자 래스터라이저', () => {
  test('한글·줄바꿈 PNG', async () => {
    const r = jxaRasterizer()!
    const out = join(mkdtempSync(join(tmpdir(), 'clipment-txt-')), 't.png')
    const sz = await r({ text: '안녕하세요\nHello', size: 32, bold: true, color: [1, 1, 1, 1], align: 'center', maxWidth: 400, pad: 6, stroke: { color: [0, 0, 0, 1], width: 0.1 } }, out)
    expect(sz.height).toBeGreaterThan(64)
    const m = await probeMedia(out)
    expect(m).toMatchObject({ width: sz.width, height: sz.height, hasVideo: true })
  })
})
