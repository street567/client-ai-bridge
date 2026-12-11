// 쓰기 전 스키마 검증 (SPEC 1.4 §18.4). 내장 모듈만 — hook·감시 스크립트가 node_modules 없이 돌아야 하므로 ajv 를 쓰지 않고,
// spec-kanban/schemas 가 실제로 쓰는 JSON Schema 부분집합(type·enum·const·required·properties·patternProperties·additionalProperties·
// items·min/maxItems·min/maxLength·min/maxProperties·minimum/maximum·pattern·anyOf)만 해석한다. 모르는 키워드는 무시(= 통과).
// 스키마는 계약 폴더에서 처음 쓸 때 읽는다(프로세스당 종류별 1회). 읽지 못하면 쓰지 않는다(fail closed).
import { readFileSync } from '../../core/nfs.ts'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

export type SchemaKind =
  | 'kanban' | 'board' | 'session' | 'now' | 'card' | 'event' | 'comment' | 'action' | 'receipt'
  | 'op' | 'boardOp' | 'take' | 'request' | 'requestTaken' | 'requestDone'
  | 'proposal' | 'proposalDecision' | 'proposalResult' | 'activity'

export class SchemaError extends Error {
  constructor(public kind: string, public problems: string[]) {
    super(`스키마 검증 실패(${kind}): ${problems.slice(0, 3).join('; ')}`)
  }
}

const SPEC_DIR = join(dirname(fileURLToPath(import.meta.url)), '../../../spec-kanban')
const cache = new Map<string, any>()
let contract: any = null

function loadSchema(kind: string): any {
  if (cache.has(kind)) return cache.get(kind)
  try {
    contract ??= JSON.parse(readFileSync(join(SPEC_DIR, 'contract.json'), 'utf8'))
    const rel = contract.files?.[kind]
    if (typeof rel !== 'string') throw new Error('unknown kind')
    const s = JSON.parse(readFileSync(join(SPEC_DIR, rel), 'utf8'))
    cache.set(kind, s)
    return s
  } catch {
    throw new SchemaError(kind, ['스키마를 읽지 못했어요(spec-kanban)'])
  }
}

const typeOk = (t: string, v: unknown): boolean => {
  switch (t) {
    case 'string': return typeof v === 'string'
    case 'number': return typeof v === 'number' && Number.isFinite(v)
    case 'integer': return typeof v === 'number' && Number.isInteger(v)
    case 'boolean': return typeof v === 'boolean'
    case 'null': return v === null
    case 'array': return Array.isArray(v)
    case 'object': return typeof v === 'object' && v !== null && !Array.isArray(v)
    default: return true
  }
}
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b)

function check(s: any, v: unknown, path: string, out: string[]) {
  if (s === true || s === undefined || s === null || typeof s !== 'object') return
  if (s.type !== undefined) {
    const ts: string[] = Array.isArray(s.type) ? s.type : [s.type]
    if (!ts.some((t) => typeOk(t, v))) return void out.push(`${path}: 타입이 ${ts.join('|')} 이어야 해요`)
  }
  if (s.const !== undefined && !same(s.const, v)) out.push(`${path}: 값이 정해져 있어요`)
  if (Array.isArray(s.enum) && !s.enum.some((e: unknown) => same(e, v))) out.push(`${path}: 허용된 값이 아니에요`)
  if (Array.isArray(s.anyOf) && !s.anyOf.some((alt: any) => { const o: string[] = []; check(alt, v, path, o); return !o.length })) out.push(`${path}: 허용된 모양이 아니에요`)
  if (typeof v === 'string') {
    if (typeof s.minLength === 'number' && [...v].length < s.minLength) out.push(`${path}: 너무 짧아요`)
    if (typeof s.maxLength === 'number' && [...v].length > s.maxLength) out.push(`${path}: 너무 길어요`)
    if (typeof s.pattern === 'string' && !new RegExp(s.pattern, 'u').test(v)) out.push(`${path}: 형식이 올바르지 않아요`)
  }
  if (typeof v === 'number') {
    if (typeof s.minimum === 'number' && v < s.minimum) out.push(`${path}: 너무 작아요`)
    if (typeof s.maximum === 'number' && v > s.maximum) out.push(`${path}: 너무 커요`)
  }
  if (Array.isArray(v)) {
    if (typeof s.minItems === 'number' && v.length < s.minItems) out.push(`${path}: 항목이 너무 적어요`)
    if (typeof s.maxItems === 'number' && v.length > s.maxItems) out.push(`${path}: 항목이 너무 많아요`)
    if (s.items) v.forEach((x, i) => check(s.items, x, `${path}[${i}]`, out))
  }
  if (typeof v === 'object' && v !== null && !Array.isArray(v)) {
    const o = v as Record<string, unknown>
    const keys = Object.keys(o)
    if (typeof s.minProperties === 'number' && keys.length < s.minProperties) out.push(`${path}: 항목이 너무 적어요`)
    if (typeof s.maxProperties === 'number' && keys.length > s.maxProperties) out.push(`${path}: 항목이 너무 많아요`)
    for (const r of s.required ?? []) if (!(r in o)) out.push(`${path}.${r}: 필요해요`)
    const pats = Object.entries(s.patternProperties ?? {}).map(([p, sub]) => [new RegExp(p, 'u'), sub] as const)
    for (const k of keys) {
      let known = false
      if (s.properties && k in s.properties) { known = true; check(s.properties[k], o[k], `${path}.${k}`, out) }
      for (const [re, sub] of pats) if (re.test(k)) { known = true; check(sub, o[k], `${path}.${k}`, out) }
      if (!known && s.additionalProperties === false) out.push(`${path}.${k}: 모르는 항목이에요`)
    }
  }
}

/** 계약 스키마로 검증. 틀리면 SchemaError(쓰지 않는다) */
export function validateAs(kind: SchemaKind, value: unknown): void {
  const out: string[] = []
  check(loadSchema(kind), value, '$', out)
  if (out.length) throw new SchemaError(kind, out)
}

export function isValid(kind: SchemaKind, value: unknown): boolean {
  try { validateAs(kind, value); return true } catch { return false }
}
