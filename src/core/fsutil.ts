import { spawn } from 'node:child_process'
import { existsSync } from './nfs.ts'
import { mkdir, open, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { assertValidFile } from './validate.ts'

/** iCloud 자리표시자 내려받기 요청. 테스트에서 교체 가능. */
export type Downloader = (path: string) => void
let downloader: Downloader = path => {
  try {
    const p = spawn('brctl', ['download', path], { stdio: 'ignore', detached: true })
    p.on('error', () => {})
    p.unref()
  } catch {}
}
export function setDownloader(d: Downloader | null) {
  downloader = d ?? (() => {})
}

/** `.name.icloud` -> `name` (아니면 null) */
export function placeholderTarget(entry: string): string | null {
  if (entry.startsWith('.') && entry.endsWith('.icloud') && entry.length > '..icloud'.length) {
    return entry.slice(1, -'.icloud'.length)
  }
  return null
}

/** 같은 폴더에 .name.tmp 로 쓰고 rename. 이미 있으면 덮어쓰지 않고 실패(불변 규칙). */
export async function atomicWriteNew(path: string, data: string | Uint8Array): Promise<void> {
  assertValidFile(path, data) // 스키마에 안 맞는 계약 파일은 쓰지 않는다 (SPEC §18)
  if (existsSync(path)) throw new Error(`이미 존재(불변 파일): ${path}`)
  await mkdir(dirname(path), { recursive: true })
  const tmp = join(dirname(path), `.${basename(path)}.tmp`)
  await writeFile(tmp, data, { flag: 'w' })
  try {
    await rename(tmp, path)
  } catch (e) {
    await rm(tmp, { force: true })
    throw e
  }
}

/** 고쳐 쓰는 파일용: 같은 폴더에 .name.tmp 로 쓰고 rename 으로 덮어쓴다 (읽는 쪽은 옛 것 또는 새 것만 본다). */
export async function atomicWriteReplace(path: string, data: string | Uint8Array): Promise<void> {
  assertValidFile(path, data, existsSync(path) ? await readFile(path, 'utf8').catch(() => null) : null)
  await mkdir(dirname(path), { recursive: true })
  const tmp = join(dirname(path), `.${basename(path)}.tmp`)
  await writeFile(tmp, data, { flag: 'w' })
  try {
    await rename(tmp, path)
  } catch (e) {
    await rm(tmp, { force: true })
    throw e
  }
}

/**
 * 주기적으로 고쳐 쓰는 작은 파일(§20 상태·렌더러 능력·버전 파일)을 제자리에서 덮어쓴다.
 * .tmp → rename 은 구글 드라이브에서 "옛 파일 휴지통 + 새 id 파일"이 되어, 파일 id 로 읽는 폰이 옛 사본에 머물 수 있다.
 * 검증은 atomicWriteReplace 와 같다(이전 내용 기준). 파일을 먼저 비우지 않고 앞에서부터 한 번에 쓴 뒤 길이를 맞춘다.
 * 없으면 폴더를 만들고 새로 만든다. skipUnchanged 면 현재 내용과 바이트가 같을 때 쓰지 않는다.
 * 썼으면 true, 건너뛰었으면 false.
 */
export async function writeInPlace(path: string, data: string | Uint8Array, opts: { skipUnchanged?: boolean } = {}): Promise<boolean> {
  const prev: Buffer | null = existsSync(path) ? await readFile(path).catch(() => null) : null
  assertValidFile(path, data, prev ? prev.toString('utf8') : null)
  const buf = typeof data === 'string' ? Buffer.from(data, 'utf8') : Buffer.from(data)
  if (opts.skipUnchanged && prev && prev.equals(buf)) return false
  let fh
  try {
    fh = await open(path, 'r+')
  } catch (e: any) {
    if (e?.code !== 'ENOENT') throw e
    await mkdir(dirname(path), { recursive: true })
    fh = await open(path, 'w')
  }
  try {
    await fh.write(buf, 0, buf.length, 0)
    await fh.truncate(buf.length)
  } finally {
    await fh.close()
  }
  return true
}

export async function writeJsonNew(path: string, obj: unknown): Promise<void> {
  await atomicWriteNew(path, JSON.stringify(obj, null, 2) + '\n')
}

/**
 * 폴더의 *.json 파일 이름(확장자 제거)을 나열.
 * 점으로 시작하는 임시파일은 무시, iCloud 자리표시자는 내려받기 요청 후 건너뜀.
 */
export async function listJsonStems(dir: string): Promise<string[]> {
  let entries: string[]
  try {
    entries = await readdir(dir)
  } catch {
    return []
  }
  return jsonStemsOf(dir, entries)
}

/** 폴더 항목 중 점으로 시작하는 임시 파일은 빼고, iCloud 자리표시자는 내려받기를 요청한 뒤 뺀다. */
export function visibleEntries(dir: string, entries: string[]): string[] {
  const out: string[] = []
  for (const e of entries) {
    const target = placeholderTarget(e)
    if (target) {
      downloader(join(dir, target))
      continue
    }
    if (e.startsWith('.')) continue
    out.push(e)
  }
  return out
}

function jsonStemsOf(dir: string, entries: string[]): string[] {
  return visibleEntries(dir, entries).filter(e => e.endsWith('.json')).map(e => e.slice(0, -'.json'.length))
}

export async function listSubdirs(dir: string): Promise<string[]> {
  try {
    const ents = await readdir(dir, { withFileTypes: true })
    const out: string[] = []
    for (const e of ents) {
      const t = placeholderTarget(e.name)
      if (t) { downloader(join(dir, t)); continue }
      if (e.name.startsWith('.')) continue
      if (e.isDirectory()) out.push(e.name)
    }
    return out
  } catch {
    return []
  }
}

/**
 * 클라우드 파일을 읽다 난 입출력 오류(구글 드라이브 dataless 파일의 EDEADLK, EAGAIN·EIO·ETIMEDOUT 등).
 * "없음"과 구별해야 한다: 코멘트를 못 읽었는데 0개로 보면 요청이 할 일 없이 끝난다.
 */
export class CloudReadError extends Error {
  constructor(readonly path: string, readonly code: string, cause?: unknown) {
    super(`클라우드 파일을 읽지 못했습니다(${code}): ${path} — 구글 드라이브·iCloud 동기화가 끝난 뒤 다시 시도하세요`)
    this.name = 'CloudReadError'
    if (cause !== undefined) (this as any).cause = cause
  }
}
const asCloudError = (path: string, e: any) => new CloudReadError(path, typeof e?.code === 'string' ? e.code : 'EIO', e)

/** 엄격 읽기용 파일 읽기·폴더 나열. 시험에서 입출력 오류를 흉내 내려고 바꿔 끼운다. */
let strictReadFile: (path: string) => Promise<string> = p => readFile(p, 'utf8')
let strictReaddir: (dir: string) => Promise<string[]> = d => readdir(d)
export function setStrictIo(io: { readFile?: (path: string) => Promise<string>; readdir?: (dir: string) => Promise<string[]> } | null) {
  strictReadFile = io?.readFile ?? (p => readFile(p, 'utf8'))
  strictReaddir = io?.readdir ?? (d => readdir(d))
}

/**
 * readJson 의 엄격판(코멘트·답글 읽기용). null 은 없음(ENOENT)·iCloud 자리표시자·JSON 깨짐(동기화 중)일 때만,
 * 그 밖의 입출력 오류는 CloudReadError 로 던진다.
 */
export async function readJsonStrict(path: string): Promise<any | null> {
  const text = await readTextStrict(path)
  if (text === null) return null
  try {
    return JSON.parse(text)
  } catch {
    return null
  }
}

/** 엄격 텍스트 읽기: 없음(ENOENT)·iCloud 자리표시자는 null, 그 밖의 입출력 오류는 CloudReadError */
export async function readTextStrict(path: string): Promise<string | null> {
  const ph = join(dirname(path), `.${basename(path)}.icloud`)
  if (existsSync(ph)) {
    downloader(path)
    return null
  }
  try {
    return await strictReadFile(path)
  } catch (e: any) {
    if (e?.code === 'ENOENT') return null
    throw asCloudError(path, e)
  }
}

/** 엄격 폴더 나열(전체 항목, 거르기 전): 폴더가 없으면 빈 목록, 그 밖의 오류는 CloudReadError */
export async function readdirStrict(dir: string): Promise<string[]> {
  try {
    return await strictReaddir(dir)
  } catch (e: any) {
    if (e?.code === 'ENOENT') return []
    throw asCloudError(dir, e)
  }
}

/** listJsonStems 의 엄격판: 폴더가 없으면(ENOENT) 빈 목록, 그 밖의 오류는 CloudReadError */
export async function listJsonStemsStrict(dir: string): Promise<string[]> {
  return jsonStemsOf(dir, await readdirStrict(dir))
}

/** JSON 읽기. 없거나 깨졌거나(동기화 중) 자리표시자면 null (자리표시자는 내려받기 요청). */
export async function readJson(path: string): Promise<any | null> {
  const bytes = await readBytes(path)
  if (!bytes) return null
  try {
    return JSON.parse(Buffer.from(bytes).toString('utf8'))
  } catch {
    return null
  }
}

/** 바이트 읽기. 없거나 읽기 오류거나 자리표시자면 null (자리표시자는 내려받기 요청). */
export async function readBytes(path: string): Promise<Uint8Array | null> {
  const ph = join(dirname(path), `.${basename(path)}.icloud`)
  if (existsSync(ph)) {
    downloader(path)
    return null
  }
  try {
    return await readFile(path)
  } catch {
    return null
  }
}

/**
 * 구글 드라이브 "스트리밍" 등 온라인 전용 파일은 읽을 때 내려받아진다. 끝까지 읽어 로컬에 실체화한다.
 * (미러링 모드·iCloud 에서는 사실상 일반 읽기)
 */
export async function materialize(path: string): Promise<void> {
  const { createReadStream } = await import('node:fs')
  await new Promise<void>((res, rej) => {
    const s = createReadStream(path)
    s.on('data', () => {}); s.on('end', () => res()); s.on('error', rej)
  })
}

/** 파일이 아직 내려받아지지 않았으면 true (요청도 보냄) */
export function isPlaceholder(path: string): boolean {
  const ph = join(dirname(path), `.${basename(path)}.icloud`)
  if (existsSync(ph)) {
    downloader(path)
    return true
  }
  return false
}
