import { watch, type FSWatcher } from 'node:fs'
import { existsSync, mkdirSync, readFileSync, renameSync, statSync, truncateSync, writeFileSync } from '../core/nfs.ts'
import { dirname, join, resolve } from 'node:path'
import {
  listComments, listWorkspaceProjects, readWorkspaceContract, formatContract, CONTRACT_STAMP, type Compat, type WorkspaceContract, pendingRequests, projectAiMode, readConfigRoots, reindexRootsFor, scanRoot, indexPath, readJson, indexRoot,
  workspaces, type PendingRequest, type Workspace, currentLock, scriptFileOf, generateVoices, createTtsEngine, type TtsEngine, type VoiceResult,
  listRequests, drainUnknownRequestTypes, settleProposals, touchAgentInfo, writeComputerStatus, resolveProject, type Problem,
  handleRenderRequest, writeRendererCaps, currentSession, transportFor, RoutedTransport, takeWrites, readLinkState, writeLinkFiles, removeLinkFiles, statusFile, proposalMachine, PLUGIN_VERSION, WorkspaceIndexer, IndexScheduler,
} from '../core/index.ts'
import { checkGlobal, checkWorkspace, LoginMemo, preflight, realEnvDeps, type EnvDeps } from './envcheck.ts'
import { AUTO_TYPES, runJob, type AutoRun } from './autorun.ts'
import { configuredTtsEngine, loadDaemonConfig, type DaemonConfig } from './config.ts'
import { acquireLock } from './lock.ts'
import { platformNotifier, planNotifications, type Notifier } from './notify.ts'
import { ChildTracker, makeRunner, type Runner } from './runner.ts'
import { buildHealthReport, newHealthNotifyState, planHealthNotifications } from './health.ts'
import { clipmentHome, lockPath, logPath, Logger, statePath, TtlCache } from './util.ts'
import { footprintMB } from '../core/footprint.ts'
import { Updater, type UpdaterDeps } from './updater.ts'
import { GDriveChangeLoop } from './gdrive-changes.ts'
import { LinkServer, createLinkHandler } from './linkserver.ts'

export const RSS_LIMIT_MB = 200
export const RSS_CHECK_MS = 10 * 60_000
export const EXIT_OK = 0
export const EXIT_RSS_RESTART = 75 // EX_TEMPFAIL: launchd KeepAlive 가 되살림
export const MAX_QUEUE = 20
export const MAX_STATE_PENDING = 50

/** 변화가 있으면 최소 간격으로, 없으면 1.5배씩 늘려 상한까지 */
export function nextInterval(cur: number, changed: boolean, min: number, max: number): number {
  // 설정 일부가 빠진 채 주입돼도(NaN) state.json 에 null 이 새지 않도록 유한값으로 보정
  if (!Number.isFinite(min)) min = 5000
  if (!Number.isFinite(max)) max = Math.max(min, 30_000)
  if (!Number.isFinite(cur)) cur = min
  return changed ? min : Math.min(max, Math.max(min, Math.round(cur * 1.5)))
}

export interface DaemonDeps {
  notifier?: Notifier
  runner?: Runner
  config?: () => DaemonConfig
  appDir?: string
  bun?: string
  logger?: Logger
  /** 테스트용: fs.watch 끄기 */
  noWatch?: boolean
  rootCheckMs?: number
  /** 테스트용: AI 음성 엔진 주입 (기본: 설정된 엔진) */
  tts?: TtsEngine
  /** 자동 업데이트 점검 (runDaemon 이 만든다. 테스트는 주입하거나 생략) */
  updater?: Updater
  /** 환경 점검(claude·ffmpeg·클라우드·공간)에 쓰는 바깥 세계. 테스트는 가짜를 주입 (기본: 실제) */
  env?: EnvDeps
  /** 테스트용: render_timeline 처리 함수 교체 (기본: handleRenderRequest — ffmpeg 렌더 후 게시) */
  renderRequest?: typeof handleRenderRequest
  /** 테스트용: 직접 연결 서버를 열지 않음 */
  noLink?: boolean
}

/** 상태 파일 간격(초): 설정이 빠진 채 주입돼도 300 */
export const heartbeatSecOf = (cfg: Partial<DaemonConfig>) => (Number.isFinite(cfg.heartbeatSec) && cfg.heartbeatSec! > 0 ? Math.round(cfg.heartbeatSec!) : 1800)

export interface DaemonState {
  pid: number; started: string; updated: string; version: string; autoRun: AutoRun
  pollMs: number; rssMB: number; lastTickOk: boolean
  pending: { id: string; ref: string; type: string; version: number; agent: string; created: string; state: string }[]
  pendingTotal: number; lastSeen: string | null
  currentJob: { id: string; ref: string; since: string } | null
  workspaces: { name: string; path: string; reachable: boolean; projects: number; watching: boolean; contract: string; compat: Compat; readOnly: boolean; error?: string }[]
}

export class Daemon {
  readonly log: Logger
  readonly tracker = new ChildTracker()
  private run: Runner
  private notifier: Notifier
  private cfg: () => DaemonConfig
  private seen = new TtlCache(500)
  private queued = new TtlCache(200)
  private notified = new TtlCache(500)
  private healthState = newHealthNotifyState()
  private healthBusy = false
  private lastCommentScan = 0
  private queue: PendingRequest[] = []
  private watchers = new Map<string, FSWatcher>()
  private wakeFn: (() => void) | null = null
  private stopping = false
  private skippedNewer = new Set<string>()
  private interval: number
  private firstTick = true
  private sig = ''
  private reindexDue = 0
  private rootSigs = new Map<string, string>()
  private lastRootCheck = 0
  private lastStateJson = ''
  private lastStateWrite = 0
  private scriptSigs = new Map<string, string>()
  private scriptBusy: Promise<unknown> | null = null
  private startedAt = Date.now()
  private lastSeen: string | null = null
  private currentJob: DaemonState['currentJob'] = null
  private jobWorker: Promise<void> | null = null
  private timers: ReturnType<typeof setInterval>[] = []
  private lastStatusWrite = 0
  private renderBusy: Promise<unknown> | null = null
  private renderWaiting = new TtlCache(500, 60_000)
  readonly loginMemo = new LoginMemo()
  exitCode = EXIT_OK

  constructor(private deps: DaemonDeps = {}) {
    this.log = deps.logger ?? new Logger(logPath())
    this.run = deps.runner ?? makeRunner(this.tracker)
    this.notifier = deps.notifier ?? platformNotifier(makeRunner(this.tracker))
    this.cfg = deps.config ?? (() => loadDaemonConfig())
    this.interval = this.cfg().pollMs
  }

  get env(): EnvDeps { return (this.deps.env ??= realEnvDeps()) }

  get appDir() { return this.deps.appDir ?? resolve(import.meta.dir, '../..') }

  private updater: Updater | null = null
  /** 업데이터를 붙인다 (runDaemon). deps 로 fetch/시계 등을 바꿀 수 있다 */
  enableUpdater(over: Partial<UpdaterDeps> = {}): Updater {
    this.updater = this.deps.updater ?? new Updater({
      run: this.run, appDir: this.appDir, bun: this.deps.bun ?? process.execPath, cfg: this.cfg, notify: this.notifier, log: this.log,
      isIdle: () => this.isIdle(), exit: code => { this.log.log('info', '업데이트 적용 — 종료 후 launchd 가 재시작'); this.exitCode = code; this.stop() },
      ...over,
    })
    return this.updater
  }

  /** 업데이트 적용 가능한 한가한 상태: 처리 중 작업·대기 요청·음성 생성이 모두 없음 */
  async isIdle(): Promise<boolean> {
    if (this.currentJob || this.jobWorker || this.queue.length || this.scriptBusy) return false
    const cfg = this.cfg(), now = Date.now()
    for (const w of workspaces()) {
      if (!existsSync(w.path)) continue
      try { if ((await readWorkspaceContract(w.path)).readOnly) continue } catch { continue }
      let projects: { id: string }[] = []
      try { projects = await listWorkspaceProjects(w) } catch { continue }
      for (const p of projects) {
        const ref = `${w.name}/${p.id}`
        try {
          if (await currentLock(ref)) continue
          if (!(await projectAiMode(ref)).macHandlesRequests) continue // 라이트(§24·§25) 요청은 맥 일이 아님
          // 비종료 상태(pending/received/working)인 요청. 너무 오래된(maxAgeMin 초과) 것은 방치된 것으로 보고 무시
          for (const r of await listRequests(ref)) {
            if (r.state === 'done' || r.state === 'failed') continue
            if (now - Date.parse(r.created) > cfg.maxAgeMin * 60_000) continue
            return false
          }
        } catch { return false } // 읽지 못하면 한가하다고 단정하지 않는다
      }
    }
    return true
  }

  private wakeRequested = false
  /** 깨우기. tick 이 도는 중에 와도 잃지 않도록 기억했다가 다음 대기를 건너뛴다 */
  wake = () => { if (this.wakeFn) this.wakeFn(); else this.wakeRequested = true }

  /** 워크스페이스 목차 (SPEC §28): 맥이 쓴 뒤 2초 모아서·heartbeat 마다·시작 때. 게시를 막지 않는다 */
  private indexer = new WorkspaceIndexer()
  readonly indexSched = new IndexScheduler(async w => { await this.indexer.write(w) }, (msg, data) => this.log.log('warn', msg, data as Record<string, unknown>))

  // ---- 맥 직접 연결 (SPEC §29): `clipment link on` 이 만든 ~/.clipment/link-state.json 이 켜져 있으면 서버를 연다 ----
  private linkServer: LinkServer | null = null
  private linkKey = ''
  private linkWarnedAt = 0
  private async syncLink(now: number): Promise<void> {
    if (this.deps.noLink ?? this.deps.noWatch) return
    const st = readLinkState()
    const key = st?.enabled ? `${st.port}|${st.secret}|${st.url}` : ''
    if (key === this.linkKey && (!key || this.linkServer?.running)) return
    if (!key) {
      this.linkServer?.stop(); this.linkServer = null; this.linkKey = ''
      removeLinkFiles(workspaces()); this.log.log('info', '직접 연결 서버 끔')
      return
    }
    try {
      this.linkServer?.stop()
      this.linkServer = new LinkServer(createLinkHandler({
        secret: () => { const s = readLinkState(); return s?.enabled ? s.secret : null },
        workspaces: () => workspaces(), machine: () => proposalMachine(), agentVersion: PLUGIN_VERSION, indexer: this.indexer,
        status: async () => { for (const w of workspaces()) { const j = await readJson(statusFile(w.path)).catch(() => null); if (j) return j } return null },
        poke: w => { this.indexSched.now(w); this.wake() },
        log: (m, data) => this.log.log('warn', m, data),
      }))
      this.linkServer.start(st!.port)
      this.linkKey = key
      this.log.log('info', '직접 연결 서버 켬', { port: st!.port })
    } catch (e) {
      this.linkServer = null; this.linkKey = ''
      if (now - this.linkWarnedAt > 10 * 60_000) { this.linkWarnedAt = now; this.log.log('warn', '직접 연결 서버를 열지 못함 — 다시 시도', { err: String(e) }) }
      return
    }
    try { const n = await writeLinkFiles(workspaces(), { machine: proposalMachine(), url: st!.url, secret: st!.secret }); if (n) this.log.log('info', 'link.json 씀', { workspaces: n }) }
    catch (e) { this.log.log('warn', 'link.json 쓰기 실패', { err: String(e) }) }
  }

  /** 이번 tick(직전 tick 이후)에 쓴 파일 수와 드라이브 API 요청 수를 기록 (쓰는 양·쿼터 점검용). 아무것도 없으면 기록하지 않는다 */
  private logTickSummary() {
    const written = takeWrites()
    const s = currentSession()
    const c = s ? s.api.takeCounts() : { sent: 0, limited: 0, byWhat: {} as Record<string, number> }
    if (written || c.sent || c.limited) this.log.log(c.limited ? 'warn' : 'info', '틱 요약', { written, apiSent: c.sent, apiLimited: c.limited, ...(c.sent ? { api: c.byWhat } : {}) })
  }

  private changeLoop: GDriveChangeLoop | null = null
  private changeRun: Promise<void> | null = null
  /** 구글 드라이브 REST 로그인이 있으면 변경 감시를 시작 (폴더 감시는 그대로 보조) */
  private startDriveChanges() {
    if (this.deps.noWatch) return
    const session = currentSession()
    if (!session) return
    this.changeLoop = new GDriveChangeLoop({
      session, workspaces: () => workspaces(),
      log: (level, msg, data) => this.log.log(level, msg, data),
      // 빠른 읽기: API 로 그 파일을 읽어 확인한 뒤 같은 tick 파이프라인(요청 감지·알림·자동 처리)을 깨운다. 중복 방지는 tick 의 seen/큐/프로젝트 잠금이 맡는다
      onChange: async ev => {
        const t = transportFor(ev.ws)
        if (t instanceof RoutedTransport) await t.fetchChanged(ev.ws, ev.rel); else await t.readStrict(ev.ws, ev.rel)
        this.indexSched.mark(ev.ws)
        this.log.log('info', '드라이브 변경 감지', { ws: ev.ws.name, kind: ev.kind })
        this.wake()
      },
    })
    this.changeRun = this.changeLoop.run().catch(e => this.log.log('error', '드라이브 변경 감시 종료', { err: String(e) }))
  }

  private syncWatchers(list: Workspace[]) {
    if (this.deps.noWatch) return
    const want = new Set(list.map(w => w.path))
    for (const [p, w] of this.watchers) if (!want.has(p)) { try { w.close() } catch {} this.watchers.delete(p); this.log.log('info', 'watch 해제', { path: p }) }
    let debounce: ReturnType<typeof setTimeout> | undefined
    for (const w of list) {
      if (this.watchers.has(w.path) || !existsSync(w.path)) continue
      try {
        const fw = watch(w.path, { recursive: true }, (_ev, name) => {
          clearTimeout(debounce); debounce = setTimeout(this.wake, 500)
          // 목차 자신·상태 파일(목차에 이미 들어 있음)의 변화는 다시 쓰지 않는다 (되먹임 방지)
          const n = String(name ?? '').replace(/\\/g, '/')
          if (!/(^|\/)\.clipment\/(workspace-index\.json|status\/)/.test(n)) this.indexSched.mark(w)
        })
        fw.on('error', () => { try { fw.close() } catch {} this.watchers.delete(w.path) })
        this.watchers.set(w.path, fw)
      } catch (e) { this.log.log('warn', 'fs.watch 실패(폴링만 사용)', { path: w.path, err: String(e) }) }
    }
  }

  /** 한 번 스캔. 변화가 있었으면 true */
  async tick(now = Date.now()): Promise<boolean> {
    const cfg = this.cfg()
    const list = workspaces()
    this.syncWatchers(list)
    await this.syncLink(now)
    let changed = false

    // 워크스페이스 상태 + 변경 감지(시그니처)
    const wsState: DaemonState['workspaces'] = []
    const sigParts: string[] = []
    for (const w of list) {
      const reachable = existsSync(w.path)
      let projects = 0, error: string | undefined
      if (reachable) { try { projects = (await listWorkspaceProjects(w)).length } catch (e) { error = String(e) } }
      let wc: WorkspaceContract = { version: { major: 1, minor: 0 }, compat: 'ok', readOnly: false }
      if (reachable) { try { wc = await readWorkspaceContract(w.path) } catch {} }
      if (wc.readOnly && !this.skippedNewer.has(w.path)) {
        this.skippedNewer.add(w.path)
        this.log.log('warn', '더 새 계약 워크스페이스 — 건너뜀(읽기 전용)', { workspace: w.name, contract: formatContract(wc.version), supported: CONTRACT_STAMP })
      } else if (!wc.readOnly) this.skippedNewer.delete(w.path)
      wsState.push({ name: w.name, path: w.path, reachable, projects, watching: this.watchers.has(w.path), contract: formatContract(wc.version), compat: wc.compat, readOnly: wc.readOnly, ...(error ? { error } : {}) })
      sigParts.push(`${w.name}|${w.path}|${reachable}|${projects}`)
    }
    const sig = sigParts.join('\n')
    if (sig !== this.sig) {
      if (!this.firstTick) { changed = true; this.reindexDue = now + 5000; this.log.log('info', '워크스페이스 변경 감지 — 인덱스 갱신 예약') }
      this.sig = sig
    }
    if (this.reindexDue && now >= this.reindexDue) {
      this.reindexDue = 0
      for (const w of list) { try { const d = await reindexRootsFor(w.path); if (d.length) this.log.log('info', '루트 인덱스 갱신', { roots: d }) } catch {} }
    }
    await this.checkRoots(now)

    // 요청 감지 (모든 agent 대상 알림)
    let pending: PendingRequest[] = []
    let ok = true
    try { pending = await pendingRequests(undefined, null, () => {}) } catch (e) { ok = false; this.log.log('warn', '요청 스캔 실패', { err: String(e) }) }
    // 화이트리스트 밖 type: 실행하지 않고, 폰 앱이 더 새롭다는 신호로만 쓴다 (업데이트 점검 트리거)
    const unknown = drainUnknownRequestTypes()
    if (unknown.length) { this.log.log('info', '알 수 없는 요청 type — 업데이트 점검 예약', { n: unknown.length, types: [...new Set(unknown.map(u => u.type))].slice(0, 5) }); this.updater?.noteUnknownType() }
    const fresh: { req: PendingRequest; comments: number }[] = []
    for (const r of pending) {
      const key = r.ref + ':' + r.id
      if (this.seen.has(key, now)) continue
      this.seen.add(key, now)
      changed = true
      this.lastSeen = new Date(now).toISOString()
      // 기동 시점에 이미 오래된(10분+) 요청은 알림 생략
      if (r.state !== 'pending') continue
      if (this.firstTick && now - Date.parse(r.created) > 10 * 60_000) continue
      let n = r.commentIds?.length ?? 0
      if (!r.commentIds && r.type !== 'apply_script' && r.type !== 'write_post' && r.type !== 'render_timeline') { try { n = (await listComments(r.ref, { version: r.version, status: 'open' })).length } catch {} }
      fresh.push({ req: r, comments: n })
    }
    if (cfg.notify) {
      for (const n of planNotifications(fresh.map(f => ({ ...f })), this.notified, now)) {
        this.log.log('info', '알림', n)
        try { await this.notifier(n.title, n.body) } catch (e) { this.log.log('warn', '알림 실패', { err: String(e) }) }
      }
    } else if (fresh.length) this.log.log('info', '새 요청 (알림 꺼짐)', { n: fresh.length })
    for (const f of fresh) this.log.log('info', '새 요청', { ref: f.req.ref, id: f.req.id, type: f.req.type, version: f.req.version })

    // 자동 처리 큐
    if (cfg.autoRun !== 'off') this.enqueue(pending, cfg, now)

    // 새 프로젝트 제안 (SPEC §17): 아이폰에서 승인/이동된 결정이 있으면 프로젝트를 만든다 (거절·무효는 처리 파일만)
    try { for (const ev of await settleProposals()) this.log.log('info', '프로젝트 제안 처리', { id: ev.id, project: ev.project, result: ev.result, workspace: ev.workspace }) }
    catch (e) { this.log.log('warn', '프로젝트 제안 처리 실패', { err: String(e) }) }

    // 플러그인 버전 표시 (SPEC §18): 앱이 너무 옛 버전을 알아보도록 각 워크스페이스에 이 맥의 버전을 남긴다 (같으면 쓰지 않음)
    for (const w of workspaces()) {
      if (!existsSync(w.path)) continue
      try { await touchAgentInfo(w.path) } catch (e) { this.log.log('warn', '버전 파일 쓰기 실패', { ws: w.name, err: String(e) }) }
    }

    // 컴퓨터 상태 (SPEC §20): 시작 때와 heartbeatSec 마다 각 워크스페이스에 다시 쓴다 (내용이 같아도 updated 갱신)
    if (now - this.lastStatusWrite >= heartbeatSecOf(cfg) * 1000) {
      this.lastStatusWrite = now
      await this.writeStatuses(cfg, now).catch(e => this.log.log('warn', '상태 파일 쓰기 실패', { err: String(e) }))
    }

    // 타임라인 렌더 (SPEC §21.7): render_timeline 은 AI 없이 이 맥이 렌더·게시한다 (autoRun 과 무관). 무거우므로 백그라운드, 한 번에 하나
    if (cfg.renderTimeline && !this.renderBusy && pending.some(r => r.type === 'render_timeline' && r.state === 'pending')) {
      this.renderBusy = this.renderPass(pending, now).catch(e => this.log.log('warn', '타임라인 렌더 실패', { err: String(e) })).finally(() => { this.renderBusy = null })
    }

    // 대본 AI 음성 (SPEC §14): script.json 이 바뀐 프로젝트만. 합성은 느리므로 백그라운드로 돌리고 tick 은 막지 않는다
    if (!this.scriptBusy) this.scriptBusy = this.scriptPass(now).catch(e => this.log.log('warn', '대본 음성 점검 실패', { err: String(e) })).finally(() => { this.scriptBusy = null })

    this.logTickSummary()
    this.firstTick = false
    this.interval = nextInterval(this.interval, changed, cfg.pollMs, cfg.maxPollMs)
    this.writeState(cfg, wsState, pending, ok, changed, now)
    return changed
  }

  /**
   * render_timeline 요청 처리 (SPEC §21.7). agent 가 비었거나 'daemon' 인 대기 요청만, 순서대로 하나씩.
   * head 가 아직 동기화되지 않았으면 맡지 않고 다음 tick 에 다시 본다(같은 요청은 1분에 한 번 기록).
   */
  async renderPass(pending: PendingRequest[], now = Date.now()): Promise<{ id: string; outcome: string }[]> {
    const out: { id: string; outcome: string }[] = []
    const handle = this.deps.renderRequest ?? handleRenderRequest
    for (const r of pending) {
      if (this.stopping) break
      if (r.type !== 'render_timeline' || r.state !== 'pending') continue
      if (r.agent && r.agent !== 'daemon') continue
      this.currentJob = { id: r.id, ref: r.ref, since: new Date(now).toISOString() }
      try {
        const res = await handle({ ref: r.ref, id: r.id, head: r.head ?? null, quality: r.quality, upload: r.upload, export: r.export === true, version: r.version }, { agent: 'daemon-render' })
        if (res.outcome === 'not_ready') {
          if (!this.renderWaiting.has(r.id, now)) { this.renderWaiting.add(r.id, now); this.log.log('info', '타임라인 렌더 대기 (편집 동기화 전)', { id: r.id, ref: r.ref }) }
        } else this.log.log(res.outcome === 'failed' ? 'warn' : 'info', '타임라인 렌더', { id: r.id, ref: r.ref, outcome: res.outcome, version: res.result?.meta.version ?? res.exported?.info.version, export: r.export === true, unsupported: (res.result?.unsupported ?? res.exported?.unsupported)?.length, err: res.error })
        out.push({ id: r.id, outcome: res.outcome })
      } finally { this.currentJob = null }
    }
    return out
  }

  /** 모든 워크스페이스에 컴퓨터 상태 파일을 쓴다. 쓴 파일의 문제 목록을 돌려준다 (시험·doctor 용) */
  async writeStatuses(cfg: DaemonConfig = this.cfg(), now = Date.now()): Promise<{ workspace: string; problems: Problem[] }[]> {
    const global = await checkGlobal(cfg.autoRun, this.env, this.loginMemo, now)
    const out: { workspace: string; problems: Problem[] }[] = []
    for (const w of workspaces()) {
      const local = checkWorkspace(w.path, this.env)
      if (local.some(p => p.code === 'cloud_offline')) continue // 접근할 수 없는 곳에는 쓸 수도 없다
      const problems = [...global, ...local]
      try {
        const st = await writeComputerStatus(w.path, { autoRun: cfg.autoRun, heartbeatSec: heartbeatSecOf(cfg), problems, now: new Date(now) })
        if (st) { out.push({ workspace: w.name, problems }); this.indexSched.now(w) }
        // 렌더러 능력 (SPEC §21.7): ffmpeg 가 있을 때만 — 폰이 "맥에서 렌더"를 고를 수 있는지 판단한다
        if (st && cfg.renderTimeline !== false && !problems.some(p => p.code === 'ffmpeg_missing')) await writeRendererCaps(w.path).catch(e => this.log.log('warn', '렌더러 능력 파일 쓰기 실패', { ws: w.name, err: String(e) }))
      } catch (e) { this.log.log('warn', '상태 파일 쓰기 실패', { ws: w.name, err: String(e) }) }
    }
    const codes = [...new Set(out.flatMap(o => o.problems.map(p => p.code)))]
    this.log.log('info', '컴퓨터 상태 갱신', { workspaces: out.length, problems: codes })
    return out
  }

  private enqueue(pending: PendingRequest[], cfg: DaemonConfig, now: number) {
    const agent = cfg.autoRun
    for (const r of pending) {
      if (!(AUTO_TYPES as readonly string[]).includes(r.type)) continue
      if (r.agent && r.agent !== agent) continue
      if (r.state !== 'pending') continue // 이미 received 등 진행 이벤트가 있으면 누군가 잡은 것
      if (now - Date.parse(r.created) > cfg.maxAgeMin * 60_000) continue
      const key = r.ref + ':' + r.id
      if (this.queued.has(key, now)) continue
      if (this.queue.length >= MAX_QUEUE) { this.log.log('warn', '자동 처리 큐 가득 — 다음 스캔에서 재시도'); break }
      this.queued.add(key, now)
      this.queue.push(r)
    }
    if (this.queue.length && !this.jobWorker) {
      this.jobWorker = this.drain().finally(() => { this.jobWorker = null })
    }
  }

  /** 한 번에 하나씩 */
  private async drain() {
    while (!this.stopping) {
      const r = this.queue.shift()
      if (!r) return
      const cfg = this.cfg()
      if (cfg.autoRun === 'off') return
      this.currentJob = { id: r.id, ref: r.ref, since: new Date().toISOString() }
      try {
        const out = await runJob(r, cfg.autoRun, {
          run: this.run, appDir: this.appDir, bun: this.deps.bun ?? process.execPath,
          workDir: this.workDir(), timeoutMs: cfg.jobTimeoutMin * 60_000,
          log: (msg, d) => this.log.log('info', msg, d),
          preflight: () => preflight(cfg.autoRun as Exclude<typeof cfg.autoRun, 'off'>, resolveProject(r.ref).workspace.path, this.env),
          loginMemo: this.loginMemo,
        })
        this.log.log('info', '자동 처리 결과', { id: r.id, outcome: out })
        if (out === 'blocked' || out === 'failed') this.lastStatusWrite = 0 // 문제가 생겼으면 다음 tick 에 상태를 바로 갱신
      } catch (e) { this.log.log('error', '자동 처리 오류', { id: r.id, err: String(e) }) }
      this.currentJob = null
      this.wake()
    }
  }

  /**
   * 대본 한 번 점검 (SPEC §14): script/script.json 이 마지막 점검 이후 바뀐 프로젝트에서 없는·오래된 AI 음성을 만들고 aiTextHash 를 써 넣는다.
   * 잠긴 프로젝트·더 새 계약(읽기 전용) 워크스페이스는 건너뛴다. 자기 write-back 은 파일 시그니처(mtime+size)가 바뀌어 한 번 더 읽히지만
   * 그때는 오래된 줄이 없어 아무 것도 하지 않으므로 루프가 생기지 않는다. 실패해도 파일이 바뀌기 전까지 재시도하지 않는다.
   */
  async scriptPass(_now = Date.now()): Promise<{ ref: string; result?: VoiceResult; error?: string }[]> {
    const out: { ref: string; result?: VoiceResult; error?: string }[] = []
    for (const w of workspaces()) {
      if (!existsSync(w.path)) continue
      let wc: WorkspaceContract
      try { wc = await readWorkspaceContract(w.path) } catch { continue }
      if (wc.readOnly) continue
      for (const p of await listWorkspaceProjects(w)) {
        const ref = `${w.name}/${p.id}`
        const file = scriptFileOf(join(w.path, p.id))
        let sig: string
        try { const st = statSync(file); sig = `${st.mtimeMs}:${st.size}` } catch { this.scriptSigs.delete(ref); continue }
        if (this.scriptSigs.get(ref) === sig) continue
        if (await currentLock(ref)) continue // 잠긴 프로젝트는 음성을 만들지 않는다 (서명은 기억하지 않아 잠금 해제 후 다시 본다)
        this.scriptSigs.set(ref, sig)
        try {
          const engine = this.deps.tts ?? createTtsEngine(configuredTtsEngine(this.cfg()))
          const result = await generateVoices(ref, { engine })
          if (result.generated.length || result.failed.length || result.removed.length)
            this.log.log(result.failed.length ? 'warn' : 'info', 'AI 음성 생성', { ref, engine: result.engine, generated: result.generated.length, failed: result.failed, removed: result.removed.length })
          out.push({ ref, result })
        } catch (e) {
          this.log.log('warn', 'AI 음성 생성 실패 (대본이 바뀌면 다시 시도)', { ref, err: String(e) })
          out.push({ ref, error: String(e instanceof Error ? e.message : e) })
        }
      }
    }
    return out
  }

  /** 헬스 체크 (autoRun 과 무관, 1분마다). 오래 미처리 요청 / 세션 없음 / 요청 없는 코멘트를 macOS 알림으로. */
  async healthCheck(now = Date.now()): Promise<void> {
    if (this.healthBusy) return
    this.healthBusy = true
    try {
      const cfg = this.cfg()
      // 코멘트 스캔은 모든 프로젝트를 읽으므로 10분에 한 번만
      const scanComments = now - this.lastCommentScan >= 10 * 60_000
      if (scanComments) this.lastCommentScan = now
      const rep = await buildHealthReport({ now, cfg, skipComments: !scanComments, daemon: { installed: true, loaded: true, running: true, pid: process.pid } })
      const notes = planHealthNotifications(rep, this.healthState, cfg, now)
      for (const n of notes) {
        this.log.log('info', '헬스 알림', n)
        if (!cfg.notify) continue
        try { await this.notifier(n.title, n.body) } catch (e) { this.log.log('warn', '알림 실패', { err: String(e) }) }
      }
    } catch (e) { this.log.log('warn', '헬스 체크 실패', { err: String(e) }) } finally { this.healthBusy = false }
  }

  private workDir(): string {
    const d = join(clipmentHome(), 'work')
    mkdirSync(d, { recursive: true })
    return d
  }

  /** 루트는 5분마다만 스캔해 인덱스 내용이 달라졌을 때 갱신 */
  private async checkRoots(now: number) {
    const every = this.deps.rootCheckMs ?? 5 * 60_000
    if (now - this.lastRootCheck < every) return
    this.lastRootCheck = now
    for (const r of readConfigRoots()) {
      if (!existsSync(r.path)) continue
      try {
        const sigOf = (ws: { path: string; name: string; projects: number }[]) => JSON.stringify(ws.map(w => [w.path, w.name, w.projects]))
        if (!this.rootSigs.has(r.path)) {
          const j = await readJson(indexPath(r.path))
          this.rootSigs.set(r.path, Array.isArray(j?.workspaces) ? sigOf(j.workspaces) : '')
        }
        const cur = sigOf((await scanRoot(r.path)).workspaces)
        if (cur !== this.rootSigs.get(r.path)) {
          await indexRoot(r.path, { register: false })
          this.rootSigs.set(r.path, cur)
          this.log.log('info', '루트 인덱스 갱신', { root: r.path })
        }
      } catch (e) { this.log.log('warn', '루트 점검 실패', { root: r.path, err: String(e) }) }
    }
  }

  private writeState(cfg: DaemonConfig, ws: DaemonState['workspaces'], pending: PendingRequest[], ok: boolean, changed: boolean, now: number) {
    const st: DaemonState = {
      pid: process.pid, started: new Date(this.startedAt).toISOString(), updated: new Date(now).toISOString(),
      version: this.version(), autoRun: cfg.autoRun, pollMs: Number.isFinite(this.interval) ? this.interval : cfg.pollMs, rssMB: Math.round(process.memoryUsage.rss() / 1048576),
      lastTickOk: ok,
      pending: pending.slice(0, MAX_STATE_PENDING).map(r => ({ id: r.id, ref: r.ref, type: r.type, version: r.version, agent: r.agent, created: r.created, state: r.state })),
      pendingTotal: pending.length, lastSeen: this.lastSeen, currentJob: this.currentJob, workspaces: ws,
    }
    // updated/rss/pollMs 는 비교에서 제외: 내용 변화가 있거나 60초 지났을 때만 디스크에 쓴다
    const cmp = JSON.stringify({ ...st, updated: 0, rssMB: 0, pollMs: 0 })
    if (cmp === this.lastStateJson && now - this.lastStateWrite < 60_000) return
    this.lastStateJson = cmp; this.lastStateWrite = now
    try {
      const f = statePath()
      mkdirSync(dirname(f), { recursive: true })
      writeFileSync(f + '.tmp', JSON.stringify(st, null, 2) + '\n')
      renameSync(f + '.tmp', f)
    } catch (e) { this.log.log('warn', 'state.json 쓰기 실패', { err: String(e) }) }
  }

  private version(): string {
    try { return JSON.parse(readFileSync(join(this.appDir, 'package.json'), 'utf8')).version } catch { return '?' }
  }

  checkRss(limitMB = RSS_LIMIT_MB): boolean {
    const mb = footprintMB() // RSS 는 압축·스왑된 메모리를 빼고 세서 누수를 놓친다
    this.log.log('info', '메모리 점검', { footprintMB: Math.round(mb) })
    if (mb > limitMB) {
      this.log.log('warn', `메모리 ${Math.round(mb)}MB > ${limitMB}MB — 정상 종료 후 재시작`)
      this.exitCode = EXIT_RSS_RESTART
      this.stop()
      return true
    }
    return false
  }

  /** 정리: 자식 그룹 종료, watcher 닫기, 타이머 해제. 루프는 곧 끝난다. */
  stop(): void {
    if (this.stopping) return
    this.stopping = true
    this.queue.length = 0
    this.tracker.killAll('SIGTERM')
    setTimeout(() => this.tracker.killAll('SIGKILL'), 2000).unref()
    for (const w of this.watchers.values()) { try { w.close() } catch {} }
    this.watchers.clear()
    this.changeLoop?.stop()
    this.linkServer?.stop()
    this.indexSched.cancel()
    for (const t of this.timers) clearInterval(t)
    this.timers = []
    this.wake()
  }

  get isStopping() { return this.stopping }

  async loop(): Promise<void> {
    this.timers.push(setInterval(() => this.checkRss(), RSS_CHECK_MS))
    this.timers.push(setInterval(() => { void this.healthCheck() }, this.cfg().healthCheckMs))
    void this.healthCheck()
    this.startDriveChanges()
    if (this.updater) this.timers.push(setInterval(() => { void this.updater!.tick().catch(e => this.log.log('warn', '업데이트 점검 오류', { err: String(e) })) }, 60_000))
    while (!this.stopping) {
      try { await this.tick() } catch (e) { this.log.log('error', 'tick 오류', { err: String(e) }) }
      if (this.stopping) break
      if (this.wakeRequested) this.wakeRequested = false
      else await new Promise<void>(res => {
        const t = setTimeout(res, this.interval)
        this.wakeFn = () => { clearTimeout(t); res() }
      })
      this.wakeFn = null
    }
    if (this.jobWorker) await this.jobWorker.catch(() => {})
    if (this.scriptBusy) await this.scriptBusy.catch(() => {})
    await Promise.race([this.indexSched.flush(), new Promise(r => setTimeout(r, 5000).unref())])
    if (this.changeRun) await Promise.race([this.changeRun, new Promise(r => setTimeout(r, 5000).unref())])
    this.tracker.killAll('SIGKILL')
  }
}

/** `clipment daemon run` 본체. 종료 코드 반환. */
export async function runDaemon(deps: DaemonDeps = {}): Promise<number> {
  const logger = deps.logger ?? new Logger(logPath(), 5 * 1024 * 1024, !!process.stderr.isTTY)
  const lock = acquireLock(lockPath())
  if (!lock.ok) {
    console.error(`이미 실행 중인 데몬이 있습니다 (pid ${lock.pid}). 종료합니다.`)
    logger.log('info', '중복 실행 시도 — 종료', { other: lock.pid })
    return EXIT_OK
  }
  // launchd 출력 로그가 무한히 커지지 않게
  try { const f = join(clipmentHome(), 'daemon.launchd.log'); if (existsSync(f) && statSync(f).size > 1_000_000) truncateSync(f, 0) } catch {}
  const d = new Daemon({ ...deps, logger })
  if (process.env.CLIPMENT_NO_UPDATE_CHECK !== '1') d.enableUpdater()
  logger.log('info', '데몬 시작', { pid: process.pid, autoRun: loadDaemonConfig().autoRun })
  const onSig = (s: string) => () => { logger.log('info', `${s} 수신 — 정리 후 종료`); d.stop() }
  const handlers: [NodeJS.Signals, () => void][] = (['SIGTERM', 'SIGINT', 'SIGHUP'] as const).map(s => [s, onSig(s)])
  for (const [s, h] of handlers) process.on(s, h)
  try { await d.loop() } finally {
    for (const [s, h] of handlers) process.off(s, h)
    lock.release()
    logger.log('info', '데몬 종료', { exitCode: d.exitCode })
  }
  return d.exitCode
}
