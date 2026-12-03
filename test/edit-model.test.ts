import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { applyOp, chooseSnapshot, effectiveSpeed, materializeTimeline, timelineDuration, type EditFile, type EditTimeline, type Snapshot } from '../src/core/edit/model.ts'
import { isValid } from '../src/core/validate.ts'

const vectors = JSON.parse(readFileSync(join(import.meta.dir, '../spec/conformance/edit-apply.json'), 'utf8'))

describe('SPEC §21.4 시험 벡터 (spec/conformance/edit-apply.json)', () => {
  for (const c of vectors.cases) {
    test(c.name, () => {
      // 입력 파일은 모두 계약 스키마에 맞아야 한다
      for (const s of c.snapshots) expect(isValid('editSnapshot', s)).toBe(true)
      for (const e of c.edits) expect(isValid('editOp', e)).toBe(true)
      const r = materializeTimeline(c.snapshots, c.edits, { head: c.head })!
      expect(r).not.toBeNull()
      expect({ snapshot: r.snapshot, rev: r.rev, head: r.head, timeline: r.timeline, skipped: r.skipped, overwrites: r.overwrites }).toEqual(c.expected)
      // 입력 순서와 무관해야 한다
      const r2 = materializeTimeline([...c.snapshots].reverse(), [...c.edits].reverse(), { head: c.head })!
      expect(r2.timeline).toEqual(r.timeline)
      expect(r2.overwrites).toEqual(r.overwrites)
    })
  }
})

const tl = (): EditTimeline => ({ canvas: { width: 100, height: 200, fps: 30 }, tracks: [{ id: 'm', items: [{ id: 'a', kind: 'video', src: 'r', start: 0, end: 10 }] }] })

describe('연산', () => {
  test('실패한 연산은 타임라인을 바꾸지 않는다', () => {
    const t = tl()
    const before = JSON.stringify(t)
    expect(applyOp(t, { op: 'update_item', item: 'a', set: { start: 20 } }).reason).toBe('invalid_result')
    expect(applyOp(t, { op: 'update_item', item: 'a', set: { speed: -1 } }).reason).toBe('invalid_result')
    expect(applyOp(t, { op: 'update_item', item: 'a', unset: ['start'] }).reason).toBe('bad_op')
    expect(applyOp(t, { op: 'update_item', item: 'a', set: { 'x.constructor': 1 } }).reason).toBe('bad_path')
    expect(applyOp(t, { op: 'move_item', item: 'a', track: 'nope' }).reason).toBe('not_found')
    expect(JSON.stringify(t)).toBe(before)
    expect(({} as any).polluted).toBeUndefined()
  })
  test('트랙 추가·순서·삭제, set 은 키 오름차순(상위가 먼저)', () => {
    const t = tl()
    expect(applyOp(t, { op: 'add_track', track: { id: 'top', items: [{ id: 'b', kind: 'text', start: 1, end: 2, text: 'x' }] } }).reason).toBeNull()
    expect(applyOp(t, { op: 'add_track', track: { id: 'dup', items: [{ id: 'a', kind: 'text', start: 1, end: 2 }] } }).reason).toBe('duplicate_id')
    expect(applyOp(t, { op: 'move_track', track: 'top', index: 0 }).reason).toBeNull()
    expect(t.tracks.map(x => x.id)).toEqual(['top', 'm'])
    expect(applyOp(t, { op: 'update_item', item: 'b', set: { 'style.color': '#FF0000', style: { size: 0.1 } } }).reason).toBeNull()
    expect(t.tracks[0]!.items[0]!.style).toEqual({ size: 0.1, color: '#FF0000' })
    expect(applyOp(t, { op: 'remove_track', track: 'top' }).reason).toBeNull()
    expect(t.tracks.length).toBe(1)
    expect(applyOp(t, { op: 'set_timeline', set: { duration: 5, 'canvas.background': '#112233' } }).reason).toBeNull()
    expect(timelineDuration(t)).toBe(5)
    expect(applyOp(t, { op: 'set_timeline', unset: ['canvas.width'] }).reason).toBe('bad_op')
  })
  test('자르기: sourceOut·keyframes·배속', () => {
    const t = tl()
    applyOp(t, { op: 'update_item', item: 'a', set: { sourceIn: 1, sourceOut: 21, keyframes: { volume: [{ t: 0, v: 1 }, { t: 8, v: 0 }] } } })
    expect(effectiveSpeed(t.tracks[0]!.items[0]!)).toBe(2)
    expect(applyOp(t, { op: 'split_item', item: 'a', at: 2.5, newId: 'a2' }).reason).toBeNull()
    const [l, r] = t.tracks[0]!.items
    expect(l).toMatchObject({ id: 'a', end: 2.5, sourceIn: 1, sourceOut: 6 })
    expect(r).toMatchObject({ id: 'a2', start: 2.5, end: 10, sourceIn: 6, sourceOut: 21 })
    expect((r!.keyframes as any).volume).toEqual([{ t: -2.5, v: 1 }, { t: 5.5, v: 0 }])
  })
  test('스냅샷이 없거나 사슬이 끊기면 고르지 않는다', () => {
    expect(materializeTimeline([], [])).toBeNull()
    const s: Snapshot = { schema: 1, id: '00000000-0000-4000-8000-000000000001', rev: 1, parent: '00000000-0000-4000-8000-000000000009', created: 'x', author: 'u', timeline: tl() }
    expect(chooseSnapshot([s])).toBeNull()
  })
  test('head 가 아직 없으면 notReady', () => {
    const s: Snapshot = { schema: 1, id: '00000000-0000-4000-8000-000000000001', rev: 0, parent: null, created: 'x', author: 'u', timeline: tl() }
    const r = materializeTimeline([s], [] as EditFile[], { head: '00000000-0000-4000-8000-000000000002' })!
    expect(r.notReady).toBe(true)
  })
})
