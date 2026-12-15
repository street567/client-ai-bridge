// 지난 버전 영상 정리 (SPEC §27, 계약 1.25): 새 영상 버전 게시가 끝까지 성공하면 같은 프로젝트의 더 오래된 버전의
// preview.mp4·original.<ext> 만 지운다 (meta·타임라인·대본·코멘트·답글·진행·내보내기는 남김).
// 기준: workspace.json keepOldVideos(없음 = false = 지움), <워크스페이스>/.clipment/prune-since.json 의 since 이후 버전만,
// 최신 버전·upload.json 지정 버전은 제외. versions/vNNN/pruned.json 을 지우기 전에 먼저 쓴다(불변). 정리 실패는 게시를 실패로 만들지 않는다.
import { readdir, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { existsSync } from './nfs.ts'
import { readJson, writeJsonNew } from './transport/jsonio.ts'
import { resolveProject, versionDir } from './paths.ts'
import { assertValid } from './validate.ts'
import { logActivity, proposalMachine } from './activity.ts'
import { assertWorkspaceWritable } from './contract.ts'
import { listVersions } from './store.ts'
import { readUploadDesignation } from './upload.ts'

export const PRUNE_SINCE_FILE = ['.clipment', 'prune-since.json'] as const
export const PRUNED_FILE = 'pruned.json'
export const pruneSincePath = (wsPath: string) => join(wsPath, ...PRUNE_SINCE_FILE)
const ORIGINAL_RE = /^original\.[a-z0-9]{1,8}$/

/** 정리할 영상 파일 이름인가: preview.mp4 또는 original.<ext> (숨김 임시 파일 제외) */
export const isPrunableVideo = (name: string) => name === 'preview.mp4' || ORIGINAL_RE.test(name)

/** workspace.json 의 keepOldVideos: true 만 보관, 그 밖(없음·boolean 아님·읽기 실패)은 false = 지움 */
export async function readKeepOldVideos(wsPath: string): Promise<boolean> {
  return (await readJson(join(wsPath, 'workspace.json')))?.keepOldVideos === true
}

export async function readPruneSince(wsPath: string): Promise<string | null> {
  const j = await readJson(pruneSincePath(wsPath))
  return typeof j?.since === 'string' && Number.isFinite(Date.parse(j.since)) ? j.since : null
}

/** 게시 맨 앞에서 부른다(§27.2): 없으면 since=지금 으로 한 번만 쓴다(불변). 실패·동시 쓰기는 무시. 이미 있으면 그대로. */
export async function ensurePruneSince(wsPath: string, now = new Date()): Promise<void> {
  try {
    if (await readJson(pruneSincePath(wsPath))) return
    const body = { schema: 1, since: now.toISOString(), by: proposalMachine().slice(0, 64) }
    assertValid('pruneSince', body, 'prune-since.json')
    await writeJsonNew(pruneSincePath(wsPath), body)
  } catch (e) {
    process.stderr.write(`clipment: 정리 기준 시각 쓰기 실패(게시는 계속): ${e instanceof Error ? e.message : e}\n`)
  }
}

export interface PruneVersionInput { version: number; created?: unknown; files: readonly string[]; pruned: boolean }
export interface PruneInput { keepOldVideos?: unknown; since?: unknown; uploadVersion?: unknown; versions: readonly PruneVersionInput[] }
export interface PruneTarget { version: number; files: string[]; writeMarker: boolean }

const fileOrder = (a: string, b: string) => (a === 'preview.mp4' ? -1 : b === 'preview.mp4' ? 1 : a < b ? -1 : a > b ? 1 : 0)

/** 정리 대상 (§27.3, 순수 — spec/conformance/prune.json 과 같아야 함) */
export function pickPrunable(input: PruneInput): PruneTarget[] {
  if (input.keepOldVideos === true) return []
  const since = typeof input.since === 'string' ? Date.parse(input.since) : NaN
  if (!Number.isFinite(since)) return []
  const newest = input.versions.reduce((m, v) => Math.max(m, v.version), 0)
  const out: PruneTarget[] = []
  for (const v of [...input.versions].sort((a, b) => a.version - b.version)) {
    if (v.version === newest || v.version === input.uploadVersion) continue
    const created = typeof v.created === 'string' ? Date.parse(v.created) : NaN
    if (!Number.isFinite(created) || created < since) continue
    const files = v.files.filter(isPrunableVideo).sort(fileOrder)
    if (!files.length) continue
    out.push({ version: v.version, files, writeMarker: !v.pruned })
  }
  return out
}

export interface PruneResult { pruned: { version: number; files: string[] }[]; skipped?: string }

/**
 * 프로젝트의 지난 영상을 정리한다. 오류는 던지지 않는다(기록만) — 게시 결과에 영향 없음.
 * 버전마다: 표시(pruned.json, 불변)를 먼저 쓰고 → 영상 파일을 지운다. 표시 쓰기가 실패하면 그 버전은 지우지 않는다.
 */
export async function pruneOldVideos(slug: string): Promise<PruneResult> {
  const result: PruneResult = { pruned: [] }
  try {
    const { dir, workspace } = resolveProject(slug)
    const wsPath = workspace.path
    if (await readKeepOldVideos(wsPath)) return { ...result, skipped: 'keepOldVideos' }
    const since = await readPruneSince(wsPath)
    if (!since) return { ...result, skipped: 'no-since' }
    await assertWorkspaceWritable(wsPath)
    const [versions, upload] = await Promise.all([listVersions(slug), readUploadDesignation(dir)])
    const inputs: PruneVersionInput[] = []
    for (const m of versions) {
      let names: string[] = []
      try { names = await readdir(versionDir(slug, m.version)) } catch {}
      inputs.push({ version: m.version, created: m.created, files: names.filter(isPrunableVideo), pruned: existsSync(join(versionDir(slug, m.version), PRUNED_FILE)) })
    }
    const machine = proposalMachine()
    for (const t of pickPrunable({ keepOldVideos: false, since, uploadVersion: upload?.version ?? null, versions: inputs })) {
      try {
        const vdir = versionDir(slug, t.version)
        if (t.writeMarker) {
          const marker = { schema: 1, at: new Date().toISOString(), files: t.files, by: machine.slice(0, 64) }
          assertValid('pruned', marker, `v${t.version} pruned.json`)
          await writeJsonNew(join(vdir, PRUNED_FILE), marker) // 지우기 전에 먼저
        }
        const done: string[] = []
        for (const f of t.files) { await rm(join(vdir, f), { force: true }); done.push(f) }
        result.pruned.push({ version: t.version, files: done })
        await logActivity(wsPath, { action: 'prune', project: slug, version: t.version, summary: `v${t.version} 지난 영상 정리 (${done.join(', ')})` })
      } catch (e) {
        process.stderr.write(`clipment: v${t.version} 지난 영상 정리 실패(게시는 완료됨): ${e instanceof Error ? e.message : e}\n`)
      }
    }
  } catch (e) {
    process.stderr.write(`clipment: 지난 영상 정리 실패(게시는 완료됨): ${e instanceof Error ? e.message : e}\n`)
    result.skipped = 'error'
  }
  return result
}
