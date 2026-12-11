// 글자 항목 → 투명 PNG (SPEC §21 text). ffmpeg 빌드에 drawtext 가 없는 경우가 많아 렌더러는 항상 PNG 경로를 쓴다.
// 맥: osascript(JavaScript for Automation) + AppKit 으로 그린다 — 추가 설치(Pillow 등) 없이 모든 맥에서 동작. 다른 OS 는 아직 없음(null).
// 글자는 사용자 데이터: JSON 인자로만 넘기고 스크립트 코드에 끼워 넣지 않는다.
import { spawn } from 'node:child_process'
import { existsSync } from '../nfs.ts'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

export interface TextSpec {
  text: string
  /** 글자 크기 px */
  size: number
  bold: boolean
  font?: string
  /** RGBA 0~1 */
  color: [number, number, number, number]
  background?: [number, number, number, number]
  stroke?: { color: [number, number, number, number]; width: number }
  align: 'left' | 'center' | 'right'
  /** 줄바꿈 폭 px */
  maxWidth: number
  /** 여백 px */
  pad: number
}
export type TextRasterizer = (spec: TextSpec, out: string) => Promise<{ width: number; height: number }>

const JXA = String.raw`ObjC.import('Cocoa');
function col(a){return $.NSColor.colorWithSRGBRedGreenBlueAlpha(a[0],a[1],a[2],a[3]);}
function run(argv){
  var o=JSON.parse(argv[0]);
  var font=null;
  if(o.font){font=$.NSFont.fontWithNameSize($(o.font),o.size);}
  if(!font||font.isNil()){font=o.bold?$.NSFont.boldSystemFontOfSize(o.size):$.NSFont.systemFontOfSize(o.size);}
  var para=$.NSMutableParagraphStyle.alloc.init;
  para.setAlignment(o.align==='left'?0:o.align==='right'?2:1);
  var attrs=$.NSMutableDictionary.alloc.init;
  attrs.setObjectForKey(font,$.NSFontAttributeName);
  attrs.setObjectForKey(col(o.color),$.NSForegroundColorAttributeName);
  attrs.setObjectForKey(para,$.NSParagraphStyleAttributeName);
  var sattrs=null; if(o.stroke&&o.stroke.width>0){sattrs=$.NSMutableDictionary.alloc.initWithDictionary(attrs);sattrs.setObjectForKey(col(o.stroke.color),$.NSStrokeColorAttributeName);sattrs.setObjectForKey(col(o.stroke.color),$.NSForegroundColorAttributeName);sattrs.setObjectForKey($.NSNumber.numberWithDouble(o.stroke.width*200),$.NSStrokeWidthAttributeName);}
  var s=$(o.text);
  var r=s.boundingRectWithSizeOptionsAttributes($.NSMakeSize(o.maxWidth,100000),1,attrs);
  var tw=Math.ceil(r.size.width), th=Math.ceil(r.size.height), pad=Math.ceil(o.pad+(o.stroke?o.stroke.width*o.size:0));
  var W=Math.max(2,tw+2*pad), H=Math.max(2,th+2*pad);
  var rep=$.NSBitmapImageRep.alloc.initWithBitmapDataPlanesPixelsWidePixelsHighBitsPerSampleSamplesPerPixelHasAlphaIsPlanarColorSpaceNameBytesPerRowBitsPerPixel(null,W,H,8,4,true,false,$.NSDeviceRGBColorSpace,0,0);
  var bctx=$.NSGraphicsContext.graphicsContextWithBitmapImageRep(rep); var ctx=$.NSGraphicsContext.graphicsContextWithCGContextFlipped(bctx.CGContext,true);
  $.NSGraphicsContext.saveGraphicsState; $.NSGraphicsContext.setCurrentContext(ctx); var tr=$.NSAffineTransform.transform; tr.translateXByYBy(0,H); tr.scaleXByYBy(1,-1); tr.concat;
  if(o.background){col(o.background).setFill; $.NSBezierPath.bezierPathWithRoundedRectXRadiusYRadius($.NSMakeRect(0,0,W,H),pad*0.6,pad*0.6).fill;}
  var mw=o.maxWidth, dx=o.align==="left"?0:o.align==="right"?(mw-tw):(mw-tw)/2; if(sattrs){s.drawWithRectOptionsAttributes($.NSMakeRect(pad-dx,pad,mw,th),1,sattrs);} s.drawWithRectOptionsAttributes($.NSMakeRect(pad-dx,pad,mw,th),1,attrs);
  ctx.flushGraphics; $.NSGraphicsContext.restoreGraphicsState;
  rep.representationUsingTypeProperties($.NSBitmapImageFileTypePNG,$()).writeToFileAtomically($(o.out),true);
  return JSON.stringify({width:W,height:H});
}
`

/** "#RRGGBB[AA]" → RGBA 0~1 (잘못되면 기본값) */
export function parseColor(v: unknown, d: [number, number, number, number]): [number, number, number, number] {
  if (typeof v !== 'string') return d
  const m = /^#([0-9a-fA-F]{6})([0-9a-fA-F]{2})?$/.exec(v)
  if (!m) return d
  const n = parseInt(m[1]!, 16)
  return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255, m[2] ? parseInt(m[2], 16) / 255 : 1]
}

/** 맥 AppKit 래스터라이저. osascript 가 없으면 null */
export function jxaRasterizer(osascript = '/usr/bin/osascript'): TextRasterizer | null {
  if (process.platform !== 'darwin' || !existsSync(osascript)) return null
  return async (spec, out) => {
    const dir = await mkdtemp(join(tmpdir(), 'clipment-text-'))
    try {
      const script = join(dir, 'text.js')
      await writeFile(script, JXA)
      const arg = JSON.stringify({ ...spec, out })
      const r = await new Promise<{ code: number; out: string; err: string }>((res, rej) => {
        const p = spawn(osascript, ['-l', 'JavaScript', script, arg], { stdio: ['ignore', 'pipe', 'pipe'] })
        let o = '', e = ''
        p.stdout.on('data', d => { o += d }); p.stderr.on('data', d => { e = (e + d).slice(-2000) })
        p.on('error', rej); p.on('close', code => res({ code: code ?? 1, out: o, err: e }))
      })
      if (r.code !== 0) throw new Error(`글자 이미지 만들기 실패: ${r.err.trim()}`)
      const j = JSON.parse(r.out.trim())
      return { width: Number(j.width), height: Number(j.height) }
    } finally { await rm(dir, { recursive: true, force: true }) }
  }
}

/** 이 컴퓨터에서 쓸 래스터라이저 (없으면 null → 글자 항목은 '지원 안 함') */
export function defaultTextRasterizer(): TextRasterizer | null {
  return jxaRasterizer()
}
