import { existsSync, mkdirSync, readFileSync, writeFileSync } from '../core/nfs.ts'
import { dirname } from 'node:path'
import { AUTO_RUNS, type AutoRun } from './autorun.ts'
import { TTS_ENGINES } from '../core/tts.ts'
import { currentPlatform, defaultTtsEngineFor } from '../core/platform.ts'
import { daemonConfigPath } from './util.ts'

export interface DaemonConfig {
  /** AI 음성(TTS) 엔진 (say|openai|elevenlabs). 환경변수 CLIPMENT_TTS_ENGINE 이 우선 */
  ttsEngine: string
  autoRun: AutoRun; jobTimeoutMin: number; notify: boolean; pollMs: number; maxPollMs: number; maxAgeMin: number
  /** 헬스 체크 */
  /** 릴리스 코드 자동 업데이트 (기본 꺼짐). 켜면 릴레이가 새 서버로 갈아 끼우고 데몬이 새 릴리스를 자동 적용 */
  autoUpdate: boolean
  /** 컴퓨터 상태 파일(SPEC §20 .clipment/status/<machine>.json)을 다시 쓰는 간격(초, 기본 300) */
  heartbeatSec: number
  /** render_timeline 요청(SPEC §21.7)을 AI 없이 이 맥의 ffmpeg 로 렌더·게시 (기본 켜짐, 명시적 false 만 끔). autoRun 과 무관 */
  renderTimeline: boolean
  /** 새 프로젝트 자동 승인 (기본 켜짐, 명시적 false 만 끔). 끄면 아이폰 승인 제안 방식(SPEC §17). core/proposals.ts autoApproveEnabled 와 같은 규칙 */
  autoApprove: boolean
  healthCheckMs: number; unclaimedRepushMin: number; unclaimedNotifyMin: number; sessionStaleMin: number; sessionAlertRepeatMin: number; orphanCommentMin: number
}
export const DEFAULT_CONFIG: DaemonConfig = { ttsEngine: defaultTtsEngineFor(currentPlatform()), heartbeatSec: 1800, renderTimeline: true, autoApprove: true, autoRun: 'off', jobTimeoutMin: 30, notify: true, autoUpdate: true, pollMs: 5000, maxPollMs: 30000, maxAgeMin: 1440,
  healthCheckMs: 60_000, unclaimedRepushMin: 3, unclaimedNotifyMin: 10, sessionStaleMin: 2, sessionAlertRepeatMin: 30, orphanCommentMin: 30,
}

export function loadDaemonConfig(file = daemonConfigPath()): DaemonConfig {
  let j: any = {}
  let broken = false
  try { if (existsSync(file)) j = JSON.parse(readFileSync(file, 'utf8')) } catch { broken = true }
  const num = (v: unknown, d: number, min: number, max: number) => (typeof v === 'number' && Number.isFinite(v) ? Math.min(max, Math.max(min, v)) : d)
  const c = DEFAULT_CONFIG
  return {
    ttsEngine: typeof j.ttsEngine === 'string' && (TTS_ENGINES as readonly string[]).includes(j.ttsEngine.trim().toLowerCase()) ? j.ttsEngine.trim().toLowerCase() : c.ttsEngine,
    autoRun: AUTO_RUNS.includes(j.autoRun) ? j.autoRun : 'off',
    jobTimeoutMin: num(j.jobTimeoutMin, c.jobTimeoutMin, 1, 600),
    notify: j.notify === false ? false : true,
    // 기본 켜짐: 없는 파일·없는 필드는 true, 명시적 false 만 끔. 깨진(파싱 불가) 파일은 안전하게 false (relay/lib.ts readAutoUpdate 와 같음)
    autoUpdate: broken ? false : j.autoUpdate !== false,
    heartbeatSec: Math.round(num(j.heartbeatSec, c.heartbeatSec, 30, 3600)),
    renderTimeline: j.renderTimeline !== false,
    autoApprove: j.autoApprove !== false,
    pollMs: num(j.pollMs, c.pollMs, 1000, 600_000),
    maxPollMs: num(j.maxPollMs, c.maxPollMs, 1000, 600_000),
    maxAgeMin: num(j.maxAgeMin, c.maxAgeMin, 1, 100_000),
    healthCheckMs: num(j.healthCheckMs, c.healthCheckMs, 1000, 3_600_000),
    unclaimedRepushMin: num(j.unclaimedRepushMin, c.unclaimedRepushMin, 0.1, 10_000),
    unclaimedNotifyMin: num(j.unclaimedNotifyMin, c.unclaimedNotifyMin, 0.1, 10_000),
    sessionStaleMin: num(j.sessionStaleMin, c.sessionStaleMin, 0.1, 10_000),
    sessionAlertRepeatMin: num(j.sessionAlertRepeatMin, c.sessionAlertRepeatMin, 0.1, 10_000),
    orphanCommentMin: num(j.orphanCommentMin, c.orphanCommentMin, 0.1, 100_000),
  }
}

/** 기존 키는 보존하고 일부만 갱신 */
export function saveDaemonConfig(patch: Partial<DaemonConfig>, file = daemonConfigPath()): void {
  let j: any = {}
  try { if (existsSync(file)) j = JSON.parse(readFileSync(file, 'utf8')) } catch {}
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, JSON.stringify({ ...j, ...patch }, null, 2) + '\n')
}

/** 쓸 TTS 엔진 이름: 환경변수 CLIPMENT_TTS_ENGINE > daemon.json ttsEngine > say */
export function configuredTtsEngine(cfg: Pick<DaemonConfig, 'ttsEngine'> = loadDaemonConfig()): string {
  return process.env.CLIPMENT_TTS_ENGINE?.trim() || cfg.ttsEngine
}
