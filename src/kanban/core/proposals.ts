// 구조 변경 제안 (SPEC 1.4 §18.2). 세션은 제안만 쓰고(createProposal), 맥은 폰이 승인한 것만 실행한다(executeApproved).
// 내장 모듈만. 모든 쓰기는 Store 를 지나므로 범위·스키마·활동 기록이 같이 적용된다.
import { existsSync, renameSync } from '../../core/nfs.ts'
import { join } from 'node:path'
import { iso, ensureDir } from './fs.ts'
import { newId } from './ids.ts'
import { assertWithin } from './scope.ts'
import { Store, type ProposalRec } from './store.ts'
import { SchemaError, isValid, validateAs } from './validate.ts'

/** 이 수보다 많이(>3) 한꺼번에 보관하면 제안이 필요하다. 3개까지는 자기 카드 직접 보관 */
export const DIRECT_ARCHIVE_MAX = 3
export const PROPOSAL_TTL_MS = 7 * 24 * 3600 * 1000

export type ProposalStatus = 'pending' | 'approved' | 'rejected' | 'executed' | 'failed' | 'expired'

/** 종류별 필수 필드(스키마는 종류를 가리지 않으므로 코드가 확인) */
export function checkProposalShape(p: ProposalRec): void {
  const bad = (m: string) => { throw new SchemaError('proposal', [`$: ${m}`]) }
  switch (p.kind) {
    case 'board_create': if (!p.newBoard) bad('newBoard 가 필요해요'); break
    case 'board_rename': if (!p.title) bad('title 이 필요해요'); break
    case 'board_remove': break
    case 'cards_archive':
    case 'cards_delete': if (!p.cardIds?.length) bad('cardIds 가 필요해요'); break
  }
}

/** 제안을 쓴다(실행하지 않는다). 모양이 틀리면 SchemaError, 범위 밖이면 ScopeError — 아무것도 쓰지 않는다 */
export function createProposal(store: Store, body: Pick<ProposalRec, 'kind' | 'summary'> & Partial<Pick<ProposalRec, 'newBoard' | 'title' | 'cardIds'>>, agent?: string): ProposalRec {
  const a = store.actor
  const p: ProposalRec = {
    schema: 1,
    id: newId(),
    kind: body.kind,
    board: store.board,
    ...(body.newBoard ? { newBoard: body.newBoard } : {}),
    ...(body.title ? { title: body.title } : {}),
    ...(body.cardIds ? { cardIds: body.cardIds } : {}),
    summary: body.summary,
    by: { ...(a ? { session: a.session, machine: a.machine, ...(a.lane ? { lane: a.lane } : {}), ...(a.agentKey ? { agentKey: a.agentKey } : {}) } : {}), ...(agent ? { agent } : {}) },
    created: iso(),
  }
  validateAs('proposal', p)
  checkProposalShape(p)
  store.writeProposal(p)
  return p
}

/** 읽을 수 있고 모양이 맞는 제안만(깨졌거나 변조된 것은 null → 실행하지 않는다) */
export function readValidProposal(store: Store, id: string): ProposalRec | null {
  const p = store.readProposal(id)
  if (!p || !isValid('proposal', p) || p.id !== id) return null
  try { checkProposalShape(p) } catch { return null }
  return p
}

export function proposalStatus(store: Store, id: string, now = Date.now()): ProposalStatus {
  const r = store.readResult(id)
  if (r && isValid('proposalResult', r)) return r.status
  const d = store.readDecision(id)
  if (d && isValid('proposalDecision', d) && d.id === id) return d.decision === 'reject' ? 'rejected' : 'approved'
  const p = store.readProposal(id)
  if (p && now - Date.parse(p.created) > PROPOSAL_TTL_MS) return 'expired'
  return 'pending'
}

export interface ExecSummary { executed: string[]; failed: string[]; expired: string[] }

/** 승인된 제안을 실행하고 결과를 쓴다(멱등 — 겹쳐 실행돼도 같은 결과, 결과 파일은 한 번만). home = 이 세션의 보드(활동 기록이 남는 곳) */
export function executeApproved(home: Store, now = Date.now()): ExecSummary {
  const out: ExecSummary = { executed: [], failed: [], expired: [] }
  const machine = home.actor?.machine
  for (const id of home.proposalIds()) {
    if (home.readResult(id)) continue
    const p = readValidProposal(home, id)
    if (!p) continue
    const d = home.readDecision(id)
    const approved = !!d && isValid('proposalDecision', d) && d.id === id && d.decision === 'approve'
    const finish = (status: 'executed' | 'failed' | 'expired', detail: string) => {
      if (home.writeProposalResult({ schema: 1, id, status, detail: detail.slice(0, 200), ...(machine ? { machine } : {}), created: iso(now) })) out[status].push(id)
    }
    if (now - Date.parse(p.created) > PROPOSAL_TTL_MS) { if (!d || approved) finish('expired', '7일이 지나 실행하지 않았어요'); continue }
    if (!approved) continue // 결정 없음·거절: 아무것도 하지 않는다
    try {
      finish('executed', run(home, p, d!.authorName))
    } catch (e: any) {
      finish('failed', String(e?.message ?? e))
    }
  }
  return out
}

function run(home: Store, p: ProposalRec, approver?: string): string {
  const root = home.root
  const by = { author: 'agent' as const, name: `승인: ${approver || '사용자'}`.slice(0, 40) }
  const target = new Store(root, p.board)
  assertWithin(target.boardDir, [join(root, 'boards')])
  switch (p.kind) {
    case 'board_create': {
      const nb = new Store(root, p.newBoard!.id)
      if (existsSync(nb.boardDir)) throw new Error('이미 있는 보드예요')
      nb.init()
      home.note('board.create', `보드 만듦: ${p.newBoard!.id}`)
      if (p.newBoard!.title !== p.newBoard!.id) nb.writeBoardOp({ title: p.newBoard!.title }, by)
      return `보드 ${p.newBoard!.id} 를 만들었어요`
    }
    case 'board_rename': {
      if (!existsSync(target.boardDir)) throw new Error('보드가 없어요')
      target.writeBoardOp({ title: p.title }, by)
      home.note('board.rename', `보드 이름 바꿈: ${p.board} → ${p.title}`)
      return `이름을 바꿨어요`
    }
    case 'board_remove': {
      if (!existsSync(target.boardDir)) throw new Error('보드가 없어요')
      home.note('board.remove', `보드 치움(trash 로 옮김): ${p.board}`) // 옮기기 전에 남긴다(옮기면 이 보드 폴더가 사라질 수 있음)
      const dest = join(root, 'trash', `${p.board}-${iso().replace(/[^0-9]/g, '').slice(0, 14)}`)
      assertWithin(dest, [join(root, 'trash')])
      ensureDir(join(root, 'trash'))
      renameSync(target.boardDir, dest)
      return `trash/ 로 옮겼어요(지우지 않음)`
    }
    case 'cards_archive': {
      let n = 0
      for (const c of p.cardIds!) if (existsSync(target.cardDir(c))) { target.writeCardOp(c, { archived: true }, by); n++ }
      home.note('card.archive', `카드 ${n}개 보관(승인됨)`)
      return `${n}개 보관했어요`
    }
    case 'cards_delete': {
      let n = 0
      for (const c of p.cardIds!) if (target.moveCardDir(c, 'trash')) n++
      home.note('card.delete', `카드 ${n}개 trash 로 옮김(승인됨)`)
      return `${n}개를 trash/ 로 옮겼어요(지우지 않음)`
    }
  }
}
