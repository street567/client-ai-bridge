import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { randomUUID } from 'node:crypto'

export function tempRoot(): string {
  const d = mkdtempSync(join(tmpdir(), 'cliprev-test-'))
  process.env.CLIPREV_ROOT = d
  process.env.CLIPREV_CONFIG = join(d, '..', `cliprev-cfg-${basename(d)}.json`) // 실제 ~/.config 보호
  process.env.CLIPMENT_HOME ??= join(d, '..', `clipment-home-${basename(d)}`) // 실제 ~/.clipment 보호 (채널 하트비트 등)
  process.env.CLIPMENT_AUTO_APPROVE ??= '0' // 기존 시험은 제안 방식(SPEC §17) 기준. 자동 승인은 proposals.test.ts 가 따로 켜서 시험
  process.env.CLIPMENT_ALLOW_LOCAL = '1' // 임시 폴더는 클라우드가 아니므로 workspaces add 탈출구 (클라우드 강제는 zero.test.ts 가 따로 시험)
  return d
}

/** 앱이 하듯 파일을 직접 쓴다 */
export function appWrite(root: string, slug: string, rel: string, obj: unknown) {
  const p = join(root, slug, rel)
  mkdirSync(join(p, '..'), { recursive: true })
  writeFileSync(p, JSON.stringify(obj))
  return p
}

export const uid = () => randomUUID()
export const iso = (offsetSec = 0) => new Date(Date.now() + offsetSec * 1000).toISOString()

/** 가짜 환경 점검 (실제 claude/ffmpeg/디스크에 기대지 않음). 기본: 모두 설치·로그인, 클라우드 폴더, 공간 넉넉 */
export function fakeEnv(over: Partial<import('../src/daemon/envcheck.ts').EnvDeps> & { loggedIn?: boolean | null; missing?: string[] } = {}): import('../src/daemon/envcheck.ts').EnvDeps {
  const { loggedIn = true, missing = [], ...rest } = over
  return {
    platform: { os: 'darwin', home: '/Users/t', env: {} },
    which: n => (missing.includes(n) ? null : `/usr/bin/${n}`),
    exec: async () => (loggedIn === null ? { code: 1, out: 'unknown command' } : { code: loggedIn ? 0 : 1, out: JSON.stringify({ loggedIn }) }),
    exists: () => true, canList: () => true, freeBytes: () => 100 * 1024 ** 3, isCloud: () => true,
    ...rest,
  }
}
