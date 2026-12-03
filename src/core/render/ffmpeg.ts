// 타임라인 렌더러 — ffmpeg (SPEC §21.7). 타임라인을 해석 없이 그대로 filtergraph 로 옮긴다.
// 지원하지 못하는 kind·필드·effect·keyframes 는 조용히 버리지 않고 unsupported 로 보고한다(렌더는 그 부분을 빼고 계속).
// 계획 만들기(buildRenderPlan)는 순수 함수 — ffmpeg 없이 시험할 수 있다. 글자는 PNG(text.ts)로 그려 이미지처럼 겹친다.
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { bin, run } from '../media.ts'
import { AUDIO_KINDS, effectiveSpeed, round3, timelineDuration, type EditItem, type EditTimeline, type EditTrack } from '../edit/model.ts'
import { parseColor, type TextRasterizer } from './text.ts'

export interface Unsupported { item?: string; track?: string; field?: string; effect?: string; kind?: string; reason: string }

/** 이 렌더러가 아는 것 (renderer.json 의 kinds·fields·effects 로도 쓴다) */
export const FFMPEG_CAPS = {
  renderer: 'ffmpeg',
  kinds: ['video', 'overlay', 'image', 'text', 'color', 'audio', 'narration', 'music', 'sfx'],
  timelineFields: ['canvas', 'duration', 'tracks', 'meta'],
  canvasFields: ['width', 'height', 'fps', 'background'],
  trackFields: ['id', 'kind', 'name', 'muted', 'hidden', 'locked', 'volume', 'items', 'meta'],
  itemFields: ['id', 'kind', 'src', 'name', 'start', 'end', 'sourceIn', 'sourceOut', 'speed', 'volume', 'fadeIn', 'fadeOut', 'fit', 'transform', 'text', 'style', 'effects', 'muted', 'hidden', 'locked', 'role', 'note', 'meta'],
  transformFields: ['x', 'y', 'scale', 'rotation', 'opacity', 'crop'],
  styleFields: ['preset', 'font', 'size', 'weight', 'color', 'background', 'stroke', 'align', 'maxWidth'],
  effects: ['blur', 'color', 'grayscale'],
} as const

/** renderer.json 의 fields (점 경로 목록) */
export function capabilityFields(): string[] {
  const c = FFMPEG_CAPS
  return [
    ...c.itemFields.filter(f => !['id', 'kind', 'transform', 'style', 'effects'].includes(f)),
    ...c.transformFields.map(f => `transform.${f}`), ...c.styleFields.map(f => `style.${f}`),
    ...c.trackFields.filter(f => !['id', 'items'].includes(f)).map(f => `track.${f}`),
    ...c.canvasFields.map(f => `canvas.${f}`), 'duration',
  ]
}

const VISUAL = ['video', 'overlay', 'image', 'text', 'color']
const isAudioKind = (k: string) => (AUDIO_KINDS as readonly string[]).includes(k)
const needsSrc = (k: string) => k === 'video' || k === 'overlay' || k === 'image' || isAudioKind(k)
const obj = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : {})
const num = (v: unknown, d: number) => (typeof v === 'number' && Number.isFinite(v) ? v : d)
const unknownKeys = (o: unknown, known: readonly string[]) => Object.keys(obj(o)).filter(k => !known.includes(k))

/** 지원 여부만 검사 (파일·ffmpeg 없이). text=false 면 글자 항목은 지원 안 함 */
export function checkSupport(tl: EditTimeline, o: { text: boolean }): Unsupported[] {
  const out: Unsupported[] = []
  const c = FFMPEG_CAPS
  for (const k of unknownKeys(tl, c.timelineFields)) out.push({ field: k, reason: '모르는 타임라인 필드 (렌더에 반영 안 함)' })
  for (const k of unknownKeys(tl.canvas, c.canvasFields)) out.push({ field: `canvas.${k}`, reason: '모르는 canvas 필드' })
  for (const t of tl.tracks) {
    for (const k of unknownKeys(t, c.trackFields)) out.push({ track: t.id, field: k, reason: '모르는 트랙 필드' })
    if (t.hidden) continue
    for (const it of t.items) {
      if (it.hidden) continue
      if (!(c.kinds as readonly string[]).includes(it.kind)) { out.push({ item: it.id, kind: it.kind, reason: `이 렌더러가 모르는 종류(${it.kind}) — 항목을 뺌` }); continue }
      if (it.kind === 'text' && !o.text) { out.push({ item: it.id, kind: 'text', reason: '이 컴퓨터에서 글자를 그릴 수 없음 — 항목을 뺌' }); continue }
      if (needsSrc(it.kind) && typeof it.src !== 'string') { out.push({ item: it.id, field: 'src', reason: '리소스(src)가 없음 — 항목을 뺌' }); continue }
      for (const k of unknownKeys(it, c.itemFields)) {
        if (k === 'keyframes') { if (Object.keys(obj(it.keyframes)).length) out.push({ item: it.id, field: 'keyframes', reason: '키프레임은 아직 지원하지 않음 (키프레임 없이 고정 값으로 렌더)' }) }
        else out.push({ item: it.id, field: k, reason: '모르는 필드 (렌더에 반영 안 함)' })
      }
      for (const k of unknownKeys(it.transform, c.transformFields)) out.push({ item: it.id, field: `transform.${k}`, reason: '모르는 transform 필드' })
      for (const k of unknownKeys(it.style, c.styleFields)) out.push({ item: it.id, field: `style.${k}`, reason: '모르는 style 필드' })
      if (it.fit !== undefined && !['contain', 'cover', 'fill', 'none'].includes(String(it.fit))) out.push({ item: it.id, field: 'fit', reason: `모르는 fit(${String(it.fit)}) — contain 으로 렌더` })
      for (const e of Array.isArray(it.effects) ? it.effects : []) {
        if (e?.enabled === false) continue
        if (!(c.effects as readonly string[]).includes(e?.type)) out.push({ item: it.id, effect: String(e?.type), reason: '이 렌더러가 모르는 효과 — 빼고 렌더' })
      }
    }
  }
  return out
}

export interface MediaInfo { path: string; width: number; height: number; hasVideo: boolean; hasAudio: boolean; duration: number }
export interface TextImage { path: string; width: number; height: number }

export interface RenderPlan {
  args: string[]; filter: string; width: number; height: number; fps: number; duration: number
  unsupported: Unsupported[]
  /** 실제로 렌더에 쓴 항목 id (§19 items 파생용) */
  used: string[]
}

const even = (n: number) => Math.max(2, Math.round(n / 2) * 2)
const f3 = (n: number) => String(round3(n))
function ffColor(hex: unknown, d = '#000000'): string {
  const [r, g, b, a] = parseColor(hex, parseColor(d, [0, 0, 0, 1]))
  const h = (x: number) => Math.round(x * 255).toString(16).padStart(2, '0')
  return `0x${h(r)}${h(g)}${h(b)}@${round3(a)}`
}
/** atempo 는 0.5~2 사이만 → 곱으로 나눈다 */
export function atempoChain(speed: number): string[] {
  const out: string[] = []
  let s = speed
  while (s > 2) { out.push('atempo=2'); s /= 2 }
  while (s < 0.5) { out.push('atempo=0.5'); s /= 0.5 }
  if (Math.abs(s - 1) > 1e-6) out.push(`atempo=${round3(s)}`)
  return out
}

/**
 * 타임라인 → ffmpeg 인자 (출력 파일 경로 제외). media: 리소스 id → 실물 정보, texts: 글자 항목 id → PNG.
 * scale: 미리보기용 축소 비율(1 = canvas 그대로).
 */
export function buildRenderPlan(
  tl: EditTimeline, media: Map<string, MediaInfo>, texts: Map<string, TextImage>,
  o: {
    scale?: number; mode?: 'preview' | 'final'; textSupported?: boolean
    /** 한 프레임만 JPEG 로 (§22.2 영상 없는 버전의 프레임) — 소리 없음, 출력은 pipe:1 */
    still?: boolean
    /** 마지막 영상에 덧붙일 필터 (예: 영역 drawbox) */
    postFilter?: string | null
  } = {},
): RenderPlan {
  const k = o.scale ?? 1
  const W = even(tl.canvas.width * k), H = even(tl.canvas.height * k)
  const F = Math.min(120, Math.max(1, tl.canvas.fps))
  const D = round3(timelineDuration(tl))
  const unsupported = checkSupport(tl, { text: o.textSupported ?? true })
  const skip = new Set(unsupported.filter(u => u.item && (u.kind || u.field === 'src')).map(u => u.item!))
  const inputs: string[][] = []
  const chains: string[] = [`color=c=${ffColor(tl.canvas.background)}:s=${W}x${H}:r=${F}:d=${f3(D)}[base0]`]
  const audio: string[] = []
  const used: string[] = []
  let cur = 'base0', n = 0
  if (!(D > 0)) throw new Error('타임라인 길이가 0 입니다 (항목이 없거나 duration 이 없음)')

  const items: { t: EditTrack; it: EditItem }[] = []
  for (const t of tl.tracks) if (!t.hidden) for (const it of t.items) if (!it.hidden && !skip.has(it.id)) items.push({ t, it })

  for (const { t, it } of items) {
    if (it.start >= D) continue
    const dur = round3(Math.min(it.end, D) - it.start)
    if (!(dur > 0)) continue
    const speed = effectiveSpeed(it)
    const sIn = Math.max(0, num(it.sourceIn, 0))
    const visual = VISUAL.includes(it.kind)
    let m: MediaInfo | undefined
    if (typeof it.src === 'string') {
      m = media.get(it.src)
      if (!m) { unsupported.push({ item: it.id, field: 'src', reason: `리소스 ${it.src} 의 파일이 없음(또는 내려받는 중) — 항목을 뺌` }); continue }
    }
    let txt: TextImage | undefined
    if (it.kind === 'text') {
      txt = texts.get(it.id)
      if (!txt) { if (String(it.text ?? '').trim()) unsupported.push({ item: it.id, kind: 'text', reason: '글자 이미지를 만들지 못함 — 항목을 뺌' }); continue }
    }
    const vol = (it.muted || t.muted) ? 0 : num(it.volume, 1) * num(t.volume, 1)
    const fi = Math.min(num(it.fadeIn, 0), dur), fo = Math.min(num(it.fadeOut, 0), dur)
    let inIdx = -1
    const addInput = (args: string[]) => { inputs.push(args); return inputs.length - 1 }
    let didUse = false

    // ---- 화면 ----
    if (visual && (it.kind !== 'video' && it.kind !== 'overlay' || m?.hasVideo)) {
      const vk = `v${n}`
      let src: string
      let sw: number, sh: number
      const f: string[] = []
      if (it.kind === 'color') {
        sw = W; sh = H
        // 색 = style.color, 없으면 항목 color(옛 쓰기), 둘 다 없거나 해석 못 하면 검정 (§21.2, 1.18 명시 — 앱과 같음)
        const st = obj(it.style)
        src = `color=c=${ffColor(typeof st.color === 'string' ? st.color : (it as Record<string, unknown>).color, '#000000')}:s=${W}x${H}:r=${F}:d=${f3(dur)}`
        f.push('format=rgba') // 알파(반투명 색)를 잃지 않게 바로 rgba 로
      } else if (it.kind === 'text') {
        inIdx = addInput(['-loop', '1', '-framerate', String(F), '-t', f3(dur), '-i', txt!.path])
        src = `[${inIdx}:v]`; sw = txt!.width; sh = txt!.height
        f.push('setpts=PTS-STARTPTS')
      } else if (it.kind === 'image') {
        inIdx = addInput(['-loop', '1', '-framerate', String(F), '-t', f3(dur), '-i', m!.path])
        src = `[${inIdx}:v]`; sw = m!.width; sh = m!.height
        f.push('setpts=PTS-STARTPTS')
      } else {
        inIdx = addInput(['-ss', f3(sIn), '-t', f3(dur * speed), '-i', m!.path])
        src = `[${inIdx}:v]`; sw = m!.width; sh = m!.height
        f.push(`setpts=(PTS-STARTPTS)/${round3(speed)}`, `fps=${F}`)
      }
      const tr = obj(it.transform)
      const crop = obj(tr.crop)
      let cw = sw, ch = sh
      if (tr.crop && ['x', 'y', 'w', 'h'].every(key => typeof crop[key] === 'number')) {
        cw = Math.max(2, Math.round(sw * (crop.w as number))); ch = Math.max(2, Math.round(sh * (crop.h as number)))
        f.push(`crop=w=${cw}:h=${ch}:x=${Math.round(sw * (crop.x as number))}:y=${Math.round(sh * (crop.y as number))}`)
      }
      const fit = it.kind === 'text' ? 'native' : it.kind === 'color' ? 'fill' : String(it.fit ?? 'contain')
      const sc = num(tr.scale, 1)
      let sx: number, sy: number
      if (fit === 'native') { sx = sy = 1 } // 글자 PNG 는 이미 출력 크기로 그렸다
      else if (fit === 'none') { sx = sy = k }
      else if (fit === 'fill') { sx = W / cw; sy = H / ch }
      else if (fit === 'cover') { sx = sy = Math.max(W / cw, H / ch) }
      else { sx = sy = Math.min(W / cw, H / ch) }
      const tw = even(cw * sx * sc), th = even(ch * sy * sc)
      if (tw !== cw || th !== ch) f.push(`scale=${tw}:${th}`)
      for (const e of Array.isArray(it.effects) ? it.effects : []) {
        if (!e || e.enabled === false) continue
        const p = obj(e.params)
        if (e.type === 'blur') f.push(`boxblur=${Math.max(1, Math.round(Math.min(1, Math.max(0, num(p.amount, 0.3))) * Math.min(tw, th) / 10))}:1`)
        else if (e.type === 'color') f.push('format=yuva420p', `eq=brightness=${round3(Math.max(-1, Math.min(1, num(p.brightness, 0))))}:contrast=${round3(Math.max(0, Math.min(2, num(p.contrast, 1))))}:saturation=${round3(Math.max(0, Math.min(3, num(p.saturation, 1))))}`)
        else if (e.type === 'grayscale') f.push('format=yuva420p', 'hue=s=0')
      }
      f.push('format=rgba')
      const rot = num(tr.rotation, 0)
      if (rot % 360 !== 0) { const rad = round3((rot * Math.PI) / 180); f.push(`rotate=${rad}:ow='rotw(${rad})':oh='roth(${rad})':c=none`) }
      const op = Math.max(0, Math.min(1, num(tr.opacity, 1)))
      if (op < 1) f.push(`colorchannelmixer=aa=${round3(op)}`)
      if (fi > 0) f.push(`fade=t=in:st=0:d=${f3(fi)}:alpha=1`)
      if (fo > 0) f.push(`fade=t=out:st=${f3(dur - fo)}:d=${f3(fo)}:alpha=1`)
      f.push(`setpts=PTS+${f3(it.start)}/TB`)
      chains.push(`${src}${src.startsWith('[') ? '' : ','}${f.join(',')}[${vk}]`)
      const cx = round3(num(tr.x, 0.5) * W), cy = round3(num(tr.y, 0.5) * H)
      const nxt = `base${n + 1}`
      chains.push(`[${cur}][${vk}]overlay=x='${cx}-overlay_w/2':y='${cy}-overlay_h/2':eof_action=pass:enable='between(t,${f3(it.start)},${f3(it.start + dur)})'[${nxt}]`)
      cur = nxt; n++; didUse = true
    }

    // ---- 소리 ----
    const audible = !o.still && vol > 0 && m?.hasAudio && (isAudioKind(it.kind) || it.kind === 'video' || it.kind === 'overlay')
    if (audible) {
      if (inIdx < 0) inIdx = addInput(['-ss', f3(sIn), '-t', f3(dur * speed), '-i', m!.path])
      const a: string[] = ['asetpts=PTS-STARTPTS', ...atempoChain(speed), 'aresample=48000', 'aformat=sample_fmts=fltp:channel_layouts=stereo', `volume=${round3(vol)}`]
      if (fi > 0) a.push(`afade=t=in:st=0:d=${f3(fi)}`)
      if (fo > 0) a.push(`afade=t=out:st=${f3(dur - fo)}:d=${f3(fo)}`)
      a.push(`atrim=duration=${f3(dur)}`)
      if (it.start > 0) a.push(`adelay=${Math.round(it.start * 1000)}:all=1`)
      const ak = `a${audio.length}`
      chains.push(`[${inIdx}:a]${a.join(',')}[${ak}]`)
      audio.push(ak); didUse = true
    } else if (!o.still && isAudioKind(it.kind) && m && !m.hasAudio) {
      unsupported.push({ item: it.id, field: 'src', reason: '리소스에 소리 트랙이 없음' })
    }
    if (didUse) used.push(it.id)
  }

  chains.push(`[${cur}]trim=duration=${f3(D)},setpts=PTS-STARTPTS,format=yuv420p${o.postFilter ? `,${o.postFilter}` : ''}[vout]`)
  if (o.still) {
    const filter = chains.join(';\n')
    const args = ['-y', '-v', 'error', ...inputs.flat(), '-filter_complex', filter, '-map', '[vout]', '-frames:v', '1', '-q:v', '3', '-f', 'image2pipe', '-vcodec', 'mjpeg']
    return { args, filter, width: W, height: H, fps: F, duration: D, unsupported, used }
  }
  if (audio.length === 0) chains.push(`anullsrc=r=48000:cl=stereo,atrim=duration=${f3(D)}[aout]`)
  else if (audio.length === 1) chains.push(`[${audio[0]}]apad,atrim=duration=${f3(D)}[aout]`)
  else chains.push(`${audio.map(a => `[${a}]`).join('')}amix=inputs=${audio.length}:duration=longest:normalize=0,apad,atrim=duration=${f3(D)}[aout]`)

  const filter = chains.join(';\n')
  const final = o.mode === 'final'
  const args = [
    '-y', '-v', 'error', ...inputs.flat(),
    '-filter_complex', filter, '-map', '[vout]', '-map', '[aout]',
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-preset', final ? 'fast' : 'veryfast', '-crf', final ? '20' : '28',
    '-r', String(F), '-c:a', 'aac', '-b:a', final ? '192k' : '128k', '-t', f3(D), '-movflags', '+faststart',
  ]
  return { args, filter, width: W, height: H, fps: F, duration: D, unsupported, used }
}

/** ffprobe 로 리소스 실물 정보 (회전 적용 후 표시 크기, 소리·화면 유무) */
export async function probeMedia(path: string): Promise<MediaInfo> {
  const r = await run(bin('ffprobe'), ['-v', 'error', '-print_format', 'json', '-show_streams', '-show_format', path])
  if (r.code !== 0) throw new Error(`ffprobe 실패: ${r.err}`)
  const j = JSON.parse(r.out.toString('utf8'))
  const streams: any[] = j.streams ?? []
  const v = streams.find(s => s.codec_type === 'video' && s.disposition?.attached_pic !== 1)
  const a = streams.find(s => s.codec_type === 'audio')
  let rotation = 0
  for (const sd of v?.side_data_list ?? []) if (typeof sd.rotation === 'number') rotation = sd.rotation
  if (!rotation && v?.tags?.rotate) rotation = Number(v.tags.rotate) || 0
  const swap = Math.abs(Math.round(rotation)) % 180 === 90
  return {
    path, hasVideo: !!v, hasAudio: !!a,
    width: v ? (swap ? v.height : v.width) : 0, height: v ? (swap ? v.width : v.height) : 0,
    duration: Number(j.format?.duration ?? v?.duration ?? a?.duration ?? 0) || 0,
  }
}

/** 글자 항목 → TextSpec (출력 크기 px 기준) */
export function textSpecFor(it: EditItem, W: number, H: number) {
  const st = obj(it.style)
  const size = Math.max(4, Math.round(Math.min(1, num(st.size, 0.05)) * H))
  const stroke = obj(st.stroke)
  return {
    text: String(it.text ?? ''), size, bold: st.weight === 'bold',
    ...(typeof st.font === 'string' && st.font ? { font: st.font } : {}),
    color: parseColor(st.color, [1, 1, 1, 1]),
    ...(typeof st.background === 'string' ? { background: parseColor(st.background, [0, 0, 0, 0.5]) } : {}),
    ...(st.stroke ? { stroke: { color: parseColor(stroke.color, [0, 0, 0, 1]), width: Math.max(0, Math.min(1, num(stroke.width, 0.08))) } } : {}),
    align: (st.align === 'left' || st.align === 'right' ? st.align : 'center') as 'left' | 'center' | 'right',
    maxWidth: Math.max(8, Math.round(Math.min(1, num(st.maxWidth, 0.9)) * W)),
    pad: Math.round(size * (st.background ? 0.35 : 0.15)),
  }
}

export interface RenderResult { out: string; duration: number; width: number; height: number; unsupported: Unsupported[]; used: string[] }

type RenderInputs = { resolve: (rid: string) => string | null; rasterizer: TextRasterizer | null; probe?: (p: string) => Promise<MediaInfo> }

/** 리소스 실물 정보와 글자 PNG 준비 (렌더·프레임 공용). work 폴더에 PNG 를 만든다 */
async function prepareInputs(tl: EditTimeline, W: number, H: number, work: string, o: RenderInputs) {
  const media = new Map<string, MediaInfo>()
  const probe = o.probe ?? probeMedia
  const failed: Unsupported[] = []
  for (const t of tl.tracks) for (const it of t.items) {
    if (typeof it.src !== 'string' || media.has(it.src)) continue
    const p = o.resolve(it.src)
    if (!p) continue
    try { media.set(it.src, await probe(p)) } catch (e) { failed.push({ item: it.id, field: 'src', reason: `리소스를 읽지 못함: ${(e as Error).message.slice(0, 200)}` }) }
  }
  const texts = new Map<string, TextImage>()
  if (o.rasterizer) {
    for (const t of tl.tracks) for (const it of t.items) {
      if (it.kind !== 'text' || it.hidden || t.hidden || !String(it.text ?? '').trim()) continue
      const png = join(work, `text-${texts.size}.png`)
      try { const sz = await o.rasterizer(textSpecFor(it, W, H), png); texts.set(it.id, { path: png, ...sz }) } catch (e) {
        failed.push({ item: it.id, kind: 'text', reason: `글자 이미지 실패: ${(e as Error).message.slice(0, 200)}` })
      }
    }
  }
  return { media, texts, failed }
}

/** 같은 항목의 같은 이유는 한 번만 */
function dedupe(list: Unsupported[]): Unsupported[] {
  const seen = new Set<string>()
  return list.filter(u => { const key = JSON.stringify(u); if (seen.has(key)) return false; seen.add(key); return true })
}

/**
 * 렌더 실행. resolve: 리소스 id → 실물 경로(없으면 null). rasterizer 가 없으면 글자 항목은 지원 안 함.
 * mode=preview 면 긴 변 960px 로 줄여 빠르게, final 이면 canvas 크기 그대로. longEdge 를 주면 그 긴 변으로 줄인다(키우지 않음, 내보내기 화질 §22.3).
 */
export async function renderTimelineFile(
  tl: EditTimeline, out: string,
  o: RenderInputs & { mode?: 'preview' | 'final'; longEdge?: number },
): Promise<RenderResult> {
  const mode = o.mode ?? 'final'
  const edge = o.longEdge ?? (mode === 'preview' ? 960 : 0)
  const scale = edge > 0 ? Math.min(1, edge / Math.max(tl.canvas.width, tl.canvas.height)) : 1
  const W = even(tl.canvas.width * scale), H = even(tl.canvas.height * scale)
  const work = await mkdtemp(join(tmpdir(), 'clipment-render-'))
  try {
    const { media, texts, failed } = await prepareInputs(tl, W, H, work, o)
    const plan = buildRenderPlan(tl, media, texts, { scale, mode, textSupported: !!o.rasterizer })
    const r = await run(bin('ffmpeg'), [...plan.args, out])
    if (r.code !== 0) throw new Error(`ffmpeg 렌더 실패: ${r.err.slice(-1500)}`)
    return { out, duration: plan.duration, width: plan.width, height: plan.height, unsupported: dedupe([...failed, ...plan.unsupported]), used: plan.used }
  } finally { await rm(work, { recursive: true, force: true }) }
}

/**
 * t 초 한 프레임만 보는 작은 타임라인 (§22.2, 순수 함수). 그 시각에 보이는 화면 항목만 남기고 길이를 프레임 몇 개로 줄인다.
 * 원본 위치(sourceIn)는 배속을 반영해 옮기고, 페이드는 그 시각의 불투명도로 바꾼다. 소리 항목은 뺀다.
 */
export function frameTimeline(tl: EditTimeline, t: number): { timeline: EditTimeline; at: number } {
  const D = timelineDuration(tl)
  const F = Math.min(120, Math.max(1, tl.canvas.fps))
  const at = round3(Math.max(0, Math.min(t, D > 0 ? D - 1 / F : t)))
  const win = round3(Math.max(2 / F, 0.05))
  const tracks: EditTrack[] = tl.tracks.map(tr => {
    const items: EditItem[] = []
    if (!tr.hidden) for (const it of tr.items) {
      if (it.hidden || isAudioKind(it.kind) || !(it.start <= at && at < it.end)) continue
      const lt = at - it.start, dur = it.end - it.start
      const c: EditItem = JSON.parse(JSON.stringify(it))
      if (typeof it.src === 'string') {
        const speed = effectiveSpeed(it)
        c.sourceIn = round3(Math.max(0, num(it.sourceIn, 0)) + lt * speed)
        c.speed = speed
      }
      delete c.sourceOut
      const fi = Math.min(num(it.fadeIn, 0), dur), fo = Math.min(num(it.fadeOut, 0), dur)
      let f = 1
      if (fi > 0 && lt < fi) f = Math.min(f, lt / fi)
      if (fo > 0 && lt > dur - fo) f = Math.min(f, (dur - lt) / fo)
      delete c.fadeIn; delete c.fadeOut
      if (f < 1) c.transform = { ...obj(it.transform), opacity: round3(Math.max(0, f) * Math.max(0, Math.min(1, num(obj(it.transform).opacity, 1)))) }
      c.start = 0; c.end = win
      items.push(c)
    }
    return { ...tr, items }
  })
  return { timeline: { ...tl, duration: win, tracks }, at }
}

/** 타임라인의 t 초 한 프레임을 JPEG 로 합성 (영상 없는 버전의 get_frame, §22.2). 전체 렌더 없이 그 시각만 */
export async function renderTimelineFrame(
  tl: EditTimeline, t: number,
  o: RenderInputs & { postFilter?: (width: number, height: number) => string | null; longEdge?: number },
): Promise<{ jpg: Buffer; at: number; width: number; height: number; unsupported: Unsupported[] }> {
  const { timeline, at } = frameTimeline(tl, t)
  const edge = o.longEdge ?? 0
  const scale = edge > 0 ? Math.min(1, edge / Math.max(tl.canvas.width, tl.canvas.height)) : 1
  const W = even(tl.canvas.width * scale), H = even(tl.canvas.height * scale)
  const work = await mkdtemp(join(tmpdir(), 'clipment-frame-'))
  try {
    const { media, texts, failed } = await prepareInputs(timeline, W, H, work, o)
    const plan = buildRenderPlan(timeline, media, texts, { scale, textSupported: !!o.rasterizer, still: true, postFilter: o.postFilter?.(W, H) ?? null })
    const r = await run(bin('ffmpeg'), [...plan.args, 'pipe:1'])
    if (r.code !== 0 || r.out.length === 0) throw new Error(`프레임 합성 실패: ${r.err.slice(-1500)}`)
    return { jpg: r.out, at, width: W, height: H, unsupported: dedupe([...failed, ...plan.unsupported]) }
  } finally { await rm(work, { recursive: true, force: true }) }
}
