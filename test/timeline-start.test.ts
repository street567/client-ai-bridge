// 타임라인 시작 (SPEC §21): 폰은 직접 편집하지 않으므로 AI 가 타임라인을 시작한다 — 폰 EditStart 와 같은 규칙
import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { initTimeline, listResources, loadEditState, setLock, startTimelineFromVersion } from '../src/core/index.ts'
import { iso, tempRoot, uid } from './helpers.ts'

const saved = { ...process.env }
let root: string
beforeEach(() => {
  root = tempRoot()
  process.env.CLIPMENT_HOME = join(root, '..', `home-${uid()}`)
  mkdirSync(join(root, 'p', 'versions'), { recursive: true })
  writeFileSync(join(root, 'p', 'project.json'), JSON.stringify({ schema: 1, id: 'p', title: 'p', created: iso() }))
})
afterEach(() => { process.env = { ...saved } })

const probe = async (f: string) => f.endsWith('original.mov')
  ? { duration: 12.3456, width: 1080, height: 1920, fps: 59.94, hasVideo: true, hasAudio: true }
  : { duration: 12.3, width: 360, height: 640, fps: 30, hasVideo: true, hasAudio: true }

function version(n: number, meta: Record<string, unknown>, files: string[]) {
  const dir = join(root, 'p', 'versions', `v${String(n).padStart(3, '0')}`)
  mkdirSync(dir, { recursive: true })
  for (const f of files) writeFileSync(join(dir, f), 'x')
  writeFileSync(join(dir, 'meta.json'), JSON.stringify({ schema: 1, version: n, duration: 12.3, fps: 30, width: 360, height: 640, created: iso(), ...meta }))
}

describe('startTimelineFromVersion (타임라인으로 바꾸기)', () => {
  test('최신 버전의 원본이 있으면 원본 하나로 main 트랙 clip-1', async () => {
    version(1, {}, ['preview.mp4'])
    version(2, { original: { file: 'original.mov', bytes: 1 } }, ['preview.mp4', 'original.mov'])
    const r = await startTimelineFromVersion('p', { probe })
    expect(r).toMatchObject({ existed: false, version: 2, from: 'original' })
    const res = (await listResources('p')).find(x => x.id === r.resource)!
    expect(res).toMatchObject({ kind: 'video', path: 'versions/v002/original.mov' })
    expect(r.state.timeline.canvas).toEqual({ width: 1080, height: 1920, fps: 60, background: '#000000' })
    expect(r.state.timeline.tracks).toEqual([{ id: 'main', kind: 'video', name: 'Main', items: [
      { id: 'clip-1', kind: 'video', src: r.resource!, start: 0, end: 12.346, sourceIn: 0, fit: 'contain', name: 'v002' },
    ] }])
    expect(r.state.rev).toBe(0)
  })

  test('원본이 없거나 아직 없으면 미리보기로', async () => {
    version(1, { original: { file: 'original.mov', bytes: 1 } }, ['preview.mp4']) // 원본 파일이 아직 안 옴
    const r = await startTimelineFromVersion('p', { probe })
    expect(r).toMatchObject({ version: 1, from: 'preview' })
    expect((await listResources('p'))[0]!.path).toBe('versions/v001/preview.mp4')
    expect(r.state.timeline.canvas).toMatchObject({ width: 360, height: 640, fps: 30 })
  })

  test('버전에 고정된 타임라인(edit)이 있으면 그대로 이어받는다 (리소스 추가 없음)', async () => {
    version(1, {}, ['preview.mp4'])
    const edit = { canvas: { width: 720, height: 1280, fps: 30 }, tracks: [{ id: 'm', items: [{ id: 't', kind: 'text', start: 0, end: 2, text: 'A' }] }], rev: 3, snapshot: uid(), head: null }
    writeFileSync(join(root, 'p', 'versions', 'v001', 'timeline.json'), JSON.stringify({ schema: 1, items: [], edit }))
    const r = await startTimelineFromVersion('p', { probe })
    expect(r).toMatchObject({ from: 'edit', version: 1 })
    expect(r.resource).toBeUndefined()
    expect(r.state.timeline).toEqual({ canvas: edit.canvas, tracks: edit.tracks })
    expect(await listResources('p')).toEqual([])
  })

  test('이미 타임라인이 있으면 아무것도 바꾸지 않는다', async () => {
    version(1, {}, ['preview.mp4'])
    const st = await initTimeline('p', { width: 90, height: 160, fps: 10 })
    const r = await startTimelineFromVersion('p', { probe })
    expect(r.existed).toBe(true)
    expect(r.state.snapshot).toBe(st.snapshot)
    expect(await listResources('p')).toEqual([])
  })

  test('영상 버전이 없으면 canvas 로 시작하라는 오류, 잠긴 프로젝트는 거부', async () => {
    await expect(startTimelineFromVersion('p', { probe })).rejects.toThrow('canvas')
    version(1, {}, ['preview.mp4'])
    await setLock('p', 'locked', { author: 'user' })
    await expect(startTimelineFromVersion('p', { probe })).rejects.toThrow()
    expect(await loadEditState('p')).toBeNull()
  })
})
