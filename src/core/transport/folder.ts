import type { Workspace } from '../paths.ts'
import { atomicWriteNew, atomicWriteReplace, readBytes, readdirStrict, readTextStrict, visibleEntries, writeInPlace } from '../fsutil.ts'
import { existsSync } from '../nfs.ts'
import { readdir } from 'node:fs/promises'
import { resolveInWorkspace } from './path.ts'
import type { CloudTransport, ListOptions } from './types.ts'

/** 로컬 클라우드 폴더(구글 드라이브 데스크톱·iCloud·Dropbox·OneDrive) 구현. 로직은 fsutil.ts 의 기존 함수에 맡긴다. */
export class FolderTransport implements CloudTransport {
  readonly kind = 'folder' as const

  async writeNew(ws: Workspace, rel: string, data: string | Uint8Array): Promise<void> {
    return atomicWriteNew(resolveInWorkspace(ws, rel), data)
  }
  async writeReplace(ws: Workspace, rel: string, data: string | Uint8Array): Promise<void> {
    return atomicWriteReplace(resolveInWorkspace(ws, rel), data)
  }
  async writeInPlace(ws: Workspace, rel: string, data: string | Uint8Array, opts: { skipUnchanged?: boolean } = {}): Promise<boolean> {
    return writeInPlace(resolveInWorkspace(ws, rel), data, opts)
  }
  async read(ws: Workspace, rel: string): Promise<Uint8Array | null> {
    return readBytes(resolveInWorkspace(ws, rel))
  }
  async readStrict(ws: Workspace, rel: string): Promise<Uint8Array | null> {
    const text = await readTextStrict(resolveInWorkspace(ws, rel))
    return text === null ? null : Buffer.from(text, 'utf8')
  }
  async list(ws: Workspace, relDir: string, opts: ListOptions = {}): Promise<string[]> {
    const dir = resolveInWorkspace(ws, relDir, true)
    if (opts.strict) return visibleEntries(dir, await readdirStrict(dir))
    let entries: string[]
    try { entries = await readdir(dir) } catch { return [] }
    return visibleEntries(dir, entries)
  }
  async exists(ws: Workspace, rel: string): Promise<boolean> {
    return existsSync(resolveInWorkspace(ws, rel))
  }
}
