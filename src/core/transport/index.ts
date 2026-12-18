import type { Workspace } from '../paths.ts'
import { currentSession } from '../gdrive/session.ts'
import { FolderTransport } from './folder.ts'
import { GDriveApiTransport, RoutedTransport } from './gdrive.ts'
import type { CloudTransport } from './types.ts'

export type { CloudTransport, ListOptions } from './types.ts'
export { FolderTransport } from './folder.ts'
export { FallbackTransport } from './fallback.ts'
export { GDriveApiTransport, RoutedTransport, apiFileEligible, apiDirEligible, changeKindOf, type ChangeKind } from './gdrive.ts'
export { relSegments, resolveInWorkspace } from './path.ts'

const folder = new FolderTransport()

let factory: ((ws: Workspace) => CloudTransport) | null = null
/** 시험용: 전송 선택을 바꿔 끼운다. null 이면 원래대로. */
export function setTransportFactory(fn: ((ws: Workspace) => CloudTransport) | null) { factory = fn }

const routed = new Map<string, { api: object; t: CloudTransport }>()

/**
 * 워크스페이스의 전송을 고른다. 구글 드라이브 REST 로그인이 있고(clipment drive login), 이 워크스페이스가 그 계정의
 * 구글 드라이브 폴더 안이면 계약 파일은 API 먼저 → 실패하면 로컬 폴더(한 번만 기록). 그 밖에는 로컬 클라우드 폴더.
 * CLIPMENT_GDRIVE=0 이면 항상 폴더. 폴더 id 는 첫 사용 때 찾고, 못 찾으면 그 호출이 폴더로 넘어간다.
 */
export function transportFor(ws: Workspace): CloudTransport {
  if (factory) return factory(ws)
  const s = currentSession()
  if (!s || !s.matches(ws)) return folder
  const hit = routed.get(ws.path)
  if (hit && hit.api === s.api) return hit.t
  const t = new RoutedTransport(new GDriveApiTransport(s.api, s.locator), folder)
  routed.set(ws.path, { api: s.api, t })
  return t
}
