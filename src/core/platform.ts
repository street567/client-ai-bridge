// 플랫폼 계층 (제로 터미널 2단계 준비). 경로·ffmpeg 찾기·음성 엔진·알림·데몬 서비스가 process.platform 에 따라 갈린다.
// 모든 판단은 Platform 값을 주입받아 하므로 맥에서도 윈도우 분기를 단위 시험할 수 있다. 맥 동작은 예전과 같다.
import { existsSync, realpathSync } from './nfs.ts'
import { homedir } from 'node:os'
import { join, posix, resolve, win32 } from 'node:path'

export type OsName = 'darwin' | 'win32' | 'linux'

export interface Platform {
  os: OsName
  home: string
  /** 환경변수 (윈도우 LOCALAPPDATA·ProgramFiles 등) */
  env: Record<string, string | undefined>
}

export function osName(p: string = process.platform): OsName {
  return p === 'win32' ? 'win32' : p === 'darwin' ? 'darwin' : 'linux'
}

/** 지금 이 컴퓨터의 플랫폼 (시험은 over 로 바꾼다) */
export function currentPlatform(over: Partial<Platform> = {}): Platform {
  return { os: osName(), home: homedir(), env: process.env, ...over }
}

const pathOf = (p: Platform) => (p.os === 'win32' ? win32 : posix)

// ---------- 실행 파일 찾기 (ffmpeg 등) ----------

/** 플랫폼별로 먼저 볼 폴더 (PATH 가 좁은 launchd·작업 스케줄러 아래에서도 찾도록) */
export function binDirs(p: Platform): string[] {
  if (p.os === 'darwin') return ['/opt/homebrew/bin', '/usr/local/bin']
  if (p.os === 'linux') return ['/usr/local/bin', '/usr/bin']
  const w = win32
  const out: string[] = []
  const local = p.env.LOCALAPPDATA
  if (local) out.push(w.join(local, 'Microsoft', 'WinGet', 'Links'))
  out.push(w.join(p.home, 'scoop', 'shims'))
  if (p.env.ProgramData) out.push(w.join(p.env.ProgramData, 'chocolatey', 'bin'))
  for (const pf of [p.env.ProgramFiles, p.env['ProgramFiles(x86)']]) if (pf) out.push(w.join(pf, 'ffmpeg', 'bin'))
  out.push('C:\\ffmpeg\\bin')
  return out
}

export const exeName = (name: string, p: Platform) => (p.os === 'win32' && !/\.(exe|cmd|bat)$/i.test(name) ? `${name}.exe` : name)

/** 알려진 폴더에 있으면 전체 경로, 없으면 이름 그대로(PATH 에 맡김) */
export function findBin(name: string, p: Platform = currentPlatform(), exists: (f: string) => boolean = existsSync): string {
  const file = exeName(name, p)
  for (const d of binDirs(p)) { const f = pathOf(p).join(d, file); if (exists(f)) return f }
  return name
}

/** PATH 에서 찾는다 (which). 없으면 null. 알려진 폴더도 본다. */
export function whichBin(name: string, p: Platform = currentPlatform(), exists: (f: string) => boolean = existsSync): string | null {
  const known = findBin(name, p, exists)
  if (known !== name) return known
  const sep = p.os === 'win32' ? ';' : ':'
  const exts = p.os === 'win32' ? ['.exe', '.cmd', '.bat', ''] : ['']
  for (const d of (p.env.PATH ?? p.env.Path ?? '').split(sep)) {
    if (!d) continue
    for (const e of exts) { const f = pathOf(p).join(d, name + e); if (exists(f)) return f }
  }
  return null
}

// ---------- 클라우드 저장소 폴더 (SPEC §0 · §7: 새 워크스페이스는 클라우드 폴더만) ----------

export interface CloudRoot { provider: 'icloud' | 'cloudstorage' | 'google' | 'onedrive' | 'dropbox'; path: string }

/** 이 플랫폼에서 클라우드 저장소로 보는 폴더들 */
export function cloudRoots(p: Platform): CloudRoot[] {
  if (p.os === 'darwin') {
    const cs = p.env.CLIPREV_CLOUDSTORAGE_DIR?.trim()
    return [
      { provider: 'icloud', path: posix.join(p.home, 'Library/Mobile Documents') },
      { provider: 'cloudstorage', path: posix.join(p.home, 'Library/CloudStorage') }, // Google Drive · Dropbox · OneDrive (File Provider)
      ...(cs ? [{ provider: 'cloudstorage' as const, path: resolve(cs) }] : []),
    ]
  }
  if (p.os === 'win32') {
    const w = win32
    const out: CloudRoot[] = []
    for (const k of ['OneDrive', 'OneDriveConsumer', 'OneDriveCommercial']) { const v = p.env[k]; if (v) out.push({ provider: 'onedrive', path: v }) }
    out.push({ provider: 'onedrive', path: w.join(p.home, 'OneDrive') })
    out.push({ provider: 'dropbox', path: w.join(p.home, 'Dropbox') })
    out.push({ provider: 'icloud', path: w.join(p.home, 'iCloudDrive') })
    // Google Drive 데스크톱은 가상 드라이브(G: 등) 아래 "My Drive"/"내 드라이브"
    out.push({ provider: 'google', path: w.join(p.home, 'Google Drive') })
    return out
  }
  return [{ provider: 'dropbox', path: posix.join(p.home, 'Dropbox') }]
}

const norm = (s: string, p: Platform) => (p.os === 'win32' ? s.replace(/\//g, '\\').toLowerCase() : s).replace(/[\\/]+$/, '')

/** 경로가 클라우드 저장소 폴더 안인지. 심볼릭 링크(~/iCloud 등)는 실제 경로로 본다. */
export function isCloudPath(path: string, p: Platform = currentPlatform(), real: (f: string) => string = safeRealpath): boolean {
  const cands = new Set([path, real(path)])
  for (const c of cands) {
    const n = norm(c, p)
    // 윈도우 Google Drive 가상 드라이브: X:\My Drive\… / X:\내 드라이브\… / X:\Shared drives\…
    if (p.os === 'win32' && /^[a-z]:\\(my drive|내 드라이브|shared drives|공유 드라이브)(\\|$)/i.test(n)) return true
    for (const r of cloudRoots(p)) {
      for (const rp of new Set([r.path, real(r.path)])) {
        const root = norm(rp, p)
        const sep = p.os === 'win32' ? '\\' : '/'
        if (n === root || n.startsWith(root + sep)) return true
      }
    }
  }
  return false
}

function safeRealpath(f: string): string {
  try { return realpathSync(f) } catch { return f }
}

// ---------- 음성 엔진 · 알림 · 데몬 서비스 ----------

/** 플랫폼 기본 음성 엔진: 맥 say, 윈도우 PowerShell SAPI */
export const defaultTtsEngineFor = (p: Platform): 'say' | 'sapi' => (p.os === 'win32' ? 'sapi' : 'say')

/** 알림 방식: 맥 osascript, 윈도우 PowerShell 풍선 알림, 리눅스 notify-send */
export const notifierKindFor = (p: Platform): 'osascript' | 'powershell' | 'notify-send' =>
  p.os === 'darwin' ? 'osascript' : p.os === 'win32' ? 'powershell' : 'notify-send'

/** 데몬을 늘 켜 두는 방식: 맥 launchd, 윈도우 작업 스케줄러(아직 미지원), 그 밖은 미지원 */
export const serviceKindFor = (p: Platform): 'launchd' | 'schtasks' | 'none' =>
  p.os === 'darwin' ? 'launchd' : p.os === 'win32' ? 'schtasks' : 'none'

/** 플러그인 홈 폴더 기본값 (맥·리눅스 ~/.clipment, 윈도우 %LOCALAPPDATA%\Clipment) */
export function defaultClipmentHome(p: Platform): string {
  if (p.os === 'win32') return win32.join(p.env.LOCALAPPDATA || win32.join(p.home, 'AppData', 'Local'), 'Clipment')
  return join(p.home, '.clipment')
}
