import type { Workspace } from '../paths.ts'
import { FolderTransport } from './folder.ts'
import type { CloudTransport } from './types.ts'

export type { CloudTransport, ListOptions } from './types.ts'
export { FolderTransport } from './folder.ts'
export { FallbackTransport } from './fallback.ts'
export { relSegments, resolveInWorkspace } from './path.ts'

const folder = new FolderTransport()

let factory: ((ws: Workspace) => CloudTransport) | null = null
/** 시험용: 전송 선택을 바꿔 끼운다. null 이면 원래대로. */
export function setTransportFactory(fn: ((ws: Workspace) => CloudTransport) | null) { factory = fn }

/**
 * 워크스페이스의 전송을 고른다. 지금은 항상 로컬 클라우드 폴더(공유 FolderTransport).
 * 2단계(phase B): 워크스페이스에 구글 드라이브 REST 인증이 있으면
 *   new FallbackTransport(gdriveApiTransport(ws), folder) 를 돌려준다 (실패 시 폴더로 전환, 한 번만 기록).
 */
export function transportFor(ws: Workspace): CloudTransport {
  return factory ? factory(ws) : folder
}
