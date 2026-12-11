// AI 활동 기록 (SPEC 1.4 §18.3): boards/<b>/activity/<컴퓨터>.jsonl, 그 컴퓨터만 줄 끝에 덧붙인다. 내장 모듈만.
import { createHash } from 'node:crypto'
import { appendFileSync, mkdirSync, readdirSync, readFileSync } from '../../core/nfs.ts'
import { join } from 'node:path'
import { iso } from './fs.ts'
import { clean } from './redact.ts'
import { validateAs } from './validate.ts'

/** 이 기록을 남기는 쪽: 세션·도구·컴퓨터·레인 */
export interface Actor {
  session: string
  tool: string
  machine: string
  /** activity 파일 이름(컴퓨터 이름 줄임 + machineId 해시 6자) */
  slug: string
  lane?: string
  agentKey?: string
}

/** 쓰기마다 한 줄을 남기지 않는 것(너무 잦거나 내부용): 살아 있음 now.json · progress 이벤트 · receipt · session.json · setup 이 만드는 kanban.json/board.json */
export const ACTIVITY_EXEMPT = ['now', 'event:progress', 'receipt', 'session', 'kanban', 'board'] as const

export function machineSlug(machine: string, machineId: string): string {
  const base = machine.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 24) || 'mac'
  return `${base}-${createHash('sha256').update(`activity|${machineId}`).digest('hex').slice(0, 6)}`
}

export interface ActivityInput {
  action: string
  cardId?: string
  summary: string
}

/** 한 줄을 검증해 덧붙인다(틀리면 SchemaError). dir = boards/<b>/activity */
export function appendActivity(dir: string, a: Actor, x: ActivityInput): void {
  const rec = {
    schema: 1,
    at: iso(),
    machine: a.machine.slice(0, 40) || 'mac',
    ...(a.agentKey ? { agentKey: a.agentKey } : {}),
    ...(a.lane ? { lane: a.lane.slice(0, 40) } : {}),
    session: a.session,
    tool: a.tool.slice(0, 60),
    action: x.action.slice(0, 40),
    ...(x.cardId ? { cardId: x.cardId } : {}),
    summary: clean(x.summary, 200) || x.action,
  }
  validateAs('activity', rec)
  mkdirSync(dir, { recursive: true })
  appendFileSync(join(dir, `${a.slug}.jsonl`), JSON.stringify(rec) + '\n')
}

/** 모든 컴퓨터의 활동을 합쳐 최신순. 깨진 줄은 건너뜀 */
export function readActivity(dir: string): any[] {
  let names: string[] = []
  try { names = readdirSync(dir).filter((n) => n.endsWith('.jsonl') && !n.startsWith('.')) } catch { return [] }
  const out: any[] = []
  for (const n of names) {
    let txt = ''
    try { txt = readFileSync(join(dir, n), 'utf8') } catch { continue }
    for (const line of txt.split('\n')) {
      if (!line.trim()) continue
      try { const r = JSON.parse(line); if (r && typeof r.at === 'string') out.push(r) } catch {}
    }
  }
  return out.sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : 0))
}
