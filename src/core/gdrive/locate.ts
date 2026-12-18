// 워크스페이스·상대 경로 → 드라이브 파일 id. 구글 드라이브 데스크톱이 폴더에 남기는 확장 속성(item-id)을 먼저 보고,
// 안 되면 이름으로 루트부터 걷는다. 상대 경로 → id 는 캐시하고 404 가 나면 비운다.
import { sep } from 'node:path'
import { DriveHttpError, FOLDER_MIME, qq, type DriveApi, type DriveFile } from './api.ts'
import { realExec, type Exec } from './auth.ts'
import type { Workspace } from '../paths.ts'

export const XATTR_ITEM_ID = 'com.google.drivefs.item-id#S' // macOS xattr 이 보여 주는 이름 (끝의 #S 포함)
const ID_RE = /^[A-Za-z0-9_-]{8,}$/
const MY_DRIVE = new Set(['my drive', '내 드라이브'])
const SHARED_DRIVES = new Set(['shared drives', '공유 드라이브'])

/** `~/Library/CloudStorage/GoogleDrive-<이메일>/…` 에서 이메일과 그 아래 이름들 (아니면 null) */
export function parseDrivePath(p: string): { account: string; parts: string[] } | null {
  const m = /\/Library\/CloudStorage\/GoogleDrive-([^/]+)(?:\/(.*))?$/.exec(p.split(sep).join('/'))
  if (!m) return null
  return { account: m[1]!.toLowerCase(), parts: (m[2] ?? '').split('/').filter(Boolean) }
}

export type XattrReader = (path: string) => Promise<string | null>
export const realXattr = (exec: Exec = realExec): XattrReader => async path => {
  const r = await exec('xattr', ['-p', XATTR_ITEM_ID, path])
  const id = r.code === 0 ? r.out.trim() : ''
  return ID_RE.test(id) ? id : null
}

export interface LocatorDeps {
  xattr?: XattrReader
  /** 워크스페이스 경로에서 계정 폴더 아래 이름들 (시험에서 바꿈) */
  partsOf?: (ws: Workspace) => string[] | null
}

export class DriveLocator {
  private ids = new Map<string, { id: string; mimeType?: string }>() // `${ws.path}\0${rel}` → 파일 id
  private roots = new Map<string, string>() // ws.path → 폴더 id
  private shared: { id: string; name: string }[] | null = null
  private xattr: XattrReader
  private partsOf: (ws: Workspace) => string[] | null
  constructor(private api: DriveApi, deps: LocatorDeps = {}) {
    this.xattr = deps.xattr ?? realXattr()
    this.partsOf = deps.partsOf ?? (ws => parseDrivePath(ws.path)?.parts ?? null)
  }

  private key = (ws: Workspace, rel: string) => `${ws.path}\0${rel}`

  /** 워크스페이스 루트 폴더 id */
  async rootId(ws: Workspace): Promise<string> {
    const hit = this.roots.get(ws.path)
    if (hit) return hit
    const x = await this.xattr(ws.path).catch(() => null)
    if (x) {
      try {
        const m = await this.api.meta(x, 'id,mimeType,trashed')
        if (m.mimeType === FOLDER_MIME && !m.trashed) { this.roots.set(ws.path, x); return x }
      } catch (e) { if (!(e instanceof DriveHttpError) || (e.status !== 404 && e.status !== 403)) throw e }
    }
    const id = await this.walkRoot(ws)
    this.roots.set(ws.path, id)
    return id
  }

  private async walkRoot(ws: Workspace): Promise<string> {
    const parts = this.partsOf(ws)
    if (!parts || parts.length === 0) throw new Error(`구글 드라이브 폴더 id 를 알 수 없습니다: ${ws.name}`)
    const head = parts[0]!.toLowerCase()
    let parent: string
    let rest: string[]
    if (MY_DRIVE.has(head)) { parent = (await this.api.meta('root', 'id')).id; rest = parts.slice(1) }
    else if (SHARED_DRIVES.has(head) && parts.length >= 2) {
      this.shared ??= await this.api.sharedDrives()
      const d = this.shared.find(x => x.name === parts[1])
      if (!d) throw new Error(`공유 드라이브를 찾지 못했습니다: ${parts[1]}`)
      parent = d.id; rest = parts.slice(2)
    } else throw new Error(`지원하지 않는 드라이브 위치입니다: ${ws.name}`)
    for (const name of rest) {
      const c = await this.child(parent, name)
      if (!c || c.mimeType !== FOLDER_MIME) throw new Error(`드라이브에서 폴더를 찾지 못했습니다: ${name}`)
      parent = c.id
    }
    return parent
  }

  /** parent 안의 이름이 같은 (휴지통 아닌) 항목. 여럿이면 먼저 만든 것 */
  async child(parent: string, name: string): Promise<DriveFile | null> {
    const l = await this.api.list(`'${qq(parent)}' in parents and name = '${qq(name)}' and trashed = false`, 'id,name,mimeType,md5Checksum', { orderBy: 'createdTime' })
    return l[0] ?? null
  }

  /** rel(워크스페이스 기준 세그먼트들)의 항목. 없으면 null (중간 폴더가 없어도 null) */
  async lookup(ws: Workspace, segs: string[]): Promise<DriveFile | null> {
    if (segs.length === 0) return { id: await this.rootId(ws), mimeType: FOLDER_MIME }
    let parent = await this.rootId(ws)
    let node: DriveFile | null = null
    for (let i = 0; i < segs.length; i++) {
      const rel = segs.slice(0, i + 1).join('/')
      const k = this.key(ws, rel)
      const cached = this.ids.get(k)
      if (cached) { parent = cached.id; node = { id: cached.id, mimeType: cached.mimeType }; continue }
      const c = await this.child(parent, segs[i]!)
      if (!c) return null
      this.ids.set(k, { id: c.id, mimeType: c.mimeType })
      parent = c.id; node = c
      if (i < segs.length - 1 && c.mimeType !== FOLDER_MIME) return null
    }
    return node
  }

  /**
   * 폴더를 확보한다(없으면 만든다). 첫 세그먼트(프로젝트 폴더·.clipment)는 만들지 않는다 — 아직 동기화되지 않은 폴더를
   * 드라이브에 새로 만들어 중복시키지 않기 위해 없으면 던진다(폴더 전송으로 넘어감).
   */
  async ensureDir(ws: Workspace, segs: string[]): Promise<string> {
    let parent = await this.rootId(ws)
    for (let i = 0; i < segs.length; i++) {
      const rel = segs.slice(0, i + 1).join('/')
      const k = this.key(ws, rel)
      const cached = this.ids.get(k)
      if (cached) { parent = cached.id; continue }
      let c = await this.child(parent, segs[i]!)
      if (c && c.mimeType !== FOLDER_MIME) throw new Error(`폴더 자리에 파일이 있습니다: ${rel}`)
      if (!c) {
        if (i === 0) throw new Error(`드라이브에 아직 없는 폴더라 만들지 않습니다: ${rel}`)
        c = { id: await this.api.createFolder(parent, segs[i]!), mimeType: FOLDER_MIME }
      }
      this.ids.set(k, { id: c.id, mimeType: FOLDER_MIME })
      parent = c.id
    }
    return parent
  }

  remember(ws: Workspace, segs: string[], id: string, mimeType?: string) { this.ids.set(this.key(ws, segs.join('/')), { id, mimeType }) }
  /** 404 가 났을 때: 그 경로 이하의 캐시를 비운다(루트 id 도 의심되면 함께) */
  forget(ws: Workspace, segs: string[]) {
    const rel = segs.join('/')
    const k = this.key(ws, rel)
    for (const key of [...this.ids.keys()]) if (key === k || key.startsWith(k + '/')) this.ids.delete(key)
    // 상위 경로의 캐시가 낡았을 수 있으니 한 단계 위까지 비운다
    for (let i = segs.length - 1; i >= 1; i--) this.ids.delete(this.key(ws, segs.slice(0, i).join('/')))
    if (segs.length <= 1) this.roots.delete(ws.path)
  }
  forgetRoot(ws: Workspace) { this.roots.delete(ws.path); for (const k of [...this.ids.keys()]) if (k.startsWith(ws.path + '\0')) this.ids.delete(k) }
}
