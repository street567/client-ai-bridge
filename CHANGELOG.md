# 변경 이력

## 0.23.0 — 보내기 전 코멘트 삭제 · 사람이 직접 완료·안 고침 (계약 1.28, SPEC §30·§15)
- **`deleted` 상태**: reply `status` 에 `deleted` 추가(사람 `author=user` 만 유효, 다른 작성자가 파일로 쓴 것은 무시). 유효한 `deleted` 답글이 있으면 현재 상태는 항상 `deleted`(고정). `list_comments`·`clipment comments` 기본 결과와 `status=open` 에서 빠지고 `status=deleted` 를 명시해야 보인다.
- **요청에서 제외**: `wait_for_requests`·채널 알림·데몬 알림은 `apply_feedback`/`answer` 요청의 `commentIds` 에서 삭제된 코멘트를 빼고 모두 삭제됐으면 요청을 내보내지 않는다. 암묵적 "열린 것 전부"는 그 버전 코멘트가 전부 삭제됐을 때만 제외(그 외에는 목록이 deleted 를 뺌).
- **AI 는 deleted 를 못 씀**: `reply` 도구·`clipment reply` 는 `status=deleted` 를 거부한다. 답글을 쓰기 직전에 현재 상태를 다시 읽어 이미 `deleted` 면 쓰지 않는다(§30 경쟁 상태).
- **확인됨 (§15)**: 상태를 정한 가장 최근 답글이 사람(`user`)의 `done`·`wontfix` 이고 그 뒤 확인 답글이 없으면 `approved=true`. 뒤에 `pending` 이 오면 풀리고, AI 가 새로 done 을 달면 확인 필요로 돌아간다.
- 시험 `test/comment-delete.test.ts`(시험 벡터 `conformance/comment-delete.json` status 전부 + 목록·요청·거부·경쟁 상태), `SUPPORTED` 1.28.

## 0.22.0 — 맥 직접 연결 (계약 1.27, SPEC §29) — 선택 기능, 기본 꺼짐
- **서버** `src/daemon/linkserver.ts`: 켜져 있으면 데몬이 `127.0.0.1:<포트>`(기본 47820)에서 HTTP 를 받는다. 모든 요청 `Authorization: Bearer <secret>`(상수 시간 비교, 없거나 틀리면 401), IP 당 분당 120건·인증 실패 10회 넘으면 429(터널이 붙이는 `X-Forwarded-For` 의 마지막 값 기준). `GET /v1/health`, `GET /v1/ws/<ws>/index`(§28 목차를 그 순간 계산, 디스크 목차와 같은 내용), `GET /v1/ws/<ws>/file?path=`(목차에 실리는 파일만 — `linkFileAllowed`, 경로 이탈·절대 경로·역슬래시·NUL·심볼릭 링크 밖은 404, `preview.mp4`·`link.json` 제외, 5MB 초과 413), `POST /v1/ws/<ws>/poke`(즉시 점검). 쓰기·명령 실행·영상 없음.
- **켜고 끄기** `clipment link on [--port N]|off|status|rotate`(`src/linkcli.ts`, `src/core/link.ts`): `on` 은 `tailscale funnel --bg --yes --https=443 <포트>` 로 Funnel 을 켜고 `~/.clipment/link-state.json`(0600)에 상태·비밀(32바이트 base64url)을 저장하고 모든 워크스페이스에 `.clipment/link.json` `{schema,machine,url,secret,updated}` 를 쓴다(끄면 지움, `rotate` 는 비밀 교체). 비밀은 어디에도 출력하지 않고 지문만 보인다. 데몬은 매 tick 상태 파일을 보고 서버를 열고 닫는다. **설치·업데이트가 자동으로 켜지 않는다.**
- 시험 `test/link.test.ts`: 인증·속도 제한·시험 벡터 `conformance/link-file.json`·심볼릭 링크·목차 일치·5MB 상한·poke·CLI(가짜 tailscale)·데몬 연결(서버 열기·link.json·poke 가 tick 깨움·끄면 닫고 지움).

## 0.21.2 — 쓰는 양 줄이기 (계약 1.26.1)
- (0.21.1 은 이미 나간 뒤라 같은 내용을 0.21.2 로 낸다.) **같은 내용은 다시 쓰지 않는다**: 상태 파일은 내용(`updated` 제외)이 같고 마지막으로 쓴 지 heartbeat 의 절반이 안 됐으면 건너뛰고, 렌더러 능력 파일은 내용(`updated` 제외)이 같으면 건너뛴다(`updated` = 내용이 마지막으로 바뀐 때). 워크스페이스 목차(`workspace-index.json`)는 `files` 가 지난번(디스크의 것 포함)과 같으면 쓰지 않고 `updated`·`seq` 는 `files` 가 바뀔 때만 오른다.
- **목차에서 `status` 제거**(계약 1.26.1, SPEC §28.1): 맥 생존은 §20 상태 파일로 본다. 폰은 목차가 오래돼 보여도 낡았다고 보지 않는다.
- **heartbeat 기본 1800초**(전 300): 폰은 heartbeatSec×3 안이면 살아 있다고 보므로 앱 변경 없음. 기존 daemon.json 의 값이 있으면 그대로.
- **tick 요약 기록**: `틱 요약 {written, apiSent, apiLimited, api{요청 종류별 수}}` — 쓴 파일 수·드라이브 요청 수(종류별). 0.21.1 데몬이 변경 없는 tick 에도 요청을 90건 안팎 보내는 것이 관찰돼 종류별 수를 같이 남긴다.

## 0.21.1 — 드라이브 API 요청 한도(쿼터) 초과 수정
- **원인**: 0.21.0 은 tick(7.5~30초)마다 코멘트·답글·진행·요청 파일을 전부 드라이브 API 로 다시 읽고(파일마다 다운로드, 없는 파일·폴더는 매번 목록 조회) 이 맥에서 "Units per minute per user" 403 `rateLimitExceeded` 가 계속 나 첫 tick 이 끝나지 않았다(5개 워크스페이스·약 800 파일). 실험 데이터(워크스페이스 5·프로젝트 15·파일 약 90)로 재면 변경 없는 tick 하나가 요청 80건 → 0건.
- **읽기는 로컬 폴더가 먼저**: `RoutedTransport` 의 읽기·나열·존재 확인은 폴더만 본다. API 는 (1) 계약 파일 쓰기(API → 실패 시 폴더), (2) 변경 감시(changes)가 "방금 바뀌었다"고 알린 파일(`fetchChanged`, 폴더에 오기 전까지 hot 10분)·방금 API 로 쓴 파일에만 읽는다. 목록은 폴더 + hot 이름의 합집합이라 API 목록 조회가 없다.
- **요청 예산** `DriveApi`: 토큰 버킷 초당 5건(전역, 기다림), 쿼터 403(`rateLimitExceeded` 등)·429 는 `DriveRateLimitError` 로 2초부터 두 배씩 최대 5분(Retry-After 가 더 길면 그만큼) 쉬고, 쉬는 동안은 요청을 **보내지 않고** 바로 폴더로 넘어간다(tick 은 실패하지 않음). 성공하면 되돌아옴. 일반 403(권한)은 쿼터로 보지 않는다.
- **tick 당 요청 수 기록**: 데몬이 tick 마다 `드라이브 요청 수 (tick)` `{sent, limited}` 를 남긴다(보낸 요청이 있거나 막힌 것이 있을 때만).
- 시험 `test/gdrive-budget.test.ts`: 토큰 버킷·403 백오프(보내지 않음·지수·Retry-After·상한)·워크스페이스 5개 tick 당 요청 상한(첫 tick 49건, 이후 0건)·쿼터 403 에서도 tick 이 실패하지 않고 폴더로 계속.

## 0.21.0 — 구글 드라이브 REST 전송 켜기(단계 B) · 워크스페이스 목차(계약 1.26)
- **워크스페이스 목차**(계약 1.26, SPEC §28): 데몬이 워크스페이스마다 `.clipment/workspace-index.json` `{schema, machine, updated, seq, status, files}` 을 쓴다(`src/core/wsindex.ts`). `status` 는 상태 파일과 같은 객체, `files` 는 폰이 자동으로 받는 계약 파일(+ `preview.mp4`)의 `{md5, size, modified}`(싣는 규칙 `workspaceIndexListed` = `spec/conformance/workspace-index.json`; 숨김 임시·`original.*`·`resources/**`·`.m4a` 제외). 폰은 이 파일 하나만 읽고 md5 가 다른 것만 받는다. 이름이 `index.json` 이 아닌 이유: 루트 인덱스(§9)와 겹침. 쓰는 때: 맥이 쓴 뒤 2초 모아서(`IndexScheduler`, 폴더 감시·드라이브 변경 감시가 표시), heartbeat 마다, 데몬 시작 때. md5 는 (경로, 크기, 수정 시각) 캐시, 내용이 이 맥에 없는(dataless) 파일은 읽지 않고 건너뜀. 스키마 검증 후 전송 계층 `writeReplace`(드라이브 로그인이면 API, 실패하면 폴더). 실패는 기록만 하고 게시를 막지 않는다. `seq` 는 시계 기반 엄격 증가.
- **구글 드라이브 REST 켜짐**: 로그인(`clipment drive login`)이 있으면 기본으로 켜진다(코드 변경 없이 단계 B 마무리 점검: 미완 TODO·꺼진 플래그 없음). API 오류는 폴더로 폴백, `CLIPMENT_GDRIVE=0` 으로 끔. 상태 파일·목차도 이 전송을 탄다.

- **왜**: 구글 드라이브 데스크톱이 작은 파일을 올리고 내려받는 데 몇 초~14분이 걸려, 폰 코멘트가 맥에 늦게 오고 맥 답글이 폰에 늦게 갔다. 계약·폰이 보는 파일 이름·내용·JSON 은 그대로, 맥이 드라이브 REST API 로 직접 읽고 쓴다.
- **로그인** `clipment drive login|logout|status`(`src/drivecli.ts`, `src/core/gdrive/auth.ts`): OAuth 2.0 설치형(루프백 `127.0.0.1:<임의 포트>` + PKCE S256, 범위 `drive`). 클라이언트 id/secret 은 `~/.clipment/google-oauth.json`(`{"client_id","client_secret"}`)에서만 읽는다(저장소·릴리스에 없음, 없으면 만드는 법을 안내하고 종료 코드 1). 리프레시 토큰은 키체인 `clipment-gdrive`(비밀은 `security -i` 표준 입력으로 넘겨 인자 목록에 안 남김), 액세스 토큰은 메모리(만료·401 때 갱신), 계정 이메일은 `gdrive.json`.
- **위치 찾기** `src/core/gdrive/locate.ts`: 워크스페이스 폴더 id 는 드라이브 데스크톱이 폴더에 남기는 확장 속성 `com.google.drivefs.item-id#S` 를 먼저 쓰고(`xattr -p`, API 로 폴더인지 확인), 안 되면 이름으로 `내 드라이브`/`My Drive`·`공유 드라이브`/`Shared drives` 부터 걷는다. 상대 경로 → id 캐시, 404 가 나면 비움. 로그인한 계정의 `GoogleDrive-<이메일>` 안 워크스페이스에만 쓴다.
- **전송** `src/core/transport/gdrive.ts`: `GDriveApiTransport`(multipart 업로드, writeNew 는 같은 이름이 있으면 실패·없는 하위 폴더 생성, writeReplace/writeInPlace 는 같은 파일 id 의 내용만 교체(id 유지)·없으면 생성·skipUnchanged 는 내용 비교, 읽기 404=null·그 밖의 HTTP/네트워크 오류는 `CloudReadError`), `RoutedTransport`(계약 파일은 API → 실패 시 폴더로 전환·한 번만 기록, 나열은 API+폴더 합집합, 그 밖의 파일은 폴더). 쓰기 전 스키마 검증(§18)·경로 검사는 폴더 전송과 같은 함수.
- **API 로 다루는 파일**: `<프로젝트>/comments|requests|locks/*.json`, `replies|progress/<id>/*.json`, `.clipment/proposals|status/*.json` 만. 영상·편집 모델·`project.json`·`ai.json`·새 프로젝트 만들기는 폴더 그대로(폴더가 아직 안 올라온 프로젝트·`.clipment` 를 API 가 새로 만들어 중복시키지 않음).
- **직접 fs 읽기 정리**: API 로 쓴 파일은 드라이브 데스크톱이 내려받기 전에는 로컬 폴더에 없으므로 `addProgress` 의 요청 존재 확인, 제안 목록(`proposals.ts`), 프로젝트 기록 판정(`aimode.ts` 답글·버전 나열)을 전송 계층(`pathExists`·`listNames`)으로 돌렸다.
- **빠른 읽기** `src/daemon/gdrive-changes.ts`: 로그인돼 있으면 데몬이 changes API 를 돈다. 시작 토큰을 한 번 받고, 이전 호출이 끝난 5초 뒤에 다음 호출(겹치지 않음·쌓지 않음), 429/5xx/네트워크 오류는 30초·60초·120초… 최대 5분 뒤 재시도하고 성공하면 5초로 복귀. 페이지 토큰은 계정별로 `~/.clipment/gdrive-changes/` 에 저장하고 처리가 끝난 뒤에만 앞으로 보낸다(처리 실패면 같은 변경을 다시). 등록 워크스페이스 안의 코멘트·답글·요청·잠금·제안 파일이 바뀌면 API 로 읽어 확인한 뒤 폴더 감시와 같은 tick(요청 감지·알림·자동 처리)을 깨운다. 중복(API+폴더)은 tick 의 기존 dedupe·프로젝트 잠금이 막는다. 폴더 감시는 그대로 보조로 돈다. `wake()` 는 tick 중에 와도 잃지 않는다.
- `CLIPMENT_GDRIVE=0` 이면 항상 폴더 방식. 로그인이 없으면 이전과 완전히 같다. 시험: `test/gdrive.test.ts`(가짜 드라이브 `test/gdrive-helpers.ts`, 실제 네트워크·키체인 안 씀).

## 0.20.0 — 지난 버전 영상 정리(계약 1.25) · 저장소 인터페이스 · 원본은 마지막에
- **지난 버전 영상 정리**(계약 1.25, SPEC §27, 2026-12-15 사용자 결정): 새 영상 버전 게시가 원본까지 끝까지 성공하면 `src/core/prune.ts pruneOldVideos` 가 같은 프로젝트의 더 오래된 버전 `preview.mp4`·`original.*` 만 지운다. 지우기 전에 `versions/vNNN/pruned.json` 을 먼저 써서 앱이 "정리됨"과 "올라오는 중"을 구별한다. 최신 버전·`upload.json` 지정 버전은 지우지 않고, meta·타임라인·대본·내보내기·코멘트는 남긴다. 기능이 처음 게시할 때 `.clipment/prune-since.json` 을 한 번 써서 그 이후 버전만 대상(이미 있던 영상은 지우지 않음). 워크스페이스 `workspace.json keepOldVideos: true`(폰 앱 설정, 기본 꺼짐)면 지우지 않는다. 정리 실패는 게시를 실패시키지 않는다. 순수 규칙 `pickPrunable` = `spec/conformance/prune.json`.
- **저장소 인터페이스** `src/core/transport/`: 워크스페이스 파일 읽기·쓰기를 `CloudTransport`(writeNew·writeReplace·writeInPlace·read·readStrict·list·exists) 하나로 모으고 지금은 `FolderTransport`(로컬 클라우드 폴더)만 쓴다. `FallbackTransport` 는 다음 단계(구글 드라이브 API 직접 쓰기·읽기, 실패 시 폴더)를 위한 래퍼. 동작 변화 없음.
- **원본은 마지막에**: 게시 때 미리보기·meta 폴더를 먼저 공개하고 큰 `original.<ext>` 는 그 뒤 숨김 임시 이름으로 복사 후 rename. 드라이브·iCloud 가 작은 파일을 먼저 올려 폰이 새 버전을 빨리 본다. 원본 복사가 실패하면 meta 에서 `original` 을 빼서 없는 파일을 가리키지 않는다.
- 지원 계약 1.25, spec 동기화.

## 0.19.1 — 새 프로젝트 자동 승인 (기본 켜짐)
- **자동 승인** `proposals.ts autoApproveEnabled`(2026-12-14 사용자 결정): `clipment init`·MCP `propose_project` 가 아이폰 승인 없이 바로 프로젝트를 만들고 `status: "created"` 를 돌려준다 → AI 는 곧바로 publish. 같은 slug 의 대기 제안은 처리됨(`created`, "자동 승인")으로 닫아 폰의 승인 카드가 사라진다. 켜기 전에 올라간 대기 제안은 다음 publish(`requireProjectForPublish`) 때 만들어진다.
- 끄기: `clipment daemon config --auto-approve off`(daemon.json `autoApprove: false`) 또는 `CLIPMENT_AUTO_APPROVE=0|off|false|no`(환경변수 우선). 끈 맥은 지금까지와 같은 제안 방식(SPEC §17). 필드·파일 없음·깨진 파일 = 켜짐.
- 계약(spec/)은 바꾸지 않음: 폰은 새 프로젝트 폴더를 평소처럼 발견한다. 시험: `test/proposals.test.ts` "자동 승인", 다른 시험은 `test/helpers.ts` 에서 `CLIPMENT_AUTO_APPROVE=0`(제안 방식 기준).

## 0.19.0 — 처리 주체는 프로젝트를 만들 때 고정(계약 1.24) · 구글 드라이브 안정화
- **영상 없는 버전 `meta.by: "mac"`**(계약 1.24 §25.2): 맥이 게시한 영상 없는 버전은 맥 기록으로 읽힌다(`by` 가 `phone`·`app` 이 아니면 맥). 기록 판정(`readAiHistory`)도 같은 규칙.
- **업로드 글 기본 대상 = 영상 비율**(§16, QA BUG-7): `targets.json` 이 없으면 가장 최근 버전 해상도로 세로 쇼츠·릴스 / 가로 유튜브 / 정사각 유튜브·릴스(모르면 쇼츠·릴스). 정해진 대상 `x`(X) 추가.
- **만들 때 `ai.json` mac 을 가장 먼저**: `initProject`(사람이 승인한 제안 §17 의 실행 = `settleProposals`, 시험·내부 호출)가 `<프로젝트>/ai.json` `{schema:1, aiMode:"mac", set, by:"mac"}` 을 `versions/`·`project.json` 보다 먼저 쓴다(`writeProjectAiOnCreate`, 이미 있으면 보존). 이후 단계가 실패하면 이 파일도 지워 빈 폴더를 남기지 않는다. 이미 있는 프로젝트(1.24 이전)에는 쓰지 않는다 — 앱이 사람의 첫 요청 때 고정한다.
- 그 뒤 모든 판정(요청 대기·알림·health·isIdle·CLI)은 `ai.json` 만 본다(우선순위는 1.22 그대로: project > workspace > 기록 > auto). lite 워크스페이스 안에서 맥이 만든 프로젝트도 mac 으로 처리한다.
- 지원 계약 1.24(1.23 §26 프록시는 이 플러그인이 쓰지 않는 파생 파일이라 구현 없음), spec 동기화(앱 모노레포 street567/clipment-client `mobile/ios/spec`, `scripts/sync-spec.sh`). 시험: `test/project-ai-create.test.ts`, 시험 벡터 `conformance/project-ai-create.json`(맥 사례).
- **주기 파일 제자리 덮어쓰기** `fsutil.writeInPlace`: 상태 파일(`.clipment/status/<machine>.json`, 하트비트마다)을 `.tmp → rename` 대신 같은 파일에 덮어쓴다. 구글 드라이브는 rename 을 "옛 파일 휴지통 + 새 id 파일"로 올려, 파일 id 로 읽는 폰이 옛 사본에 머물 수 있었다. 렌더러 능력(`.clipment/renderers/`)·버전 파일(`.clipment/agents/`)도 같은 길로 쓰고 내용이 같으면 쓰지 않는다. 쓰기 전 스키마 검증은 그대로. 한 번 쓰는 계약 파일(제안·버전·내보내기 등)은 원자 교체 유지.
- **dataless 파일 내려받기**(맥) `src/core/iopolicy.ts`: CLI·데몬·MCP 서버가 시작할 때 `setiopolicy_np(MATERIALIZE_DATALESS_FILES, PROCESS, ON)` 을 켜서, 내용이 아직 클라우드에만 있는 파일을 읽으면 운영체제가 내려받는다(이전에는 EDEADLK). 데스크톱 확장(.mcpb, Node)은 bun:ffi 가 없어 건너뛴다.
- **코멘트를 못 읽으면 0개가 아니라 오류** `readJsonStrict`·`CloudReadError`: 코멘트·답글 읽기(listComments·listReplies·getComment)는 없음·자리표시자·JSON 깨짐만 건너뛰고 그 밖의 입출력 오류는 던진다. 데몬 자동 처리는 AI 를 띄우지 않고 `failed`(`cloud_offline`)를 남기고, MCP `list_comments`·`get_thread` 는 빈 목록 대신 오류를 돌려준다. (전에는 열린 코멘트 6개가 있는 요청을 "0개"로 보고 끝냈다.)

## 0.18.1 — 메모리 누수 수정
- **누수 원인 제거** `src/core/nfs.ts`: Bun 1.3.12 는 동기 fs 함수에 한글 등 비ASCII 문자열 경로를 주면 호출마다 네이티브 메모리를 잃는다. 워크스페이스가 `내 드라이브` 아래면 채널 서버가 시간당 약 200MB 씩 커졌다. 경로를 Buffer 로 넘기는 겉싸개로 `src/` 의 동기 fs 호출을 모두 바꿈(릴레이는 홈 폴더의 설정·상태만 읽어 제외).
- **메모리 안전장치**: 채널 서버가 5분마다 실제 사용량을 보고 400MB 를 넘으면 한가할 때, 1000MB 를 넘으면 바로 스스로 다시 시작(릴레이가 이어받음).
- 데몬의 200MB 한도는 RSS 로 재서 압축·스왑된 메모리를 놓쳤다 → phys_footprint 로 잼(`src/core/footprint.ts`).

## Unreleased (0.18.0) — 프로젝트 처리 주체 고정 (계약 1.22, SPEC §25)
- **처리 주체 판정** `projectAiMode`(`src/core/aimode.ts`): 프로젝트 `<프로젝트>/ai.json`(mac|lite) > 워크스페이스 `aiMode`(lite|mac) > 기록(맥 기록 = 영상 버전·user/gemini-lite 가 아닌 답글·via mac 편집 → mac, 라이트 기록 = gemini-lite 답글·편집 → lite, 둘 다면 mac) > auto. 순수 `resolveProjectAiMode`·`historyMode` 는 `spec/conformance/project-ai-mode.json` 통과.
- **lite 프로젝트 요청은 가져가지 않는다**: `pendingRequests` 가 프로젝트 단위로 판정(워크스페이스 lite 도 같은 경로 — 프로젝트 ai.json mac 이면 워크스페이스 lite 보다 우선)하므로 wait_for_requests·채널/데몬 알림·autoRun·render_timeline·재알림이 모두 건너뜀. health stale 코멘트·데몬 isIdle·CLI requests/watch 도 프로젝트 단위.
- **표시**: wait_for_requests 요청마다·`list_projects` 항목마다 `aiMode {aiMode, source: project|workspace|history|auto}`, `list_comments` 는 `{ project, aiMode, comments }` 로 바뀜. CLI `clipment projects` 에 `처리:` 열.
- **사람용 CLI** `clipment ai <project> [mac|lite|--clear]`: ai.json 쓰기(by "mac", 스키마 `projectAi` 검증)·삭제. MCP 도구는 없음(AI 는 쓰지 않음).
- 지침(MCP instructions·apply-feedback 스킬): aiMode 를 먼저 확인, lite 는 처리하지 않음, Gemini Lite 결과가 있는 프로젝트는 사람이 맥으로 다시 보낸 경우에만 그 결과 위에서 이어 고침. 지원 계약 1.22, spec 동기화(clip-review-zero 3e49881).

## Unreleased (0.17.0) — 라이트 모드 워크스페이스 (계약 1.21, SPEC §24)
- **`workspace.json` `aiMode`**(auto|lite|mac, 없음·모르는 값 = auto) 읽기: `src/core/aimode.ts`(`parseAiMode`·`readWorkspaceAiMode`·`macHandlesWorkspace`·순수 `pickProcessor` — `spec/conformance/ai-mode.json` 통과, `LITE_AGENT` = "gemini-lite").
- **lite 워크스페이스의 요청은 맥이 가져가지 않는다**(옛 앱이 써도): `pendingRequests` 에서 빼서 wait_for_requests·채널 알림·데몬 알림·autoRun·render_timeline·unclaimed 재알림이 모두 건너뜀, health 미처리 요청·stale 코멘트 집계 제외, 데몬 업데이트 한가함 판단 제외, CLI `requests`(빈 목록 + 안내)·`watch` 제외. 맥은 aiMode 를 바꾸지 않는다.
- `clipment workspaces` 에 `처리: 자동|라이트|맥 전용` 표시, `list_workspaces`·`workspaceStatuses` 에 `aiMode`. 지원 계약 1.21, spec 동기화(clip-review-zero 929b09c).

## Unreleased (0.16.0) — 표준 타임라인 OpenTimelineIO 쌍둥이 (계약 1.20, SPEC §23)
- **`src/core/edit/otio.ts`**(순수, 외부 라이브러리 없음): `toOtio`/`otioText`(편집 타임라인 → OTIO JSON Timeline.1·Stack.1·Track.1·Clip.2·Gap.1·ExternalReference.1/MissingReference.1·LinearTimeWarp.1·Marker.2, RationalTime = canvas.fps 정수 프레임) · `fromOtio`(되읽기: metadata.clipment 로 원래 타임라인 그대로, 다른 편집기에서 추가한 클립은 위치·구간·배속으로 항목). 화면 항목 → Video, 소리 항목 → Audio, 겹침은 레인(위아래 순서 보존), video 원본 소리는 "· sound" Audio 사본, 글자·단색은 metadata 를 품은 Gap, 숨김·음소거 → enabled false, 코멘트 → Marker(tag 색). `spec/conformance/otio.json` 통과, 왕복(타임라인→otio→타임라인, otio→타임라인→otio 같은 바이트).
- **쌍둥이 파일 쓰기**: 영상 없는 버전 게시(`publishLiveVersion`)와 1.17 타임라인 렌더 게시(`renderAndPublish` → `publishVersion` `timelineOtio`)가 같은 stage 에서 `versions/vNNN/timeline.otio` 를 함께 공개(버전에 고정된 edit 그대로, 마커 없음). 스냅샷을 쓰면(`initTimeline`·`compactTimeline`) `edit/snapshots/<id>.otio` 도(선택 파일 — 실패해도 스냅샷은 그대로). 제목 = project.json title, target_url = 리소스 상대 path. 쓰기 전 스키마 `otio` 검증(`kindForPath`).
- FCPXML·MCP/CLI 내보내기는 아직 없음. 지원 계약 1.20, spec 동기화(clip-review-zero 4eb3fb5).

## Unreleased (0.15.0) — 원본 촬영 시각·기초 구조 순서 (계약 1.19, SPEC §21.6)
- **리소스 `captured`**: `resource_add`/`clipment resource-add` 가 원본 메타데이터에서 촬영 시각을 읽어 기록한다 — 영상·소리는 ffprobe 태그(`com.apple.quicktime.creationdate` → format `creation_time` → stream `creation_time`), 사진은 EXIF `DateTimeOriginal`(+`OffsetTimeOriginal`, 없으면 이 컴퓨터 시간대; exiftool 이 있으면 그것, 없으면 맥 ImageIO). 모르면 생략(파일 시각으로 지어내지 않음, 1971 년 전 값은 무시). `src/core/edit/captured.ts`.
- **넣은 순서**: 새 리소스의 `created` 는 이미 있는 리소스보다 반드시 1ms 뒤. 여러 개를 한 번에(`resource_add` `paths`, CLI 파일 여러 개, `addResources`) 넣으면 그 순서대로 엄격히 증가.
- **기초 구조**: `timeline_init(from_sources=true, order?, paths?, resource_ids?)` / `clipment timeline-init <project> --from-sources [<file>…] [--order captured|added] [--ids …]` — 원본들을 순서대로 main 트랙에 빈틈없이 이어 붙인 첫 스냅샷(영상 = 전체 길이, 사진 = 3초, 소리만 있는 원본은 sound 트랙 0초부터, 캔버스는 첫 영상·사진 기준 — 폰 BaseStructure 와 같은 규칙). 순서 `captured`(촬영 시간순, 기본; 없으면 created, 시점 비교, 동률 id) | `added`((created, id)). 순수 함수 `sortSources`(model.ts, `spec/conformance/source-order.json` 통과)·`baseTimeline`(start.ts).
- 지침: 코멘트 `resource.id` 가 버전·편집 항목에 없으면 앱에서 추가한 원본(rid) — `resources_list` 로 찾는다(AI 방식 프로젝트 포함). 원본은 사람이 앱에서 넘긴 것만.
- 지침(MCP instructions·도구 설명·apply-feedback 스킬·AGENTS.md): 순서는 사람이 말한 것 > 프로젝트 지침 > 기본 captured. 지원 계약 1.19, spec 동기화(clip-review-zero ca37f43).

## Unreleased (0.14.1) — 폰 직접 편집 숨김: 사람은 코멘트만, 타임라인은 AI 가 시작
- 앱이 편집 화면 입구를 기능 플래그 뒤로 숨겨(기본 꺼짐) 폰은 `edit/` 를 만들지 않는다. 모든 수정은 코멘트로 온다.
- **MCP `timeline_init`** / CLI `timeline-init`: `canvas` 로 빈 타임라인 시작(새 프로젝트), `from_latest`(또는 `version`)로 기존 영상 버전에서 시작 — 폰 EditStart 와 같은 규칙(버전에 고정된 edit 가 있으면 이어받기, 아니면 그 버전 영상을 원본 우선·없으면 미리보기로 리소스 등록해 main 트랙 `clip-1` 하나). 이미 있으면 그대로(`existed`). 코어 `startTimelineFromVersion`(`src/core/edit/start.ts`).
- 지침(MCP instructions·apply-feedback 스킬·AGENTS.md): 새 프로젝트(영상 버전 없음, 또는 요청·지침이 타임라인 지정)는 첫 편집부터 timeline_init → resource_add → timeline_apply → timeline_render(publish=true). 기존 영상 버전 프로젝트는 기존 방식 유지, 사람이 "타임라인으로 바꿔"라고 명시할 때만 from_latest 로 전환. 계약 변경 없음.

## Unreleased (0.14.0) — 영상 없는 버전 (계약 1.18, SPEC §22)
- **편집 모델 프로젝트의 새 버전은 영상을 인코딩하지 않는다**: `timeline_render(publish=true)`·`clipment render --publish` 가 `versions/vNNN/meta.json`(`live{rev,snapshot,head,resources,bytes}`, `file`·`original` 없음) + `timeline.json`(`edit` + 옛 리더용 `items`) (+ `script.json`) 만 폴더째 게시한다. 폰이 리소스를 받아 실시간 합성 재생. 마지막 버전과 같은 타임라인이면 새 버전을 만들지 않음(`reused`). 기존 `publish_version`(AI 가 만든 영상) 은 그대로.
- **프레임**: `get_frame`/`clipment frame` 이 영상 없는 버전이면 그 버전에 고정된 타임라인에서 그 시각 한 프레임만 ffmpeg 로 합성(`frameTimeline` — 보이는 화면 항목만, 배속 반영 sourceIn, 페이드는 불투명도로; `buildRenderPlan` still 모드, 영역 drawbox 포함). 전체 렌더 없음.
- **내보내기**: `exportVersion` → `versions/vNNN/exports/<id>.mp4`(먼저) + `<id>.json`(나중, 스키마 `export`). `quality` 축소, `upload` 면 업로드용 지정. render_timeline 요청 `export: true` 를 데몬·MCP 가 AI 없이 처리(버전·timeline.json·리소스가 동기화 전이면 기다림). `export` 없는 요청은 1.17 방식 그대로. `timeline_render(export=true)`, `clipment render --export [--version N]`.
- `listVersions` 에 `live`·현재 `export`, 업로드용 기본 규칙 ②에 내보내기 있는 버전 포함, `clipment versions`/`upload-version` 표시.
- 계약 1.18 명시 사항 반영: overwrites 보고 순서(unset → set 키 오름차순), `color` 항목 색 = `style.color` → 항목 `color` → 검정(앱과 같음; 전엔 흰색이 기본이었음).
- CLI: 도움말에만 있던 `timeline`·`timeline-apply`·`render`·`resources`·`resource-add`·`timeline-compact` 를 실제로 구현.
- MCP 지침·apply-feedback 스킬·AGENTS.md: 새 버전 = 타임라인 고정(영상 없음), 확인은 get_frame, 렌더는 내보내기 요청 때만, 리소스는 참조되는 한 지우지 않음. 지원 계약 1.18, spec 동기화.

## Unreleased (0.13.0) — 편집 모델 (타임라인 = 편집의 단일 원본)
- **계약 1.17 (SPEC §21) 지원**: `<프로젝트>/edit/snapshots/<id>.json`(불변 스냅샷) + `edit/ops/<id>.json`(불변 편집 묶음) + `edit/resources/<rid>.json`(불변 리소스 정보). 고쳐 쓰는 편집 파일이 없어 폰·맥이 동시에 고쳐도 iCloud 충돌 사본이 생기지 않는다. 지원 계약 1.17(`SUPPORTED`), spec 동기화.
- `src/core/edit/model.ts`(순수): 사슬이 완전한 스냅샷 중 (rev, created, id) 최대 + 접히지 않은 편집을 (created, id) 순으로 적용. 연산 10종(add/update/remove/move_track, add/update/remove/move/split_item, set_timeline), update 는 점 경로 필드 패치(unset 먼저, set 은 키 오름차순), 적용 못 한 연산은 그 연산만 건너뛰고 `skipped`, 같은 필드를 모르고 덮어쓴 것은 `overwrites`, `head` 까지만 적용(동기화 전이면 notReady). 시험 벡터 `spec/conformance/edit-apply.json` 통과.
- `src/core/edit/store.ts`: 읽기(스키마에 안 맞거나 이름≠id 인 파일은 그 파일만 무시·보고), 쓰기(스키마 검증 + 현재 타임라인에 미리 적용해 건너뛰는 연산이 있으면 거부, prev=지금 head, created 는 마지막 편집보다 뒤), 첫 스냅샷, 접기(남은 편집 50개 이상, 10분 지난 접두사만, 파일 삭제 없음), 리소스 추가(프로젝트 resources/ 로 복사·ffprobe·sha256, 공개 메타=경로·이름 뺀 것, 프로젝트 밖·심볼릭 링크 거부).
- **ffmpeg 렌더러** `src/core/render/ffmpeg.ts`: 컷·자르기·배속(영상 setpts, 소리 atempo 사슬)·볼륨(항목×트랙)·페이드(불투명도·음량)·fit(contain/cover/fill/none)·transform(위치·크기·회전·불투명도·crop)·이미지/단색/글자 겹치기·효과 blur/color/grayscale·음악 섞기(amix). 지원 못 하는 kind·필드·효과·keyframes 는 빼고 렌더하며 `unsupported` 로 보고. 글자는 `src/core/render/text.ts` 가 맥 osascript(JXA)+AppKit 으로 투명 PNG(한글·줄바꿈·바깥 테두리·배경 상자) — drawtext·Pillow 불필요.
- **render_timeline 요청**(whitelist 추가): 데몬이 AI 없이 렌더·게시(`renderPass`, daemon.json `renderTimeline` 기본 true, autoRun 과 무관, agent 가 비었거나 daemon 인 것만, head 동기화 전이면 기다림). 진행 received→working→done(새 버전·지원 안 함 개수)/failed(code). 게시한 버전의 `timeline.json` 에 옛 `items` + `edit`(그 타임라인 전체) + `render`(renderer·unsupported). 데몬은 상태 파일과 함께 렌더러 능력 `.clipment/renderers/<기기>.json` 을 쓴다(ffmpeg 있을 때).
- **MCP 도구** `timeline_get`·`timeline_apply`(타임라인이 없으면 canvas 로 시작)·`timeline_render`(미리보기 파일 / publish / request_id 로 요청 처리)·`resources_list`·`resource_add`. 서버 지침·apply-feedback 스킬: 편집 모델 프로젝트는 영상을 직접 만들지 말고 타임라인 연산 → 렌더. `wait_for_requests` 결과에 `editModel`. CLI `timeline`·`timeline-apply`·`render`·`resources`·`resource-add`·`timeline-compact`.
- **AI 실행기 추상화** `src/daemon/executors.ts`: `runJob` 이 실행기를 주입받음(기본 claude/codex CLI 그대로). 서버용 `apiExecutor`(모델 클라이언트·도구 호스트 주입, 허용 도구만, 턴·시간 한도) 인터페이스와 가짜 구현 시험만 — 네트워크·키 없음.

## Unreleased (0.12.0) — 제로 터미널 1단계 (+2단계 준비)
- **컴퓨터 상태 (계약 1.16, SPEC §20)**: 데몬이 시작 때와 `heartbeatSec`(daemon.json, 기본 300초, 30~3600)마다 등록된 모든 워크스페이스에 `.clipment/status/<기기>.json`(`autoRun`·`agentVersion`·`problems[]{code,message,fix}`)을 다시 씀(내용이 같아도 `updated` 갱신, 쓰기 전 스키마 검증, 읽기 전용 워크스페이스·접근 불가 폴더는 건너뜀). 폰이 "연결됨 / 꺼져 있음 / 로그인 필요"와 해결 방법을 보여 준다.
- **환경 점검** `src/daemon/envcheck.ts`: claude 설치·로그인(`claude auth status` JSON, 판단 못 하면 문제로 보지 않음), autoRun=codex 면 codex, ffmpeg, 워크스페이스가 클라우드 폴더인지·접근되는지·남은 공간(1GB 미만이면 `cloud_full`), `autorun_off`(정보). 바깥 세계는 주입(EnvDeps). 작업 출력의 로그인 만료 흔적은 기억해 상태에 `claude_login` 으로 보이되(6시간 또는 다음 성공까지), 실행 자체는 막지 않음(다시 로그인했는지 확인할 길이 막히지 않게).
- **자동 처리 실행 전 점검**: 막는 문제(claude 없음·로그인 안 됨·codex 없음·ffmpeg 없음·클라우드 접근 불가·공간 부족)가 있으면 AI 를 띄우지 않고 `failed` + `code` + 이유·해결 방법. 작업 실패도 `code`(`claude_login`·`timeout`·`job_error`)와 해결 방법을 남김. progress 에 선택 `code`(MCP `report_progress` 도 `code` 받음).
- **`apply_script` 자동 처리**(AUTO_TYPES). 초안은 script_set 만, 아니면 음성→나레이션→게시. python 은 여전히 허용하지 않으므로 ffmpeg 에 drawtext/subtitles 가 없으면 자막 없이 게시하고 done 에 적음. `write_post` 는 여전히 제외.
- **새 워크스페이스는 클라우드 폴더만**: `clipment workspaces add` 가 iCloud Drive·`~/Library/CloudStorage` 밖을 거부(심볼릭 링크는 실제 경로로 판단). 탈출구 `--allow-local` / `CLIPMENT_ALLOW_LOCAL=1`. 기존 워크스페이스는 그대로(상태에 `cloud_not_cloud` 경고만).
- **install.sh**: 새 설치(daemon.json 에 autoRun 이 없을 때)에서만 "자동 처리를 켤까요? (기본 N)"를 이 컴퓨터에서 AI 가 실행되고 구독 사용량을 쓴다는 설명과 함께 묻는다. `CLIPMENT_ASSUME_NO`·비대화형은 N, `--yes` 는 y(claude 가 있을 때만), `--update` 는 묻지 않음. 기존 설정의 autoRun 은 절대 바꾸지 않음.
- **`clipment doctor [--json]`**: 같은 문제와 해결 방법 출력(막는 문제가 있으면 종료 코드 1). `clipment health`·MCP `health` 에도 `problems` 포함(데몬의 1분 헬스 체크는 그대로 — claude 를 실행하지 않음).
- **플랫폼 계층(2단계 준비, 윈도우 실기 검증 안 됨)** `src/core/platform.ts`: ffmpeg 찾기(맥 `/opt/homebrew/bin`·`/usr/local/bin` 그대로, 윈도우 `.exe`·winget·scoop·choco), 클라우드 폴더 목록(윈도우 OneDrive·Dropbox·iCloudDrive·Google Drive 가상 드라이브), 기본 음성 엔진(맥 say, 윈도우 새 엔진 `sapi` = PowerShell System.Speech), 알림(맥 osascript, 윈도우 PowerShell 풍선, 리눅스 notify-send), 데몬 서비스(`src/daemon/service.ts`: 맥 launchd, 윈도우 작업 스케줄러는 "아직 지원하지 않음"을 분명히 알림), 홈 폴더(윈도우 `%LOCALAPPDATA%\Clipment`). 모두 Platform 주입으로 맥에서 단위 시험.
- 지원 계약 1.16(`SUPPORTED`), spec 동기화.

## Unreleased (0.11.0)
- **리소스 = 버전의 편집 구성 (계약 1.15, SPEC §19)**. `publish_version` 에 선택 `timeline`(항목 `{id,kind,name,start,end,sourceIn?,role?,note?}` 배열), CLI `clipment publish … --timeline <file.json>`(배열 또는 `{items}`). 주면 `src/core/timeline.ts` 가 **인코딩 전에** 검증(스키마: 이름에 경로 금지·id 형식 등 + id 중복·`end<=start` 거절)하고, 틀리면 **게시 전체를 거절**(아무것도 안 만들어짐 — AI 가 고쳐 다시 호출). 통과하면 `versions/vNNN/timeline.json` 을 stage 폴더 안에서 tmp+rename 으로 쓴 뒤 폴더째 공개하므로 meta·미리보기와 함께만 보임(불변). 스키마는 `validate.ts` 에 정적 import 로 추가(server.ts 동적 import 금지 유지).
- 활동 기록 요약에 리소스 개수("v7 게시 (720p, 리소스 6개)"). 코멘트의 `resource {id,name?,kind?}` 를 `list_comments`/`get_thread` 결과에 그대로 싣고(`Comment.resource`), MCP 지침·`skills/apply-feedback` 에 "timeline 에 실제로 쓴 요소만(파일 이름만, 새 영상 시각, 짐작 금지)", "resource 가 있으면 그 요소가 정확한 대상" 안내 추가. 지원 계약 1.15.
- **자동 업데이트 기본 켜짐**. `daemon.json` 에 `autoUpdate` 가 없거나 파일이 없으면 켜짐, 명시적 `false` 만 끔. 깨진(파싱 불가) 파일은 안전하게 꺼짐으로 처리(`loadDaemonConfig`·릴레이 `readAutoUpdate` 동일). 메이저 버전 업은 여전히 알림만. `clipment autoupdate status` 는 기본값이면 "켜짐 (기본값)", `install.sh` 는 더 이상 켜기를 묻지 않고(대화형이면 "끌까요?", `--yes`·`CLIPMENT_ASSUME_NO` 는 설정을 건드리지 않음) 끄려면 `clipment autoupdate off`.

## Unreleased (0.10.0)
- **새 프로젝트는 "제안", 아이폰에서 승인해야 만들어짐 (계약 1.13, SPEC §17)**. AI 세션이 제목만 보고 엉뚱한 워크스페이스에 프로젝트를 만들던 일(`slide-base/slide-profile-repair`)을 코드로 막음: `clipment init`·MCP `propose_project` 는 프로젝트 폴더를 만들지 않고 `<워크스페이스>/.clipment/proposals/<id>.json` 제안만 쓰고 `{status:"proposed", id}` 와 "아이폰에서 승인 대기" 안내를 돌려줌. 폰이 쓴 `<id>.decision.json`(approved|rejected|moved) 을 데몬(매 틱)·MCP(`wait_for_requests`·`list_proposals`·채널 폴링)·CLI(`clipment proposals`, `publish` 직전)가 보면 그때 대상 워크스페이스에 프로젝트를 만들고 `<id>.handled.json` 을 남김. `moved` 는 폰이 고른 워크스페이스(등록 이름 → workspace.json 이름, 정확히 하나일 때만; 경로로 쓰지 않음), `rejected` 는 아무것도 만들지 않음, 이미 있는 프로젝트는 건드리지 않음(`exists`), 14일 지난 제안·결정은 무효(`stale`). 제안·결정 파일의 id·slug 검증으로 경로 이탈 차단.
- `publish`/`publish_version` 은 프로젝트가 없거나 승인 대기면 오류("승인 대기 중" / "프로젝트 없음")이고 절대 만들지 않음(원래도 자동 생성은 없었음 — 이제 안내가 명확하고 방금 승인된 것은 먼저 만든 뒤 진행).
- 승인 결과를 기다리는 AI 에게: 채널 알림 `kind="proposal_decided"`(`proposalId`·`project`·`result`·`ref`), `wait_for_requests` 결과의 `proposals`(요청이 없어도 결정이 오면 반환). 새 MCP 도구 `propose_project`, `list_proposals`, 새 CLI `clipment proposals`. `initProject` 는 내부 함수로만 남고 CLI·서버는 쓰지 않음(테스트가 검사). MCP 지침·`skills/apply-feedback` 에 흐름 설명(워크스페이스 짐작 금지 문구 유지).
- 주의: 1.12 이하 앱은 제안을 모르므로 승인을 못 받는다 → 앱 업데이트 필요.
- **AI 활동 기록을 도구가 스스로 남김 (계약 1.14, SPEC §18)**: 제안·프로젝트 생성/거절·게시·답글·코멘트 대신 기록·진행·잠금·대본·음성·글 쓰기·화질·업로드 지정·작업 지침 쓰기마다 `<워크스페이스>/.clipment/activity/<기기>.jsonl` 에 `{at,machine,agent,session?,action,project?,version?,summary}` 한 줄을 덧붙임(CLI·MCP·데몬 공통, core 함수 안에서; 지침에 기대지 않음). 512KB 넘으면 날짜 붙은 이름으로 넘김(지우지 않음). 기록 실패는 작업을 되돌리지 않고 stderr 로 알림. 앱의 "AI 활동" 목록이 읽는다.
- **쓰기 전 스키마 검증 (SPEC §18)**: 맥이 쓰는 모든 계약 파일(meta·reply·comment·progress·lock·script·posts·proposals·quality·upload·workspace·index·activity·agents)을 `src/core/validate.ts`(ajv 2020, 스키마는 정적 JSON import — `server.ts` 동적 import 금지 유지)로 쓰기 직전에 검증하고, 어긋나면 쓰지 않고 오류. 고쳐 쓰는 파일은 원래 있던 결함(폰이 쓴 줄 등)은 그대로 두고 이번에 새로 생긴 결함만 막음. `ajv` 를 devDependencies → dependencies 로 옮김.
- **플러그인 버전 표시**: `<워크스페이스>/.clipment/agents/<기기>.json`(`version`·`contract`)을 쓰기 작업 때와 데몬 tick 에 맞춰 둠(같으면 쓰지 않음). 앱이 최소 버전(0.10.0)보다 낮으면 "맥 플러그인 업데이트 필요 · `clipment update`" 배너를 띄운다. 계약 지원 1.14(`SUPPORTED`).
- **에이전트 칸반: "앱이 정하고 AI 는 실행만 한다" (계약 1.4, 추가만, SPEC §18)** — 지침이 아니라 도구(쓰기 경로)와 테스트가 강제. 버전은 올리지 않았음(릴리스 때 0.10.0 이상으로 — 앱이 이 버전 미만이면 업데이트 배너).
- **범위**: 모든 클라우드 쓰기는 `Store` 한 곳을 지나며 ① 경로가 이 세션 보드 폴더·`<root>/proposals`·`kanban.json` 안인지(`..`·절대 경로·심볼릭 링크 탈출 거부, `core/scope.ts`) ② 스키마 ③ 활동 기록을 확인한다. MCP 쓰기 도구는 `board`/`workspace` 인자가 다른 곳을 가리키면 거부하고, 세션 cwd 가 더 이상 그 워크스페이스로 라우팅되지 않아도 거부(아무것도 안 씀, 활동에 `denied`).
- **구조 변경은 제안만**: 새 도구 `board_new`·`board_rename`·`board_remove`(보드), `board_delete`(카드 삭제), `board_archive`(자기 카드 세션 누적 3개까지만 직접, 그 이상·남의 카드는 제안/거부), `board_proposals`(상태 + 승인된 것 실행). 제안은 `<root>/proposals/<id>.json`, 폰이 `<id>.decision.json`(approve|reject), 맥이 승인된 것만 실행하고 `<id>.result.json`. 지우지 않고 `trash/` 로 옮김. 7일 지나면 expired. 감시 스크립트도 10초마다 승인된 제안을 실행한다. `kanban_setup`/`kanban_remove`(사용자 터미널·동의 프롬프트)는 기존 `confirm` 방식 그대로.
- **활동 기록**: `boards/<b>/activity/<컴퓨터>-<해시6>.jsonl` 에 저장소 쓰기마다 한 줄(`{at,machine,agentKey,lane,session,tool,action,cardId?,summary}`). 예외는 now.json·progress 이벤트·receipt·session.json 뿐(테스트가 목록을 고정).
- **쓰기 전 스키마 검증**: `core/validate.ts`(의존성 없는 JSON Schema 부분집합, `spec-kanban/schemas` 사용). 저장소의 모든 쓰기에서 돌므로 hook·감시·MCP 모두 적용(내장 모듈만 — 테스트가 import 그래프 확인). 틀리면 쓰지 않고 오류.
- **버전**: now.json 에 `pluginVersion`. 보드 열쇠 `title`(이름 바꾸기). 새 보드 `kanban.json` 은 `contract:"1.4"`.

## Unreleased (0.9.1)
- **게시 순서: 미리보기·meta 먼저, 원본은 나중** (`publish`/`publish_version`). 구글 드라이브·iCloud 클라이언트가 나타난 순서대로 올려 큰 원본이 작은 미리보기를 막던 문제. 이제 `preview.mp4`·`meta.json`(·`script.json`)이 든 버전 폴더를 먼저 rename 으로 공개하고, 원본은 그 뒤 `.original.<ext>.tmp` 로 복사해 rename. 원본 복사가 끝나야 명령이 반환됨. 복사가 실패하면 meta 에서 `original` 을 뺀 채(미리보기만) 오류 반환. 주의: 복사 중에는 meta.original 이 아직 없는 파일을 가리킴(원본은 요청 시에만 받으므로 영향 작음). `--no-original` 은 그대로.
- **새 프로젝트를 올릴 워크스페이스를 짐작하지 않기** (MCP 지침·`skills/apply-feedback`). 사람이 이름을 말했거나 연동 프롬프트·요청에 적힌 워크스페이스만 쓰고, 정해지지 않았으면 `list_workspaces` 후보를 보여 주고 먼저 묻는다. 제목·파일 이름이 워크스페이스 이름과 비슷하다고 고르지 않는다("슬라이드 …" 영상이 `slide-base` 로 들어간 일).

## Unreleased (0.9.0)
- **에이전트 칸반: 반영 요청 (계약 1.3, 추가만, SPEC §17)**. 폰이 `boards/<b>/requests/<id>.json`(`{schema,id,kind:"apply",cardIds,to,authorName,created}`)을 쓰면 살아 있는 세션 하나가 `requests/<id>.taken.json` 을 배타 생성해 맡고, 카드에 남긴 사람 응답(승인·선택·수정 요청·코멘트)을 `board_inbox`/Stop 으로 한 덩어리(요청자·카드·미전달 응답·보드 주인의 보통 요청 + 코멘트와 같은 안전 문구)로 받습니다. 처리하면 평소처럼 receipt 가 남아 두 번 전달되지 않고, 끝나면 `requests/<id>.done.json`(`handled`·`skipped`).
- 맡는 규칙: `to`(레인 agentKey)가 있으면 그 레인의 지금 세션만. 없으면 가장 좋은 순위의 세션 — ① 카드 주인(세션·레인) ② 같은 컴퓨터·프로젝트 폴더 이름이 카드 세션 `name` 과 같은 세션 ③ 아무 세션(감시 틱 2번 기다림). 같은 순위는 session id 가 작은 쪽이 먼저, 나머지는 2틱 뒤. 경주는 `.taken` 배타 생성이 하나만 이기게 함. 24시간 넘은 요청은 맡지 않음.
- 새 MCP 도구 `board_request_done(request_id, handled?, skipped?)`(이 세션이 맡은 요청만, 한 번만). 의견이 모두 전달되고 세션이 쉬면 자동으로도 done. 요청에 든 다른 세션의 카드에도 `board_reply` 가능. 요청은 카드를 만들지 않음.
- **주인 없는 카드 이어받기**: 카드 주인 세션이 끝났거나 5분 넘게 신호가 없고(1분 넘게 이어질 때) 미전달 사람 응답이 있으면, 같은 폴더 이름 세션 → 아무 살아 있는 세션 순으로 하나가 `board_inbox` 로 이어받음. 설정 `adoptOrphans`(기본 `true`)로 끔. 전달은 항상 receipt 배타 생성이 정함.
- "살아 있는 세션" = now.json 이 ended/replacedBy 가 아니고 `aliveAt` 2분 이내. 그래서 감시의 `aliveAt` 갱신 주기를 5분 → 1분으로. 앱이 대상 목록을 만드는 법은 SPEC §17.2.
- 새 보드의 `kanban.json` 은 `contract:"1.3"`. 스펙 사본 `spec-kanban/` 은 agent-kanban 의 `spec/` 과 동일(스키마 `request`·`request-taken`·`request-done`, 잘못된 픽스처 검사 추가).

## Unreleased (0.8.0)
- **에이전트 칸반: 컴퓨터 이름 + 레인으로 카드 이름·이어짐 (계약 1.2, 추가만)**. 카드는 `<컴퓨터 이름> · <레인>`. 같은 컴퓨터·레인의 재시작 세션은 같은 카드에 이어지고(`replaced` 이벤트 "새 세션으로 이어짐", 이전 세션은 ended), 코멘트·처리는 지금 살아 있는 세션이 받음(동시에 둘이면 가장 새 세션이 이기고 옛 세션은 별도 카드+경고).
- 컴퓨터 이름: 설정 `machineName` → macOS ComputerName → hostname. 새 도구 `kanban_machine(name?)`, CLI `kanban machine [--name N]`, `kanban_status` 에 `machine`(·세션이면 `session` 레인 정보).
- 레인 감지 순서: `AGENT_KANBAN_LANE` → `TELEGRAM_STATE_DIR` 폴더 이름(`telegram-<x>`→x) → tmux 세션 이름(설정 `laneStripPrefixes`, 숫자만 있는 이름 무시) → 작업 폴더. 앞의 셋만 이어지고 폴더만인 세션은 옛 방식(세션별 카드).
- `kanban merge-lanes [--dry-run|--apply] [--lane N]`: 같은 컴퓨터·레인(옛 카드는 폴더 이름)의 세션 카드 중복을 `archive/` 로 옮김(미리보기가 기본, 삭제 없음). 기존 카드는 그대로.
- 새 보드의 `kanban.json` 은 `contract:"1.2"`(옛 폴더는 불변). 1.1 리더(앱 포함)는 모르는 필드·type 을 무시하고 MAJOR 만 비교하므로 읽기 전용이 되지 않음. 스킬·MCP 안내에 이름 규칙 추가(이름을 지어내지 않기, 설정 순서 `kanban_status` → `kanban_machine` → `kanban_setup`).
- `kanban_setup` 이 `kanban_machine` 이 먼저 만든 설정(이름만 있음)을 거부하지 않고 이름을 보존.

## Unreleased (0.7.0)
- **에이전트 칸반: 여러 보드 폴더(워크스페이스)**. 설정 `workspaces: [{ name?, root, board?, includePaths?, excludePaths? }]`; 옛 단일 `root` 설정은 그대로 동작(둘 다 있으면 `workspaces` 우선, 옛 `root` 는 추가로 붙음). 세션 cwd 로 보드 결정: includePaths 가장 긴 접두사 → 기본(범위 없는) 보드 하나 → 아니면 추적 안 함(모호하면 경고). hook·monitor·MCP 도구가 세션의 보드를 씀. 칸반 계약·클라우드 폴더 구조는 변경 없음.
- `kanban_setup` 에 `name`·`includePaths`, 결과 `created|added|updated|unchanged|needsScope|replaced`(+전체 `workspaces`). 새 폴더에 범위가 없고 이미 기본 보드가 있으면 `needsScope` 로 아무것도 바꾸지 않음. 모든 변경 전 `config.json.bak` 백업.
- `kanban_status` 가 모든 워크스페이스·현재 세션이 가는 보드·경고(기본 둘/범위 겹침/닿지 않는 root)를 보고. 새 `kanban_remove`/`kanban remove --root --confirm`(설정에서만 뺌, 폴더는 안 지움).
- 주의: setup 으로 설정을 고치면 옛 최상위 `root` 가 `workspaces` 로 옮겨져 0.6 이하 플러그인은 그 설정을 못 읽음(`.bak` 으로 복구).

## 0.6.0
- **이름 변경**: 저장소 `street567/clipment-agent` → `street567/client-ai-bridge`, 마켓플레이스 `street567`, 플러그인 `client-ai-bridge` (이전: `clipment@clipment-agent`). 설치 `claude plugin marketplace add street567/client-ai-bridge` → `claude plugin install client-ai-bridge@street567`.
- **에이전트 칸반 합치기**: 별도 `agent-kanban` 플러그인을 한 플러그인으로 합침(`src/kanban/`, hooks·monitor·스킬 `kanban`·MCP 서버 `kanban`·`kanban` CLI). 보드 폴더를 설정하기 전에는 완전히 꺼져 있음. 새 도구 `kanban_setup`·`kanban_status`, CLI `kanban setup|status`(`clipment kanban …` 로도). 칸반 계약 1.1 은 그대로.
- **업로드 글(계약 1.12)**: `src/core/posts.ts`, 도구 `get_posts`·`write_post`·`add_post_target`·`reorder_post_targets`, CLI `posts`·`post-write`·`post-targets`, 요청 type `write_post`.
- 업데이터: GitHub API 와 origin 검사가 새 이름을 쓰고, 예전 `street567/clipment-agent` origin(https/ssh)의 기존 클론도 계속 업데이트됨. `install.sh`: 새 이름, `~/.local/bin/kanban` 링크, 예전 플러그인이 있으면 제거 제안(y/N). 설치 위치 `~/.clipment/agent` 와 데이터 경로는 그대로.
- 유지(호환): package.json `name` 과 릴리스 tar.gz 이름은 `clipment-agent`, 환경변수 `CLIPMENT_*`/`CLIPREV_*`, mcpb 확장 이름 `clipment`.
- **업그레이드(기존 사용자)**:
  ```
  claude plugin uninstall clipment@clipment-agent
  claude plugin marketplace remove clipment-agent
  claude plugin marketplace add street567/client-ai-bridge
  claude plugin install client-ai-bridge@street567
  ```
  그다음 Claude 세션을 새로 시작. (이전 이력은 git log 참고 — 이 파일은 0.6.0 부터.)
