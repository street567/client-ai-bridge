// 맥 직접 연결 (SPEC §29, 계약 1.27): 상태 파일(~/.clipment/link-state.json)·워크스페이스 .clipment/link.json·터널(Tailscale Funnel) 도우미.
// 비밀(secret)은 로그·출력·인자에 남기지 않는다.
import { createHash, randomBytes } from 'node:crypto'
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from './nfs.ts'
import { dirname, join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { proposalMachine } from './activity.ts'
import { currentPlatform, defaultClipmentHome } from './platform.ts'
import type { Workspace } from './paths.ts'
import { transportFor } from './transport/index.ts'
import { assertValid } from './validate.ts'
import { workspaceIndexListed } from './wsindex.ts'

export const DEFAULT_LINK_PORT = 47820
export const LINK_REL = '.clipment/link.json'

export interface LinkState { schema: 1; enabled: boolean; port: number; secret: string; url: string; machine: string; updated: string }

const homeDir = () => { const e = process.env.CLIPMENT_HOME; return e && e.trim() ? e : defaultClipmentHome(currentPlatform()) }
export const linkStatePath = () => join(homeDir(), 'link-state.json')
export const newSecret = () => randomBytes(32).toString('base64url')
/** 로그에 남겨도 되는 짧은 지문 */
export const secretFingerprint = (s: string) => createHash('sha256').update(s).digest('hex').slice(0, 8)

export function readLinkState(path = linkStatePath()): LinkState | null {
  try {
    const j = JSON.parse(readFileSync(path, 'utf8'))
    if (j && j.schema === 1 && typeof j.enabled === 'boolean' && Number.isInteger(j.port) && typeof j.secret === 'string' && /^[A-Za-z0-9_-]{43}$/.test(j.secret) && typeof j.url === 'string') return j as LinkState
  } catch {}
  return null
}
export function writeLinkState(st: LinkState, path = linkStatePath()): void {
  mkdirSync(dirname(path), { recursive: true })
  const tmp = path + '.tmp'
  writeFileSync(tmp, JSON.stringify(st, null, 2) + '\n', { mode: 0o600 })
  renameSync(tmp, path)
  try { chmodSync(path, 0o600) } catch {}
}

/** SPEC §29.2: file?path= 가 주는 경로 (목차에 실리는 파일에서 영상·link.json 제외) */
export function linkFileAllowed(rel: string): boolean {
  if (typeof rel !== 'string' || rel === '' || rel.includes('\0') || rel.includes('\\')) return false
  if (rel === LINK_REL || /\.mp4$/i.test(rel)) return false
  return workspaceIndexListed(rel)
}

export interface LinkFile { schema: 1; machine: string; url: string; secret: string; updated: string }

/** 모든 워크스페이스에 link.json 을 쓴다. 내용(updated 제외)이 같으면 건너뛴다. 쓴(바뀐) 워크스페이스 수 */
export async function writeLinkFiles(list: Workspace[], st: Pick<LinkState, 'machine' | 'url' | 'secret'>, now = new Date()): Promise<number> {
  let n = 0
  for (const ws of list) {
    if (!existsSync(ws.path)) continue
    const t = transportFor(ws)
    let prev: LinkFile | null = null
    try { const b = await t.read(ws, LINK_REL); if (b) prev = JSON.parse(Buffer.from(b).toString('utf8')) } catch {}
    if (prev && prev.machine === st.machine && prev.url === st.url && prev.secret === st.secret) continue
    const f: LinkFile = { schema: 1, machine: st.machine, url: st.url, secret: st.secret, updated: now.toISOString() }
    assertValid('link', f, LINK_REL)
    await t.writeReplace(ws, LINK_REL, JSON.stringify(f, null, 2) + '\n')
    n++
  }
  return n
}

/** 모든 워크스페이스의 link.json 을 지운다 (로컬 폴더에서). 지운 수 */
export function removeLinkFiles(list: Workspace[]): number {
  let n = 0
  for (const ws of list) {
    const p = join(ws.path, LINK_REL)
    try { if (existsSync(p)) { unlinkSync(p); n++ } } catch {}
  }
  return n
}

// ---- Tailscale ----
export interface Exec { (cmd: string, args: string[]): { status: number | null; stdout: string; stderr: string } }
export const realExec: Exec = (cmd, args) => {
  const r = spawnSync(cmd, args, { encoding: 'utf8', timeout: 30_000 })
  return { status: r.status, stdout: r.stdout ?? '', stderr: r.stderr ?? '' }
}
export function findTailscale(exists: (p: string) => boolean = existsSync, which: () => string | null = () => { const r = spawnSync('which', ['tailscale'], { encoding: 'utf8' }); return r.status === 0 ? r.stdout.trim() : null }): string | null {
  for (const p of [which(), '/opt/homebrew/bin/tailscale', '/usr/local/bin/tailscale', '/Applications/Tailscale.app/Contents/MacOS/Tailscale']) if (p && exists(p)) return p
  return null
}
/** 이 맥의 tailnet 이름(https URL). 켜져 있지 않으면 오류 문자열 */
export function tailscaleUrl(bin: string, exec: Exec = realExec): { url: string } | { error: string } {
  const r = exec(bin, ['status', '--json'])
  if (r.status !== 0) return { error: 'tailscale status 실패 — Tailscale 이 켜져 있는지 확인하세요' }
  try {
    const j = JSON.parse(r.stdout)
    if (j.BackendState !== 'Running') return { error: `Tailscale 상태가 ${j.BackendState} 입니다 (Running 이어야 함)` }
    const dns = String(j.Self?.DNSName ?? '').replace(/\.$/, '')
    if (!dns) return { error: 'tailscale 이 이 기기의 DNS 이름을 알려 주지 않습니다 (MagicDNS·HTTPS 인증서를 켜야 합니다)' }
    return { url: `https://${dns}` }
  } catch { return { error: 'tailscale status 출력을 읽지 못했습니다' } }
}
export const funnelOn = (bin: string, port: number, exec: Exec = realExec) => exec(bin, ['funnel', '--bg', '--yes', '--https=443', String(port)])
export const funnelOff = (bin: string, exec: Exec = realExec) => exec(bin, ['funnel', '--https=443', 'off'])
export const funnelStatus = (bin: string, exec: Exec = realExec) => exec(bin, ['funnel', 'status'])

export { proposalMachine }
