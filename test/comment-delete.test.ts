import { beforeEach, describe, expect, test } from 'bun:test'
import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { addReply, deriveStatus, getThread, initProject, listComments, listReplies, pendingRequests, ValidationError } from '../src/core/index.ts'
import { COMMENT_STATUSES } from '../src/core/types.ts'
import { appWrite, iso, tempRoot, uid } from './helpers.ts'

let root: string
beforeEach(async () => {
  root = tempRoot()
  process.env.CLIPMENT_HOME = mkdtempSync(join(tmpdir(), 'clipment-del-'))
  process.env.CLIPMENT_DAEMON_CONFIG = join(process.env.CLIPMENT_HOME, 'daemon.json')
  delete process.env.CLIPREV_ALLOW_AUTHORS
  await initProject('demo', '데모')
})

function mkComment(over: Record<string, unknown> = {}) {
  const id = uid()
  appWrite(root, 'demo', `comments/${id}.json`, { schema: 1, id, version: 1, t: 1, end: null, tag: 'cut', text: '컷', author: 'user', created: iso(-100), ...over })
  return id
}
function mkReply(cid: string, over: Record<string, unknown>) {
  const id = uid()
  appWrite(root, 'demo', `replies/${cid}/${id}.json`, { schema: 1, id, commentId: cid, author: 'claude', text: 't', created: iso(), ...over })
}
const mkReq = (over: Record<string, unknown>) =>
  appWrite(root, 'demo', `requests/${uid()}.json`, { schema: 1, type: 'apply_feedback', version: 1, commentIds: null, agent: '', message: '', created: iso(-5), ...over })

describe('계약 1.28 시험 벡터 (conformance/comment-delete.json status)', () => {
  const vec = JSON.parse(readFileSync(join(import.meta.dir, '../spec/conformance/comment-delete.json'), 'utf8'))
  for (const t of vec.status as any[]) {
    test(t.name, async () => {
      const cid = mkComment()
      for (const r of t.replies) mkReply(cid, r)
      const d = deriveStatus(await listReplies('demo', cid))
      expect({ status: d.status, approved: d.approved }).toEqual(t.expected)
    })
  }
})

describe('deleted 코멘트 제외', () => {
  test('list_comments: 기본·status=open 에서 빠지고 status=deleted 로만 보임', async () => {
    const a = mkComment(), b = mkComment()
    mkReply(b, { author: 'user', status: 'deleted', text: '삭제' })
    expect((await listComments('demo')).map(c => c.id)).toEqual([a])
    expect((await listComments('demo', { status: 'open' })).map(c => c.id)).toEqual([a])
    expect((await listComments('demo', { ids: [a, b] })).map(c => c.id)).toEqual([a])
    expect((await listComments('demo', { status: 'deleted' })).map(c => c.id)).toEqual([b])
    expect((await getThread('demo', b)).status).toBe('deleted')
  })
  test('AI 가 직접 파일로 쓴 deleted 는 무시(열림 유지)', async () => {
    const a = mkComment()
    mkReply(a, { author: 'claude', status: 'deleted' })
    expect((await listComments('demo', { status: 'open' })).map(c => c.id)).toEqual([a])
  })
  test('요청: commentIds 에서 deleted 만 빼고, 모두 삭제면 요청 제외', async () => {
    const a = mkComment(), b = mkComment(), c = mkComment()
    mkReply(b, { author: 'user', status: 'deleted' })
    mkReply(c, { author: 'user', status: 'deleted' })
    mkReq({ commentIds: [a, b] })
    mkReq({ commentIds: [b, c] })
    const out = await pendingRequests('demo', null)
    expect(out.length).toBe(1)
    expect(out[0]!.commentIds).toEqual([a])
  })
  test('요청: 암묵적 "열린 것 전부" — 전부 삭제면 제외, 하나라도 살아 있으면 유지(목록은 deleted 뺌)', async () => {
    const a = mkComment(), b = mkComment()
    mkReply(a, { author: 'user', status: 'deleted' })
    mkReq({ commentIds: null })
    expect((await pendingRequests('demo', null)).length).toBe(1) // b 가 살아 있음
    mkReply(b, { author: 'user', status: 'deleted' })
    expect(await pendingRequests('demo', null)).toEqual([])
    const live = mkComment()
    expect((await pendingRequests('demo', null)).length).toBe(1)
    expect((await listComments('demo', { version: 1, status: 'open' })).map(c => c.id)).toEqual([live])
  })
  test('요청: answer 도 같은 처리, 다른 버전 코멘트의 삭제는 영향 없음', async () => {
    const a = mkComment({ version: 2 })
    mkReply(a, { author: 'user', status: 'deleted' })
    mkReq({ type: 'answer', commentIds: [a] })
    mkReq({ type: 'apply_feedback', version: 1, commentIds: null })
    const out = await pendingRequests('demo', null)
    expect(out.map(r => r.type)).toEqual(['apply_feedback'])
  })
})

describe('AI 는 deleted 를 쓸 수 없음', () => {
  test('addReply status=deleted 거부 (author 무관)', async () => {
    const a = mkComment()
    for (const author of ['claude', 'user']) await expect(addReply('demo', a, { text: 'x', author, status: 'deleted' })).rejects.toBeInstanceOf(ValidationError)
    expect(await listReplies('demo', a)).toEqual([])
  })
  test('쓰기 직전 재확인: 이미 삭제된 코멘트에는 답글을 쓰지 않음', async () => {
    const a = mkComment()
    mkReply(a, { author: 'user', status: 'deleted', created: iso(-10) })
    await expect(addReply('demo', a, { text: '반영', author: 'claude', status: 'done', fixedIn: 2 })).rejects.toBeInstanceOf(ValidationError)
    expect((await listReplies('demo', a)).length).toBe(1)
  })
  test('스키마 enum 에 deleted 포함, 반영 가능한 다른 상태는 그대로', async () => {
    expect([...COMMENT_STATUSES]).toEqual(['open', 'doing', 'done', 'question', 'wontfix', 'deleted'])
    const a = mkComment()
    expect((await addReply('demo', a, { text: '반영', author: 'claude', status: 'done', fixedIn: 2 })).status).toBe('done')
  })
})
