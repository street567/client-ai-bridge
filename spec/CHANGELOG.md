# 계약 변경 이력

버전 규칙 (SPEC §10): **MAJOR** 깨지는 변경(옛 리더가 안전하게 읽거나 쓸 수 없음) · **MINOR** 추가만(모르는 필드는 무시) · **PATCH** 문구·예시 정리.
1.0.0~1.5.0 은 git 이력(`docs/SPEC-mvp.md`)에서 복원했다.

## 1.16.0 — 컴퓨터 상태 · 실패 이유 · 클라우드 저장소 필수
- §20 `<워크스페이스>/.clipment/status/<machine>.json`(맥만 씀, 고쳐 쓰는 파일): `heartbeatSec`·`autoRun`·`agentVersion`·`problems[]{code,message,fix?}`. 데몬이 시작 때·주기(기본 300초)마다 다시 씀. 앱 판정: 연결됨(heartbeatSec×3 이내) / 꺼져 있음 / 아직 연결 안 됨, 로그인 필요·설정 필요. 스키마 `status`.
- §2 progress 선택 필드 `code`(failed 이유: §20 문제 code 또는 `timeout`·`job_error`).
- §0·§7 클라우드 저장소 필수: 새 워크스페이스는 클라우드 폴더만(탈출구 `--allow-local`/`CLIPMENT_ALLOW_LOCAL=1`), 기존 로컬 워크스페이스는 경고만.

## 1.15.0 — 리소스(버전의 편집 구성)
- §19 `versions/vNNN/timeline.json`(선택, 맥만 씀, 불변): `items[]{id,kind,name,start,end,sourceIn?,role?,note?}`. `name` 은 파일 이름만(경로 금지). 스키마 `timeline`, 잘못된 예시 `fixtures/invalid/timeline.full-path.json`.
- §19 코멘트 선택 필드 `resource{id,name?,kind?}`(그 버전 timeline 항목을 짚음, 본문에는 넣지 않음).

## 1.14.0 — AI 활동 기록 · 플러그인 버전 · 쓰기 전 검증
- §18 `<워크스페이스>/.clipment/activity/<machine>.jsonl`(맥이 쓰기마다 한 줄씩 덧붙임) · `.clipment/agents/<machine>.json`(맥 플러그인 버전, 앱이 최소 버전과 비교해 업데이트 배너). 맥은 스키마가 있는 모든 파일을 쓰기 전에 검증. 스키마 `activity`·`agent`.

## 1.13.0 — 새 프로젝트는 제안, 폰에서 승인
- §17 `<워크스페이스>/.clipment/proposals/<id>.json`(제안, 맥/AI) · `<id>.decision.json`(결정: approved|rejected|moved, 앱) · `<id>.handled.json`(처리 결과, 맥). 모두 불변. AI 는 프로젝트 폴더를 만들지 못하고 제안만 쓴다 — 사람이 아이폰에서 승인(또는 다른 워크스페이스로 옮기기)해야 맥이 만든다. 중복·오래됨(14일)·무효 처리 규칙. 스키마 `proposal`·`proposal-decision`·`proposal-handled`, 잘못된 예시 `fixtures/invalid/`.

## 1.12.0 — 업로드 글
- §16 `<프로젝트>/.clipment/posts/`: 대상 목록 `targets.json`, 대상별 `ai.json`(맥만 씀)·`user.json`(앱만 씀). 항목 `title`·`body`·`tags`·`scenes`(클립 내용)·`extras`(AI 가 늘리는 항목). AI 가 대상 추가(`addedBy`), 사람이 뺀 대상은 `hidden`. 보여 주는 값·AI 새 안·예전 버전 글 파생 규칙. 스키마 `post-targets`·`post-ai`·`post-user`.
- 요청 type `write_post`(`version`, 선택 `targets`) 추가 — whitelist 확장.

## 1.11.0 — 리뷰(반영 확인)
- §15 답글 선택 필드 `fixedAt`(반영 버전에서의 시점, 초), `kind: "review"` + `review: approved|pending`(사람의 확인). 확인됨·확인 필요 파생 규칙.
- §15 코멘트 선택 필드 `via: "channel"`(앱 밖에서 한 요청을 AI 가 대신 기록).
- 요청 `commentIds` 에 다른 버전의 코멘트가 섞일 수 있음을 명시(맥은 id 로 찾는다).

## 1.10.0 — 대본(보이스)
- §14 프로젝트 대본 `<프로젝트>/script/script.json`(고쳐 쓰는 파일: 폰·맥 모두 쓰고 마지막이 이김) — `language`(en|ko) + `lines[]{id,start,end?,text,voice(ai|mine),aiTextHash?,updated,author?}`. 스키마 `script.schema.json`.
- 내 녹음 `script/mine/<lineId>.m4a`(앱), AI 음성 `script/ai/<lineId>.m4a`(맥) + `aiTextHash`(= SHA-256(language+"\n"+NFC·trim 텍스트) 앞 16 hex)로 오래됨 판단. 맥은 오래된 AI 음성을 자동 재생성.
- 요청 type `apply_script`(`version`, 선택 `draft`) 추가 — whitelist 확장. 게시 시 `versions/vNNN/script.json` 스냅샷.

## 1.9.0 — 작업용 화질
- §13 미리보기 화질 `360p|540p|720p|1080p`(긴 변 640/960/1280/1920, 기본 720p). 워크스페이스 기본 `workspace.json` `previewQuality`(선택), 프로젝트 지정 `<프로젝트>/.clipment/quality.json`(선택, 고쳐 쓰는 파일, 마지막에 쓴 쪽이 이김). 스키마 `quality.schema.json`.
- 게시 때 화질 결정 순서: 명시 인자 > 프로젝트 quality.json > 워크스페이스 previewQuality > 720p. 이미 있는 버전은 그대로.
- `meta.json` 선택 필드 `quality`(게시에 쓴 화질).

## 1.8.0 — 업로드용 영상
- §12 `versions/vNNN/original.<ext>` (선택 원본) + `meta.json` `original{file,bytes,width,height,fps?,duration?}`. 클라이언트는 원본을 자동으로 내려받지 않는다.
- §12 `<프로젝트>/.clipment/upload.json` (선택, 고쳐 쓰는 파일) 업로드용 버전 지정 + 기본 규칙(원본 있는 최신 → 최신). 스키마 `upload.schema.json`.

## 1.7.0 — 작업 지침 · 요청 agent 비움
- §11 `.clipment/preferences.md` (워크스페이스·프로젝트, 선택, 고쳐 쓰는 Markdown). 우선순위: 요청 message > 프로젝트 > 워크스페이스.
- 요청 `agent`: 앱은 빈 값을 쓴다(연결된 어떤 AI든 처리). 실제 처리 AI는 progress `agent`.

## 1.6.0 — 계약 버전 필드
- `workspace.json`·`.clipment/index.json` 에 `contract: "<major>.<minor>"` 추가(선택, 없으면 "1.0").
- SPEC §10 호환 규칙: 폴더 MAJOR 가 리더보다 크면 읽기 전용 + 업데이트 안내, 같은 MAJOR 의 높은 MINOR 는 정상 읽기.
- `spec/` 폴더(SPEC·스키마·fixtures·contract.json)를 앱 레포의 원본으로 신설.

## 1.5.0 — 루트 인덱스 (§9)
- `<루트>/.clipment/index.json`: 맥이 쓰고 폰은 읽기만. 루트 자체가 워크스페이스면 path `"."` (785df6d, c0cde85).

## 1.4.0 — 프로젝트 완료 잠금 (§8)
- `locks/<id>.json` (locked/unlocked 이벤트, 불변). 잠긴 프로젝트는 앱 읽기 전용, 맥은 요청 무시·publish/reply 거부 (bf53e85).

## 1.3.0 — 워크스페이스 (§7)
- 여러 루트(워크스페이스), 선택 파일 `workspace.json`, 맥 `workspaces.json` 설정, `<워크스페이스>/<프로젝트>` 지정, 워크스페이스별 allowAuthors (0ea69e4).

## 1.2.0 — 화면 영역 (§6)
- 코멘트 `regions`(0~1 정규화 사각형, 최대 8), 안정 `label` 번호, 영역 수정은 `kind:"regions"` 답글 (d7e2080, 9b82781).

## 1.1.0 — 작성자 이름·구간·lite·허용 목록 (§5)
- `authorName`, 구간 코멘트 `end`, `publish --lite`, `CLIPREV_ALLOW_AUTHORS` (c9cc7a5).

## 1.0.0 — 기본 폴더 계약 (§0–4)
- 폴더 구조, 불변 파일 규칙, project/meta/comment/reply/request/progress 스키마, 미리보기 인코딩 (ec0d364, 4000263).
