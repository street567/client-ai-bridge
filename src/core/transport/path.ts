import { existsSync, realpathSync } from '../nfs.ts'
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { ValidationError, type Workspace } from '../paths.ts'

/** 워크스페이스 상대 POSIX 경로 검사: 비어 있지 않고, 절대 경로·`..`·역슬래시·NUL 이 없어야 한다. 정규화한 세그먼트를 돌려준다. */
export function relSegments(rel: string, allowRoot = false): string[] {
  if (allowRoot && (rel === '.' || rel === '')) return []
  if (typeof rel !== 'string' || rel === '') throw new ValidationError(`잘못된 상대 경로: ${JSON.stringify(rel)}`)
  if (rel.includes('\0') || rel.includes('\\')) throw new ValidationError(`잘못된 상대 경로: ${JSON.stringify(rel)}`)
  if (rel.startsWith('/') || isAbsolute(rel) || /^[A-Za-z]:/.test(rel)) throw new ValidationError(`절대 경로는 쓸 수 없습니다: ${rel}`)
  const segs = rel.split('/').filter(s => s !== '' && s !== '.')
  if (segs.length === 0) throw new ValidationError(`잘못된 상대 경로: ${JSON.stringify(rel)}`)
  if (segs.includes('..')) throw new ValidationError(`경로 이탈 차단: ${rel}`)
  return segs
}

const within = (base: string, p: string) => p === base || p.startsWith(base + sep)

/**
 * 워크스페이스 안의 절대 경로로 바꾼다. 가장 가까운 기존 상위 폴더의 실제 경로(심볼릭 링크 해석)가
 * 워크스페이스 루트의 실제 경로 밖이면 거부한다.
 */
export function resolveInWorkspace(ws: Workspace, rel: string, allowRoot = false): string {
  const abs = join(resolve(ws.path), ...relSegments(rel, allowRoot))
  if (!within(resolve(ws.path), abs)) throw new ValidationError(`경로 이탈 차단: ${rel}`)
  if (!existsSync(ws.path)) return abs
  let probe = allowRoot && abs === resolve(ws.path) ? abs : dirname(abs)
  while (!existsSync(probe)) {
    const up = dirname(probe)
    if (up === probe) break
    probe = up
  }
  let realRoot: string, realProbe: string
  try { realRoot = realpathSync(resolve(ws.path)); realProbe = realpathSync(probe) } catch { return abs }
  if (!within(realRoot, realProbe)) throw new ValidationError(`심볼릭 링크로 워크스페이스 밖을 가리킵니다: ${rel}`)
  return abs
}

/** 절대 경로 → 워크스페이스 상대 POSIX 경로 (밖이면 null) */
export function relativeTo(ws: Workspace, abs: string): string | null {
  const r = relative(resolve(ws.path), resolve(abs))
  if (r === '' || r === '..' || r.startsWith('..' + sep) || isAbsolute(r)) return null
  return r.split(sep).join('/')
}
