// 이 플러그인의 버전 (package.json). now.json 의 pluginVersion 에 쓴다(SPEC 1.4 §18.5). 내장 모듈만.
import { readFileSync } from '../../core/nfs.ts'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

let cached: string | undefined
export function pluginVersion(): string {
  if (cached) return cached
  try {
    const v = JSON.parse(readFileSync(join(dirname(fileURLToPath(import.meta.url)), '../../../package.json'), 'utf8')).version
    cached = typeof v === 'string' && /^\d+\.\d+\.\d+/.test(v) ? v.slice(0, 32) : '0.0.0'
  } catch {
    cached = '0.0.0'
  }
  return cached
}
