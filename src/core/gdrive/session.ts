// 이 프로세스가 쓰는 드라이브 세션(로그인한 계정 + API + 위치 찾기). 로그인이 없거나 CLIPMENT_GDRIVE=0 이면 없음.
import { statSync } from '../nfs.ts'
import type { Workspace } from '../paths.ts'
import { DriveApi } from './api.ts'
import { DriveAuth, accountFilePath, loadOAuthClient, macKeychain, readAccount, type Keychain, type FetchFn } from './auth.ts'
import { DriveLocator, parseDrivePath, type LocatorDeps } from './locate.ts'

export interface DriveSession {
  account: string
  api: DriveApi
  locator: DriveLocator
  /** 이 워크스페이스가 이 계정의 구글 드라이브 폴더 안에 있는가 */
  matches(ws: Workspace): boolean
}

export function makeSession(o: { account: string; api: DriveApi; locator?: DriveLocator; locatorDeps?: LocatorDeps; matches?: (ws: Workspace) => boolean }): DriveSession {
  return {
    account: o.account, api: o.api, locator: o.locator ?? new DriveLocator(o.api, o.locatorDeps),
    matches: o.matches ?? (ws => parseDrivePath(ws.path)?.account === o.account.toLowerCase()),
  }
}

export const gdriveDisabled = () => process.env.CLIPMENT_GDRIVE === '0'

let override: DriveSession | null | undefined // undefined = 실제 설정을 읽음
/** 시험용: 세션을 바꿔 끼운다. undefined 면 원래대로, null 이면 로그인 없음 */
export function setDriveSession(s: DriveSession | null | undefined) { override = s; real = null }
let real: { stamp: string; session: DriveSession | null } | null = null

export interface RealDeps { keychain?: Keychain; fetch?: FetchFn }
export function buildSession(account: string, deps: RealDeps = {}): DriveSession | null {
  const client = loadOAuthClient()
  if (!client) return null
  const auth = new DriveAuth({ account, client, keychain: deps.keychain ?? macKeychain(), fetch: deps.fetch })
  return makeSession({ account, api: new DriveApi(auth) })
}

export function currentSession(): DriveSession | null {
  if (gdriveDisabled()) return null
  if (override !== undefined) return override
  let stamp = '-'
  try { stamp = String(statSync(accountFilePath()).mtimeMs) } catch {}
  if (real?.stamp === stamp) return real.session
  const account = stamp === '-' ? null : readAccount()
  real = { stamp, session: account ? buildSession(account) : null }
  return real.session
}
