import type { Workspace } from '../paths.ts'
import type { CloudTransport, ListOptions } from './types.ts'

/**
 * 주 전송이 실패하면 보조 전송으로 넘어가는 래퍼 (2단계: primary = gdrive-api, fallback = folder).
 * 쓰기: 주 전송 실패 → 보조로 쓰기, 처음 한 번만 onFallback 으로 알림. 둘 다 실패하면 보조의 오류.
 * 읽기: 주 전송이 null 이거나 던지면 보조를 시도. 주가 던졌는데 보조가 null 이면 주의 오류를 다시 던진다
 * (입출력 오류를 "없음"으로 삼키지 않기 위해). list: 던질 때만 보조. exists: 주가 true 면 true, 아니면 보조.
 */
export class FallbackTransport implements CloudTransport {
  private warned = false
  constructor(
    readonly primary: CloudTransport,
    readonly fallback: CloudTransport,
    private readonly onFallback: (op: string, err: unknown) => void = (op, err) => console.error(`[transport] ${op}: ${(err as Error)?.message ?? err} — 보조 전송(${fallback.kind})으로 전환`),
  ) {}
  get kind() { return this.primary.kind }

  /** 바깥(RoutedTransport.list)에서 같은 "한 번만" 알림을 쓰도록 */
  noteFallback(op: string, err: unknown) { this.note(op, err) }
  private note(op: string, err: unknown) {
    if (this.warned) return
    this.warned = true
    try { this.onFallback(op, err) } catch {}
  }
  private async write<T>(op: string, a: () => Promise<T>, b: () => Promise<T>): Promise<T> {
    try { return await a() } catch (e) { this.note(op, e); return await b() }
  }
  private async readBoth(op: string, a: () => Promise<Uint8Array | null>, b: () => Promise<Uint8Array | null>): Promise<Uint8Array | null> {
    let first: Uint8Array | null = null
    let err: unknown
    let failed = false
    try { first = await a() } catch (e) { failed = true; err = e; this.note(op, e) }
    if (first) return first
    const second = await b().catch(e => { if (!failed) return null; throw err ?? e })
    if (second === null && failed) throw err
    return second
  }

  writeNew(ws: Workspace, rel: string, data: string | Uint8Array) { return this.write('writeNew', () => this.primary.writeNew(ws, rel, data), () => this.fallback.writeNew(ws, rel, data)) }
  writeReplace(ws: Workspace, rel: string, data: string | Uint8Array) { return this.write('writeReplace', () => this.primary.writeReplace(ws, rel, data), () => this.fallback.writeReplace(ws, rel, data)) }
  writeInPlace(ws: Workspace, rel: string, data: string | Uint8Array, opts?: { skipUnchanged?: boolean }) { return this.write('writeInPlace', () => this.primary.writeInPlace(ws, rel, data, opts), () => this.fallback.writeInPlace(ws, rel, data, opts)) }
  read(ws: Workspace, rel: string) { return this.readBoth('read', () => this.primary.read(ws, rel), () => this.fallback.read(ws, rel)) }
  readStrict(ws: Workspace, rel: string) { return this.readBoth('readStrict', () => this.primary.readStrict(ws, rel), () => this.fallback.readStrict(ws, rel)) }
  async list(ws: Workspace, relDir: string, opts?: ListOptions) { return this.write('list', () => this.primary.list(ws, relDir, opts), () => this.fallback.list(ws, relDir, opts)) }
  async exists(ws: Workspace, rel: string) {
    try { if (await this.primary.exists(ws, rel)) return true } catch (e) { this.note('exists', e) }
    return this.fallback.exists(ws, rel)
  }
}
