// 세션 쓰기 범위 (SPEC 1.4 §18.1). 내장 모듈만.
import { existsSync, realpathSync } from '../../core/nfs.ts'
import { dirname, join, resolve, sep } from 'node:path'

/** 범위 밖 쓰기 시도. 아무것도 쓰지 않고 오류로 끝낸다 */
export class ScopeError extends Error {}

/** 존재하는 가장 가까운 조상의 실제 경로(심볼릭 링크 해석) + 아직 없는 나머지 */
function realish(p: string): string {
  let q = resolve(p)
  const rest: string[] = []
  while (!existsSync(q) && dirname(q) !== q) {
    rest.unshift(q.slice(dirname(q).length + 1))
    q = dirname(q)
  }
  let real = q
  try { real = realpathSync(q) } catch {}
  return rest.length ? join(real, ...rest) : real
}
const within = (p: string, dir: string) => p === dir || p.startsWith(dir.endsWith(sep) ? dir : dir + sep)

/** path 가 zones 중 하나 안인지(`..`·심볼릭 링크 탈출 포함해 실제 경로로 확인). 아니면 ScopeError */
export function assertWithin(path: string, zones: string[]): void {
  const lex = resolve(path)
  const real = realish(lex)
  for (const z of zones) {
    if (within(lex, resolve(z)) && within(real, realish(z))) return
  }
  throw new ScopeError('이 세션의 보드 폴더 밖에는 쓸 수 없어요.')
}

/** 도구 인자가 다른 보드·워크스페이스를 가리키면 거부 */
export function assertTarget(cfg: { root: string; board: string; workspaceName?: string }, t: { board?: string; workspace?: string }): void {
  if (t.board !== undefined && t.board !== cfg.board) throw new ScopeError(`이 세션은 보드 "${cfg.board}" 에만 쓸 수 있어요(요청: "${String(t.board).slice(0, 32)}").`)
  if (t.workspace !== undefined) {
    const w = t.workspace
    const ok = w === cfg.workspaceName || resolve(w) === resolve(cfg.root)
    if (!ok) throw new ScopeError('이 세션이 붙은 워크스페이스가 아니에요. 다른 워크스페이스에는 쓸 수 없어요.')
  }
}
