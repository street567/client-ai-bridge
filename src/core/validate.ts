// 맥이 쓰는 모든 계약 파일을 쓰기 직전에 스키마(spec/schemas)로 검증한다 (SPEC §18). 어긋나면 쓰지 않고 오류.
// 스키마는 정적 JSON import 로 들고 있다(server.ts 는 동적 import 금지 — 자동 교체 중 디스크 파일이 바뀜, mcpb 번들에도 포함).
// 읽기는 관대하게(폰이 만든 파일의 모르는 필드 무시) — 검증은 맥이 *쓰는* 값에만 적용한다.
import Ajv2020 from 'ajv/dist/2020.js'
import { ValidationError } from './paths.ts'
import project from '../../spec/schemas/project.schema.json' with { type: 'json' }
import meta from '../../spec/schemas/meta.schema.json' with { type: 'json' }
import comment from '../../spec/schemas/comment.schema.json' with { type: 'json' }
import reply from '../../spec/schemas/reply.schema.json' with { type: 'json' }
import request from '../../spec/schemas/request.schema.json' with { type: 'json' }
import progress from '../../spec/schemas/progress.schema.json' with { type: 'json' }
import lock from '../../spec/schemas/lock.schema.json' with { type: 'json' }
import workspace from '../../spec/schemas/workspace.schema.json' with { type: 'json' }
import rootIndex from '../../spec/schemas/root-index.schema.json' with { type: 'json' }
import upload from '../../spec/schemas/upload.schema.json' with { type: 'json' }
import quality from '../../spec/schemas/quality.schema.json' with { type: 'json' }
import script from '../../spec/schemas/script.schema.json' with { type: 'json' }
import postTargets from '../../spec/schemas/post-targets.schema.json' with { type: 'json' }
import postAi from '../../spec/schemas/post-ai.schema.json' with { type: 'json' }
import postUser from '../../spec/schemas/post-user.schema.json' with { type: 'json' }
import proposal from '../../spec/schemas/proposal.schema.json' with { type: 'json' }
import proposalDecision from '../../spec/schemas/proposal-decision.schema.json' with { type: 'json' }
import proposalHandled from '../../spec/schemas/proposal-handled.schema.json' with { type: 'json' }
import activity from '../../spec/schemas/activity.schema.json' with { type: 'json' }
import agentInfo from '../../spec/schemas/agent.schema.json' with { type: 'json' }
import timeline from '../../spec/schemas/timeline.schema.json' with { type: 'json' }
import status from '../../spec/schemas/status.schema.json' with { type: 'json' }
import editSnapshot from '../../spec/schemas/edit-snapshot.schema.json' with { type: 'json' }
import editOp from '../../spec/schemas/edit-op.schema.json' with { type: 'json' }
import editResource from '../../spec/schemas/edit-resource.schema.json' with { type: 'json' }
import renderer from '../../spec/schemas/renderer.schema.json' with { type: 'json' }
import exportInfo from '../../spec/schemas/export.schema.json' with { type: 'json' }
import otio from '../../spec/schemas/otio.schema.json' with { type: 'json' }
import pruned from '../../spec/schemas/pruned.schema.json' with { type: 'json' }
import pruneSince from '../../spec/schemas/prune-since.schema.json' with { type: 'json' }
import workspaceIndex from '../../spec/schemas/workspace-index.schema.json' with { type: 'json' }
import link from '../../spec/schemas/link.schema.json' with { type: 'json' }
import projectAi from '../../spec/schemas/project-ai.schema.json' with { type: 'json' }

const SCHEMAS = {
  project, meta, comment, reply, request, progress, lock, workspace, rootIndex, upload, quality, script,
  postTargets, postAi, postUser, proposal, proposalDecision, proposalHandled, activity, agentInfo, timeline, status,
  editSnapshot, editOp, editResource, renderer, export: exportInfo, otio, projectAi, pruned, pruneSince, workspaceIndex, link,
} as const
export type SchemaKind = keyof typeof SCHEMAS

type Check = ((v: unknown) => boolean) & { errors?: { instancePath: string; keyword?: string; message?: string }[] | null }
let ajv: InstanceType<typeof Ajv2020> | null = null
const compiled = new Map<SchemaKind, Check>()
function checker(kind: SchemaKind): Check {
  let c = compiled.get(kind)
  if (!c) {
    ajv ??= new Ajv2020({ strict: false, allErrors: true })
    c = ajv.compile(SCHEMAS[kind] as object) as unknown as Check
    compiled.set(kind, c)
  }
  return c
}

/** 값이 스키마에 맞으면 true (읽기용: 폰이 쓴 편집 파일 거르기 등, 오류를 던지지 않음) */
export function isValid(kind: SchemaKind, value: unknown): boolean {
  return checker(kind)(value)
}

/** 편집 타임라인(SPEC §21)의 부분 정의(item·track·timeline)만 검사 — edit-snapshot 스키마의 $defs 를 그대로 쓴다 */
const defCheckers = new Map<string, Check>()
export function checkEditDef(def: 'item' | 'track' | 'timeline', value: unknown): boolean {
  let c = defCheckers.get(def)
  if (!c) {
    ajv ??= new Ajv2020({ strict: false, allErrors: true })
    c = ajv.compile({ $defs: (editSnapshot as { $defs: object }).$defs, $ref: `#/$defs/${def}` }) as unknown as Check
    defCheckers.set(def, c)
  }
  return c(value)
}

/** 값이 스키마에 맞는지 확인하고, 아니면 ValidationError (쓰지 않는다). */
export function assertValid(kind: SchemaKind, value: unknown, label: string = kind, baseline?: unknown): void {
  const check = checker(kind)
  if (check(value)) return
  let errors = [...(check.errors ?? [])]
  if (baseline !== undefined) {
    // 이미 있던 파일을 고쳐 쓸 때: 원래부터 있던 결함(폰이 쓴 줄 등)은 그대로 두고, 이번에 새로 생긴 결함만 막는다
    const sig = (e: { instancePath: string; keyword?: string; message?: string }) => `${e.instancePath}|${e.keyword}|${e.message}`
    const old = new Set(checker(kind)(baseline) ? [] : (checker(kind).errors ?? []).map(sig))
    errors = errors.filter(e => !old.has(sig(e)))
    if (!errors.length) return
  }
  const msgs = errors.slice(0, 4).map(e => `${e.instancePath || '/'} ${e.message ?? '무효'}`).join('; ')
  throw new ValidationError(`${label} 이(가) 계약 스키마(${kind})에 맞지 않아 쓰지 않았습니다: ${msgs}`)
}

/** 경로로 어떤 계약 파일인지 알아낸다 (계약이 모르는 파일이면 null → 검증하지 않음). */
export function kindForPath(path: string): SchemaKind | null {
  const p = path.replace(/\\/g, '/')
  const base = p.slice(p.lastIndexOf('/') + 1)
  if (/\/\.clipment\/proposals\/[^/]+\.handled\.json$/.test(p)) return 'proposalHandled'
  if (/\/\.clipment\/proposals\/[^/]+\.decision\.json$/.test(p)) return 'proposalDecision'
  if (/\/\.clipment\/proposals\/[^/]+\.json$/.test(p)) return 'proposal'
  if (/\/\.clipment\/agents\/[^/]+\.json$/.test(p)) return 'agentInfo'
  if (/\/\.clipment\/status\/[^/]+\.json$/.test(p)) return 'status'
  if (/\/\.clipment\/renderers\/[^/]+\.json$/.test(p)) return 'renderer'
  if (/\/edit\/snapshots\/[^/]+\.json$/.test(p)) return 'editSnapshot'
  if (/\/edit\/snapshots\/[^/]+\.otio$/.test(p) || /\/versions\/v\d+\/timeline\.otio$/.test(p)) return 'otio'
  if (/\/edit\/ops\/[^/]+\.json$/.test(p)) return 'editOp'
  if (/\/edit\/resources\/[^/]+\.json$/.test(p)) return 'editResource'
  if (/\/\.clipment\/activity\/[^/]+\.jsonl$/.test(p)) return 'activity'
  if (/\/\.clipment\/posts\/targets\.json$/.test(p)) return 'postTargets'
  if (/\/\.clipment\/posts\/[^/]+\/ai\.json$/.test(p)) return 'postAi'
  if (/\/\.clipment\/posts\/[^/]+\/user\.json$/.test(p)) return 'postUser'
  if (/\/\.clipment\/prune-since\.json$/.test(p)) return 'pruneSince'
  if (/\/versions\/v\d+\/pruned\.json$/.test(p)) return 'pruned'
  if (/\/\.clipment\/quality\.json$/.test(p)) return 'quality'
  if (/\/\.clipment\/upload\.json$/.test(p)) return 'upload'
  if (/\/\.clipment\/workspace-index\.json$/.test(p)) return 'workspaceIndex'
  if (/\/\.clipment\/link\.json$/.test(p)) return 'link'
  if (/\/\.clipment\/index\.json$/.test(p)) return 'rootIndex'
  if (/\/versions\/v\d+\/exports\/[^/]+\.json$/.test(p)) return 'export'
  if (/\/versions\/v\d+\/meta\.json$/.test(p)) return 'meta'
  if (/\/versions\/v\d+\/timeline\.json$/.test(p)) return 'timeline'
  if (/\/script\/script\.json$/.test(p) || /\/versions\/v\d+\/script\.json$/.test(p)) return 'script'
  if (/\/comments\/[^/]+\.json$/.test(p)) return 'comment'
  if (/\/replies\/[^/]+\/[^/]+\.json$/.test(p)) return 'reply'
  if (/\/requests\/[^/]+\.json$/.test(p)) return 'request'
  if (/\/progress\/[^/]+\/[^/]+\.json$/.test(p)) return 'progress'
  if (/\/locks\/[^/]+\.json$/.test(p)) return 'lock'
  if (base === 'workspace.json') return 'workspace'
  if (base === 'ai.json' && !p.includes('/.clipment/')) return 'projectAi' // <프로젝트>/ai.json (SPEC §25)
  if (base === 'project.json') return 'project'
  return null
}

/** 쓰기 직전 호출: 경로로 종류를 정하고 JSON 텍스트를 검증한다. 모르는 종류·JSON 이 아닌 파일은 통과. */
export function assertValidFile(path: string, text: string | Uint8Array, previous?: string | null): void {
  if (typeof text !== 'string') return
  const kind = kindForPath(path)
  if (!kind) return
  if (kind === 'activity') { // jsonl: 한 줄이 한 객체
    for (const line of text.split('\n')) if (line.trim()) assertValid(kind, parseOrThrow(line, path), path)
    return
  }
  let baseline: unknown
  if (typeof previous === 'string') { try { baseline = JSON.parse(previous) } catch { baseline = undefined } }
  assertValid(kind, parseOrThrow(text, path), path, baseline)
}

function parseOrThrow(text: string, path: string): unknown {
  try { return JSON.parse(text) } catch { throw new ValidationError(`${path}: JSON 이 아니어서 쓰지 않았습니다`) }
}
