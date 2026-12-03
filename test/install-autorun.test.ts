import { describe, expect, test } from 'bun:test'
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { join } from 'node:path'
import { REPO, tmp } from './relay-helpers.ts'

// install.sh 의 setup_autorun 블록만 떼어 시험한다 (실제 데몬·launchd·HOME 을 건드리지 않음).
const block = (() => {
  const s = readFileSync(join(REPO, 'install.sh'), 'utf8')
  const a = s.indexOf('# --- setup_autorun BEGIN'), b = s.indexOf('# --- setup_autorun END')
  return s.slice(a, b)
})()

function run(o: { cfg?: string; answer: 'y' | 'n'; update?: boolean; claude?: boolean }) {
  const base = tmp('clipment-autorun-'), bin = join(base, 'bin'), cfg = join(base, 'daemon.json'), log = join(base, 'calls.log')
  mkdirSync(bin, { recursive: true })
  if (o.cfg !== undefined) writeFileSync(cfg, o.cfg)
  // 가짜 bun: 받은 인자만 기록
  writeFileSync(join(bin, 'fakebun'), `#!/bin/sh\necho "$@" >> "${log}"\n`); chmodSync(join(bin, 'fakebun'), 0o755)
  if (o.claude !== false) { writeFileSync(join(bin, 'claude'), '#!/bin/sh\nexit 0\n'); chmodSync(join(bin, 'claude'), 0o755) }
  const script = `set -euo pipefail
say() { printf '%s\\n' "$*"; }
warn() { printf '경고: %s\\n' "$*" >&2; }
ask() { say "$1"; [ "${o.answer}" = y ]; }
UPDATE=${o.update ? 1 : 0}
${block}
setup_autorun "${join(bin, 'fakebun')}" /app/src/cli.ts
`
  const p = spawnSync('bash', ['-c', script], { encoding: 'utf8', env: { PATH: `${bin}:/usr/bin:/bin`, HOME: base, CLIPMENT_DAEMON_CONFIG: cfg } })
  return { code: p.status, out: p.stdout + p.stderr, calls: existsSync(log) ? readFileSync(log, 'utf8') : '' }
}

describe('install.sh 자동 처리 켜기 (동의를 받아서만)', () => {
  test('새 설치 + 동의하면 claude 로 켠다, 설명에 구독 사용량', () => {
    const r = run({ answer: 'y' })
    expect(r.code).toBe(0)
    expect(r.out).toContain('구독 사용량')
    expect(r.calls.trim()).toBe('/app/src/cli.ts daemon config --auto-run claude')
  })
  test('새 설치 + 거절(기본 N)이면 아무것도 쓰지 않음', () => {
    const r = run({ answer: 'n' })
    expect(r.code).toBe(0); expect(r.calls).toBe('')
  })
  test('기존 설정에 autoRun 이 있으면 묻지도 바꾸지도 않음', () => {
    const r = run({ answer: 'y', cfg: JSON.stringify({ autoRun: 'off', notify: true }) })
    expect(r.code).toBe(0); expect(r.calls).toBe(''); expect(r.out).toContain('기존 설정 유지')
  })
  test('--update 에서는 묻지 않음, claude 가 없으면 켜지 않음', () => {
    expect(run({ answer: 'y', update: true }).calls).toBe('')
    const r = run({ answer: 'y', claude: false })
    expect(r.calls).toBe(''); expect(r.out).toContain('설치돼 있지 않아')
  })
})
