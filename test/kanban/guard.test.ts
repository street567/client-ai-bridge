// "앱이 정하고 AI 는 실행만 한다" — 지침이 아니라 도구와 테스트가 강제하는 것들 (SPEC 1.4 §18)
import { afterEach, describe, expect, test } from 'bun:test'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { createHash, randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { ACTIVITY_EXEMPT, readActivity } from '../../src/kanban/core/activity.ts'
import { cardId } from '../../src/kanban/core/ids.ts'
import { createProposal, executeApproved, proposalStatus } from '../../src/kanban/core/proposals.ts'
import { assertWithin, ScopeError } from '../../src/kanban/core/scope.ts'
import { Store } from '../../src/kanban/core/store.ts'
import { isValid, SchemaError, validateAs, type SchemaKind } from '../../src/kanban/core/validate.ts'
import { pluginVersion } from '../../src/kanban/core/version.ts'
import { PLUGIN, readJ, runHook, SPEC, setup, SID, type Env } from './helpers.ts'

process.env.AGENT_KANBAN_NO_DOWNLOAD = '1'
const SID2 = '3cd65158-0726-4cee-bfdc-c38ff9c05a99'
const PROJ_A = '/Users/me/proj-a'
const PROJ_B = '/Users/me/proj-b'

const clients: Client[] = []
afterEach(async () => { while (clients.length) await clients.pop()!.close().catch(() => {}) })

/** 워크스페이스 둘(A: proj-a, B: proj-b). 각각 세션 하나씩 hook 으로 붙인다 */
async function twoWorkspaces() {
  const e = setup(null as any)
  const A = join(e.dir, 'A'), B = join(e.dir, 'B')
  mkdirSync(A, { recursive: true }); mkdirSync(B, { recursive: true })
  writeFileSync(e.cfgPath, JSON.stringify({ enabled: true, workspaces: [{ name: 'A', root: A, includePaths: [PROJ_A] }, { name: 'B', root: B, includePaths: [PROJ_B] }] }))
  const hook = (sid: string, cwd: string, ev: string, extra: any = {}) => runHook(e, { session_id: sid, transcript_path: '/nonexistent/t.jsonl', cwd, hook_event_name: ev, ...extra })
  await hook(SID, PROJ_A, 'SessionStart', { source: 'startup' })
  await hook(SID, PROJ_A, 'UserPromptSubmit', { prompt_id: 'p1', prompt: 'A 쪽 작업을 합니다' })
  await hook(SID2, PROJ_B, 'SessionStart', { source: 'startup' })
  await hook(SID2, PROJ_B, 'UserPromptSubmit', { prompt_id: 'p1', prompt: 'B 쪽 작업을 합니다' })
  return { e, A, B, hook }
}
async function connect(e: Env, sid: string, cwd: string) {
  const t = new StdioClientTransport({ command: process.execPath, args: [join(PLUGIN, 'src/kanban/mcp.ts')], env: { ...e.env, CLAUDE_CODE_SESSION_ID: sid, CLAUDE_PROJECT_DIR: cwd }, stderr: 'ignore' })
  const c = new Client({ name: 'test', version: '1' })
  await c.connect(t)
  clients.push(c)
  return async (name: string, args: any = {}) => {
    const r: any = await c.callTool({ name, arguments: args })
    return { err: !!r.isError, text: r.content?.[0]?.text as string }
  }
}
/** 파일 경로 → 내용 해시 (activity 는 따로 센다) */
function snap(dir: string, skipActivity = false): Record<string, string> {
  const out: Record<string, string> = {}
  const walk = (d: string) => {
    for (const n of readdirSync(d)) {
      const p = join(d, n)
      if (statSync(p).isDirectory()) { if (!(skipActivity && n === 'activity')) walk(p) }
      else out[p] = createHash('sha1').update(readFileSync(p)).digest('hex')
    }
  }
  if (existsSync(dir)) walk(dir)
  return out
}
const store = (root: string, board = 'main') => new Store(root, board)
const sessionCardOf = (root: string, sid: string) => cardId('session', sid, '')
const phone = (root: string, id: string, decision: 'approve' | 'reject') => {
  mkdirSync(join(root, 'proposals'), { recursive: true })
  writeFileSync(join(root, 'proposals', `${id}.decision.json`), JSON.stringify({ schema: 1, id, decision, authorName: '개미', created: new Date().toISOString() }))
}
const actLines = (root: string, board = 'main') => readActivity(join(root, 'boards', board, 'activity'))

describe('범위 — 다른 워크스페이스·보드·경로 밖 쓰기는 거부되고 아무것도 쓰이지 않는다', () => {
  test('다른 워크스페이스 카드에 board_note/board_label/board_archive → 거부, B 폴더 변화 없음', async () => {
    const { e, A, B } = await twoWorkspaces()
    const call = await connect(e, SID, PROJ_A)
    const bCard = sessionCardOf(B, SID2)
    expect(existsSync(join(B, 'boards/main/cards', bCard, 'card.json'))).toBe(true)
    const before = snap(B)
    const beforeA = snap(A, true)
    for (const [tool, args] of [
      ['board_note', { card_id: bCard, text: '침입' }],
      ['board_label', { card_id: bCard, label: 'x' }],
      ['board_archive', { card_ids: [bCard] }],
      ['board_delete', { card_ids: [bCard] }],
    ] as const) {
      const r = await call(tool, args)
      expect(r.err).toBe(true)
    }
    expect(snap(B)).toEqual(before)
    expect(snap(A, true)).toEqual(beforeA) // A 의 카드·제안도 안 늘었다(활동의 denied 줄만)
    expect(existsSync(join(A, 'proposals'))).toBe(false)
  })

  test('board/workspace 인자가 다른 곳을 가리키면 거부(쓰기 도구 전부)', async () => {
    const { e, A, B } = await twoWorkspaces()
    const call = await connect(e, SID, PROJ_A)
    const before = snap(B)
    const beforeA = snap(A, true)
    const r1 = await call('board_card', { title: '침입 카드', workspace: B })
    const r2 = await call('board_card', { title: '침입 카드', board: 'other' })
    const r3 = await call('board_note', { text: 'x', workspace: 'B' })
    const r4 = await call('board_new', { id: 'zzz', title: 'Z', workspace: B })
    for (const r of [r1, r2, r3, r4]) { expect(r.err).toBe(true); expect(r.text).toContain('아무것도 쓰지 않았어요') }
    expect(snap(B)).toEqual(before)
    expect(snap(A, true)).toEqual(beforeA)
    // 자기 워크스페이스 이름·root·보드를 명시하면 통과
    expect((await call('board_card', { title: '정상 카드', workspace: 'A', board: 'main' })).err).toBe(false)
    expect((await call('board_card', { title: '정상 카드 2', workspace: A })).err).toBe(false)
  })

  test('작업 폴더가 더 이상 그 워크스페이스로 라우팅되지 않으면 쓰지 않는다', async () => {
    const { e, A } = await twoWorkspaces()
    const call = await connect(e, SID, '/Users/me/elsewhere')
    const before = snap(A, true)
    const r = await call('board_card', { title: '범위 밖' })
    expect(r.err).toBe(true)
    expect(snap(A, true)).toEqual(before)
  })

  test('id 경로 탈출(.. · 절대 경로)은 도구와 저장소 둘 다 거부', async () => {
    const { e, A, B } = await twoWorkspaces()
    const call = await connect(e, SID, PROJ_A)
    const before = snap(e.dir)
    expect((await call('board_note', { card_id: '../../../B/boards/main/cards/x', text: 'x' })).err).toBe(true)
    expect((await call('board_archive', { card_ids: ['../x'] })).err).toBe(true)
    expect((await call('board_new', { id: '../B/boards/evil', title: 'e' })).err).toBe(true)
    expect((await call('board_new', { id: 'Main', title: 'e' })).err).toBe(true)
    expect(Object.keys(snap(e.dir)).filter((k) => !k.includes('/state/') && !k.includes('/activity/')).sort()).toEqual(Object.keys(before).filter((k) => !k.includes('/state/') && !k.includes('/activity/')).sort())
    const s = store(A)
    expect(() => s.cardDir('../x')).toThrow()
    expect(() => s.readCard('../../B')).toThrow()
    expect(() => new Store(A, '../B')).toThrow()
    expect(() => s.sessionDir('../x')).toThrow()
    expect(() => assertWithin(join(A, 'boards/main/../../../B/x'), [s.boardDir])).toThrow(ScopeError)
    expect(() => assertWithin('/etc/passwd', [s.boardDir])).toThrow(ScopeError)
    expect(Object.keys(snap(B)).some((k) => k.includes('evil'))).toBe(false)
  })

  test('심볼릭 링크로 다른 워크스페이스를 가리켜도 저장소가 쓰지 않는다', async () => {
    const { e, A, B } = await twoWorkspaces()
    // A 의 cards 폴더를 B 의 cards 폴더로 바꿔치기
    const aCards = join(A, 'boards/main/cards')
    const moved = join(e.dir, 'A-cards-away')
    require('node:fs').renameSync(aCards, moved)
    symlinkSync(join(B, 'boards/main/cards'), aCards)
    const before = snap(B)
    const s = store(A)
    s.actor = { session: SID, tool: 't', machine: 'm', slug: 'm-000000' }
    const id = randomUUID()
    expect(() => s.writeCard({ id, kind: 'manual', title: '탈출', created: new Date().toISOString() })).toThrow(ScopeError)
    expect(snap(B)).toEqual(before)
  })
})

describe('구조 변경은 제안만 — 승인 전에는 아무것도 바뀌지 않는다', () => {
  test('보드 만들기: 승인 전에는 제안 파일만, 거절이면 아무것도, 승인되면 실행되고 결과가 남는다', async () => {
    const { e, A } = await twoWorkspaces()
    const call = await connect(e, SID, PROJ_A)
    const r = await call('board_new', { id: 'work', title: '업무 보드', reason: '분리' })
    expect(r.err).toBe(false)
    const id = /proposal_id=([0-9a-f-]+)/.exec(r.text)![1]
    expect(existsSync(join(A, 'boards/work'))).toBe(false)
    expect(readdirSync(join(A, 'proposals'))).toEqual([`${id}.json`])
    const p = readJ(join(A, 'proposals', `${id}.json`))
    expect(p).toMatchObject({ kind: 'board_create', board: 'main', newBoard: { id: 'work', title: '업무 보드' } })
    expect(isValid('proposal', p)).toBe(true)
    // 승인 전 board_proposals 를 불러도 실행되지 않는다
    expect(JSON.parse((await call('board_proposals')).text).proposals[0].status).toBe('pending')
    expect(existsSync(join(A, 'boards/work'))).toBe(false)
    // 승인
    phone(A, id, 'approve')
    const list = JSON.parse((await call('board_proposals')).text)
    expect(list.executed_now).toBe(1)
    expect(list.proposals[0].status).toBe('executed')
    expect(readJ(join(A, 'boards/work/board.json')).id).toBe('work')
    expect(readJ(join(A, 'proposals', `${id}.result.json`)).status).toBe('executed')
    expect(actLines(A).some((x) => x.action === 'board.create')).toBe(true)
    // 한 번만 실행
    expect(JSON.parse((await call('board_proposals')).text).executed_now).toBe(0)
  })

  test('거절된 제안은 아무것도 실행하지 않는다(보드 만들기·이름 바꾸기·치우기·삭제·보관)', async () => {
    const { e, A } = await twoWorkspaces()
    const call = await connect(e, SID, PROJ_A)
    const sc = sessionCardOf(A, SID)
    const ids: string[] = []
    for (const [tool, args] of [
      ['board_new', { id: 'nope', title: 'N' }], ['board_rename', { title: '바뀐 이름' }], ['board_remove', {}], ['board_delete', { card_ids: [sc] }],
    ] as const) ids.push(/proposal_id=([0-9a-f-]+)/.exec((await call(tool, args)).text)![1])
    const before = snap(A, true)
    for (const id of ids) phone(A, id, 'reject')
    const withDecisions = snap(A, true)
    const list = JSON.parse((await call('board_proposals')).text)
    expect(list.executed_now).toBe(0)
    expect(list.proposals.every((x: any) => x.status === 'rejected')).toBe(true)
    expect(snap(A, true)).toEqual(withDecisions) // 결과 파일도 쓰지 않고, 카드·보드는 그대로
    expect(existsSync(join(A, 'boards/nope'))).toBe(false)
    expect(existsSync(join(A, 'boards/main/cards', sc))).toBe(true)
    expect(existsSync(join(A, 'trash'))).toBe(false)
    expect(Object.keys(before).length).toBeGreaterThan(0)
  })

  test('승인된 이름 바꾸기·카드 삭제(trash)·카드 보관·보드 치우기(trash)', async () => {
    const { e, A, B } = await twoWorkspaces()
    const call = await connect(e, SID, PROJ_A)
    const sc = sessionCardOf(A, SID)
    // 보관용 카드 4개
    const made: string[] = []
    for (let i = 0; i < 4; i++) made.push(/card_id=([0-9a-f-]+)/.exec((await call('board_card', { title: `정리 ${i}` })).text)![1])
    const pid = (t: string) => /proposal_id=([0-9a-f-]+)/.exec(t)![1]
    const arch = pid((await call('board_archive', { card_ids: made })).text)
    const ren = pid((await call('board_rename', { title: '새 이름' })).text)
    const del = pid((await call('board_delete', { card_ids: [sc] })).text)
    expect(existsSync(join(A, 'boards/main/cards', made[0]))).toBe(true)
    expect(store(A).cardOps(made[0]).some((o) => o.set.archived)).toBe(false) // 승인 전에는 보관도 안 됨
    for (const id of [arch, ren, del]) phone(A, id, 'approve')
    await call('board_proposals')
    expect(store(A).cardOps(made[0]).some((o) => o.set.archived === true)).toBe(true)
    expect(store(A).boardOps().some((o) => o.set.title === '새 이름')).toBe(true)
    expect(existsSync(join(A, 'boards/main/cards', sc))).toBe(false)
    expect(existsSync(join(A, 'boards/main/trash', sc, 'card.json'))).toBe(true) // 지우지 않고 옮김
    const rem = pid((await call('board_remove')).text)
    phone(A, rem, 'approve')
    await call('board_proposals')
    expect(existsSync(join(A, 'boards/main'))).toBe(false)
    expect(readdirSync(join(A, 'trash')).some((n) => n.startsWith('main-'))).toBe(true)
    expect(readJ(join(A, 'proposals', `${rem}.result.json`)).status).toBe('executed')
    expect(existsSync(B)).toBe(true)
  })

  test('보관: 자기 카드 3개까지는 직접, 4개 이상·누적 초과(쪼개기)·남의 카드는 제안/거부', async () => {
    const { e, A } = await twoWorkspaces()
    const call = await connect(e, SID, PROJ_A)
    const mk = async (n: number) => { const o: string[] = []; for (let i = 0; i < n; i++) o.push(/card_id=([0-9a-f-]+)/.exec((await call('board_card', { title: `카드 ${n}-${i}` })).text)![1]); return o }
    const cs = await mk(6)
    const r1 = await call('board_archive', { card_ids: [cs[0]] })
    expect(r1.text).toContain('보관했어요')
    expect(store(A).cardOps(cs[0]).some((o) => o.set.archived === true)).toBe(true)
    const r2 = await call('board_archive', { card_ids: [cs[1], cs[2]] })
    expect(r2.text).toContain('보관했어요')
    // 누적 3 을 넘기는 한 개 → 제안
    const r3 = await call('board_archive', { card_ids: [cs[3]] })
    expect(r3.text).toContain('proposal_id=')
    expect(store(A).cardOps(cs[3]).some((o) => o.set.archived)).toBe(false)
    // 한 번에 4개 → 제안
    const r4 = await call('board_archive', { card_ids: cs.slice(0, 4) })
    expect(r4.text).toContain('proposal_id=')
    expect(readdirSync(join(A, 'proposals')).filter((n) => n.endsWith('.json')).length).toBe(2)
  })

  test('제안 파일이 변조되거나 모양이 틀리면 승인돼도 실행하지 않는다', async () => {
    const { e, A } = await twoWorkspaces()
    const s = store(A)
    s.actor = { session: SID, tool: 'monitor', machine: 'm', slug: 'm-000000' }
    const id = randomUUID()
    mkdirSync(join(A, 'proposals'), { recursive: true })
    writeFileSync(join(A, 'proposals', `${id}.json`), JSON.stringify({ schema: 1, id, kind: 'board_remove', board: '../B/boards/main', summary: 'x', created: new Date().toISOString() }))
    phone(A, id, 'approve')
    expect(executeApproved(s).executed).toEqual([])
    const id2 = randomUUID()
    writeFileSync(join(A, 'proposals', `${id2}.json`), JSON.stringify({ schema: 1, id: id2, kind: 'cards_delete', board: 'main', cardIds: ['../../x'], summary: 'x', created: new Date().toISOString() }))
    phone(A, id2, 'approve')
    expect(executeApproved(s).executed).toEqual([])
    expect(existsSync(join(A, 'boards/main'))).toBe(true)
    // 결정 파일이 잘못된 값이면 승인으로 보지 않는다
    const p = createProposal(s, { kind: 'board_remove', summary: '치우기' })
    writeFileSync(join(A, 'proposals', `${p.id}.decision.json`), JSON.stringify({ schema: 1, id: p.id, decision: 'maybe', created: new Date().toISOString() }))
    expect(executeApproved(s).executed).toEqual([])
    expect(proposalStatus(s, p.id)).toBe('pending')
  })

  test('7일 지난 제안은 승인돼도 expired 만 기록', async () => {
    const { A } = await twoWorkspaces()
    const s = store(A)
    s.actor = { session: SID, tool: 'monitor', machine: 'm', slug: 'm-000000' }
    const p = createProposal(s, { kind: 'board_remove', summary: '치우기' })
    phone(A, p.id, 'approve')
    const r = executeApproved(s, Date.now() + 8 * 24 * 3600 * 1000)
    expect(r.expired).toEqual([p.id])
    expect(existsSync(join(A, 'boards/main'))).toBe(true)
    expect(proposalStatus(s, p.id)).toBe('expired')
  })

  test('감시 스크립트가 승인된 제안을 실행한다(거절·미결정은 그대로)', async () => {
    const e = setup({ monitor: { intervalSec: 0.2, busyDelaySec: 0 } })
    await runHook(e, { session_id: SID, transcript_path: '/nonexistent/t.jsonl', cwd: '/Users/me/proj', hook_event_name: 'SessionStart', source: 'startup' })
    const s = store(e.root)
    s.actor = { session: SID, tool: 'x', machine: 'm', slug: 'm-000000' }
    const ok = createProposal(s, { kind: 'board_create', newBoard: { id: 'mon', title: 'M' }, summary: '만들기' })
    const no = createProposal(s, { kind: 'board_create', newBoard: { id: 'rej', title: 'R' }, summary: '만들기' })
    createProposal(s, { kind: 'board_create', newBoard: { id: 'wait', title: 'W' }, summary: '만들기' })
    phone(e.root, ok.id, 'approve')
    phone(e.root, no.id, 'reject')
    const p = Bun.spawn([process.execPath, join(PLUGIN, 'src/kanban/monitor.ts')], { env: { ...e.env, CLAUDE_PID: String(process.pid), CLAUDE_CODE_SESSION_ID: SID, AGENT_KANBAN_PROPOSALS_MS: '100' }, stdout: 'pipe', stderr: 'pipe' })
    try {
      const t0 = Date.now()
      while (!existsSync(join(e.root, 'boards/mon/board.json')) && Date.now() - t0 < 5000) await Bun.sleep(50)
      expect(existsSync(join(e.root, 'boards/mon/board.json'))).toBe(true)
      expect(existsSync(join(e.root, 'boards/rej'))).toBe(false)
      expect(existsSync(join(e.root, 'boards/wait'))).toBe(false)
    } finally { p.kill() }
  })
})

describe('활동 기록 — 도구가 스스로 남긴다', () => {
  test('MCP 쓰기 도구마다 활동 한 줄(컴퓨터·레인·세션·도구·행동·카드), 거부된 시도는 denied', async () => {
    const { e, A, B } = await twoWorkspaces()
    const call = await connect(e, SID, PROJ_A)
    const n0 = actLines(A).length
    const c = await call('board_card', { title: '활동 확인 카드' })
    const cid = /card_id=([0-9a-f-]+)/.exec(c.text)![1]
    const after = (label: string) => { const n = actLines(A).length; expect(n).toBeGreaterThan(prev); prev = n; return actLines(A)[0] }
    let prev = actLines(A).length
    expect(prev).toBeGreaterThan(n0)
    const top = actLines(A)[0]
    expect(top).toMatchObject({ schema: 1, session: SID, tool: 'board_card', action: 'card.op' })
    expect(actLines(A).some((x) => x.action === 'card.create' && x.cardId === cid && x.tool === 'board_card')).toBe(true)
    await call('board_note', { text: '메모', card_id: cid })
    expect(after('note')).toMatchObject({ tool: 'board_note', action: 'comment', cardId: cid })
    await call('board_archive', { card_ids: [cid] })
    expect(after('archive')).toMatchObject({ tool: 'board_archive', action: 'card.archive', cardId: cid })
    await call('board_new', { id: 'act', title: 'A' })
    expect(after('new')).toMatchObject({ tool: 'board_new', action: 'proposal.create' })
    await call('board_note', { text: '침입', card_id: sessionCardOf(B, SID2) })
    const denied = await call('board_card', { title: 'x', board: 'other' })
    expect(denied.err).toBe(true)
    expect(actLines(A)[0]).toMatchObject({ action: 'denied', tool: 'board_card' })
    for (const x of actLines(A)) {
      expect(isValid('activity', x)).toBe(true)
      expect(x.machine.length).toBeGreaterThan(0)
    }
    expect(actLines(B).every((x) => x.session === SID2)).toBe(true) // B 에는 B 세션의 기록만
  })

  test('저장소의 쓰기 종류마다 활동 한 줄 — 예외는 정해진 목록뿐', () => {
    const e = setup({})
    const s = store(e.root)
    s.actor = { session: SID, tool: 'unit', machine: 'm', slug: 'm-000000' }
    s.init()
    const n = () => readActivity(join(s.boardDir, 'activity')).length
    const cid = randomUUID()
    const counted: [string, () => unknown][] = [
      ['card', () => s.writeCard({ id: cid, sessionId: SID, kind: 'manual', title: 't', created: new Date().toISOString() })],
      ['event', () => s.writeEvent({ schema: 1, id: randomUUID(), cardId: cid, sessionId: SID, type: 'created', summary: 's', created: new Date().toISOString() } as any)],
      ['comment', () => s.addComment({ id: randomUUID(), cardId: cid, author: 'agent', text: 'c', created: new Date().toISOString() })],
      ['cardOp', () => s.writeCardOp(cid, { due: '2026-11-28' }, { author: 'agent', name: 'x' })],
      ['boardOp', () => s.writeBoardOp({ defaultHuman: 'u-a' }, { author: 'agent', name: 'x' })],
      ['take', () => s.writeTake(cid, SID, null, [])],
      ['reqTaken', () => s.claimRequest({ schema: 1, id: randomUUID(), sessionId: SID, created: new Date().toISOString() })],
      ['reqDone', () => s.writeRequestDone({ schema: 1, id: randomUUID(), sessionId: SID, handled: [], skipped: [], created: new Date().toISOString() })],
      ['proposal', () => createProposal(s, { kind: 'board_remove', summary: 'x' })],
    ]
    for (const [name, fn] of counted) { const before = n(); fn(); expect(n(), name).toBe(before + 1) }
    const exempt: [string, () => unknown][] = [
      ['now', () => s.writeNow(SID, { schema: 1, sessionId: SID, state: 'idle', ts: new Date().toISOString() })],
      ['progress', () => s.writeEvent({ schema: 1, id: randomUUID(), cardId: cid, sessionId: SID, type: 'progress', summary: 's', created: new Date().toISOString() } as any)],
      ['receipt', () => s.claimReceipt(cid, SID, randomUUID(), 'inbox')],
      ['session', () => s.ensureSession(SID, 'proj', 'claude')],
    ]
    for (const [name, fn] of exempt) { const before = n(); fn(); expect(n(), name).toBe(before) }
    expect([...ACTIVITY_EXEMPT].sort()).toEqual(['board', 'event:progress', 'kanban', 'now', 'receipt', 'session'])
  })

  test('hook 이 쓴 카드·이벤트도 활동에 남고, 컴퓨터별 파일에 덧붙인다(줄 단위 JSON)', async () => {
    const e = setup({})
    await runHook(e, { session_id: SID, transcript_path: '/nonexistent/t.jsonl', cwd: '/Users/me/proj', hook_event_name: 'SessionStart', source: 'startup' })
    await runHook(e, { session_id: SID, transcript_path: '/nonexistent/t.jsonl', cwd: '/Users/me/proj', hook_event_name: 'UserPromptSubmit', prompt_id: 'p', prompt: '활동 로그 확인' })
    const dir = join(e.root, 'boards/main/activity')
    const files = readdirSync(dir)
    expect(files.length).toBe(1)
    expect(files[0]).toMatch(/^[a-z0-9-]+-[0-9a-f]{6}\.jsonl$/)
    const lines = readFileSync(join(dir, files[0]), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l))
    expect(lines.some((l) => l.tool === 'hook:UserPromptSubmit' && l.action === 'card.create')).toBe(true)
    expect(lines.every((l) => l.session === SID && isValid('activity', l))).toBe(true)
  })
})

describe('쓰기 전 스키마 검증 — 틀리면 쓰지 않고 오류', () => {
  const ts = new Date().toISOString()
  test('저장소: 잘못된 카드·이벤트·now·요청 완료·op·제안 은 파일을 만들지 않는다', () => {
    const e = setup({})
    const s = store(e.root)
    s.actor = { session: SID, tool: 'unit', machine: 'm', slug: 'm-000000' }
    s.init()
    const before = snap(s.boardDir, true)
    const cid = randomUUID()
    expect(() => s.writeCard({ id: cid, kind: 'bogus' as any, title: 't', created: ts })).toThrow(SchemaError)
    expect(() => s.writeCard({ id: cid, kind: 'manual', title: 't', created: undefined as any })).toThrow(SchemaError)
    expect(() => s.writeEvent({ schema: 1, id: randomUUID(), cardId: cid, sessionId: SID, type: 'exploded' as any, created: ts } as any)).toThrow(SchemaError)
    expect(() => s.writeNow(SID, { schema: 1, sessionId: SID, state: 'dancing', ts })).toThrow(SchemaError)
    expect(() => s.writeNow(SID, { schema: 1, sessionId: SID, state: 'idle', ts, summary: 'x'.repeat(201) })).toThrow(SchemaError)
    expect(() => s.writeRequestDone({ schema: 1, id: randomUUID(), sessionId: SID, handled: [], skipped: 'no' as any, created: ts })).toThrow(SchemaError)
    expect(() => s.writeProposal({ schema: 1, id: randomUUID(), kind: 'wipe' as any, board: 'main', summary: 'x', created: ts })).toThrow(SchemaError)
    expect(() => createProposal(s, { kind: 'cards_archive', summary: 'cardIds 없음' })).toThrow(SchemaError)
    expect(() => createProposal(s, { kind: 'board_create', summary: 'newBoard 없음' })).toThrow(SchemaError)
    expect(() => s.writeBoardOp({ title: '' }, { author: 'agent' })).toThrow()
    expect(snap(s.boardDir, true)).toEqual(before)
    expect(existsSync(join(e.root, 'proposals'))).toBe(false)
  })
  test('MCP: 잘못된 입력은 오류이고 아무것도 쓰지 않는다', async () => {
    const e = setup({})
    await runHook(e, { session_id: SID, transcript_path: '/nonexistent/t.jsonl', cwd: '/Users/me/proj', hook_event_name: 'SessionStart', source: 'startup' })
    await runHook(e, { session_id: SID, transcript_path: '/nonexistent/t.jsonl', cwd: '/Users/me/proj', hook_event_name: 'UserPromptSubmit', prompt_id: 'p', prompt: '질문 테스트' })
    const call = await connect(e, SID, '/Users/me/proj')
    const before = snap(e.root, true)
    expect((await call('board_new', { id: 'ok', title: '' })).err).toBe(true)
    expect((await call('board_delete', { card_ids: [] })).err).toBe(true)
    expect((await call('board_archive', { card_ids: [randomUUID()] })).err).toBe(true) // 없는 카드
    expect(snap(e.root, true)).toEqual(before)
  })
  test('스펙 픽스처는 검증기를 통과하고 invalid 픽스처는 모두 거부된다(스키마와 검증기가 같은 판정)', () => {
    const contract = readJ(join(SPEC, 'contract.json'))
    const fx = (n: string) => readJ(join(SPEC, 'fixtures', n))
    for (const [kind, rel] of Object.entries<string>(contract.files)) {
      expect(() => validateAs(kind as SchemaKind, fx(rel.replace('schemas/', '').replace('.schema', ''))), kind).not.toThrow()
    }
    for (const n of readdirSync(join(SPEC, 'fixtures/invalid'))) {
      const schemaName = n.split('.')[0]
      const kind = Object.entries<string>(contract.files).find(([, rel]) => rel === `schemas/${schemaName}.schema.json`)![0]
      expect(isValid(kind as SchemaKind, readJ(join(SPEC, 'fixtures/invalid', n))), n).toBe(false)
    }
  })
  test('검증기는 내장 모듈만 쓴다 — hook·감시 스크립트가 import 하는 모든 소스에 외부 패키지가 없다', () => {
    const seen = new Set<string>()
    const bad: string[] = []
    const walk = (f: string) => {
      if (seen.has(f)) return
      seen.add(f)
      const src = readFileSync(f, 'utf8')
      for (const m of src.matchAll(/(?:^|\n)\s*(?:import|export)[^'"\n]*?from\s+['"]([^'"]+)['"]|import\(['"]([^'"]+)['"]\)/g)) {
        const spec = m[1] ?? m[2]
        if (spec.startsWith('.')) walk(join(f, '..', spec))
        else if (!spec.startsWith('node:')) bad.push(`${f}: ${spec}`)
      }
    }
    walk(join(PLUGIN, 'src/kanban/hook.ts'))
    walk(join(PLUGIN, 'src/kanban/monitor.ts'))
    expect(bad).toEqual([])
    expect([...seen].some((f) => f.endsWith('core/validate.ts'))).toBe(true)
    expect([...seen].some((f) => f.endsWith('core/proposals.ts'))).toBe(true)
  })
})

describe('플러그인 버전', () => {
  test('now.json 에 pluginVersion(package.json 과 같음)을 쓴다', async () => {
    const e = setup({})
    await runHook(e, { session_id: SID, transcript_path: '/nonexistent/t.jsonl', cwd: '/Users/me/proj', hook_event_name: 'SessionStart', source: 'startup' })
    await runHook(e, { session_id: SID, transcript_path: '/nonexistent/t.jsonl', cwd: '/Users/me/proj', hook_event_name: 'UserPromptSubmit', prompt_id: 'p', prompt: '버전 확인' })
    const now = readJ(join(e.root, 'boards/main/sessions', SID, 'now.json'))
    expect(now.pluginVersion).toBe(readJ(join(PLUGIN, 'package.json')).version)
    expect(pluginVersion()).toBe(now.pluginVersion)
  })
})
