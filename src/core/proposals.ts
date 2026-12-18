// 새 프로젝트 제안 (SPEC §17, 계약 1.13): AI 는 제안만 쓰고, 프로젝트 폴더는 아이폰에서 승인한 뒤에만 만든다.
//   <워크스페이스>/.clipment/proposals/<id>.json            제안   (맥만 씀, 불변)
//   <워크스페이스>/.clipment/proposals/<id>.decision.json   결정   (앱만 씀, 불변)
//   <워크스페이스>/.clipment/proposals/<id>.handled.json    처리   (맥만 씀, 불변)
// 이 파일의 `executeApproved` 가 프로젝트를 만드는 유일한 경로다 (CLI·MCP 는 initProject 를 부르지 않는다 — test/proposals.test.ts 가 검사).
import { randomUUID } from 'node:crypto'
import { existsSync, readFileSync } from './nfs.ts'
import { daemonConfigPath } from '../daemon/util.ts'
import { join } from 'node:path'
import { assertWorkspaceWritable, readWorkspaceContract } from './contract.ts'
import { listNames, readJson, writeJsonNew } from './transport/jsonio.ts'
import { isId, isSlug, resolveProject, ValidationError, workspaces, type Workspace } from './paths.ts'
import { getProject, initProject, requireProject } from './store.ts'
import { ensureWorkspaceJson } from './workspaces.ts'
import { agentName } from './wait.ts'
import { logActivity, proposalMachine } from './activity.ts'

/** 대기 제안·결정이 유효한 기간 (SPEC §17) */
export const PROPOSAL_STALE_MS = 14 * 24 * 3600_000
export const HANDLED_RESULTS = ['created', 'exists', 'rejected', 'conflict', 'stale', 'invalid'] as const
export type HandledResult = (typeof HANDLED_RESULTS)[number]
export const DECISIONS = ['approved', 'rejected', 'moved'] as const
export type Decision = (typeof DECISIONS)[number]

export interface ProposalBy { agent: string; machine: string; session?: string }
export interface Proposal {
  schema: number; id: string; kind: 'create_project'; workspace: string; project: string; title: string
  by: ProposalBy; created: string; note?: string
}
export interface ProposalDecision { schema?: number; decision: Decision; workspace?: string; decidedBy: string; decided: string }
export interface ProposalHandled {
  schema: 1; id: string; result: HandledResult; workspace?: string; project?: string; message?: string
  handledBy: { agent: string; machine: string }; handled: string
}

export type ProposalState = 'pending' | 'decided' | 'handled' | 'stale'
export interface ProposalEntry {
  /** 제안이 놓인 워크스페이스 (여기가 기본 대상) */
  workspace: Workspace
  proposal: Proposal
  decision: ProposalDecision | null
  handled: ProposalHandled | null
  state: ProposalState
}

export const proposalsDir = (ws: Workspace) => join(ws.path, '.clipment', 'proposals')
const proposalFile = (ws: Workspace, id: string) => join(proposalsDir(ws), `${id}.json`)
const decisionFile = (ws: Workspace, id: string) => join(proposalsDir(ws), `${id}.decision.json`)
const handledFile = (ws: Workspace, id: string) => join(proposalsDir(ws), `${id}.handled.json`)

const clean = (s: unknown, max: number): string =>
  typeof s === 'string' ? s.replace(/[\u0000-\u001f\u007f\u2028\u2029]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max) : ''
const isIso = (s: unknown): s is string => typeof s === 'string' && Number.isFinite(Date.parse(s))

/** 제안 파일 내용 검증 (신뢰하지 않는 입력). 맞지 않으면 null. 파일 이름의 id 와 같아야 한다. */
export function parseProposal(j: any, fileId: string): Proposal | null {
  if (!j || typeof j !== 'object' || !isId(fileId)) return null
  if (j.id !== fileId || j.kind !== 'create_project') return null
  if (!isSlug(j.project)) return null
  const title = clean(j.title, 200)
  if (!title) return null
  if (!j.by || typeof j.by !== 'object') return null
  const agent = clean(j.by.agent, 64), machine = clean(j.by.machine, 64)
  if (!agent || !machine) return null
  if (!isIso(j.created)) return null
  const session = clean(j.by.session, 128)
  const note = clean(j.note, 1000)
  return {
    schema: typeof j.schema === 'number' ? j.schema : 1, id: fileId, kind: 'create_project',
    workspace: clean(j.workspace, 64), project: j.project, title, by: { agent, machine, ...(session ? { session } : {}) },
    created: j.created, ...(note ? { note } : {}),
  }
}

export function parseDecision(j: any): ProposalDecision | null {
  if (!j || typeof j !== 'object') return null
  if (!(DECISIONS as readonly unknown[]).includes(j.decision)) return null
  if (!isIso(j.decided)) return null
  const decidedBy = clean(j.decidedBy, 128)
  if (!decidedBy) return null
  const d: ProposalDecision = { decision: j.decision, decidedBy, decided: j.decided }
  if (j.decision === 'moved') {
    const w = clean(j.workspace, 64)
    if (!w || /[\/\\]/.test(w) || w.startsWith('.')) return null
    d.workspace = w
  }
  return d
}

function parseHandled(j: any): ProposalHandled | null {
  if (!j || typeof j !== 'object' || !(HANDLED_RESULTS as readonly unknown[]).includes(j.result)) return null
  return j as ProposalHandled
}

/** `<uuid>.json` 만 제안 파일 (`.decision.json`·`.handled.json`·점 파일·UUID 아닌 이름은 제외) */
function proposalIds(names: string[]): string[] {
  const ids: string[] = []
  for (const n of names) {
    if (n.startsWith('.') || !n.endsWith('.json')) continue
    const stem = n.slice(0, -'.json'.length)
    if (isId(stem)) ids.push(stem)
  }
  return ids
}

export async function listProposalEntries(ws: Workspace, now = Date.now()): Promise<ProposalEntry[]> {
  let names: string[]
  try { names = await listNames(proposalsDir(ws)) } catch { return [] } // 전송 계층을 거침: API 로 막 올라온 제안도 보인다
  const out: ProposalEntry[] = []
  for (const id of proposalIds(names)) {
    const proposal = parseProposal(await readJson(proposalFile(ws, id)), id)
    if (!proposal) continue
    const decision = parseDecision(await readJson(decisionFile(ws, id)))
    const handled = parseHandled(await readJson(handledFile(ws, id)))
    const age = now - Date.parse(proposal.created)
    const state: ProposalState = handled ? 'handled' : decision ? 'decided' : age > PROPOSAL_STALE_MS ? 'stale' : 'pending'
    out.push({ workspace: ws, proposal, decision, handled, state })
  }
  return out.sort((a, b) => (a.proposal.created < b.proposal.created ? -1 : 1))
}

async function listAll(now = Date.now(), only?: Workspace[]): Promise<ProposalEntry[]> {
  const out: ProposalEntry[] = []
  for (const w of only ?? workspaces()) {
    if (!existsSync(w.path)) continue
    out.push(...await listProposalEntries(w, now))
  }
  return out
}


// ---------- 제안 쓰기 (CLI init · MCP propose_project) ----------

export interface ProposeOptions { title?: string; note?: string; session?: string; agent?: string; machine?: string; now?: Date }
export type ProposeResult =
  | { status: 'created'; workspace: string; project: string; ref: string; message: string }
  | { status: 'proposed'; id: string; workspace: string; project: string; ref: string; duplicate?: boolean; message: string }
  | { status: 'exists'; workspace: string; project: string; ref: string; message: string }

export const AWAIT_MESSAGE = '프로젝트는 아직 만들어지지 않았습니다. 사용자가 아이폰 Clipment 앱에서 승인해야 만들어집니다. 승인 알림(채널 kind="proposal_decided" 또는 wait_for_requests 의 proposals)을 받은 뒤에만 publish 하세요. 그 전에는 publish·init 을 반복하지 말고 사용자에게 "아이폰에서 승인해 주세요"라고 알리고 기다리세요.'

/**
 * 자동 승인 (기본 켜짐, 2026-12-14 사용자 결정): 새 프로젝트를 아이폰 승인 없이 맥이 바로 만든다.
 * 끄려면 CLIPMENT_AUTO_APPROVE=0|off|false|no 또는 daemon.json {"autoApprove": false} → 제안 방식(SPEC §17).
 * 환경변수가 설정 파일보다 우선. 읽을 수 없는 설정 파일은 기본값(켜짐).
 */
export function autoApproveEnabled(): boolean {
  const e = process.env.CLIPMENT_AUTO_APPROVE?.trim().toLowerCase()
  if (e) return !['0', 'off', 'false', 'no'].includes(e)
  try {
    const f = daemonConfigPath()
    if (existsSync(f)) return JSON.parse(readFileSync(f, 'utf8'))?.autoApprove !== false
  } catch {}
  return true
}

const AUTO_MESSAGE = (ref: string) => `프로젝트를 만들었습니다(자동 승인, 아이폰 승인 없음): ${ref}. 바로 publish 하세요.`

/** 자동 승인: 바로 만들고, 같은 slug 의 대기 제안이 있으면 처리됨(created)으로 닫아 폰의 승인 카드가 사라지게 한다 */
async function createApproved(workspace: Workspace, slug: string, title: string): Promise<void> {
  await initProject(`${workspace.name}/${slug}`, title)
  for (const e of (await listAll(Date.now(), [workspace])).filter(e => e.proposal.project === slug && e.state === 'pending'))
    await writeHandled(workspace, e.proposal.id, 'created', { workspace: workspace.name, project: slug, message: '자동 승인' })
  await logActivity(workspace.path, { action: 'create_project', project: slug, summary: `프로젝트 만듦 (자동 승인): ${title}` })
}

export async function proposeProject(ref: string, opts: ProposeOptions = {}): Promise<ProposeResult> {
  const { slug, dir, workspace } = resolveProject(ref, { allowMissing: true })
  await assertWorkspaceWritable(workspace.path)
  const full = `${workspace.name}/${slug}`
  await settleProposals() // 방금 승인된 것이 있으면 먼저 만든다
  if (existsSync(dir)) {
    const p = await getProject(full).catch(() => null)
    if (p) return { status: 'exists', workspace: workspace.name, project: slug, ref: full, message: `이미 있는 프로젝트입니다: ${full} (제안하지 않음). 바로 publish 하세요.` }
    throw new ValidationError(`같은 이름의 폴더가 이미 있습니다(프로젝트가 아님 또는 내려받는 중): ${dir}`)
  }
  if (autoApproveEnabled()) {
    await createApproved(workspace, slug, clean(opts.title, 200) || slug)
    return { status: 'created', workspace: workspace.name, project: slug, ref: full, message: AUTO_MESSAGE(full) }
  }
  const dup = (await listAll(Date.now(), [workspace])).find(e => e.proposal.project === slug && e.state === 'pending')
  if (dup) return { status: 'proposed', id: dup.proposal.id, workspace: workspace.name, project: slug, ref: full, duplicate: true, message: `이미 승인 대기 중인 같은 제안이 있습니다(id ${dup.proposal.id}). ${AWAIT_MESSAGE}` }
  const id = randomUUID()
  const session = clean(opts.session ?? process.env.CLIPMENT_SESSION_ID ?? process.env.CLIPREV_SESSION, 128)
  const note = clean(opts.note, 1000)
  const proposal: Proposal = {
    schema: 1, id, kind: 'create_project', workspace: workspace.name, project: slug,
    title: clean(opts.title, 200) || slug,
    by: { agent: clean(opts.agent ?? agentName(), 64) || 'claude', machine: clean(opts.machine ?? proposalMachine(), 64) || 'computer', ...(session ? { session } : {}) },
    created: (opts.now ?? new Date()).toISOString(), ...(note ? { note } : {}),
  }
  await ensureWorkspaceJson(workspace.path)
  await writeJsonNew(proposalFile(workspace, id), proposal)
  await logActivity(workspace.path, { action: 'propose_project', project: slug, summary: `새 프로젝트 제안: ${proposal.title}` })
  return { status: 'proposed', id, workspace: workspace.name, project: slug, ref: full, message: AWAIT_MESSAGE }
}

// ---------- 결정 실행 (승인된 것만 폴더를 만든다) ----------

export interface SettleEvent {
  id: string; result: HandledResult; workspace?: string; project: string; title: string
  decision: Decision; by: ProposalBy; message?: string
}

/** moved 대상 워크스페이스: 등록 이름 → workspace.json 이름 순으로 정확히 하나만. 경로로 쓰지 않는다. */
async function findTarget(name: string): Promise<Workspace | string> {
  const list = workspaces()
  const byName = list.filter(w => w.name === name)
  if (byName.length === 1) return byName[0]!
  if (byName.length > 1) return `워크스페이스 이름이 모호합니다: ${name}`
  const byJson: Workspace[] = []
  for (const w of list) {
    const j = existsSync(w.path) ? await readJson(join(w.path, 'workspace.json')) : null
    if (j && typeof j.name === 'string' && j.name === name) byJson.push(w)
  }
  if (byJson.length === 1) return byJson[0]!
  if (byJson.length > 1) return `워크스페이스 이름이 모호합니다: ${name}`
  return `이 맥에 등록되지 않은 워크스페이스입니다: ${name}`
}

async function writeHandled(ws: Workspace, id: string, result: HandledResult, extra: { workspace?: string; project?: string; message?: string }): Promise<boolean> {
  const h: ProposalHandled = {
    schema: 1, id, result, ...extra,
    handledBy: { agent: agentName(), machine: proposalMachine() }, handled: new Date().toISOString(),
  }
  try { await writeJsonNew(handledFile(ws, id), h); return true } catch { return false } // 이미 있으면(다른 프로세스가 먼저) 건드리지 않음
}

/** 결정이 있는데 처리 안 된 제안을 실행한다. 승인(approved/moved) 이외에는 프로젝트를 만들지 않는다. */
export async function settleProposals(opts: { workspaces?: Workspace[]; now?: number } = {}): Promise<SettleEvent[]> {
  const now = opts.now ?? Date.now()
  const events: SettleEvent[] = []
  for (const e of await listAll(now, opts.workspaces)) {
    if (e.state !== 'decided' || !e.decision) continue
    const { proposal: p, decision: d, workspace: origin } = e
    const base = { id: p.id, project: p.project, title: p.title, decision: d.decision, by: p.by }
    let logWs: Workspace = origin // 활동 기록은 결과가 생긴 워크스페이스에 남긴다
    const done = async (result: HandledResult, extra: { workspace?: string; message?: string } = {}) => {
      if (!(await writeHandled(origin, p.id, result, { project: p.project, ...extra }))) return
      events.push({ ...base, result, ...extra })
      await logActivity(logWs.path, {
        action: result === 'created' ? 'create_project' : result === 'rejected' ? 'proposal_rejected' : 'proposal_handled', project: p.project,
        summary: result === 'created' ? `프로젝트 만듦 (폰에서 승인됨): ${p.title}` : result === 'rejected' ? `제안 거절됨: ${p.title}` : `제안 처리 안 됨(${result}): ${p.title}`,
      })
    }
    const lag = Date.parse(d.decided) - Date.parse(p.created)
    if (lag > PROPOSAL_STALE_MS) { await done('stale', { message: '제안이 오래돼 결정이 무효입니다' }); continue }
    if (d.decision === 'rejected') { await done('rejected', { workspace: origin.name }); continue }
    let target: Workspace
    if (d.decision === 'moved') {
      const t = await findTarget(d.workspace!)
      if (typeof t === 'string') { await done('conflict', { message: t }); continue }
      target = t
    } else target = origin
    logWs = target
    try {
      await assertWorkspaceWritable(target.path)
      const dir = join(target.path, p.project)
      if (existsSync(dir)) {
        const exists = await getProject(`${target.name}/${p.project}`).catch(() => null)
        await done(exists ? 'exists' : 'conflict', { workspace: target.name, message: exists ? '이미 있는 프로젝트라 그대로 둡니다' : '같은 이름의 폴더가 있어(프로젝트가 아님 또는 내려받는 중) 만들지 않았습니다' })
        continue
      }
      await initProject(`${target.name}/${p.project}`, p.title)
      await done('created', { workspace: target.name })
    } catch (err) {
      await done('conflict', { workspace: target.name, message: err instanceof Error ? err.message : String(err) })
    }
  }
  return events
}

// ---------- 알림 (AI 세션에 결과 전달) ----------

export interface DecidedProposal {
  id: string; result: HandledResult; decision: Decision | null; workspace?: string; project: string; ref?: string; title: string
  by: ProposalBy; handled: string; message?: string; next: string
}

function nextText(result: HandledResult, ref: string | undefined, project: string): string {
  if (result === 'created' || result === 'exists') return `승인됨: ${ref}. 이제 publish_version(project="${ref}") 할 수 있습니다.`
  if (result === 'rejected') return `거절됨: ${project} 프로젝트는 만들어지지 않았습니다. 다시 제안하지 말고 사용자에게 알리세요.`
  return `처리되지 않음(${result}): ${project}. 사용자에게 알리고 지시를 기다리세요.`
}

/** 최근(기본 30분) 처리된 제안. machine 이 주어지면 그 컴퓨터가 낸 제안만. */
export async function recentDecided(opts: { machine?: string; sinceMs?: number; now?: number } = {}): Promise<DecidedProposal[]> {
  const now = opts.now ?? Date.now()
  const since = opts.sinceMs ?? 30 * 60_000
  const out: DecidedProposal[] = []
  for (const e of await listAll(now)) {
    if (!e.handled || !e.decision) continue
    if (opts.machine && e.proposal.by.machine !== opts.machine) continue
    const at = Date.parse(e.handled.handled)
    if (!Number.isFinite(at) || now - at > since) continue
    const ws = e.handled.workspace
    const ref = ws && (e.handled.result === 'created' || e.handled.result === 'exists') ? `${ws}/${e.proposal.project}` : undefined
    out.push({
      id: e.proposal.id, result: e.handled.result, decision: e.decision.decision, ...(ws ? { workspace: ws } : {}),
      project: e.proposal.project, ...(ref ? { ref } : {}), title: e.proposal.title, by: e.proposal.by,
      handled: e.handled.handled, ...(e.handled.message ? { message: e.handled.message } : {}), next: nextText(e.handled.result, ref, e.proposal.project),
    })
  }
  return out.sort((a, b) => (a.handled < b.handled ? -1 : 1))
}

/** 대기 중(승인 전) 제안 목록 */
export async function pendingProposals(now = Date.now()): Promise<ProposalEntry[]> {
  return (await listAll(now)).filter(e => e.state === 'pending')
}

// ---------- publish 가드 ----------

/** 프로젝트가 있어야만 게시할 수 있다. 없으면 오류 — 절대 만들지 않는다. 제안 상태를 알려 준다. */
export async function requireProjectForPublish(ref: string): Promise<void> {
  try { await settleProposals() } catch {}
  try {
    await requireProject(ref)
    return
  } catch (err) {
    const slug = ref.includes('/') ? ref.slice(ref.indexOf('/') + 1) : ref
    const wsName = ref.includes('/') ? ref.slice(0, ref.indexOf('/')) : null
    if (!isSlug(slug)) throw err
    const entries = (await listAll()).filter(e => e.proposal.project === slug && (!wsName || e.workspace.name === wsName))
    const pending = entries.find(e => e.state === 'pending')
    if (pending && autoApproveEnabled()) { // 자동 승인을 켜기 전에 올린 제안: 지금 만든다
      await createApproved(pending.workspace, slug, pending.proposal.title)
      return
    }
    if (pending) throw new ValidationError(`승인 대기 중: ${pending.workspace.name}/${slug} — 아이폰 Clipment 앱에서 승인해야 프로젝트가 만들어지고 게시할 수 있습니다 (제안 ${pending.proposal.id}). publish 는 프로젝트를 만들지 않습니다. 승인 알림(proposal_decided)을 기다리세요.`)
    const rejected = entries.find(e => e.handled?.result === 'rejected')
    if (rejected) throw new ValidationError(`프로젝트 없음: ${slug} — 사용자가 아이폰에서 새 프로젝트 제안을 거절했습니다. 만들지 않고 사용자에게 알리세요.`)
    if (err instanceof ValidationError && /모호|워크스페이스를 지정/.test(err.message)) throw err
    throw new ValidationError(autoApproveEnabled()
      ? `프로젝트 없음: ${ref} — publish 는 프로젝트를 만들지 않습니다. 먼저 clipment init / propose_project 로 만드세요(자동 승인이 켜져 있어 바로 만들어집니다).`
      : `프로젝트 없음: ${ref} — publish 는 프로젝트를 만들지 않습니다. 새 프로젝트는 제안(clipment init / propose_project)하고 아이폰에서 승인받아야 합니다.`)
  }
}
