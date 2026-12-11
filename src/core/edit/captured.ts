// 원본 촬영 시각 (SPEC §21.6 captured, 1.19): 원본 메타데이터에서만 읽는다. 모르면 undefined — 파일 수정·생성 시각은 쓰지 않는다(지어내지 않음).
// 영상·소리: ffprobe 태그 com.apple.quicktime.creationdate → format creation_time → stream creation_time
// 사진: EXIF DateTimeOriginal(+ OffsetTimeOriginal, 없으면 이 컴퓨터 시간대 — 폰과 같은 규칙). exiftool 이 있으면 그것, 없으면 맥 ImageIO(osascript JXA)
import { existsSync } from '../nfs.ts'
import { bin, run } from '../media.ts'
import { whichBin } from '../platform.ts'

export type CaptureReader = (file: string, kind: string) => Promise<string | undefined>

/** 1971 년 전(0 으로 채운 값 등)은 모르는 것으로 본다 */
const plausible = (d: Date) => Number.isFinite(d.getTime()) && d.getUTCFullYear() >= 1971 && d.getTime() <= Date.now() + 2 * 86400_000

/** 메타데이터 날짜 문자열 → ISO(UTC, 밀리초). "2026-11-29T10:30:00+0900"·"…Z"·"2026-11-29 10:30:00 +0900" 등. 해석 못 하면 undefined */
export function parseMetaDate(s: unknown): string | undefined {
  if (typeof s !== 'string') return undefined
  const m = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2}):(\d{2})(\.\d+)?\s*(Z|[+-]\d{2}:?\d{2})?$/.exec(s.trim())
  if (!m) return undefined
  const frac = m[7] ? m[7].slice(0, 4).padEnd(4, '0') : '.000'
  let tz = m[8] ?? 'Z'
  if (tz !== 'Z' && !tz.includes(':')) tz = `${tz.slice(0, 3)}:${tz.slice(3)}`
  // 시간대가 없는 값은 UTC 로 본다 (ffmpeg creation_time 은 UTC)
  const d = new Date(`${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:${m[6]}${frac}${tz}`)
  return plausible(d) ? d.toISOString() : undefined
}

/** EXIF "yyyy:MM:dd HH:mm:ss" + OffsetTimeOriginal("+09:00") → ISO. 오프셋이 없으면 이 컴퓨터 시간대 */
export function parseExifDate(s: unknown, offset?: unknown): string | undefined {
  if (typeof s !== 'string') return undefined
  const m = /^(\d{4}):(\d{2}):(\d{2}) (\d{2}):(\d{2}):(\d{2})/.exec(s.trim())
  if (!m) return undefined
  const [y, mo, d, h, mi, se] = m.slice(1).map(Number) as [number, number, number, number, number, number]
  let date: Date
  const o = typeof offset === 'string' ? /^([+-])(\d{2}):(\d{2})$/.exec(offset.trim()) : null
  if (o) {
    const mins = (o[1] === '-' ? -1 : 1) * (Number(o[2]) * 60 + Number(o[3]))
    date = new Date(Date.UTC(y, mo - 1, d, h, mi, se) - mins * 60_000)
  } else date = new Date(y, mo - 1, d, h, mi, se)
  return plausible(date) ? date.toISOString() : undefined
}

/** ffprobe JSON(format·streams tags) → 촬영 시각 */
export function capturedFromProbe(j: any): string | undefined {
  const lower = (t: unknown) => Object.fromEntries(Object.entries(t && typeof t === 'object' ? t as Record<string, unknown> : {}).map(([k, v]) => [k.toLowerCase(), v]))
  const fmt = lower(j?.format?.tags)
  const streams = (Array.isArray(j?.streams) ? j.streams : []).map((s: any) => lower(s?.tags))
  for (const key of ['com.apple.quicktime.creationdate', 'creation_time']) {
    for (const tags of [fmt, ...streams]) { const v = parseMetaDate(tags[key]); if (v) return v }
  }
  return undefined
}

async function mediaCaptured(file: string): Promise<string | undefined> {
  const r = await run(bin('ffprobe'), ['-v', 'error', '-print_format', 'json', '-show_entries', 'format_tags:stream_tags', file])
  if (r.code !== 0) return undefined
  try { return capturedFromProbe(JSON.parse(r.out.toString('utf8'))) } catch { return undefined }
}

const JXA_EXIF = `ObjC.import('Foundation'); ObjC.import('ImageIO')
function run(argv) {
  const src = $.CGImageSourceCreateWithURL($.NSURL.fileURLWithPath(argv[0]), $())
  if (!src) return '{}'
  const p = ObjC.castRefToObject($.CGImageSourceCopyPropertiesAtIndex(src, 0, $()))
  if (!p || p.isNil()) return '{}'
  const ex = p.objectForKey('{Exif}')
  if (!ex || ex.isNil()) return '{}'
  const g = k => { const v = ex.objectForKey(k); return v && !v.isNil() ? ObjC.unwrap(v) : undefined }
  return JSON.stringify({ date: g('DateTimeOriginal'), offset: g('OffsetTimeOriginal') })
}`

async function imageCaptured(file: string): Promise<string | undefined> {
  const exiftool = whichBin('exiftool')
  if (exiftool) {
    const r = await run(exiftool, ['-j', '-DateTimeOriginal', '-OffsetTimeOriginal', file]).catch(() => null)
    if (r && r.code === 0) {
      try { const j = JSON.parse(r.out.toString('utf8'))[0] ?? {}; return parseExifDate(j.DateTimeOriginal, j.OffsetTimeOriginal) } catch { /* 아래로 */ }
    }
  }
  const osa = '/usr/bin/osascript'
  if (process.platform !== 'darwin' || !existsSync(osa)) return undefined
  const r = await run(osa, ['-l', 'JavaScript', '-e', JXA_EXIF, file]).catch(() => null)
  if (!r || r.code !== 0) return undefined
  try { const j = JSON.parse(r.out.toString('utf8').trim() || '{}'); return parseExifDate(j.date, j.offset) } catch { return undefined }
}

/** 원본 파일의 촬영 시각(ISO). 모르면 undefined */
export const readCaptured: CaptureReader = async (file, kind) => {
  try {
    if (kind === 'image') return await imageCaptured(file)
    if (kind === 'video' || kind === 'audio') return await mediaCaptured(file)
  } catch { /* 모름 */ }
  return undefined
}
