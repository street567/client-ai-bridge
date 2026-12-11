// 이 프로세스의 실제 메모리 사용량(MB). 맥에서는 RSS 가 압축·스왑된 메모리를 빼고 세므로(실측: RSS 30MB, 실제 2,442MB)
// 활동 모니터의 "메모리"와 같은 phys_footprint 를 쓴다. 읽지 못하면 RSS.
import { createRequire } from 'node:module'

let read: (() => number | null) | null = null

function darwinReader(): () => number | null {
  // 데스크톱 확장(.mcpb)은 Node 로 돈다 → bun:ffi 를 정적으로 import 하면 서버가 아예 안 뜬다. Node 에서는 여기서 던지고 RSS 로 간다.
  const { dlopen, ptr } = createRequire(import.meta.url)(['bun', 'ffi'].join(':')) as typeof import('bun:ffi')
  // proc_pid_rusage(pid, RUSAGE_INFO_V0, buf): uuid[16] 뒤 u64 들 — [8]=resident_size, [9]=phys_footprint
  const lib = dlopen('/usr/lib/libproc.dylib', { proc_pid_rusage: { args: ['i32', 'i32', 'ptr'], returns: 'i32' } })
  const buf = new BigUint64Array(16)
  return () => (lib.symbols.proc_pid_rusage(process.pid, 0, ptr(buf)) === 0 ? Number(buf[9]) : null)
}

export function footprintMB(): number {
  if (!read) {
    try { read = process.platform === 'darwin' ? darwinReader() : () => null } catch { read = () => null }
  }
  let bytes: number | null = null
  try { bytes = read() } catch {}
  return (bytes || process.memoryUsage.rss()) / 1048576
}

/** 채널 서버 메모리 한도: soft 를 넘으면 처리 중인 도구 호출이 없을 때, hard 를 넘으면 바로 다시 켠다 */
export function shouldRestart(mb: number, busy: boolean, soft: number, hard: number): boolean {
  return mb > hard || (mb > soft && !busy)
}
