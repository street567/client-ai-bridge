// 버전의 편집 구성(리소스, SPEC §19, 1.15): versions/vNNN/timeline.json. 게시할 때만 쓰고 불변.
import { ValidationError } from './paths.ts'
import { assertValid } from './validate.ts'

export interface TimelineItem {
  id: string; kind: string; name: string; start: number; end: number
  sourceIn?: number; role?: string; note?: string
}
export interface Timeline {
  schema: 1; version: number; created: string; items: TimelineItem[]
  /** 1.17 (§21.7): 이 버전을 만든 편집 타임라인 전체와 렌더 정보 */
  edit?: Record<string, unknown>; render?: Record<string, unknown>
}

/**
 * 게시 입력(items 배열)을 검사한다. 인코딩 전에 불려서, 틀리면 아무것도 만들기 전에 오류로 거절한다.
 * 스키마(파일 이름만·id 형식 등) 외에 id 중복과 end <= start(리더가 무시하는 항목)도 거절한다.
 */
export function assertTimelineItems(items: unknown): asserts items is TimelineItem[] {
  if (!Array.isArray(items)) throw new ValidationError('timeline 은 항목 배열이어야 합니다')
  assertValid('timeline', { schema: 1, version: 1, created: '', items }, 'timeline')
  const seen = new Set<string>()
  for (const it of items as TimelineItem[]) {
    if (seen.has(it.id)) throw new ValidationError(`timeline 의 id 가 겹칩니다: ${it.id}`)
    seen.add(it.id)
    if (!(it.end > it.start)) throw new ValidationError(`timeline 항목 ${it.id}: end 는 start 보다 커야 합니다`)
  }
}

export function buildTimeline(version: number, items: TimelineItem[], extra?: { edit?: Record<string, unknown>; render?: Record<string, unknown> }): Timeline {
  const t: Timeline = { schema: 1, version, created: new Date().toISOString(), items, ...(extra?.edit ? { edit: extra.edit } : {}), ...(extra?.render ? { render: extra.render } : {}) }
  assertValid('timeline', t, `v${version} timeline.json`)
  return t
}
