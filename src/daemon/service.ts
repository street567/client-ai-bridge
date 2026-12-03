// 데몬을 늘 켜 두는 방식(서비스 백엔드). 맥은 launchd(예전과 같음), 윈도우는 작업 스케줄러 자리(아직 미지원 — 분명히 알린다).
import { currentPlatform, serviceKindFor, type Platform } from '../core/platform.ts'
import * as L from './launchd.ts'

export interface ServiceBackend {
  readonly kind: 'launchd' | 'schtasks' | 'none'
  /** 이 컴퓨터에서 실제로 쓸 수 있는지 */
  readonly supported: boolean
  /** 지원하지 않으면 사람이 읽는 이유와 대안 */
  readonly unsupportedMessage?: string
  install(o: { bun: string; cli: string; killOrphans?: boolean }): ReturnType<typeof L.installDaemon>
  uninstall(o: { killOrphans?: boolean }): ReturnType<typeof L.uninstallDaemon>
  stop(o: { killOrphans?: boolean }): ReturnType<typeof L.stopDaemon>
  restart(): { ok: boolean; message: string }
  status(): L.DaemonStatus
}

export class UnsupportedServiceError extends Error {}

export const launchdBackend: ServiceBackend = {
  kind: 'launchd', supported: true,
  install: o => L.installDaemon(o),
  uninstall: o => L.uninstallDaemon(o),
  stop: o => L.stopDaemon(o),
  restart: () => L.restartDaemon(),
  status: () => L.daemonStatus(),
}

const WIN_MSG = '윈도우 백그라운드 실행(작업 스케줄러)은 아직 지원하지 않습니다. 지금은 터미널에서 `clipment daemon run` 을 켜 두거나 Claude 채널 세션을 쓰세요.'
const OTHER_MSG = '이 운영체제에서는 데몬 자동 실행을 지원하지 않습니다. 터미널에서 `clipment daemon run` 을 켜 두세요.'

/** 자리표시자: 무엇을 하든 지원하지 않는다는 오류 (status 만 "설치 안 됨"으로 답한다) */
function unsupportedBackend(kind: 'schtasks' | 'none', message: string): ServiceBackend {
  const fail = (): never => { throw new UnsupportedServiceError(message) }
  return {
    kind, supported: false, unsupportedMessage: message,
    install: fail, uninstall: fail, stop: fail,
    restart: () => ({ ok: false, message }),
    status: () => ({ installed: false, loaded: false, lockPid: null, lockAlive: false, duplicates: [], state: null, plist: '' }),
  }
}

export function serviceBackend(p: Platform = currentPlatform()): ServiceBackend {
  const kind = serviceKindFor(p)
  if (kind === 'launchd') return launchdBackend
  if (kind === 'schtasks') return unsupportedBackend('schtasks', WIN_MSG)
  return unsupportedBackend('none', OTHER_MSG)
}
