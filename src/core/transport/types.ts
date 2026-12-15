import type { Workspace } from '../paths.ts'

/** list 의 선택 인자. strict 면 폴더가 없을 때(ENOENT)만 빈 목록이고 그 밖의 입출력 오류는 CloudReadError 로 던진다. */
export interface ListOptions { strict?: boolean }

/**
 * 워크스페이스 파일을 읽고 쓰는 저장소 전송 계층 (플랫폼·클라우드와 무관한 같은 인터페이스).
 * `rel` 은 워크스페이스 루트 기준 POSIX 상대 경로다. 절대 경로·`..`·심볼릭 링크로 루트 밖으로 나가는 경로는 거부한다(ValidationError).
 * 구현: FolderTransport(로컬 클라우드 폴더 — 구글 드라이브 데스크톱·iCloud·Dropbox·OneDrive), 이후 gdrive-api(2단계).
 */
export interface CloudTransport {
  readonly kind: 'folder' | 'gdrive-api'
  /** 불변 계약 파일: 원자적으로 쓰고, 이미 있으면 실패 (writeJsonNew 와 같다). 스키마 검증 포함(SPEC §18). */
  writeNew(ws: Workspace, rel: string, data: string | Uint8Array): Promise<void>
  /** 임시 파일 + rename 으로 원자적 교체 (기존 atomicWriteReplace). */
  writeReplace(ws: Workspace, rel: string, data: string | Uint8Array): Promise<void>
  /** 제자리 덮어쓰기(rename 금지 — 드라이브에서 파일 id 가 바뀜). 썼으면 true, skipUnchanged 로 건너뛰었으면 false. */
  writeInPlace(ws: Workspace, rel: string, data: string | Uint8Array, opts?: { skipUnchanged?: boolean }): Promise<boolean>
  /** 없음·자리표시자·읽기 오류는 모두 null (readJson 과 같다). */
  read(ws: Workspace, rel: string): Promise<Uint8Array | null>
  /** 없음·자리표시자는 null, 그 밖의 입출력 오류는 CloudReadError (readJsonStrict 와 같다). */
  readStrict(ws: Workspace, rel: string): Promise<Uint8Array | null>
  /** 폴더 안 항목 이름(점으로 시작하는 임시 파일·자리표시자 제외). 폴더가 없으면 빈 목록. */
  list(ws: Workspace, relDir: string, opts?: ListOptions): Promise<string[]>
  exists(ws: Workspace, rel: string): Promise<boolean>
}
