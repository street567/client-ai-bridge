// 클라우드 폴더(SPEC §2) 읽고 쓰기
import { join } from 'node:path'
import { byCreated, type DAction, type DEvent } from './derive.ts'
import { ensureDir, iso, listDirs, listIds, readJson, writeNew as rawWriteNew, writeReplace as rawWriteReplace } from './fs.ts'
import { ACTIVITY_EXEMPT, appendActivity, readActivity, type Actor } from './activity.ts'
import { assertWithin, ScopeError } from './scope.ts'
import { SchemaError, validateAs, type SchemaKind } from './validate.ts'
import { pluginVersion } from './version.ts'
import { existsSync, readdirSync, renameSync } from '../../core/nfs.ts'
import { assertId, assertSessionId, BOARD_RE, ID_RE, newId, SESSION_RE, type CardKind } from './ids.ts'
import { clean } from './redact.ts'
import { validBoardKey, validCardKey, type By, type OpRec } from './team.ts'

export interface EventRec extends DEvent {
  schema: 1
  cardId: string
  sessionId: string
  tool?: string
  via?: 'self'
  from?: string // replaced 이벤트: 이어받기 전 세션 id (1.2)
}
export interface CommentRec {
  id: string
  cardId: string
  author: 'user' | 'agent'
  authorName?: string
  text: string
  replyTo?: string | null
  created: string
}
export interface ActionRec {
  id: string
  cardId: string
  ref: string
  kind: 'approve' | 'reject' | 'choose' | 'done'
  choice?: string | null
  text?: string
  authorName?: string
  authorMember?: string
  created: string
}
export interface CardRec {
  id: string
  sessionId?: string // manual 카드는 없을 수 있다(사람이 앱에서 만든 것)
  kind: CardKind | 'manual'
  title: string
  detail?: string
  created: string
  by?: By
  agentKey?: string // 레인 카드(1.2)
  lane?: string
  machine?: string
}
export interface TakeRec {
  schema: 1
  cardId: string
  sessionId: string
  created: string
  n?: number
}
export interface SessionRec {
  id: string
  name?: string
  agent?: string
  machine?: string // 1.2
  lane?: string
  agentKey?: string
  created?: string
}

/** 반영 요청(1.3 §17): 폰이 쓴다 */
export interface RequestRec {
  schema: 1
  id: string
  kind: 'apply'
  cardIds?: string[]
  to?: string | null
  authorName?: string
  created: string
}
export interface RequestTakenRec {
  schema: 1
  id: string
  sessionId: string
  agentKey?: string
  machine?: string
  lane?: string
  created: string
}
export interface RequestDoneRec {
  schema: 1
  id: string
  sessionId: string
  handled: string[]
  skipped: { cardId: string; reason: string }[]
  created: string
}

/** 구조 변경 제안(1.4 §18.2) */
export interface ProposalRec {
  schema: 1
  id: string
  kind: 'board_create' | 'board_rename' | 'board_remove' | 'cards_archive' | 'cards_delete'
  board: string
  newBoard?: { id: string; title: string }
  title?: string
  cardIds?: string[]
  summary: string
  by?: { session?: string; machine?: string; lane?: string; agentKey?: string; agent?: string }
  created: string
}
export interface ProposalDecisionRec { schema: 1; id: string; decision: 'approve' | 'reject'; authorName?: string; created: string }
export interface ProposalResultRec { schema: 1; id: string; status: 'executed' | 'failed' | 'expired'; detail?: string; machine?: string; created: string }

export class Store {
  /** 쓰는 쪽(세션·도구). 있으면 쓰기마다 활동 기록 한 줄을 남긴다(SPEC §18.3). CLI(사람이 터미널에서)는 없다 */
  actor?: Actor
  constructor(public root: string, public board: string) {
    if (!BOARD_RE.test(board)) throw new Error('보드 이름이 올바르지 않습니다')
  }

  // ── 1.4: 모든 쓰기는 여기를 지난다 — ① 범위(이 보드 폴더·proposals·kanban.json 안) ② 스키마 ③ 활동 기록
  get proposalsDir() {
    return join(this.root, 'proposals')
  }
  get activityDir() {
    return join(this.boardDir, 'activity')
  }
  private zones(): string[] {
    return [this.boardDir, this.proposalsDir, join(this.root, 'kanban.json')]
  }
  /** 활동 한 줄(actor 가 있을 때만). 기록 실패가 본 쓰기를 막지 않는다 */
  note(action: string, summary: string, cardId?: string) {
    if (!this.actor || !existsSync(this.boardDir)) return // 치워진 보드 폴더를 활동 기록이 되살리지 않는다
    try {
      appendActivity(this.activityDir, this.actor, { action, summary, ...(cardId ? { cardId } : {}) })
    } catch {}
  }
  /** 거부된 시도도 남긴다(쓰기는 하지 않았다는 뜻의 denied) */
  private denied(path: string, why: string) {
    this.note('denied', `거부: ${why}`.slice(0, 200))
  }
  private guarded<T>(kind: SchemaKind, path: string, obj: unknown, fn: () => T): T {
    try {
      assertWithin(path, this.zones())
      validateAs(kind, obj)
    } catch (e) {
      if (e instanceof ScopeError || e instanceof SchemaError) this.denied(path, e.message)
      throw e
    }
    return fn()
  }
  /** 검증·범위 확인 뒤 배타 생성. 만들었으면 true */
  private put(kind: SchemaKind, path: string, obj: unknown, act?: { action: string; summary: string; cardId?: string }): boolean {
    const made = this.guarded(kind, path, obj, () => rawWriteNew(path, obj))
    if (made && act) this.note(act.action, act.summary, act.cardId)
    return made
  }
  private putReplace(kind: SchemaKind, path: string, obj: unknown) {
    this.guarded(kind, path, obj, () => rawWriteReplace(path, obj))
  }
  /** 카드 폴더를 이 보드의 `to`(archive|trash) 아래로 옮긴다(지우지 않음, 멱등). 옮겼으면 true */
  moveCardDir(cardId: string, to: 'archive' | 'trash'): boolean {
    const src = this.cardDir(cardId)
    const dest = join(this.boardDir, to, cardId)
    assertWithin(src, [this.boardDir])
    assertWithin(dest, [this.boardDir])
    if (!existsSync(src) || existsSync(dest)) return false
    ensureDir(join(this.boardDir, to))
    renameSync(src, dest)
    return true
  }
  get boardDir() {
    return join(this.root, 'boards', this.board)
  }
  cardDir(id: string) {
    return join(this.boardDir, 'cards', assertId(id, 'card id'))
  }
  sessionDir(sid: string) {
    return join(this.boardDir, 'sessions', assertSessionId(sid))
  }
  init() {
    ensureDir(this.root)
    this.put('kanban', join(this.root, 'kanban.json'), { schema: 1, contract: '1.4', name: '에이전트 칸반', created: iso() })
    ensureDir(this.boardDir)
    this.put('board', join(this.boardDir, 'board.json'), { schema: 1, id: this.board, title: this.board === 'main' ? '내 보드' : this.board, created: iso() })
  }
  ensureSession(sid: string, name: string, agent?: string, extra: { machine?: string; lane?: string; agentKey?: string } = {}) {
    this.put('session', join(this.sessionDir(sid), 'session.json'), {
      schema: 1,
      id: sid,
      name: clean(name, 60) || sid,
      ...(agent ? { agent } : {}),
      ...(extra.machine ? { machine: extra.machine } : {}),
      ...(extra.lane ? { lane: extra.lane } : {}),
      ...(extra.agentKey ? { agentKey: extra.agentKey } : {}),
      created: iso(),
    })
  }
  readSession(sid: string): SessionRec | null {
    return readJson<SessionRec>(join(this.sessionDir(sid), 'session.json'))
  }
  /** 보드에 나온 세션들 (agent 목록 등). 세션 폴더 수만큼 읽는다 — 감시·board_* 에서만 부른다 */
  sessions(): SessionRec[] {
    const out: SessionRec[] = []
    for (const id of listDirs(join(this.boardDir, 'sessions'))) {
      if (!SESSION_RE.test(id)) continue
      const s = this.readSession(id)
      if (s) out.push({ ...s, id })
    }
    return out
  }
  /** card.json 을 배타적으로 만든다. 새로 만들었으면 true */
  writeCard(c: CardRec): boolean {
    const title = clean(c.title, 120) || '(제목 없음)'
    return this.put('card', join(this.cardDir(c.id), 'card.json'), {
      schema: 1,
      ...c,
      title,
      ...(c.detail !== undefined ? { detail: clean(c.detail, c.kind === 'manual' ? 4000 : 200) } : {}),
    }, { action: 'card.create', summary: `카드 만듦(${c.kind}): ${title}`, cardId: c.id })
  }
  writeEvent(e: EventRec) {
    this.put('event', join(this.cardDir(e.cardId), 'events', `${assertId(e.id)}.json`), e, e.type === 'progress' ? undefined : { action: 'card.event', summary: `${e.type}${e.summary ? `: ${e.summary}` : ''}`, cardId: e.cardId })
  }
  writeNow(sid: string, now: unknown) {
    const o = typeof now === 'object' && now !== null ? (now as Record<string, unknown>) : {}
    this.putReplace('now', join(this.sessionDir(sid), 'now.json'), { ...o, pluginVersion: pluginVersion() })
  }
  readNow(sid: string): any | null {
    return readJson(join(this.sessionDir(sid), 'now.json'))
  }
  static cardReads = 0 // card.json 읽은 횟수(테스트용)
  readCard(id: string): CardRec | null {
    Store.cardReads++
    return readJson<CardRec>(join(this.cardDir(id), 'card.json'))
  }
  private readAll<T extends { id: string; created: string }>(cardId: string, sub: string): T[] {
    const dir = join(this.cardDir(cardId), sub)
    const out: T[] = []
    for (const id of listIds(dir)) {
      const r = readJson<T>(join(dir, `${id}.json`))
      if (r && typeof r === 'object' && typeof r.created === 'string') out.push({ ...r, id })
    }
    return out.sort(byCreated)
  }
  events(cardId: string) {
    return this.readAll<EventRec>(cardId, 'events')
  }
  actions(cardId: string) {
    return this.readAll<ActionRec>(cardId, 'actions')
  }
  comments(cardId: string) {
    return this.readAll<CommentRec>(cardId, 'comments')
  }
  receiptIds(cardId: string): Set<string> {
    return new Set(listIds(join(this.cardDir(cardId), 'receipts')))
  }
  /** receipt 를 배타적으로 만든 쪽만 true */
  claimReceipt(cardId: string, sessionId: string, itemId: string, via: 'stop' | 'inbox'): boolean {
    return this.put('receipt', join(this.cardDir(cardId), 'receipts', `${assertId(itemId)}.json`), { schema: 1, id: itemId, cardId, sessionId, via, created: iso() })
  }
  addComment(c: CommentRec) {
    this.put('comment', join(this.cardDir(c.cardId), 'comments', `${assertId(c.id)}.json`), { schema: 1, ...c }, { action: 'comment', summary: `${c.author === 'agent' ? '코멘트' : '코멘트(사람)'}${c.replyTo ? ' 답' : ''}: ${c.text}`, cardId: c.cardId })
  }
  static cardScans = 0 // 보드 전체 훑기 횟수(테스트용: hook 은 매 도구 호출마다 훑지 않는다)
  cardIds(): string[] {
    Store.cardScans++
    return listDirs(join(this.boardDir, 'cards')).filter((d) => ID_RE.test(d))
  }
  asDerive(cardId: string): { events: EventRec[]; actions: DAction[] } {
    return { events: this.events(cardId), actions: this.actions(cardId) }
  }

  // ── 1.1: ops (§11) · take (§14)
  private readOps(dir: string): OpRec[] {
    const out: OpRec[] = []
    for (const id of listIds(dir)) {
      const r = readJson<OpRec>(join(dir, `${id}.json`))
      if (r && typeof r === 'object' && typeof r.created === 'string' && r.set && typeof r.set === 'object') out.push({ ...r, id })
    }
    return out.sort(byCreated)
  }
  cardOps(cardId: string): OpRec[] {
    return this.readOps(join(this.cardDir(cardId), 'ops'))
  }
  boardOps(): OpRec[] {
    return this.readOps(join(this.boardDir, 'ops'))
  }
  /** 읽은 ops 의 가장 늦은 created 보다 최소 1ms 뒤 */
  private nextCreated(ops: OpRec[]): string {
    let max = 0
    for (const o of ops) {
      const t = Date.parse(o.created)
      if (isFinite(t) && t > max) max = t
    }
    return iso(Math.max(Date.now(), max + 1))
  }
  private cleanSet(set: Record<string, unknown>, valid: (k: string, v: unknown) => boolean): Record<string, unknown> {
    const keys = Object.keys(set).filter((k) => valid(k, set[k]))
    if (keys.length < 1 || keys.length > 200) throw new Error('쓸 수 있는 변경이 없습니다')
    const out: Record<string, unknown> = {}
    for (const k of keys) out[k] = set[k]
    return out
  }
  private cleanBy(by: By): By {
    return { author: by.author, ...(by.name ? { name: clean(by.name, 40) } : {}), ...(by.member && /^[a-z0-9-]{1,64}$/.test(by.member) ? { member: by.member } : {}) }
  }
  writeCardOp(cardId: string, set: Record<string, unknown>, by: By): OpRec {
    const dir = join(this.cardDir(cardId), 'ops')
    const op: OpRec = { id: newId(), cardId, by: this.cleanBy(by), set: this.cleanSet(set, validCardKey), created: this.nextCreated(this.readOps(dir)) }
    this.put('op', join(dir, `${op.id}.json`), { schema: 1, ...op }, { action: 'archived' in set && set.archived === true ? 'card.archive' : 'card.op', summary: `카드 변경: ${Object.keys(op.set).slice(0, 6).join(', ')}`, cardId })
    return op
  }
  writeBoardOp(set: Record<string, unknown>, by: By): OpRec {
    const dir = join(this.boardDir, 'ops')
    const op: OpRec = { id: newId(), by: this.cleanBy(by), set: this.cleanSet(set, validBoardKey), created: this.nextCreated(this.readOps(dir)) }
    this.put('boardOp', join(dir, `${op.id}.json`), { schema: 1, ...op }, { action: 'board.op', summary: `보드 변경: ${Object.keys(op.set).slice(0, 6).join(', ')}` })
    return op
  }
  /** takes/<n>.json 들 (n 오름차순) */
  takes(cardId: string): (TakeRec & { n: number })[] {
    const dir = join(this.cardDir(cardId), 'takes')
    let names: string[] = []
    try {
      names = readdirSync(dir)
    } catch {}
    const out: (TakeRec & { n: number })[] = []
    for (const nm of names) {
      const m = /^([1-9][0-9]{0,8})\.json$/.exec(nm)
      if (!m) continue
      const t = readJson<TakeRec>(join(dir, nm))
      if (t && typeof t.sessionId === 'string') out.push({ ...t, n: Number(m[1]) })
    }
    return out.sort((a, b) => a.n - b.n)
  }
  /** takes/<n>.json 을 배타 생성한 세션이면 n, 졌거나 아직 안 풀린 맡은 세션이 있으면 null */
  writeTake(cardId: string, sessionId: string, holder: { n: number } | null, takes: { n: number }[] = this.takes(cardId)): number | null {
    if (holder) return null
    const n = Math.max(0, ...takes.map((t) => t.n)) + 1
    return this.put('take', join(this.cardDir(cardId), 'takes', `${n}.json`), { schema: 1, cardId, sessionId: assertSessionId(sessionId), created: iso() }, { action: 'take', summary: `카드를 맡음(${n}번째)`, cardId }) ? n : null
  }

  // ── 1.3: 반영 요청 (§17)
  get requestsDir() {
    return join(this.boardDir, 'requests')
  }
  /** requests/<id>.json 의 id 들 (<id>.taken.json · <id>.done.json 은 id 모양이 아니라 빠진다) */
  requestIds(): string[] {
    return listIds(this.requestsDir)
  }
  readRequest(id: string): RequestRec | null {
    const r = readJson<RequestRec>(join(this.requestsDir, `${assertId(id)}.json`))
    if (!r || typeof r !== 'object' || r.kind !== 'apply' || typeof r.created !== 'string') return null // 모르는 kind 는 무시
    return {
      ...r,
      id,
      cardIds: Array.isArray(r.cardIds) ? r.cardIds.filter((x): x is string => typeof x === 'string' && ID_RE.test(x)).slice(0, 200) : [],
      to: typeof r.to === 'string' && /^[0-9a-f]{8,64}$/.test(r.to) ? r.to : null,
    }
  }
  hasTaken(id: string): boolean {
    return existsSync(join(this.requestsDir, `${assertId(id)}.taken.json`))
  }
  readTaken(id: string): RequestTakenRec | null {
    return readJson<RequestTakenRec>(join(this.requestsDir, `${assertId(id)}.taken.json`))
  }
  hasDone(id: string): boolean {
    return existsSync(join(this.requestsDir, `${assertId(id)}.done.json`))
  }
  readDone(id: string): RequestDoneRec | null {
    return readJson<RequestDoneRec>(join(this.requestsDir, `${assertId(id)}.done.json`))
  }
  /** .taken.json 을 배타 생성한 세션만 true */
  claimRequest(rec: RequestTakenRec): boolean {
    return this.put('requestTaken', join(this.requestsDir, `${assertId(rec.id)}.taken.json`), rec, { action: 'request.taken', summary: '반영 요청을 맡음' })
  }
  /** .done.json 을 배타 생성(한 번만). 쓰면 true */
  writeRequestDone(rec: RequestDoneRec): boolean {
    return this.put('requestDone', join(this.requestsDir, `${assertId(rec.id)}.done.json`), rec, { action: 'request.done', summary: `반영 요청 끝: ${rec.handled.length}건 반영, ${rec.skipped.length}건 건너뜀` })
  }

  // ── 1.4: 구조 변경 제안 (§18.2) · 활동 기록 (§18.3)
  proposalIds(): string[] {
    return listIds(this.proposalsDir)
  }
  readProposal(id: string): ProposalRec | null {
    const r = readJson<ProposalRec>(join(this.proposalsDir, `${assertId(id)}.json`))
    return r && typeof r === 'object' && typeof r.kind === 'string' ? { ...r, id } : null
  }
  readDecision(id: string): ProposalDecisionRec | null {
    return readJson<ProposalDecisionRec>(join(this.proposalsDir, `${assertId(id)}.decision.json`))
  }
  readResult(id: string): ProposalResultRec | null {
    return readJson<ProposalResultRec>(join(this.proposalsDir, `${assertId(id)}.result.json`))
  }
  writeProposal(p: ProposalRec): boolean {
    return this.put('proposal', join(this.proposalsDir, `${assertId(p.id)}.json`), p, { action: 'proposal.create', summary: `제안(${p.kind}): ${p.summary}` })
  }
  writeProposalResult(r: ProposalResultRec): boolean {
    return this.put('proposalResult', join(this.proposalsDir, `${assertId(r.id)}.result.json`), r, { action: `proposal.${r.status}`, summary: `제안 ${r.status}${r.detail ? `: ${r.detail}` : ''}` })
  }
  /** 이 보드의 활동(모든 컴퓨터, 최신순) */
  activity(): any[] {
    return readActivity(this.activityDir)
  }
}
