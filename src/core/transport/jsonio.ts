// 경로 기반 JSON 도우미: fsutil.ts 의 같은 이름 함수와 시그니처가 같다. 절대 경로로 워크스페이스를 찾아
// transportFor(ws) 로 읽고 쓴다. 워크스페이스 안의 파일(코멘트·답글·상태·메타 …)은 모두 여기를 거친다.
import { existsSync, statSync } from '../nfs.ts'
import { basename, dirname, join, resolve, sep } from 'node:path'
import { workspaces, configPath, type Workspace } from '../paths.ts'
import { transportFor } from './index.ts'
import { relativeTo } from './path.ts'

let cache: { key: string; list: Workspace[] } | null = null
function knownWorkspaces(): Workspace[] {
  let stamp = ''
  try { const c = configPath(); stamp = existsSync(c) ? String(statSync(c).mtimeMs) : '-' } catch {}
  const key = `${process.env.CLIPREV_ROOT ?? ''}|${process.env.CLIPREV_CONFIG ?? ''}|${stamp}`
  if (cache?.key === key) return cache.list
  let list: Workspace[] = []
  try { list = workspaces() } catch {}
  cache = { key, list }
  return list
}

/** 절대 경로가 속한 등록 워크스페이스(가장 긴 접두). 어느 워크스페이스에도 없으면(시험·등록 전 폴더) 그 파일의 폴더를 루트로 하는 임시 워크스페이스. */
export function locate(abs: string): { ws: Workspace; rel: string } {
  const p = resolve(abs)
  let best: Workspace | null = null
  for (const w of knownWorkspaces()) {
    const r = resolve(w.path)
    if (p.startsWith(r + sep) && (!best || r.length > resolve(best.path).length)) best = w
  }
  if (best) { const rel = relativeTo(best, p); if (rel) return { ws: best, rel } }
  const dir = dirname(p)
  return { ws: { name: basename(dir) || 'root', path: dir }, rel: basename(p) }
}

const text = (o: unknown) => JSON.stringify(o, null, 2) + '\n'
const dec = (b: Uint8Array | null) => (b === null ? null : Buffer.from(b).toString('utf8'))
const parse = (s: string | null): any | null => { if (s === null) return null; try { return JSON.parse(s) } catch { return null } }

export async function readJson(path: string): Promise<any | null> {
  const { ws, rel } = locate(path)
  return parse(dec(await transportFor(ws).read(ws, rel)))
}
export async function readJsonStrict(path: string): Promise<any | null> {
  const { ws, rel } = locate(path)
  return parse(dec(await transportFor(ws).readStrict(ws, rel)))
}
async function stems(dir: string, strict: boolean): Promise<string[]> {
  const { ws, rel } = locate(join(dir, '_'))   // 자식 기준으로 찾아 부모(=dir) 상대 경로를 쓴다
  const d = rel.includes('/') ? rel.slice(0, rel.lastIndexOf('/')) : '.'
  return (await transportFor(ws).list(ws, d, { strict })).filter(e => e.endsWith('.json')).map(e => e.slice(0, -'.json'.length))
}
export const listJsonStems = (dir: string) => stems(dir, false)
export const listJsonStemsStrict = (dir: string) => stems(dir, true)

export async function writeJsonNew(path: string, obj: unknown): Promise<void> {
  const { ws, rel } = locate(path)
  await transportFor(ws).writeNew(ws, rel, text(obj))
}
export async function atomicWriteNew(path: string, data: string | Uint8Array): Promise<void> {
  const { ws, rel } = locate(path)
  await transportFor(ws).writeNew(ws, rel, data)
}
export async function atomicWriteReplace(path: string, data: string | Uint8Array): Promise<void> {
  const { ws, rel } = locate(path)
  await transportFor(ws).writeReplace(ws, rel, data)
}
export async function writeInPlace(path: string, data: string | Uint8Array, opts: { skipUnchanged?: boolean } = {}): Promise<boolean> {
  const { ws, rel } = locate(path)
  return transportFor(ws).writeInPlace(ws, rel, data, opts)
}

/** 파일·폴더가 있는가 (전송 계층을 거침 — API 로 막 쓴 파일도 보인다) */
export async function pathExists(path: string): Promise<boolean> {
  const { ws, rel } = locate(path)
  return transportFor(ws).exists(ws, rel)
}
/** 폴더 안 항목 이름(점 파일 제외, 폴더가 없으면 빈 목록) */
export async function listNames(dir: string): Promise<string[]> {
  const { ws, rel } = locate(join(dir, '_'))
  const d = rel.includes('/') ? rel.slice(0, rel.lastIndexOf('/')) : '.'
  return transportFor(ws).list(ws, d)
}
