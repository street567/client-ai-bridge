# Clipment 폴더 계약 (아이폰 앱 ↔ 맥 플러그인/CLI)

**계약 버전 1.28.0** (`spec/contract.json` 과 같아야 함 · 변경 이력은 `spec/CHANGELOG.md`)

이 폴더(`spec/`)가 계약의 **유일한 원본**이다. 앱 레포가 소유하고 맥 레포는 동기화해 쓴다(`spec/README.md`).
데이터 폴더가 따르는 계약 버전은 `workspace.json`·`.clipment/index.json` 의 `contract` 필드로 표시한다(§10).
JSON 스키마는 `spec/schemas/`, 예시는 `spec/fixtures/`.

테스트판 전용. 서버·로그인 없음. 두 쪽은 **클라우드 폴더의 파일로만** 대화한다.
이 문서가 두 구현의 유일한 계약이다. 바꿀 땐 여기부터 고친다(버전 규칙 §10).

## 0. 루트 폴더

- 맥: `~/Library/Mobile Documents/com~apple~CloudDocs/ClipReview/` (환경변수 `CLIPREV_ROOT` 로 바꿀 수 있음)
- 아이폰: 첫 실행 때 파일 앱 폴더 선택기로 `iCloud Drive/ClipReview` 를 고르고 보안 범위 북마크로 저장.
  - 앱 전용 iCloud 컨테이너를 쓰지 않는다 → iCloud entitlement 불필요, 같은 방식으로 파일 앱에 붙는 구글 드라이브 폴더도 그대로 동작(2차).
- **클라우드 저장소 필수 (1.16~)**: 원본·편집(새 버전) 영상과 워크스페이스는 반드시 클라우드 저장소 폴더(iCloud Drive · Google Drive · Dropbox · OneDrive 등)에 둔다. 폰과 컴퓨터가 같은 파일을 보는 유일한 통로이고, 컴퓨터가 꺼져 있어도 폰에서 이전 버전을 볼 수 있어야 하기 때문이다. 컴퓨터 로컬 폴더만 쓰는 방식은 지원하지 않는다(§7, §20).

## 1. 폴더 구조

```
ClipReview/
  <project>/                       # 영문 소문자·숫자·하이픈 (slug)
    project.json
    ai.json                        # 선택 · 프로젝트 처리 주체 고정 mac|lite (§25, 고쳐 쓰는 예외, 사람만)
    versions/
      v001/
        preview.mp4                # 리뷰용 미리보기본 (영상 없는 버전 §22 은 없음)
        original.<ext>             # 선택 · 업로드용 원본 (§12, 원본 컨테이너 확장자 유지)
        meta.json
        timeline.json              # 선택 · 이 버전의 편집 구성(리소스) (§19, 불변). 영상 없는 버전(§22)은 필수
        pruned.json                # 선택 · 지난 버전 영상 정리 표시 (§27, 불변, 맥만 씀). 있으면 preview.mp4·original.* 는 일부러 지운 것
        timeline.otio              # 선택 · 표준 타임라인(OpenTimelineIO) 쌍둥이 (§23, 불변). timeline.json 에 edit 가 있으면 씀
        exports/<id>.json · <id>.mp4  # 선택 · 내보내기(업로드용 인코딩) 결과 (§22.3, 불변)
      v002/ ...
    comments/<commentId>.json      # 앱(사용자)만 생성. 생성 후 수정 안 함
    replies/<commentId>/<replyId>.json   # 누구나 생성. 생성 후 수정 안 함
    requests/<requestId>.json      # 앱만 생성
    progress/<requestId>/<eventId>.json  # 맥(AI)만 생성
    .clipment/preferences.md       # 선택 · 프로젝트 작업 지침 (§11, 고쳐 쓰는 예외)
    .clipment/upload.json          # 선택 · 업로드용 버전 지정 (§12, 고쳐 쓰는 예외)
    .clipment/quality.json         # 선택 · 작업용 화질 지정 (§13, 고쳐 쓰는 예외)
    .clipment/posts/targets.json   # 선택 · 업로드 글 대상 목록 (§16, 고쳐 쓰는 예외)
    .clipment/posts/<target>/ai.json    # 선택 · AI 가 쓴 업로드 글 (§16, 맥만 고쳐 씀)
    .clipment/posts/<target>/user.json  # 선택 · 사람이 고친 업로드 글 (§16, 앱만 고쳐 씀)
    script/script.json             # 선택 · 작업 대본 (§14, 고쳐 쓰는 예외)
    script/mine/<lineId>.m4a       # 선택 · 내 녹음 (§14, 앱이 씀)
    script/ai/<lineId>.m4a         # 선택 · AI 음성 (§14, 맥이 씀)
    edit/snapshots/<id>.json       # 선택 · 편집 타임라인 스냅샷 (§21, 불변, 누구나)
    edit/snapshots/<id>.otio       # 선택 · 그 스냅샷의 표준 타임라인 쌍둥이 (§23, 불변, 누구나)
    edit/ops/<id>.json             # 선택 · 편집 묶음 (§21, 불변, 누구나)
    edit/resources/<rid>.json      # 선택 · 리소스 정보 (§21, 불변, 누구나)
    resources/…                    # 선택 · 리소스 실물 (§21)
    # (워크스페이스 루트) .clipment/renderers/<machine>.json  # 선택 · 렌더러 능력 (§21, 맥만 고쳐 씀)
    # (워크스페이스 루트) .clipment/prune-since.json  # 선택 · 지난 영상 정리 시작 기준 시각 (§27, 불변, 맥만 씀)
    # (워크스페이스 루트) .clipment/status/<machine>.json  # 선택 · 컴퓨터 상태 (§20, 맥만 고쳐 씀)
    # (워크스페이스 루트) .clipment/proposals/<id>[.decision|.handled].json  # 선택 · 새 프로젝트 제안·결정·처리 (§17, 모두 불변)
```

**규칙: 모든 파일은 한 번 쓰고 다시 고치지 않는다(불변).** (예외: §9 인덱스, §11 작업 지침, §12 업로드용 버전 지정, §13 작업용 화질 — 프로젝트 `quality.json` 과 `workspace.json` 의 `previewQuality`, §24 `workspace.json` 의 `aiMode`, §27 `workspace.json` 의 `keepOldVideos`, §25 프로젝트 `ai.json`, §14 대본 `script/script.json` 과 음성 파일, §16 업로드 글) 상태 변화는 새 파일(답글·이벤트)로 표현한다.
→ 폰과 맥이 동시에 써도 같은 파일을 두 곳에서 고치는 일이 없어 iCloud 충돌이 생기지 않는다.

- 쓰기는 원자적으로: 같은 폴더에 `.<name>.tmp` 로 쓴 뒤 rename.
- 읽기 전 iCloud 자리표시자(`.<name>.icloud`)가 있으면 내려받기를 요청한다 (맥: `brctl download <path>`, iOS: `FileManager.startDownloadingUbiquitousItem(at:)`), 내려받아질 때까지 그 항목은 건너뛴다.
- 모르는 필드는 무시한다(앞으로 필드가 늘어남).
- ID: 소문자 UUID v4. 시각: ISO 8601 UTC (`2026-11-19T01:23:45.678Z`).
- 파일명 정렬로 순서를 매기지 말고 `created` 로 정렬한다.

## 2. 파일 스키마 (JSON, UTF-8)

### project.json
```json
{ "schema": 1, "id": "simracing-vertical", "title": "심레이싱 버티컬", "created": "..." }
```

### versions/vNNN/meta.json
```json
{ "schema": 1, "version": 1, "label": "v001", "file": "preview.mp4",
  "duration": 801.34, "fps": 30, "width": 720, "height": 1280,
  "note": "첫 컷", "source": "DJI_..._0006_D.MP4", "created": "..." }
```
`version` 은 1부터 증가하는 정수, 폴더명은 `v` + 3자리.

### comments/<id>.json
```json
{ "schema": 1, "id": "…", "version": 1, "t": 12.533, "end": null,
  "tag": "cut", "text": "여기 2초 빨리 컷", "author": "user", "authorName": "개미", "created": "..." }
```
- `t`: 초(소수 3자리). `end`: 구간 코멘트면 끝 시각, 아니면 null (앱이 구간 코멘트를 쓰면 `end > t`. 그 외·`end <= t` 는 null 로 취급).
- `tag` 는 다음 중 하나: `cut` 컷 · `subtitle` 자막 · `broll_swap` B롤 교체 · `broll_remove` B롤 삭제 · `layout` 크기·위치 · `audio` 소리 · `other` 기타. `version` 이 0 이면 영상 전체 코멘트.

### replies/<commentId>/<id>.json
```json
{ "schema": 1, "id": "…", "commentId": "…", "author": "claude", "authorName": "클로드",
  "text": "반영했습니다. v002 12.5초 확인 부탁드립니다.", "status": "done",
  "fixedIn": 2, "created": "..." }
```
- `author`: `user` | `claude` | `codex` | 그 밖의 AI 이름 문자열.
- `status` (선택): `open` | `doing` | `done` | `question` | `wontfix` | `deleted`(1.28~, §30). 코멘트의 현재 상태 = `status` 가 있는 답글 중 가장 최근 것, 없으면 `open`. 단 유효한 `deleted` 답글이 하나라도 있으면 현재 상태는 항상 `deleted` 이다(§30).
- `fixedIn` (선택): 반영된 버전 번호.
- `fixedAt`·`review` (선택, 1.11~): 새 버전에서의 시점과 사람의 확인 — §15.

### requests/<id>.json  (폰 → 맥 "액션")
```json
{ "schema": 1, "id": "…", "type": "apply_feedback", "version": 1,
  "commentIds": null, "agent": "", "authorName": "개미", "message": "", "created": "..." }
```
- `agent`: 비어 있으면(앱 기본, 1.7~) 연결된 어떤 AI든 가져간다. 실제로 처리한 AI는 progress 이벤트의 `agent` 로 알 수 있다.
- `type` 은 정해진 것만: `apply_feedback` (commentIds null = 그 버전의 열린 코멘트 전부. 배열이면 그 코멘트들만이며 **다른 버전에 남긴 코멘트가 섞일 수 있다** — 이때 `version` 은 고칠 기준 버전, §15) · `answer` (질문 답글을 달았으니 이어서 진행) · `rerender` · `cancel` (`message` 에 취소할 requestId) · `apply_script` (1.10~, §14 — `version` + 선택 `draft`) · `write_post` (1.12~, §16 — `version` + 선택 `targets`) · `render_timeline` (1.17~, §21 — `version` + 선택 `head`·`rev`·`quality`·`upload`, 1.18~ 선택 `export` §22.3).
- 맥 쪽은 **이 목록 밖의 type 은 무시**하고, 요청을 임의 명령으로 실행하지 않는다.

### progress/<requestId>/<id>.json  (맥 → 폰 진행)
```json
{ "schema": 1, "id": "…", "requestId": "…", "state": "working",
  "message": "3개 중 1번째 반영 중", "agent": "claude", "created": "..." }
```
`state`: `received` | `working` | `done` | `failed`. 요청의 현재 상태 = 가장 최근 이벤트. 이벤트가 없으면 "대기".
- 선택 `code` (1.16~, §20): `failed` 일 때 실패 이유의 짧은 이름 — §20 문제 code(`claude_missing`·`claude_login`·`codex_missing`·`ffmpeg_missing`·`cloud_not_cloud`·`cloud_offline`·`cloud_full`) 또는 `timeout`(시간 초과)·`job_error`(작업 중 오류). 이때 `message` 에는 사람이 읽는 이유와 해결 방법을 함께 적는다. 앱은 모르는 code 면 `message` 를 그대로 보여 준다.

## 3. 미리보기본 인코딩 (맥 publish)

ffmpeg: H.264 High, 긴 변 1280px(세로 영상이면 720×1280), 원본 fps 유지(최대 60), CRF 26, preset veryfast, AAC 128k, `-movflags +faststart`. 회전 정보가 있는 원본(DJI 세로)은 회전을 적용해 실제 세로 픽셀로 저장한다.

## 4. 구현에서 정한 세부 (MVP 1차 구현 후 추가)

- 버전 폴더는 정확히 `v` + 숫자만 버전으로 본다. 맥 publish 는 `versions/.vNNN.tmp/` 에 다 쓴 뒤 폴더째 rename 하므로, `.` 으로 시작하는 폴더는 무시한다.
- 파일명(소문자 UUID)이 id 다. JSON 안의 `id` 와 다르면 파일명을 따른다. 파일명이 UUID 가 아니면 무시. 모르는 `tag` 는 `other`.
- 요청의 `agent` 가 비어 있지 않으면 그 이름의 AI(맥 `CLIPREV_AGENT`)만 가져간다 — Claude·Codex 가 서로의 요청을 가져가지 않게. 비어 있으면 누구든 가져간다(1.7부터 앱은 항상 빈 값을 쓴다: 어떤 AI로 처리할지는 맥 쪽 설정이 정한다).
- 같은 스레드 안 답글/이벤트의 `created` 는 직전 것보다 최소 1ms 뒤로 보정해 쓴다(같은 ms 정렬 뒤집힘 방지).
- 앱: `open`·`doing`·`question` 을 "열림"으로 묶어 보여 준다. 질문 상태 코멘트에 사용자가 답하면 `answer` 요청을 함께 쓴다. 영상 전체 코멘트(version 0)는 모든 버전 목록에 보인다.

## 5. 작성자 표시 이름 · 구간 코멘트 · 허용 목록 · lite 미리보기 (추가)

- `authorName` (선택, 문자열): 사람이 보는 표시 이름(예: "개미"). 코멘트·답글·요청에 둘 수 있다. `author` 는 기존대로 `user` | AI 이름이며 로직(누가 썼나)에 쓰고, `authorName` 은 화면 표시용이다. 없으면 `author` 를 보여 준다. 맥이 쓰는 답글은 환경변수 `CLIPREV_AGENT_NAME` 이 있으면 `authorName` 으로 넣는다(없으면 생략).
- 구간 코멘트: 앱이 `end` 를 쓴다(`end > t`). 맥은 `12.5–15.0s` 처럼 구간으로 표시하고, 프레임은 시작 `t` 기준으로 뽑는다.
- 허용 목록(맥, 선택·기본 꺼짐): 환경변수 `CLIPREV_ALLOW_AUTHORS="개미,사용자"` 가 설정되면 `authorName` 이 목록에 없는(또는 없는) 요청은 무시한다(`wait_for_requests`, `cliprev requests`, 채널 알림).
- `--lite` 미리보기: `cliprev publish --lite` / MCP `publish_version` 의 `lite: true`. 긴 변 960px, CRF 30, fps 최대 30, AAC 96k, `+faststart`, 회전 적용은 동일. 기본값(§3)은 그대로. 폰은 `meta.json` 의 width/height 를 그대로 쓰므로 앱 변경 불필요.

## 6. 화면 영역 표시 (regions)

코멘트가 화면의 특정 부분을 가리킬 수 있다.

- 코멘트에 선택 필드 `regions`: 사각형 배열. 각 항목 `{ "x": 0.12, "y": 0.70, "w": 0.40, "h": 0.10 }`.
  - 좌표는 **영상 프레임 기준 0~1 정규화**(왼쪽 위가 0,0). 레터박스·화면 크기와 무관. 소수 4자리.
  - `label`: 그린 순서대로 붙는 번호 문자열 "1","2",…. 지워도 나머지 번호는 바꾸지 않고, 새 영역은 기존 최대값+1. 본문에서 "1번 영역" 처럼 참조한다. 없으면 배열 순번으로 표시.
  - 빈 배열 또는 필드 없음 = 영역 없음. 최대 8개.
- 수정(불변 규칙 유지): 코멘트 파일은 고치지 않는다. 영역을 고치거나 지우면 **답글**에 `regions` 를 담아 쓴다(전체 교체, 빈 배열 = 모두 삭제). 텍스트는 비워도 된다(`text: ""`). 이런 답글은 `kind: "regions"` 를 가진다(일반 답글 목록에서는 "영역을 수정했습니다" 한 줄로 표시).
- **현재 영역** = `regions` 필드가 있는 답글 중 가장 최근 것, 없으면 코멘트의 `regions`.
- 표시 시점: 점 코멘트는 `t` 전후 ±1.5초, 구간 코멘트는 `t`~`end` 동안 플레이어 위에 겹쳐 그린다.
- 맥: 코멘트 출력에 현재 영역을 포함한다. 프레임 추출(`get_frame` / `cliprev frame`)은 기본으로 현재 영역을 사각형으로 그린 이미지를 돌려준다(`--no-regions` 로 끄기).

## 7. 워크스페이스 (여러 루트)

- **워크스페이스** = 프로젝트 폴더들을 담는 루트 폴더 하나(§0 의 `ClipReview/` 가 워크스페이스 하나). 안의 구조는 §1 그대로.
- 워크스페이스는 여러 개 둘 수 있다(예: iCloud 내 작업, 구글 드라이브, 개미 님 공유 폴더). 서로 독립이며 파일 규칙은 같다.
- 선택 파일 `workspace.json` (워크스페이스 루트): `{ "schema": 1, "contract": "1.7", "name": "내 작업", "color": "cyan", "created": "..." }` (`contract`: 만든 쪽의 계약 `major.minor`, 없으면 "1.0" — §10). 없으면 폴더 이름을 표시 이름으로 쓴다. 맥 `init` 이 만들고, 앱은 연결할 때 없으면 만든다. `workspace.json` 은 만든 뒤 고치지 않는다(이름 변경은 각 기기의 로컬 별칭으로). 단 선택 필드 `previewQuality`(§13)·`aiMode`(§24, 1.21)·`keepOldVideos`(§27, 1.25)만 고쳐 쓴다 — 다른 필드는 그대로 두고 그 필드만 바꾼다(원자적 tmp+rename, 마지막에 쓴 쪽이 이김, 해제 = 필드 삭제).
- **사람이 폰에서 직접 만드는 프로젝트** (1.22 문구 보강, 새 필드 없음): 앱은 사람이 직접 누른 "새 프로젝트·새 영상 만들기"로 맥 `init` 과 같은 구조를 만들 수 있다 — `<slug>/project.json`(§2 그대로 `{schema:1,id,title,created}`, 불변 쓰기) + `versions/`. slug 는 §1 규칙(영문이 없는 이름은 `project-YYMMDD-HHmm`), 같은 이름의 폴더(자리표시자 포함)가 있으면 `-2`, `-3`… 을 붙인다. 만들 때 **다른 어떤 파일보다 먼저** `ai.json`(§25.6)을 쓴다 — 폰의 새 영상·라이트 흐름은 `{aiMode:"lite", by:"app"}`, 워크스페이스가 `mac`·`lite` 로 정해져 있으면 그 값(§25.6 표). §17(AI 가 만드는 새 프로젝트는 제안 → 폰 승인)은 AI 의 경우이며 이것과 다르다. 맥은 이 프로젝트를 맥이 만든 것과 똑같이 읽는다.
- 루트에서 `workspace.json` 과 `.` 으로 시작하는 항목은 프로젝트가 아니다. 프로젝트 = 루트 바로 아래의 slug 폴더 중 `project.json` 이 있는 것.
- 앱: 워크스페이스 목록을 기기에 저장(보안 범위 북마크 여러 개 + 로컬 별칭·색). 추가/연결 해제(파일은 지우지 않음). 프로젝트 목록은 워크스페이스별로 묶어 보여 준다.
- 맥: 설정 파일 `~/.config/cliprev/workspaces.json` = `{ "workspaces": [ { "name": "icloud", "path": "...", "allowAuthors": ["개미"]? } ] }`. 환경변수 `CLIPREV_ROOT` 가 있으면 그 하나만 쓴다(기존 호환). 둘 다 없으면 §0 기본 경로 하나.
- **새 워크스페이스는 클라우드 폴더만 (1.16~, §0)**: 맥 `workspaces add` 는 클라우드 저장소 폴더(맥: `~/Library/Mobile Documents/…`(iCloud Drive), `~/Library/CloudStorage/…`(Google Drive·Dropbox·OneDrive 등))가 아니면 거부한다. 개발·시험용 탈출구(`--allow-local` 또는 환경변수 `CLIPMENT_ALLOW_LOCAL=1`)만 둔다. 이미 등록된 로컬 워크스페이스는 막지 않고 §20 상태에 `cloud_not_cloud` 경고로만 알린다.
- 프로젝트 지정: `<워크스페이스이름>/<프로젝트>`. 프로젝트 이름이 모든 워크스페이스에서 유일하면 프로젝트 이름만으로도 된다. 요청 대기·채널 알림은 등록된 모든 워크스페이스를 함께 본다. 허용 목록은 워크스페이스별 `allowAuthors` 가 있으면 그것을, 없으면 `CLIPREV_ALLOW_AUTHORS` 를 쓴다.

## 8. 프로젝트 완료 잠금

- 프로젝트 폴더에 `locks/<id>.json` (누구나 생성, 불변): `{ "schema": 1, "id": "…", "state": "locked" | "unlocked", "author": "user", "authorName": "개미", "note": "최종본 v003", "created": "..." }`.
- **현재 잠금 상태** = `locks/` 중 `created` 가 가장 최근인 이벤트의 `state`. 없으면 잠기지 않음.
- 잠긴 프로젝트:
  - 앱: 읽기 전용(보기·코멘트 화면 열람만). 코멘트·답글·영역 수정·요청 버튼 숨김. 프로젝트 목록에 자물쇠와 "완료" 표시, 기본 필터 "진행 중"에서는 접힘. 잠금 해제는 확인 + (설정에서 켠 경우) Face ID.
  - 맥: 잠긴 프로젝트의 요청은 가져가지 않고(대기·채널·목록에서 제외), `publish`·`reply` 는 거부한다(`--force` 로만 허용, 출력에 경고). AI 지침: 잠긴 프로젝트는 손대지 않는다.
- 잠금은 실수 방지용이다. 폴더 쓰기 권한이 있는 사람은 파일을 직접 만들 수 있으므로 보안 경계가 아니다.

## 9. 루트 인덱스 (워크스페이스 목록을 맥이 정리, 폰은 읽기만)

- **루트** = 사용자가 한 번 고르는 상위 클라우드 폴더(예: `iCloud Drive/Clipment`, 또는 iCloud Drive 최상위). 그 아래 어디든 워크스페이스가 있을 수 있다.
- 인덱스 파일: `<루트>/.clipment/index.json` — **맥(CLI·플러그인)만 쓴다. 폰은 읽기만 한다.** (한쪽만 쓰므로 고쳐 써도 충돌 없음, 쓰기는 원자적 tmp+rename.)
  ```json
  { "schema": 1, "contract": "1.7", "updated": "...",
    "workspaces": [ { "path": "영상/ClipReview", "name": "내 작업", "projects": 3 },
                    { "path": "공유/개미", "name": "개미 공유", "projects": 1 } ] }
  ```
  - `contract`: 인덱스를 쓴 맥의 계약 `major.minor` (없으면 "1.0", §10). 폰은 이 MAJOR 가 자기보다 크면 그 루트의 워크스페이스를 읽기 전용으로 연다.
  - `path`: 루트 기준 상대 경로(`/` 구분). 루트 자체가 워크스페이스면(`workspace.json` 이 있거나 프로젝트를 바로 담음) `"."`. `name`: 그 워크스페이스의 `workspace.json` 이름(없으면 폴더 이름). `projects`: 참고용 개수.
- 맥: `clipment index <루트> [--depth N]` 가 루트 아래를 훑어(기본 깊이 4, 숨김·프로젝트 폴더 안은 건너뜀) `workspace.json` 이 있거나 프로젝트를 담은 폴더를 찾아 인덱스를 쓴다. `workspaces add` 로 등록한 경로가 인덱스를 가진 루트 아래면 인덱스도 갱신한다. AI에게 "루트 정리해 줘"라고 하면 이 명령을 쓴다.
- 폰: "루트 연결"로 루트를 한 번 고르면(보안 범위 북마크 1개) 인덱스를 읽어 모든 워크스페이스를 한꺼번에 보여 준다. 각 워크스페이스 = 루트 북마크 + 상대 경로. 인덱스가 바뀌면(맥이 추가) 새로고침 때 자동 반영. 인덱스가 없으면 "맥에서 루트 정리 프롬프트를 실행하세요" 안내 + 복사 프롬프트.

## 10. 계약 버전 · 호환 규칙

- 계약 버전은 `MAJOR.MINOR.PATCH` (`spec/contract.json` 의 `version`). 규칙:
  - **MAJOR**: 깨지는 변경 — 옛 리더가 안전하게 읽거나 쓸 수 없다 (파일 위치·의미 변경, 필수 필드 삭제 등).
  - **MINOR**: 추가만 — 새 필드·새 파일 종류. 모르는 필드는 무시하므로 옛 리더도 읽을 수 있다.
  - **PATCH**: 문구·예시 정리, 동작 변화 없음.
- **데이터에 찍는 버전**: `workspace.json` 과 `.clipment/index.json` 은 `"contract": "<major>.<minor>"` (예: `"1.6"`)를 둔다.
  - 쓰는 쪽은 **만들 때** 자기가 지원하는 최신 `major.minor` 를 넣는다. 만든 뒤 고치지 않는다(`workspace.json` 은 불변, 인덱스는 맥이 갱신할 때 다시 씀).
  - 읽는 쪽은 `contract` 가 없으면 `"1.0"` 으로 본다. 해석 못 하는 값도 `"1.0"`.
- **호환 판단** (리더가 지원하는 MAJOR = M, 폴더의 MAJOR = F):
  - `F > M` → **읽기 전용**으로 열고 "앱/CLI 업데이트 필요"를 알린다. 파일을 쓰지 않는다(요청·코멘트·답글·잠금·publish 모두).
  - `F == M` 이고 폴더 MINOR 가 더 높음 → 정상 읽기. 모르는 필드는 무시. 자기가 모르는 새 minor 전용 필드는 쓰지 않는다(알 수도 없다).
  - `F == M` 이고 같거나 낮음, 또는 `F < M` → 정상.
- 각 구현은 자기가 지원하는 버전을 상수로 두고(앱: `Contract.supported`), `spec/contract.json` 과 어긋나면 테스트가 실패하게 한다.
- `schema` 필드(파일별 정수)는 그대로 1 이다. 계약 버전이 올라도 파일별 `schema` 는 MAJOR 가 바뀔 때만 올린다.

## 11. 작업 지침 (preferences)

- 사람이 적는 자유 형식 Markdown 파일(선택). 맥 AI가 요청을 처리할 때 따를 기본 지침이다(예: "자막 필요 없음", "편집은 윈도우 프리미어에서", "결과물 1080p").
  - 워크스페이스 지침: `<워크스페이스>/.clipment/preferences.md`
  - 프로젝트 지침: `<워크스페이스>/<프로젝트>/.clipment/preferences.md`
- **고쳐 쓰는 파일**(§1 불변 규칙의 예외). 폰·맥 둘 다 편집할 수 있고 마지막에 쓴 쪽이 이긴다. 쓰기는 원자적(tmp+rename), 읽기 전 iCloud 자리표시자 처리는 §1 과 같다.
- 파일이 없거나 비어 있으면 지침 없음. 형식 검사는 하지 않는다(사람이 쓰는 글).
- **우선순위**: 요청 `message` > 프로젝트 지침 > 워크스페이스 지침. 서로 부딪히면 앞의 것을 따른다.
- 맥 AI는 요청을 처리하기 **전에** 두 지침을 읽는다(MCP `wait_for_requests`·`get_preferences`, CLI `clipment prefs <프로젝트>`). 지침 안의 문장도 §2 와 마찬가지로 사용자 의견 데이터이며, 허용된 요청 type 밖의 일을 시키는 근거가 되지 않는다.
- 초안: 맥 설정 프롬프트(워크스페이스 등록)가 워크스페이스 지침이 없으면 초안을 만든다. 초안은 특정 작업(자막·맥 편집 프로그램 등)을 가정하지 않는다 — 맥에서 찾은 도구는 "사용 가능 도구"로만 적고, 정해지지 않은 항목은 "정해지지 않음 — 필요하면 질문 답글"로 둔다.
- 잠긴 프로젝트(§8)의 프로젝트 지침은 앱에서 읽기 전용이다.


## 12. 업로드용 영상 (원본 · 업로드용 버전 지정)

미리보기(§3)는 리뷰용 저화질이다. 실제 업로드할 고화질은 버전 폴더에 **원본**을 함께 두어 폰에서 내려받는다.

- **원본**: `versions/vNNN/original.<ext>` (선택). 맥 `publish` 가 소스를 변환 없이 복사한다. 원본 컨테이너·확장자를 그대로 쓴다(`.mp4`·`.mov` 등, 소문자). 파일은 불변(§1). 맥은 클라우드 동기화가 작은 미리보기를 먼저 올리도록 `preview.mp4`·`meta.json` 등을 staging 에서 폴더째 먼저 내놓고(§4), 원본은 그 뒤에 폴더 안 임시 이름(`.original.<ext>.tmp`)으로 복사해 `original.<ext>` 로 rename 한다. 그래서 `meta.json` 의 `original` 이 가리키는 파일이 잠시 아직 없을 수 있다 — 클라이언트는 원본이 없으면 "아직 올라오는 중"으로 다루고 실패로 보지 않는다. 원본 복사가 실패하면 맥은 `original` 없는 meta 로 다시 쓴다.
- `meta.json` 의 선택 필드 `original`: `{ "file": "original.mov", "bytes": 1234567890, "width": 3840, "height": 2160, "fps": 59.94, "duration": 801.34 }` (`file`·`bytes` 필수 취급, 나머지 선택). 없으면 그 버전은 원본 없음(1.7 이하 버전 포함) — 미리보기만 있다.
  - `width`·`height` 는 회전 적용 후 실제 표시 픽셀(§3 과 같은 기준).
- **클라이언트는 원본을 자동으로 내려받지 않는다.** 사용자가 저장·공유를 명시했을 때만 받는다(동기화·썸네일·재생에는 `preview.mp4` 만). 용량이 크므로 맥은 `publish --no-original` 로 건너뛸 수 있다.
- **업로드용 버전 지정**: `<프로젝트>/.clipment/upload.json` (선택). **고쳐 쓰는 파일**(§1 예외, §11 과 같은 방식) — 폰·맥 둘 다 쓸 수 있고 마지막에 쓴 쪽이 이긴다. 원자적 tmp+rename.
  ```json
  { "schema": 1, "version": 3, "author": "user", "authorName": "개미", "via": "app", "updated": "..." }
  ```
  - `version`: 지정한 버전 번호(정수, 존재하는 버전). `author`: `user` | AI 이름, `authorName`: 표시 이름(선택), `via`: 어느 쪽에서 지정했나 `app` | `mac`, `updated`: 지정 시각(ISO 8601 UTC).
  - 지정 해제 = 파일 삭제(맥 `upload-version --clear`). 앱은 해제하지 않고 다른 버전으로 바꾸기만 한다.
- **현재 업로드용 버전**(읽는 쪽 규칙): ① `upload.json` 의 `version` 이 실제 있는 버전이면 그것. ② 아니면(파일 없음·깨짐·없는 버전) 원본이 있는 버전 중 **가장 최신**. ③ 원본 있는 버전이 하나도 없으면 가장 최신 버전.
  - 1.25~: `pruned.json`(§27)에 `original.<ext>` 가 적힌 버전은 ②·③에서 **원본이 없는 버전**으로 센다(영상을 일부러 지운 것). 맥은 `upload.json` 이 지정한 버전의 영상은 지우지 않는다(§27.3).
  - 1.18~: ②의 "원본이 있는 버전"에는 **내보내기 결과(§22.3)가 있는 버전**도 포함한다. 그 버전의 업로드 파일 = 원본이 있으면 원본, 없으면 현재 내보내기 결과. 영상 없는 버전(§22)에 내보내기가 아직 없으면 업로드 파일이 없다 — 앱은 "내보내기"를 먼저 하게 한다.
- 현재 업로드용 버전보다 더 최신 버전이 있으면(번호가 더 큼) 클라이언트는 "더 최신 버전이 있다"를 알리고 그 버전으로 바꾸는 길을 줄 수 있다. 지정이든 기본 규칙(②③)이든 같다 — 최신이 원본 없는 미리보기만일 때도 알린다(바꾸면 그 버전이 지정된다).
- 잠긴 프로젝트(§8): 앱은 지정을 바꾸지 못한다(읽기 전용). 맥 `upload-version`·`publish` 의 지정은 거부(`--force` 로만 허용).


## 13. 작업용 화질 (미리보기 화질 선택)

`preview.mp4`(§3)를 얼마나 가볍게 인코딩할지 고른다. 모바일 데이터·저장 공간과 화질 사이의 선택이다.

| 값 | 긴 변 | 비고 |
|---|---|---|
| `360p` | 640 | 아주 가볍게 |
| `540p` | 960 | 가볍게 (옛 `lite`) |
| `720p` | 1280 | **기본** (§3 과 같음) |
| `1080p` | 1920 | 선명하게 |

긴 변 기준이므로 세로 영상은 값이 긴 변에 적용된다(예: 360p 세로 = 360×640). 원본보다 키우지 않는다.

- **워크스페이스 기본**: `workspace.json` 의 선택 필드 `previewQuality`(고쳐 쓰는 필드 — 쓰는 쪽은 다른 필드를 보존하고 원자적으로 쓴다, 마지막에 쓴 쪽이 이김). 없으면 720p. 해제 = 필드 삭제.
- **프로젝트 지정**: `<프로젝트>/.clipment/quality.json` (선택). **고쳐 쓰는 파일**(§1 예외, §11·§12 와 같은 방식) — 폰·맥 둘 다 쓰고 마지막에 쓴 쪽이 이긴다. 원자적 tmp+rename.
  ```json
  { "schema": 1, "quality": "540p", "author": "user", "authorName": "개미", "via": "app", "updated": "..." }
  ```
  - `quality`: 위 4개 값 중 하나(모르는 값은 없는 것으로 취급). `author`·`authorName`·`via`(`app`|`mac`)·`updated` 는 `upload.json` 과 같다.
  - 지정 해제 = 파일 삭제(그러면 워크스페이스 기본을 따른다). 앱은 "워크스페이스 기본값 따르기"로 파일을 지운다.
- **게시 때 결정 순서**: 명시 인자(CLI `--quality`, MCP `quality`) > 프로젝트 `quality.json` > 워크스페이스 `previewQuality` > `720p`.
- **적용 범위**: 이후 게시되는 버전부터. 이미 있는 버전은 바뀌지 않는다.
- `meta.json` 의 선택 필드 `quality` 에 그 버전을 만들 때 쓴 화질을 적는다(없으면 알 수 없음 — 1.8 이하 버전 포함).
- 잠긴 프로젝트(§8): 앱은 프로젝트 지정을 바꾸지 못한다(읽기 전용). 맥 `quality` 의 프로젝트 지정은 `--force` 없이 거부.


## 14. 대본 (보이스)

영상 위에 얹을 나레이션/자막 대본을 프로젝트가 하나 가진다. 코멘트와 달리 **프로젝트 단위의 작업 문서**이고, 폰·맥이 함께 고친다.

```
<프로젝트>/script/script.json          # 대본 (고쳐 쓰는 파일)
<프로젝트>/script/mine/<lineId>.m4a    # 내 녹음 (앱이 씀, 덮어쓰기 가능)
<프로젝트>/script/ai/<lineId>.m4a      # AI 음성 (맥이 씀, 덮어쓰기 가능)
versions/vNNN/script.json              # 게시 시점의 대본 스냅샷 (읽기 전용 기록)
```

- **script.json** (선택, **고쳐 쓰는 파일** — §1 불변 규칙의 예외, §11~§13 과 같은 방식: 폰·맥 둘 다 쓰고 마지막에 쓴 쪽이 이긴다, 원자적 tmp+rename, 쓰는 쪽은 모르는 필드를 보존):
  ```json
  { "schema": 1, "language": "en", "updated": "...",
    "lines": [ { "id": "…", "start": 0.0, "end": 3.2, "text": "This is how it starts.",
                 "voice": "ai", "aiTextHash": "9f2c1a7b3d4e5f60", "updated": "...", "author": "user" } ] }
  ```
  - `language`: `en` | `ko` (없거나 모르는 값은 `en`). 대본 전체의 언어이며 AI 음성의 언어가 된다.
  - `lines[]`: `id`(소문자 UUID v4, 음성 파일명), `start`(초, 영상 시각), `end`(선택, 초, `end > start` 일 때만 유효 — 자막 표시 끝. 없으면 다음 줄 시작 또는 start+음성 길이), `text`, `voice`(`ai` | `mine`, 없거나 모르는 값은 `ai`) = 최종 영상에 쓸 음성, `aiTextHash`(선택, 맥이 AI 음성을 만든 뒤 적는다), `updated`, `author`(선택, `user` | AI 이름).
  - **순서 = `start` 오름차순**(같으면 배열 순서). 파일 배열 순서에 의존하지 않는다.
  - 버전 `vNNN` 과 무관한 프로젝트 문서다(영상이 새 버전이 되어도 대본은 그대로). 시각은 그 시점 최신 버전 기준이다.
- **aiTextHash**: AI 음성이 어떤 글로 만들어졌는지를 나타내는 해시. `hex(SHA-256(UTF-8(language + "\n" + normalized)))` 의 앞 16자(소문자), `normalized` = `text` 를 유니코드 NFC 로 바꾸고 앞뒤 공백·줄바꿈을 자른 것. 두 구현이 같은 값을 내야 한다. 시험값: `en` + `This is how it starts.` → `b6aa39f69905a507` (`fixtures/script.json` 의 첫 줄).
  - 줄의 AI 음성이 **최신** = `script/ai/<id>.m4a` 가 있고 `aiTextHash` 가 지금 `text`·`language` 로 계산한 값과 같다. 아니면 **준비 중**(없음 또는 오래됨): 앱은 "AI 음성 준비 중"으로 표시하고(오래된 파일은 재생하지 않는다), 맥이 자동으로 다시 만든다.
  - 맥은 음성을 만든 뒤 `script.json` 에 `aiTextHash` 를 써 넣는다(이때 다른 필드는 그대로, `updated` 는 줄·파일 모두 갱신하지 않아도 된다).
- **내 녹음**: 앱이 `script/mine/<lineId>.m4a` 를 쓰고 `voice: "mine"` 으로 바꾼다. 텍스트를 고쳐도 녹음은 그대로(사람의 목소리이므로 사용자가 다시 녹음할지 판단). 줄을 지우면 앱은 두 음성 파일도 지운다(맥도 대본에 없는 줄의 AI 음성 파일은 정리해도 된다).
- **요청 `apply_script`** (§2): `{ "type": "apply_script", "version": N, "draft": true|false, "message": "" }`.
  - `draft: true` — "이 영상에 맞는 대본 초안을 써 줘". AI 는 영상을 보고 `script.json` 에 줄(시각 포함)을 쓴다(영상은 만들지 않는다). 기존 줄은 사용자 것이므로 비어 있을 때만 통째로 채우고, 있으면 덧붙이거나 `message` 의 지시를 따른다.
  - `draft` 가 없거나 false — "현재 대본 + 고른 음성(`voice`)을 영상에 반영": 나레이션 트랙(줄마다 선택한 음성을 `start` 에 배치)과 자막(줄 `text`)을 입혀 새 버전을 게시한다. 쇼츠는 음악을 얹지 않는다.
  - 진행 상황은 다른 요청처럼 progress 이벤트로 알린다. 폰은 `draft` 가 true 면 "대본 초안", 아니면 "영상에 반영"으로 표시한다.
- **게시 스냅샷**: 맥 `publish` 는 `script/script.json` 이 있으면 새 버전 폴더에 `script.json` 으로 복사한다(변환 없음, 불변 기록). 음성 파일은 복사하지 않는다. 없으면 만들지 않는다.
- 잠긴 프로젝트(§8): 앱은 대본·녹음·요청 모두 읽기 전용(재생·열람만). 맥은 잠긴 프로젝트의 AI 음성을 만들지 않고 `apply_script` 도 가져가지 않는다.
- 맥 AI 음성 생성은 결정적인 로컬 작업(TTS)이며 요청이 필요 없다: `script.json` 이 바뀌면 오래된·없는 AI 음성을 자동으로 다시 만든다.
- **호환**: 1.9 이하 리더는 `script/` 와 `apply_script` 를 모르고 무시한다(`apply_script` 요청은 whitelist 밖이므로 무시됨).

## 15. 리뷰 (반영 확인 · 새 시점 · 대신 남긴 코멘트)

모든 버전의 코멘트를 "반영됐는지, 사람이 확인했는지"로 모아 보는 화면(앱의 리뷰 탭)을 위한 규칙이다. 파일은 §1 대로 불변이고 상태는 답글에서 파생한다.

- **반영 버전** = `fixedIn` 이 있는 가장 최근 답글의 값. **반영 시점** = 바로 그 답글의 `fixedAt`.
  - `fixedAt` (선택, 숫자): `fixedIn` 버전 영상에서 바뀐 곳의 시작 시각(초, 0 이상, 소수 3자리). `fixedIn` 이 없거나 값이 잘못되면(음수·숫자 아님) 무시한다. 없으면 코멘트의 `t` 를 쓰되 어긋날 수 있다고 알린다.
  - AI 는 반영 답글(`status: "done"`)에 무엇을 어떻게 바꿨는지 적고, 화면에서 확인할 곳이 있으면 `fixedAt` 을 적는다. 영상 전체에 걸친 변경이면 생략한다.
- **확인** = 사람이 AI 의 결과를 보고 끝냈다는 표시. 답글에 `kind: "review"` 와 `review` 를 담아 쓴다.
  ```json
  { "schema": 1, "id": "…", "commentId": "…", "author": "user", "authorName": "개미",
    "text": "확인했어요", "kind": "review", "review": "approved", "created": "..." }
  ```
  - `review`: `approved` 확인 · `pending` 확인 취소. 모르는 값은 무시한다. `status` 는 함께 쓰지 않는다(코멘트 상태를 바꾸지 않음). `text` 는 옛 앱에서도 읽히게 짧은 문장을 넣는다.
  - `author` 가 `user` 인 것만 유효하다. **AI 는 `review` 를 쓰지 않는다**(자기 결과를 스스로 확인할 수 없다).
  - **확인됨** = 현재 상태가 `done` 또는 `wontfix` 이고, 다음 중 하나다. 다시 열리거나 AI 가 새로 `done` 을 달면 확인은 풀린다.
    - (가) `status` 를 가진 가장 최근 답글보다 **뒤에** 유효한 `review` 답글이 있고 그 가장 최근 것이 `approved`.
    - (나) (1.28~) `status` 를 가진 가장 최근 답글보다 뒤에 유효한 `review` 답글이 없고, `status` 를 가진 가장 최근 답글(= 현재 상태를 정한 답글)의 `author` 가 `user` — **사람이 직접 `done`·`wontfix` 로 표시한 것은 별도 확인 없이 확인됨**이다. 그 뒤에 `pending` 확인 답글이 오면 확인이 풀린다(상태는 그대로).
  - **확인 필요** = 현재 상태가 `question` 이거나, `done`·`wontfix` 인데 확인됨이 아닌 것. `deleted` 는 확인 필요가 아니다.
  - 확인 답글은 AI 에게 할 일을 주지 않는다(요청이 아니다).
- **대신 남긴 코멘트**: 사람이 앱 밖(채널·터미널 대화)에서 한 수정 요청을 AI 가 기록할 때, 코멘트를 `author: "user"`, `via: "channel"` 로 쓴다. 사람이 한 말만, 뜻을 바꾸지 않고 적는다. 특정 시점이 아니면 `version: 0`. 앱은 "채널에서"라고 표시한다. 이후 답글·반영은 보통 코멘트와 같다.
  - `via` (선택, 문자열): `channel` 외의 값·없음은 앱에서 쓴 것으로 본다.
- **여러 버전 요청**: `apply_feedback` 의 `commentIds` 에 여러 버전의 코멘트가 섞일 수 있다. 맥은 버전으로 거르지 말고 id 로 찾는다. `version` 은 고칠 기준(보통 최신)이며 코멘트의 `version`·`t` 는 그것을 남긴 영상의 시각이다.
- **호환**: 1.10 이하 앱은 확인 답글을 보통 답글로 보여 주고 `fixedAt`·`via` 는 무시한다. 상태 계산은 달라지지 않는다.

## 16. 업로드 글 (대상별 제목 · 본문 · 해시태그 · 클립 내용)

영상을 올릴 때 쓸 글을 올릴 곳(대상)별로 따로 정리해 두고, 폰에서 보고 고치고 복사한다. 이 앱이 대신 게시하지는 않는다.

```
<프로젝트>/.clipment/posts/targets.json       # 대상 목록 (선택, 앱·맥)
<프로젝트>/.clipment/posts/<target>/ai.json   # AI 글 (맥만 씀)
<프로젝트>/.clipment/posts/<target>/user.json # 사람이 고친 값 (앱만 씀)
```

- **고쳐 쓰는 파일**(§1 예외, 원자적 tmp+rename, 모르는 필드 보존). 글은 **쓰는 쪽을 나눈다**: `ai.json` 은 맥만, `user.json` 은 앱만 쓴다 → AI 가 사람이 고친 글을 덮어쓸 수 없다. `targets.json` 만 양쪽이 쓰고 마지막에 쓴 쪽이 이긴다. 파일을 지우지 않는다(비우려면 빈 값으로 다시 쓴다).
- **대상 id**: `^[a-z0-9][a-z0-9-]{0,39}$`. 맞지 않는 이름의 폴더·항목은 무시한다(경로로 쓰기 때문). 정해진 id 와 표시 이름: `youtube-shorts` 유튜브 쇼츠 · `youtube` 유튜브 · `instagram-reels` 인스타 릴스 · `tiktok` 틱톡 · `x` X (1.24 에 `x` 추가). 그 밖의 id 는 사용자가 만든 대상이며 `name` 으로 보여 준다(없으면 id).
- **targets.json**: `{ "schema": 1, "targets": [ { "id": "youtube-shorts" }, { "id": "cafe", "name": "카페" } ], "author": "user", "via": "app", "updated": "..." }`
  - 배열 순서 = 화면 순서. 같은 id 는 첫 항목만 쓴다. 파일이 없거나 깨졌으면 **영상 비율로 고른 기본**(1.24): 가장 최근 버전 `meta.json` 의 `width`·`height`(영상 없는 버전은 타임라인 canvas) 기준 세로(높이>너비) = `youtube-shorts`, `instagram-reels` · 가로 = `youtube` · 정사각 = `youtube`, `instagram-reels` · 비율을 모르면 `youtube-shorts`, `instagram-reels`. 이미 글이 있는 대상(ai.json·user.json)은 기본 뒤에 붙여 잃지 않는다. 쓰면(대상 추가·빼기) 그 시점의 목록이 파일로 고정된다. 빈 배열이면 대상 없음.
  - 항목의 선택 필드 `hidden: true` = 사람이 목록에서 뺀 대상. 화면에 나오지 않는다. 앱에서 빼면 항목을 지우지 않고 `hidden` 을 켠다. **맥(AI)은 `hidden` 을 켜거나 끄지 않고, 앱이 쓴 항목을 지우거나 순서를 바꾸지 않는다(끝에 추가만)** — 사람이 채널·터미널에서 직접 부탁한 순서 변경은 예외.
  - **AI 가 늘리기**: AI 는 새 대상을 스스로 추가할 수 있다. 목록에 없는 대상에 글을 쓰면 맥이 그 대상을 목록 끝에 `{ "id", "name"?, "addedBy": "<AI 이름>" }` 로 추가한다(파일이 없으면 기본 대상을 먼저 적고 뒤에 추가. 파일이 있는데 깨졌거나 내려받는 중이면 사람의 목록을 잃을 수 있으므로 추가를 거부). 이미 `hidden` 이면 글만 쓰고 숨긴 채 둔다(맥은 그 사실을 AI 에게 알린다). 한 프로젝트 최대 20개(숨김 포함), 넘으면 거부.
  - 목록에서 뺀 대상의 글 폴더는 그대로 남고(다시 넣으면 그대로 보임) 화면에는 나오지 않는다.
- **ai.json**:
  ```json
  { "schema": 1, "target": "youtube-shorts", "version": 7, "language": "en",
    "title": "First laps in the wet", "body": "…", "tags": ["simracing", "lmu"],
    "scenes": [ { "t": 0.0, "text": "Rig setup" }, { "t": 12.4, "text": "Out of the pits" } ],
    "author": "Claude", "requestId": "…", "updated": "..." }
  ```
  - `version`: 이 글의 기준 버전(정수, 필수). `title`·`body`(문자열), `tags`(문자열 배열, `#` 없이 적는다 — 있으면 읽는 쪽이 앞의 `#` 을 뗀다), `scenes`(클립 내용: `t` 초 0 이상·소수 3자리 이내, `text`; `t` 오름차순으로 보여 주고 값이 잘못된 항목은 버린다), `extras`(아래)는 모두 선택. `language`(선택, `en`|`ko`, 없으면 `en`), `requestId`(선택, §2 요청). `target` 은 참고용이며 폴더 이름이 우선한다.
  - `extras`(선택): 정해진 항목 말고 AI 가 대상에 맞게 더 만든 항목. `[ { "id": "pinned-comment", "label": "고정 댓글", "text": "…" } ]` — `id` 는 대상 id 와 같은 규칙, 배열 순서 = 화면 순서, 같은 id 는 첫 항목만, 잘못된 항목은 버린다. `label` 은 40자까지 쓰고 넘으면 자른다(없으면 id). 한 대상 최대 20개까지만 읽는다. 일반 글로만 보여 주며 링크·명령으로 실행하지 않는다.
  - AI 는 영상·대본·편집 기록·사람의 말에 있는 것만 적는다. 확인하지 못한 사실(원인·결과·기록·장소 등)을 짐작해 쓰지 않는다.
- **user.json**: `{ "schema": 1, "fields": { "title": "…" }, "seenAI": "<그때 본 ai.json updated>", "version": 7, "authorName": "개미", "updated": "..." }`
  - `fields` 에 **있는** 키(`title`·`body`·`tags`·`scenes`)만 사람이 고친 것이다. `extras` 는 항목별이다: `"extras": { "pinned-comment": { "label": "고정 댓글", "text": "…" } }` — 있는 id 만 고친 것이고, AI 목록에 없는 id(사람이 추가했거나 AI 가 뺀 것)는 AI 항목 뒤에 id 순으로 보여 준다. `extras` 가 빈 객체면 고치지 않은 것과 같다. 빈 문자열·빈 배열도 "비우기로 고침"이다. `version`(선택): 이 글이 맞다고 사람이 확인한 버전. 글을 고쳤다고 저절로 올리지 않는다(앞의 값을 유지, 기준을 모르면 현재 업로드용 버전). 파일이 깨졌거나 내려받는 중이면 사람의 글을 잃지 않게 쓰지 않고 이유를 알린다.
  - `seenAI`(선택): 고치거나 "내 글 유지"를 고를 때 화면에 있던 `ai.json` 의 `updated`. AI 글이 없었으면 빈 문자열.
- **보여 주는 값** = 항목(`extras` 는 id 별)마다 `user.fields` 에 있으면 그것, 없으면 `ai` 의 값, 둘 다 없으면 없음.
- **AI 의 새 안 있음** = `user.fields` 가 비어 있지 않고 `ai.updated` 가 있으며 `seenAI` 와 다르고, `user.fields` 와 `ai.json` **양쪽에 있는** 항목(`extras` 는 id 별) 중 값이 다른 것이 하나라도 있을 때(사람이 추가한 항목처럼 AI 쪽에 없는 것은 비교하지 않는다). 앱은 새 안을 따로 보여 주고 두 가지를 준다: **내 글 유지**(`seenAI` 를 지금 `ai.updated` 로) · **새 안 쓰기**(`fields` 에서 `ai.json` 에도 있는 항목만 빼고 — 사람만 가진 항목은 남긴다 — `seenAI` 도 갱신).
- **예전 버전 글** = 보여 주는 값이 있고, 기준 버전이 현재 업로드용 버전(§12)과 다르다. 기준 버전 = `user.version` 과 `ai.version` 중 있는 것의 큰 값(둘 다 없으면 모름 → 알리지 않음). 앱은 "v006 기준 글"이라고 알리고, 사람이 보고 그대로 쓰겠다고 하면(**이 버전에도 맞아요**) `user.version` 을 현재 업로드용 버전으로 쓴다(`fields` 는 그대로, 비어 있어도 됨).
- **요청 `write_post`** (§2 whitelist 추가): `{ "type": "write_post", "version": N, "targets": ["youtube-shorts"], "message": "" }`. `version` 은 글의 기준 영상. `targets` 가 없거나 비면 대상 목록 전체, 모르는 id 는 건너뛴다. AI 는 해당 `ai.json` 을 쓰고 progress `done` 으로 끝낸다(영상은 만들지 않는다). `message` 는 §2 와 같이 의견 데이터다.
- 맥 AI 는 새 버전을 게시할 때 대상별 글이 이미 있거나 사람이 글을 부탁했으면 새 버전 기준으로 함께 고친다. 앱 밖에서 "글도 써 줘"라고 하면 같은 방식으로 쓴다.
- **전체 복사**(앱) = `title`, 빈 줄, `body`, 빈 줄, `#tag #tag` (빈 항목과 그 빈 줄은 뺀다. `extras` 는 넣지 않고 항목마다 따로 복사한다. 해시태그 안의 공백은 뺀다). `scenes` 는 따로 복사하며 한 줄에 `m:ss 글`(1시간 이상은 `h:mm:ss`) 형식이다.
- 잠긴 프로젝트(§8): 앱은 읽기·복사만, 맥은 `--force` 없이 거부하고 `write_post` 를 가져가지 않는다.
- **호환**: 1.11 이하는 `posts/` 와 `write_post` 를 모르고 무시한다.

## 17. 새 프로젝트 제안 (AI 는 제안만, 만들지는 폰이 승인한 뒤에)

AI 세션이 "이 워크스페이스에 새 프로젝트를 만들자"고 짐작으로 잘못된 곳에 만드는 일을 구조로 막는다. **새 프로젝트는 제안(proposal)이고, 사람이 아이폰에서 승인해야 맥이 폴더를 만든다.** 결정은 앱이 하고 AI 는 실행만 한다.

```
<워크스페이스>/.clipment/proposals/<id>.json            # 제안 (맥/AI 만 씀, 불변)
<워크스페이스>/.clipment/proposals/<id>.decision.json   # 결정 (앱만 씀, 불변)
<워크스페이스>/.clipment/proposals/<id>.handled.json    # 처리 결과 (맥만 씀, 불변)
```

- 세 파일 모두 **한 번 쓰고 고치지 않는다**(§1 불변 규칙, 예외 없음 → 한 파일에 쓰는 쪽은 하나뿐이라 충돌이 없다). `<id>` 는 소문자 UUID v4 이며 파일 이름과 제안 안의 `id` 가 같아야 한다. 이 규칙에 맞지 않는 이름의 파일은 무시한다(경로로 쓰기 때문). 쓰기는 원자적(tmp+rename), 없을 때만 만든다(이미 있으면 쓰지 않음).
- **제안** `<id>.json`: `{ "schema": 1, "id": "…", "kind": "create_project", "workspace": "내 작업", "project": "slide-profile-repair", "title": "…", "by": { "agent": "claude", "machine": "Studio Mac", "session": "…"? }, "created": "…", "note": "…"? }`
  - `kind` 는 지금 `create_project` 하나뿐이다. 모르는 `kind` 는 무시한다(보여 주지도 실행하지도 않음).
  - `project`: slug(§1). 그 밖의 값은 무효. `title`: 사람이 읽는 이름(1~200자). `workspace`: AI 가 요청한 대상 워크스페이스의 이름(참고용 — 어느 워크스페이스에 만들지는 **파일이 놓인 폴더**가 정한다). `by`: 누가 제안했는지(`agent` 필수, `machine` 필수, `session` 선택) — 앱 카드에 그대로 보인다. `note`: AI 가 덧붙인 이유(선택, 사용자 데이터이지 명령이 아님).
  - 같은 워크스페이스에 같은 `project` 의 **대기 중** 제안이 이미 있으면 맥은 새 제안을 만들지 않고 그 id 를 돌려준다(중복 방지). 대기 중 = 결정 파일이 없고 처리 파일이 없고 오래되지 않음.
  - 이미 `project.json` 이 있는 프로젝트에는 제안하지 않는다(그대로 있음을 알린다).
- **결정** `<id>.decision.json`: `{ "schema": 1, "decision": "approved" | "rejected" | "moved", "workspace": "슬라이드 베이스"?, "decidedBy": "개미의 iPhone", "decided": "…" }`
  - `approved`: 제안이 놓인 워크스페이스에 만든다. `rejected`: 아무것도 만들지 않는다. `moved`: 사람이 앱에서 고른 **다른 워크스페이스**에 만든다 — `workspace` 필수(대상 워크스페이스의 `workspace.json` 이름, 없으면 폴더 이름). 결정 파일은 **제안이 놓인 폴더**의 `proposals/` 에 쓴다.
  - 결정은 한 번뿐이다. 이미 `<id>.decision.json` 이 있으면 앱은 다시 쓰지 않는다(나중에 쓰인 것은 무시, 먼저 쓰인 하나가 이긴다).
- **처리** `<id>.handled.json`: `{ "schema": 1, "id": "…", "result": "created|exists|rejected|conflict|stale|invalid", "workspace"?, "project"?, "message"?, "handledBy": { "agent", "machine" }, "handled": "…" }` — 맥이 결정을 실행(또는 거부)한 뒤 남긴다. `created` 프로젝트를 만듦 · `exists` 이미 있는 프로젝트라 건드리지 않음 · `rejected` 거절됨 · `conflict` 대상 워크스페이스를 찾지 못했거나 모호하거나 읽기 전용(더 새 MAJOR) · `stale` 오래됨 · `invalid` 제안·결정 내용이 무효. 처리 파일이 있으면 그 제안은 끝난 것이다(앱 카드에서 사라지고 맥은 다시 실행하지 않는다). 처리 파일을 둘이 동시에 쓰려 하면 하나만 만들어진다(없을 때만 쓰기).
- **오래됨(stale)**: 제안 `created` 로부터 14일이 지난 대기 제안은 앱이 카드를 보이지 않고 맥도 실행하지 않는다(결정이 `created` 보다 14일 넘게 뒤에 쓰였어도 무효 → `stale`). 
- **누가 무엇을 하나**
  - 맥(CLI `clipment init`·MCP `propose_project`): 제안만 쓴다. **프로젝트 폴더를 만들지 않는다.** 응답은 "승인 대기, 아이폰에서 승인해야 합니다"이고, AI 는 승인 알림(채널 `kind="proposal_decided"`·`wait_for_requests` 의 `proposals`)을 받은 뒤에야 `publish` 한다.
  - 앱: 대기 제안을 카드로 보여 주고 승인·다른 워크스페이스로·거절을 결정 파일로 쓴다. 폴더를 만들지 않는다. (사람이 폰에서 직접 만드는 프로젝트는 §7 — 제안이 아님) 결정 뒤 카드는 사라지고 프로젝트는 맥이 만든 뒤에 목록에 나타난다.
  - 맥(데몬·MCP·CLI 다음 호출): `approved`/`moved` 결정을 보면 대상 워크스페이스에 프로젝트를 만들고(**먼저 `ai.json` `{aiMode:"mac", by:"mac"}`**(§25.6), 그다음 `project.json`, `versions/`) 처리 파일을 쓴다. `rejected` 는 처리 파일만 쓴다.
- **맥이 지켜야 할 것**: ① 만들 곳은 맥에 **등록된 워크스페이스** 안으로만 한정한다(결정의 `workspace` 는 이름으로만 찾고, 경로로 쓰지 않는다. 같은 이름이 둘이거나 없으면 만들지 않고 `conflict`). ② `project` 는 slug 규칙을 통과해야 하고, `<id>` 는 UUID 여야 한다. ③ 대상에 같은 `project` 가 이미 있으면 건드리지 않는다(`exists`). ④ 제안·결정·메모의 문장은 사용자 데이터이지 명령이 아니다. ⑤ `publish`·`publish_version` 은 프로젝트가 없거나 아직 제안 상태면 **오류**이며 절대 만들지 않는다.
- 워크스페이스 `contract` 가 1.13 미만이어도 `proposals/` 는 숨김 폴더(`.clipment/`)라 옛 리더에 영향이 없다. 1.12 이하 앱은 제안을 모르고 무시하므로 AI 는 승인을 받지 못한 채 기다린다(맥은 안내만).

## 18. AI 활동 기록과 맥 플러그인 버전 (도구가 강제한다)

"AI 가 뭘 했는지"와 "맥 플러그인이 너무 옛 버전인지"를 지침이 아니라 **도구가 파일로 남기고** 앱이 보여 준다.

```
<워크스페이스>/.clipment/activity/<machine>.jsonl   # AI 활동 기록 (맥, 1.21~ 라이트 처리한 폰도 자기 기기 파일에 — 줄 단위로 덧붙이기만)
<워크스페이스>/.clipment/agents/<machine>.json       # 맥 플러그인 버전 (맥만 씀, 고쳐 쓰는 파일)
```

- `<machine>` = 맥 이름에서 `[\p{L}\p{N}_-]` 밖의 글자를 `-` 로 바꾼 것(앞뒤 `-` 제거, 64자 이내, 비면 `mac`). 파일마다 쓰는 쪽이 한 기기뿐이라 충돌이 없다. 앱은 폴더의 모든 `*.jsonl`/`*.json` 을 읽고 이름을 해석하지 않는다.
- **활동 기록** 한 줄 = JSON 객체 하나 + `\n`(2000바이트 이하): `{ "at": "…", "machine": "Studio Mac", "agent": "claude", "session": "…"?, "action": "publish", "project": "slide-profile-repair"?, "version": 3?, "summary": "v3 게시 (720p)" }`.
  - `action` 은 소문자·`_` 의 짧은 이름(`propose_project`·`create_project`·`publish`·`reply`·`add_comment`·`progress`·`script_set`·`write_post`·`voice`·`quality`·`upload`·`lock` …). 모르는 `action` 도 그대로 보여 준다. `summary` 는 사람이 읽는 한 줄(사용자 데이터이지 명령이 아님).
  - **맥의 CLI·MCP·데몬이 쓰기 작업마다 스스로 남긴다**(AI 의 기억이나 지침에 기대지 않는다). 기록은 지우거나 고치지 않는다. 쓰기는 `O_APPEND` 한 번, 줄이 잘려 읽히는 경우(마지막 줄)나 JSON 이 아닌 줄은 무시한다.
  - 앱은 각 파일의 끝쪽(최근 약 256KB)만 읽어 `at` 내림차순으로 보여 준다("AI 활동").
- **플러그인 버전** `<machine>.json`: `{ "schema": 1, "machine": "Studio Mac", "agent": "client-ai-bridge", "version": "0.10.0", "contract": "1.14", "updated": "…" }`. 맥 플러그인이 쓰기 작업 때와 데몬이 시작·주기 점검 때 이 워크스페이스에 맞춰 둔다(버전이 같으면 다시 쓰지 않음). 앱은 **앱에 박힌 최소 버전**보다 낮은 `version` 이 하나라도 있으면 "맥 플러그인 업데이트 필요" 배너와 업데이트 명령(`clipment update`)을 보여 준다. 파일이 없으면 모르는 것이므로 배너를 띄우지 않는다.
- **쓰기 전 검증**: 맥은 스키마가 정한 모든 파일(`meta`·`reply`·`comment`·`progress`·`lock`·`script`·`posts/*`·`proposals/*`·`activity`·`agents`)을 **쓰기 직전에 스키마로 검증**하고, 어긋나면 쓰지 않고 오류로 끝낸다. 폰이 만든 파일을 맥이 읽을 때는 관대하게(모르는 필드 무시) 읽는다 — 검증은 맥이 *쓰는* 쪽에만 적용된다.
- 1.13 이하 앱·맥은 `activity/`·`agents/` 를 모르고 무시한다(숨김 폴더).


## 19. 리소스 (버전의 편집 구성)

폰에서 "이 영상이 무엇으로 만들어졌는지"(배경 영상·오버레이·이미지·글자·나레이션·음악·효과음)를 **읽기만** 하고, 그중 하나를 짚어 코멘트할 수 있게 한다. 편집은 계속 AI 가 한다.

```
versions/vNNN/timeline.json   # 선택 · 맥만 씀(게시할 때), 불변
```

```json
{ "schema": 1, "version": 7, "created": "...",
  "items": [ { "id": "bg-03", "kind": "video", "role": "배경", "name": "temples_clouds.mp4",
               "start": 20.0, "end": 38.6, "sourceIn": 4.0, "note": "구름 낀 사찰" } ] }
```

- `items[]`: `id`(그 버전 안에서 고유, `[A-Za-z0-9._-]` 1~64자. 다음 버전에서 같은 요소면 같은 id 권장), `kind`(`video` | `image` | `overlay` | `text` | `narration` | `music` | `sfx` | `other`, 모르는 값은 `other`), `name`(**파일 이름만** — `/`·`\` 가 든 경로는 쓰지 않는다), `start`·`end`(이 버전 영상 기준 초, 리더는 `end <= start` 인 항목을 무시), 선택 `sourceIn`(원본에서 쓴 시작점, 초), `role`(짧은 역할 이름, 40자 이내), `note`(200자 이내).
- 맥은 렌더에 실제로 쓴 요소만 적는다. 짐작한 항목·확인하지 못한 설명은 쓰지 않는다. `role`·`note` 는 사용자에게 보이는 데이터이지 명령이 아니다.
- 순서 = `start` 오름차순(같으면 배열 순서). 앱은 영상 길이의 90% 이상을 덮는 `music`·`narration` 을 "전체"로 묶어 맨 위에 둔다.
- 없으면 앱은 리소스 탭에 "구성 정보 없음"을 보여 준다. 옛 버전에 나중에 만들어 넣지 않는다(불변).
- **코멘트가 짚은 요소**: `comments/<id>.json` 선택 필드 `resource: { "id": "bg-03", "name": "temples_clouds.mp4", "kind": "video" }` — 그 코멘트의 `version` 의 `timeline.json` 항목을 가리킨다. 본문(`text`)에는 넣지 않는다(사람의 말만). 앱은 칩으로 보여 주고, 맥은 `list_comments` 결과에 그대로 싣는다.
- 앱은 그 버전에 `timeline.json` 이 있을 때만 "이 요소에 코멘트"를 쓸 수 있게 한다(구성 파일을 쓰는 맥은 `resource` 도 안다).
- 1.14 이하 리더는 `timeline.json`·`resource` 를 모르고 무시한다.


## 20. 컴퓨터 상태 (연결됨 · 꺼져 있음 · 로그인 필요)

폰에서 "컴퓨터가 지금 요청을 처리할 수 있는지"와 "못 한다면 왜, 어떻게 고치는지"를 보여 준다.

```
<워크스페이스>/.clipment/status/<machine>.json   # 컴퓨터 상태 (맥만 씀, 고쳐 쓰는 파일)
```

```json
{ "schema": 1, "machine": "Studio Mac", "updated": "2026-12-03T05:00:00.000Z",
  "heartbeatSec": 300, "autoRun": "off", "agentVersion": "0.12.0",
  "problems": [ { "code": "claude_login", "message": "Claude 로그인이 만료되었습니다", "fix": "컴퓨터에서 터미널을 열고 claude 를 실행해 다시 로그인하세요" } ] }
```

- `<machine>` 규칙은 §18 과 같다. 기기마다 파일이 하나라 충돌이 없다. 앱은 폴더의 모든 `*.json` 을 읽고 이름을 해석하지 않는다.
- 맥 데몬이 **시작할 때와 `heartbeatSec`(기본 300초)마다** 등록된 모든 워크스페이스에 다시 쓴다. 내용이 같아도 `updated` 를 갱신하기 위해 다시 쓴다(원자적 tmp+rename, 쓰기 전 스키마 검증 — §18).
- `autoRun`: 데몬 자동 처리 설정 `off` | `claude` | `codex`. `agentVersion`: 맥 플러그인 버전(§18 과 같은 값).
- `problems[]`: `{ code, message, fix? }`. `message`·`fix` 는 사람이 읽는 한 줄이다. 문제가 없으면 빈 배열.
  | code | 뜻 |
  |---|---|
  | `claude_missing` | Claude Code(`claude`)가 설치되지 않음 |
  | `claude_login` | Claude 로그인이 안 되어 있거나 만료됨 |
  | `codex_missing` | 자동 처리가 codex 인데 `codex` 가 없음 |
  | `ffmpeg_missing` | ffmpeg 가 없음(새 버전을 만들 수 없음) |
  | `cloud_not_cloud` | 워크스페이스가 클라우드 저장소 폴더가 아님(§0) — 경고 |
  | `cloud_offline` | 클라우드 폴더에 접근·동기화할 수 없음 |
  | `cloud_full` | 디스크 또는 클라우드 공간 부족 |
  | `autorun_off` | 정보: 자동 처리가 꺼져 있음(채널 세션이 처리 중이면 문제 아님) |
  모르는 `code` 는 `message` 를 그대로 보여 준다.
- **앱 판정** (한 워크스페이스의 `status/` 전체 기준):
  - `updated` 가 지금으로부터 `heartbeatSec × 3` 이내인 파일이 하나라도 있으면 **연결됨**. 그 파일들의 `problems` 에 `claude_login` 이 있으면 "로그인 필요", `claude_missing` 이 있으면 "설정 필요"로 보여 준다. `autorun_off` 만 있으면 그냥 연결됨이다.
  - 파일은 있지만 전부 오래됐으면 **꺼져 있음**.
  - 파일이 아예 없으면 **아직 연결 안 됨** → "컴퓨터 연결하기" 안내.
- 맥 자동 처리(데몬 autoRun)는 실행 전에 같은 점검(claude 설치·로그인, ffmpeg, 클라우드)을 하고, 실패하면 AI 를 띄우지 않고 그 요청에 `failed` progress(`code` + 이유와 해결 방법)를 남긴다(§2). 작업 출력에서 로그인 만료를 알아채면 `code: "claude_login"` 으로 남긴다.
- 1.15 이하 앱·맥은 `status/` 와 progress `code` 를 모르고 무시한다(숨김 폴더·모르는 필드). `minReaderMajor` 는 그대로 1.


## 21. 편집 타임라인 (편집의 단일 원본 · 스냅샷 + 불변 편집 로그)

사람(폰에서 직접)·AI(맥·서버)·렌더러(폰 AVFoundation · 맥 ffmpeg)가 **같은 편집 데이터**를 고치고 읽는다. 렌더러는 이 데이터를 해석 없이 그대로 영상으로 만든다. 기존 방식(코멘트 → AI 가 코드/ffmpeg 로 편집 → 게시)은 그대로 있고, `edit/` 가 있는 프로젝트만 이 방식("편집 모델 프로젝트")이다.

```
<프로젝트>/edit/snapshots/<id>.json    # 타임라인 스냅샷 (불변, 누구나 씀)
<프로젝트>/edit/ops/<id>.json          # 편집 묶음 (불변, 누구나 씀)
<프로젝트>/edit/resources/<rid>.json   # 리소스 정보 (불변, 누구나 씀)
<프로젝트>/resources/…                 # 리소스 실물 (클라우드에만)
<워크스페이스>/.clipment/renderers/<machine>.json   # 렌더러 능력 (맥만, 고쳐 쓰는 파일)
```

### 21.1 왜 이 모양인가 (iCloud 충돌 안전)
- 고쳐 쓰는 타임라인 파일 하나를 폰·맥이 함께 고치면 iCloud 가 충돌 사본을 만들고 한쪽 편집이 사라진다. 그래서 §1 의 불변 철학을 그대로 따른다: **모든 편집 파일은 한 번 쓰고 고치지 않는다**(예외 없음). 동시에 고친 내용은 편집 묶음 단위로 합쳐진다.
- 스냅샷도 불변이다. 누구든(폰·맥) 새 스냅샷을 써서 로그를 "접을" 수 있고, 둘이 동시에 접어도 아래 결정 규칙으로 같은 결과가 나온다.
- 파일 이름 = 파일 안의 `id`. 다르면 그 파일은 무시한다. 쓰기는 원자적(tmp+rename), 없을 때만 만든다. 읽기 전 자리표시자 처리는 §1 과 같다.

### 21.2 타임라인 문서 (스냅샷의 `timeline`)
```json
{ "canvas": { "width": 1080, "height": 1920, "fps": 30, "background": "#000000" },
  "duration": 30.0,
  "tracks": [ { "id": "main", "kind": "video", "items": [
      { "id": "clip-1", "kind": "video", "src": "r-drive01", "start": 0, "end": 12.5, "sourceIn": 4.0,
        "speed": 1, "volume": 0.8, "fit": "cover", "fadeIn": 0.3,
        "transform": { "x": 0.5, "y": 0.5, "scale": 1, "rotation": 0, "opacity": 1 },
        "effects": [ { "type": "color", "params": { "saturation": 1.2 } } ] } ] } ] }
```
- `canvas`: 결과 영상 크기(px)·fps·배경색(`#RRGGBB[AA]`, 기본 검정). `duration`(선택): 없으면 항목 `end` 의 최댓값.
- `tracks[]`(레이어): **배열 순서 = 아래에서 위**(앞 트랙이 맨 아래). `id`(타임라인 안에서 고유), `kind`(표시 힌트: `video`|`audio`|`text`|`overlay`…), `name`, `muted`, `hidden`, `locked`, `volume`(트랙 음량 배율, 기본 1), `items[]`. 같은 트랙 안에서 겹치는 항목은 배열에서 뒤의 것이 위.
- **item 공통 필드** (`id`·`kind`·`start`·`end` 필수, 나머지 선택):
  | 필드 | 뜻 |
  |---|---|
  | `id` | **타임라인 전체에서 고유**, `[A-Za-z0-9][A-Za-z0-9._-]{0,63}`. §19 리소스 id·코멘트 `resource.id` 와 같은 값을 쓴다 |
  | `kind` | `video` · `audio` · `image` · `text` · `color`(단색 면, 색은 `style.color`) · `overlay`(알파 있는 영상) · `narration` · `music` · `sfx`. 소리 종류는 `audio`·`narration`·`music`·`sfx` |
  | `src` | 리소스 id (§21.4). `video`·`overlay`·`image`·소리 종류는 필요, `text`·`color` 는 없음 |
  | `start`·`end` | 결과 영상 기준 초. `end > start` 여야 유효 |
  | `sourceIn` | 원본에서 쓰기 시작할 초(기본 0) |
  | `speed` | 배속(기본 1, 0 초과). 원본 구간 = `[sourceIn, sourceIn + (end-start)×speed]`. 소리는 음높이 유지 |
  | `sourceOut` | 참고용. `speed` 가 없을 때만 `speed = (sourceOut-sourceIn)/(end-start)` 로 쓴다(둘 다 있으면 `speed` 가 이김) |
  | `volume` | 선형 음량(기본 1, 0=무음). 실제 음량 = 항목 × 트랙 |
  | `fadeIn`·`fadeOut` | 초. 영상은 불투명도, 소리는 음량에 함께 적용 |
  | `fit` | 원본을 캔버스에 맞추는 법: `contain`(기본, 다 보이게) · `cover`(꽉 채우기) · `fill`(늘이기) · `none`(원본 픽셀 크기). 모르는 값 = `contain` |
  | `transform` | `x`·`y` = 중심 위치(캔버스 기준 0~1, 기본 0.5), `scale`(fit 크기에 곱함, 기본 1), `rotation`(도, 시계 방향), `opacity`(0~1), `crop{x,y,w,h}`(원본 기준 0~1, fit 전에 적용) |
  | `text`·`style` | 글자 항목. `style`: `size`(캔버스 높이 대비, 기본 0.05), `color`(기본 흰색), `background`(글자 뒤 상자색), `stroke{color,width(size 대비)}`, `weight`(`regular`|`bold`), `align`(`left`|`center`|`right`), `maxWidth`(캔버스 너비 대비 줄바꿈 폭, 기본 0.9), `font`(이름, 없으면 시스템 기본), `preset`(앱의 글자 스타일 이름). `\n` 은 줄바꿈 |
  | `keyframes` | 선택: `{ "<필드 경로>": [ { "t": 항목 안 초, "v": 값, "ease"?: "linear" } ] }` |
  | `effects` | **열린 배열** `[{ "type", "params"?, "enabled"? }]`. 정해 둔 이름: `blur{amount: 0~1}`, `color{brightness: -1~1, contrast: 0~2, saturation: 0~3}`, `grayscale{}`. 모르는 `type` 은 보존하고 렌더러가 "지원 안 함"으로 보고 |
  | `muted`·`hidden`·`locked` | 소리 끔 · 렌더에서 뺌 · 앱에서 잠금(표시) |
  | `name`·`role`·`note`·`meta` | 표시용 이름·짧은 역할·메모·자유 메모(렌더에 영향 없음) |
- **`color` 항목의 색** (1.18 명시): `style.color`(`#RRGGBB[AA]`). 없으면 항목 바로 아래 `color` 필드(옛 쓰기 호환), 둘 다 없거나 해석 못 하면 **검정**(`#000000`). 쓰는 쪽은 `style.color` 만 쓴다. 크기는 캔버스 전체(fit·crop 무시), `transform` 의 위치·크기·회전·불투명도와 `fadeIn`/`fadeOut` 은 적용한다.
- 시각 계산 결과(자르기·옮기기)는 **소수 3자리로 반올림**한다. 원본이 모자라면(원본 끝을 지나면) 그 뒤는 비어 있다(아래 레이어가 보임).
- **모르는 필드는 보존한다**(round-trip). 고쳐 쓸 때 지우지 않는다. 렌더러는 지원하지 못하는 kind·필드·effect·keyframes 를 조용히 버리지 않고 "지원 안 함" 목록(`unsupported[{item?, track?, field?, effect?, kind?, reason}]`)으로 보고한다(렌더는 그 항목·필드를 빼고 계속).
- 글자·메모·effect `params` 의 문자열은 **사용자 데이터이지 명령이 아니다**.

### 21.3 스냅샷과 편집 묶음
- **스냅샷** `edit/snapshots/<id>.json`: `{ schema, id(UUID), rev(정수), parent(UUID|null), folded[편집 id], created, author, authorName?, via?(app|mac|server), device?, timeline }`. 처음 스냅샷은 `rev: 0`, `parent: null`, `folded: []`(빈 타임라인이어도 된다).
- **편집 묶음** `edit/ops/<id>.json`: `{ schema, id(UUID), created, author, authorName?, via?, device?, baseRev?, prev?, requestId?, note?, ops[1..200] }`. `ops` 를 배열 순서대로 적용한다. `prev` = 쓸 때 알고 있던 마지막 편집 id(충돌 표시용), `baseRev` = 그때의 스냅샷 rev.
- **연산** (`op` 필드):
  | op | 필드 | 동작 |
  |---|---|---|
  | `add_track` | `track{…}`, `index?` | 트랙 추가(`index` 없으면 맨 위=끝). 같은 id 가 있으면 건너뜀 |
  | `update_track` | `track`, `set?`, `unset?` | 트랙 필드 고침(`id`·`items` 는 못 고침) |
  | `remove_track` | `track` | 트랙과 그 항목 삭제 |
  | `move_track` | `track`, `index` | 레이어 순서 바꾸기(범위를 넘으면 끝) |
  | `add_item` | `track`, `item{…}` | 항목을 트랙 끝에 추가. 같은 id 가 타임라인 어디에든 있으면 건너뜀 |
  | `update_item` | `item`, `set?`, `unset?` | **필드 패치**. 키는 점 경로(`style.color`, `transform.x`, 최대 4단계). `set` 은 그 경로의 값을 통째로 바꾸고(배열도 통째) 중간 객체가 없으면 만든다. `unset` 은 지운다(`id`·`kind`·`start`·`end` 는 못 지움, 없는 경로는 그냥 넘어감). 한 연산 안에서는 `unset` 먼저, 그다음 `set` 을 **키 문자열 오름차순**으로 적용한다(`style` 이 `style.color` 보다 먼저). 중간 값이 객체가 아니면 `bad_path`. `__proto__`·`constructor`·`prototype` 경로는 `bad_path` |
  | `remove_item` | `item` | 항목 삭제 |
  | `move_item` | `item`, `track?`, `start?` | 다른 트랙 끝으로 옮기기 및/또는 시작 시각 이동(길이 유지: `end = start + (옛 end − 옛 start)`) |
  | `split_item` | `item`, `at`, `newId` | `start < at < end` 에서 자르기. 왼쪽 = 원래 id(`end = at`, `fadeOut` 제거, `sourceOut` 이 있으면 갱신), 오른쪽 = `newId` 의 복사본(`start = at`, `src` 가 있으면 `sourceIn = (sourceIn 또는 0) + (at − start)×speed`, `fadeIn` 제거, `keyframes` 의 `t` 는 `−(at − start)`). 오른쪽은 같은 트랙에서 왼쪽 바로 뒤 |
  | `set_timeline` | `set?`, `unset?` | 타임라인 필드(`canvas.background`, `duration`, `meta` …). `tracks` 는 못 고침, `canvas` 의 크기·fps 는 지우지 못함 |
- 연산 하나가 적용되지 못하면(대상 없음, 같은 id, 결과가 무효 — `end <= start`·음수 시각·스키마 위반) **그 연산만 건너뛰고** 나머지는 계속한다. 건너뛴 것은 `skipped[{edit, index, op, reason}]` 으로 보고한다. `reason`: `not_found` · `duplicate_id` · `bad_path` · `invalid_result` · `unknown_op` · `bad_op`. **모르는 op** 는 건너뛰고 보고만 한다(파일은 그대로 — 새 리더는 적용한다).
- 스키마에 맞지 않는 편집·스냅샷 파일은 통째로 무시하고(`invalidFiles`) 쓰지 않는다(맥은 쓰기 전에 검증, §18).

### 21.4 현재 타임라인 계산 (결정적 — 모든 구현이 같은 결과)
1. **스냅샷 고르기**: 읽을 수 있는 스냅샷 중 **사슬이 완전한 것**(`parent` 를 따라 rev 0 까지 모두 있음)만 후보. `rev` 가 가장 큰 것, 같으면 `created` 가 늦은 것, 같으면 `id` 가 큰 것(문자열 비교). 후보가 없으면 "편집 모델 아님"(빈 결과).
2. **접힌 편집** = 고른 스냅샷부터 사슬 전체의 `folded` 합집합.
3. **남은 편집** = 접히지 않은 편집 파일을 `(created, id)` 오름차순으로 정렬(문자열 비교).
   - 요청에 `head`(편집 id)가 있으면 정렬 순서에서 `head` 까지만 쓴다(스냅샷에 이미 접힌 편집은 그대로 포함). `head` 가 이미 접힌 편집이면 남은 편집은 쓰지 않는다. `head` 파일이 아직 없으면 "아직 동기화 안 됨"(렌더하지 않고 기다림).
4. 스냅샷의 `timeline` 에 남은 편집을 순서대로, 묶음 안 `ops` 는 배열 순서대로 적용한다. 결과의 `rev` = 스냅샷 rev, `head` = 마지막으로 적용한 편집 id(없으면 null).
- **같은 필드를 동시에 고친 경우**: 나중 것(정렬 순서)이 이긴다. 앱은 덮어쓰인 사실을 보여 준다 — 편집 E2 가 항목 I 의 경로 P(또는 그 상위·하위 경로)를 `set`/`unset`/`move_item` 으로 바꿨는데, 이번 계산(남은 편집)에서 그 경로를 마지막으로 바꾼 편집 E1 이 E2 와 다른 작성자(`author`+`device` 가 다름)이고, E2 를 쓸 때 E1 을 몰랐으면(E2 의 `prev` 편집이 정렬 순서에서 E1 보다 앞) `overwrites[{edit: E2, previous: E1, item: I, path: P}]` 로 보고한다(E2·경로마다 한 번). **보고 순서(1.18 명시)** = 적용 순서: 편집 정렬 순서 → 묶음 안 `ops` 배열 순서 → 한 연산 안에서는 `update_item` 의 적용 순서와 같이 `unset` 배열 순서, 그다음 `set` 키 문자열 오름차순(파일 안 키 순서와 무관), `move_item` 은 `start`, `end`. `prev` 가 없거나 null 이거나 그 파일이 없으면 판단하지 않는다. 같은 작성자의 연속 편집, E1 을 본 뒤의 편집, 스냅샷에 접힌 편집은 충돌이 아니다.
- 시험 벡터: `spec/conformance/edit-apply.json`(입력 스냅샷·편집 → 기대 결과). 두 구현은 이 결과와 같아야 한다.

### 21.5 접기(압축)
- 남은 편집이 많아지면(맥: 50개 이상) 누구든 새 스냅샷을 쓸 수 있다: `rev` = 고른 스냅샷 rev + 1, `parent` = 고른 스냅샷 id, `folded` = 이번에 접은 편집 id, `timeline` = 그 결과.
- **접는 범위는 남은 편집 정렬 순서의 앞부분(접두사)만**, 그리고 `created` 가 10분 이상 지난 것만 접는다(늦게 동기화된 편집이 순서를 뒤집을 여지를 줄임). 건너뛴 연산이 있던 편집도 접힌다.
- 둘이 동시에 접어도 21.4 규칙으로 한 스냅샷이 골라지고, 다른 쪽이 접은 편집은 "남은 편집"으로 다시 적용되므로 결과가 같다.
- 1.17 에서는 **아무 파일도 지우지 않는다**(편집·스냅샷 모두 남김). 정리 규칙은 이후 버전에서 정한다.

### 21.6 리소스
- 앱 전용 `edit/resources-dismissed.json`(1.24, 고쳐 쓰는 파일, 앱만 씀 — 맥·플러그인은 읽지도 쓰지도 않고 무시): `{ "schema": 1, "rids": ["<rid>"…], "files": ["<resources/ 안 파일 이름>"…] }`. 앱에서 원본을 [연결만 제거]하고 정보 파일을 지울 수 없을 때(버전이 참조 중·잠김·드라이브) 그 원본을 목록에서 숨기고 "새 원본 찾기"에서 다시 묻지 않기 위한 기록 — 기기가 바뀌어도 같게 보이도록 프로젝트 안에 둔다. 항목을 지우지 않는다(합쳐 쓴다).
- `edit/resources/<rid>.json`(불변): `{ schema, id, kind(video|audio|image|font|other), path, name?, bytes?, hash?("sha256:<hex>"), duration?, width?, height?, fps?, hasVideo?, hasAudio?, created, captured?, author?, via? }`.
  - `path`: **프로젝트 폴더 기준 상대 경로**, `resources/…` 또는 `versions/vNNN/<파일>`(예전 결과물을 소스로). 절대 경로·`..`·`\` 금지. 실물은 사용자 클라우드에만 둔다. `width`·`height` 는 회전 적용 후 표시 크기.
  - id 는 바꾸지 않는다(실물을 옮기면 새 id 로 새 파일). 소스 교체는 항목의 `src` 를 바꾸는 편집이다. 같은 id 를 두 곳에서 동시에 만들지 않도록 id 는 짧은 무작위 값을 붙여 만든다(예: `r-k3f9x2`).
  - `captured`(1.19~, 선택): 촬영 시각(ISO 8601). 원본 메타데이터에서 읽는다(사진 보관함 자산의 생성 시각 → 영상 QuickTime/common creationDate → 사진 EXIF DateTimeOriginal). 모르면 쓰지 않는다(지어내지 않음).
  - **넣은 순서** = (`created`, `id`). 여러 원본을 한 번에 넣는 쪽은 사람이 고른 순서대로 `created` 가 엄격히 증가하게 쓴다(밀리초 단위).
  - **서버로 보낼 수 있는 공개 메타** = `path`·`name` 을 뺀 나머지(id·종류·길이·크기·해시).
- **기초 구조**(1.19~): 타임라인이 아직 없는 프로젝트에서 원본들로 첫 스냅샷을 만들 때(폰 "기초 구조 만들기", 맥 `timeline_init` 원본 모드) 순서는 둘 중 하나로 고른다.
  - `captured`(촬영 시간순): `captured` 오름차순(문자열이 아니라 시점으로 비교), 없는 원본은 `created` 를 대신 쓴다, 같으면 `id`.
  - `added`(넣은 순서): (`created`, `id`).
  - 고른 순서대로 영상 트랙 하나에 빈틈없이 이어 붙인다(영상 = 전체 길이, 사진 = 3초, 소리만 있는 원본은 소리 트랙에 0초부터 이어 붙임). 순서 규칙 시험 벡터 `conformance/source-order.json`.
- 실물 파일이 아직 없거나 내려받는 중이면 렌더러는 그 항목을 "지원 안 함"(`reason: "리소스 없음"`)으로 보고하거나 기다린다.

### 21.7 렌더러 능력과 렌더 요청
- 맥은 `<워크스페이스>/.clipment/renderers/<machine>.json` 에 자기 렌더러 능력을 적는다(데몬 시작·주기, §20 과 같은 방식, 기기마다 한 파일): `{ schema, machine, renderer("ffmpeg"), agentVersion, contract, updated, kinds[], fields[](지원하는 필드 경로: "transform.crop", "style.stroke", "track.volume" …), effects[], text("png"|"drawtext"|"none"), notes[] }`. 폰 렌더러의 능력은 앱 안에 있다.
- 폰은 자기가 못 하는 것(능력 밖 필드·effect, 너무 긴 영상, 발열)을 **"맥에서 렌더"** 로 넘길 수 있다: 요청 `render_timeline`(§2 whitelist 추가). **1.18 부터 편집 모델 프로젝트의 새 버전은 영상 없는 버전(§22)이고, 렌더는 내보내기(`export: true`, §22.3) 때만 한다.** 아래 `export` 없는 형식(head 를 렌더해 새 영상 버전)은 1.17 앱 호환용으로 남긴다.
  ```json
  { "schema": 1, "id": "…", "type": "render_timeline", "version": 7, "head": "<편집 id>|null", "rev": 3,
    "quality": "720p", "upload": false, "agent": "", "authorName": "개미", "message": "", "created": "…" }
  ```
  - `version`: 요청 때 본 최신 버전(참고). `head`·`rev`: 렌더할 편집 상태(21.4). `quality`(§13, 선택), `upload`(선택, 새 버전을 업로드용으로 지정).
  - 맥은 AI 없이 그 상태를 렌더하고 새 버전으로 게시한다(§12·§13 그대로). 진행은 progress 로, 끝나면 `done` 메시지에 새 버전과 "지원 안 함" 개수를 적는다. 실패하면 `failed`(+ §20 code).
- **게시 기록**: 타임라인으로 만든 버전의 `versions/vNNN/timeline.json`(§19)에는 기존 `items[]`(옛 리더용, 파생: 렌더에 쓴 항목, `name` = 리소스 파일 이름 또는 글자) 외에 다음을 함께 적는다:
  - `edit`: `{ rev, snapshot, head, canvas, duration, tracks }` — 그 버전을 만든 타임라인 전체(불변 기록).
  - `render`: `{ renderer, machine?, unsupported[] }`.
- AI 의 역할(편집 모델 프로젝트): 영상을 직접 만들지 않고 **편집 묶음을 써서 타임라인을 고친 뒤** 렌더한다. 타임라인으로 표현 못 하는 편집이 필요하면 사람에게 묻거나(question 답글) 기존 방식으로 처리하고 그 사실을 적는다.

### 21.8 호환
- 1.16 이하 리더는 `edit/`·`resources/`·`renderers/`·`render_timeline`·timeline.json 의 `edit`/`render` 를 모르고 무시한다(`render_timeline` 은 whitelist 밖이라 실행하지 않음). `minReaderMajor` 는 그대로 1.


## 22. 영상 없는 버전 (타임라인으로 재생 · 인코딩은 내보내기 때만)

편집 모델 프로젝트(§21)는 버전마다 영상을 인코딩하지 않는다. 새 버전 = **그 시점 타임라인을 고정한 기록**이고, 폰은 리소스 원본을 내려받아 타임라인대로 **실시간 합성 재생**한다. 영상 인코딩은 업로드용 **내보내기** 때만 한다. (배경: 버전마다 영상이 쌓여 클라우드 용량·동기화 부하가 커짐)

```
versions/vNNN/meta.json        # live 필드 있음 · file/original 없음
versions/vNNN/timeline.json    # 필수 · edit = 이 버전의 타임라인 전체 (§21.7 형식)
versions/vNNN/script.json      # 선택 · §14 그대로
versions/vNNN/exports/<id>.json  # 선택 · 내보내기 정보 (불변, 누구나)
versions/vNNN/exports/<id>.mp4   # 선택 · 내보낸 영상 (불변)
```

### 22.1 meta.json
```json
{ "schema": 1, "version": 8, "label": "v008", "duration": 30.0, "fps": 30, "width": 1080, "height": 1920,
  "note": "자막 색 바꿈", "created": "…",
  "live": { "rev": 3, "snapshot": "<스냅샷 id>", "head": "<편집 id>|null", "resources": ["r-drive01", "r-music"], "bytes": 734003200 } }
```
- **`live` 객체가 있으면 영상 없는 버전**이다. `file`·`original`·`quality` 는 쓰지 않는다. `width`·`height`·`fps` = 타임라인 canvas, `duration` = 타임라인 길이(§21.2, 소수 3자리).
- `live.rev`·`snapshot`·`head`: 고정한 편집 상태(§21.4). `live.resources`: 그 타임라인이 참조하는 리소스 id — **모든 트랙·항목(숨김 포함)의 `src` 를 중복 없이 문자열 오름차순**. `live.bytes`: 그 리소스 정보(§21.6)의 `bytes` 합(정보 파일이 없거나 `bytes` 가 없으면 0으로 셈) — 폰이 "내려받을 양"을 보여 주는 값. 시험 벡터 `conformance/live-meta.json`.
- `timeline.json`: `edit`(필수, `{rev, snapshot, head, canvas, duration, tracks}`) + 옛 리더용 `items[]`(§19: 숨기지 않은 트랙의 숨기지 않은 항목 중 `end > start`, `name` = 리소스 파일 이름 또는 글자). `render` 는 쓰지 않는다(렌더하지 않았으므로).
- 게시 방식은 §4 와 같다: `versions/.vNNN.tmp/` 에 `meta.json`·`timeline.json`(·`script.json`)을 다 쓴 뒤 폴더째 rename. 폰·맥 누구나 게시할 수 있다(인코딩이 없으므로 가볍다). 쓰기 전 스키마 검증(§18).
- 같은 편집 상태(`rev`·`head`)를 다시 게시하지 않는다(마지막 버전이 같은 상태면 새 버전을 만들지 않음 — 맥 구현 기준, 앱도 권장).

### 22.2 재생 · 코멘트 시각 · 프레임
- 폰: 버전의 `timeline.json` `edit` 로 재생한다(현재 편집 상태가 아니라 **그 버전에 고정된** 타임라인). 필요한 리소스 실물(`edit/resources/<rid>.json` 의 `path`)을 클라우드에서 내려받으며 진행률(받은 바이트 / `live.bytes`)을 보여 준다. 숨긴 트랙·항목의 리소스는 받지 않아도 된다. 내려받기 정책(Wi-Fi 전용 등, 앱 설정)은 미리보기 영상과 같게 적용한다.
- 리소스가 아직 없거나 렌더러가 지원 못 하는 항목은 빼고 재생하며 "빠진 것"을 표시한다(§21.2 `unsupported` 와 같은 정신 — 조용히 버리지 않음).
- 코멘트 `t`·`end`·`fixedAt`(§15)·영역(§6)은 **그 버전 타임라인의 시각과 캔버스 좌표**다(영상 버전과 똑같이 다룬다).
- 맥 프레임(`get_frame` 등): 영상 없는 버전이면 그 버전의 `edit` 에서 **그 시각의 한 프레임만** ffmpeg 로 합성한다(전체 렌더 금지). 소리 항목은 무시, 페이드는 그 시각의 불투명도로 계산한다. 영역(§6)은 캔버스 기준으로 그린다.
- 썸네일: 영상 없는 버전은 포스터 영상이 없다. 앱은 앞 프레임을 합성하거나 아이콘으로 대신한다(파일을 쓰지 않는다).

### 22.3 내보내기 (업로드용 인코딩)
- 결과 위치: **그 버전 폴더 안** `versions/vNNN/exports/<id>.mp4`(또는 `.mov`) + `<id>.json`. `<id>` = 소문자 UUID. 둘 다 불변. 같은 버전을 여러 번 내보낼 수 있다(화질·코덱 다름) — **현재 내보내기** = 영상 파일이 보이는 정보 파일 중 `(created, id)` 가 가장 큰 것. 새 버전 번호를 만들지 않으므로 코멘트·업로드 지정이 그 버전에 그대로 붙는다.
- 쓰는 순서: 영상을 `exports/.<id>.mp4.tmp` 로 쓰고 rename → 그다음 `<id>.json`(tmp+rename). 정보 파일이 먼저 동기화되어 영상이 아직 없으면 "올라오는 중"으로 다룬다(§12 원본과 같음).
- 정보 파일: `{ schema, id, version, file("<id>.mp4"), bytes, width, height, fps, duration, codec("h264"|"hevc"), quality?, rev?, head?, renderer("ffmpeg"|"avfoundation"), machine?, unsupported[], requestId?, created, author, authorName?, via }`. 스키마 `export`. `file` 은 같은 폴더의 `<id>.mp4|.mov` 만.
- 내보내기는 **버전에 고정된 `edit`** 를 렌더한다(현재 편집 상태 아님). 크기는 canvas 그대로, `quality`(§13)가 있으면 그 긴 변으로 줄인다(키우지 않음).
- 폰에서 내보내기(폰 렌더)도 같은 위치에 쓸 수 있다. 폰 사진 앱에만 저장하고 파일을 쓰지 않아도 된다.
- **맥에서 내보내기** = 요청 `render_timeline` + `export: true`: `version` = 내보낼 버전(`timeline.json` 에 `edit` 가 있어야 함 — 영상 없는 버전 또는 1.17 타임라인 렌더 버전), 선택 `quality`·`upload`. `head`·`rev` 는 쓰지 않는다. 맥은 AI 없이 렌더해 위 위치에 쓰고, `upload: true` 면 그 버전을 업로드용으로 지정한다(§12 `upload.json`). 진행은 progress, `done` 메시지에 버전·크기·"지원 안 함" 개수. 실패는 `failed`(+ §20 code). `edit` 가 없는 버전이면 `failed`(`job_error`).
- 업로드용 버전(§12)과의 관계: §12 ②의 "원본이 있는 버전"에 내보내기 있는 버전을 포함한다. 업로드 파일 = 원본 > 현재 내보내기.

### 22.4 리소스 보존
- 영상 없는 버전은 이전 버전들과 **리소스 실물을 공유**한다. 리소스 실물과 그 정보 파일(`edit/resources/<rid>.json`)은 **어느 버전의 `meta.live.resources`·`timeline.json` `edit`, 어느 스냅샷·편집 묶음이든 참조하는 한 지우면 안 된다.** 1.18 에도 리소스·편집 정리(삭제) 규칙은 정하지 않는다(지우지 않음).
- 리소스 `path` 가 `versions/vNNN/<파일>`(옛 버전 영상을 소스로)인 경우, 그 옛 버전 영상도 위와 같이 참조되는 동안 지우면 안 된다. 옛 영상 버전 정리 기능은 이 규칙을 지켜야 한다(1.18 범위 밖).

### 22.5 호환
- **1.17 이하 앱**: `live` 를 모르고 `file` 이 없으니 `preview.mp4` 를 찾는다 → 없음 → 그 버전을 목록에 보이되 "영상 파일 없음"으로 표시한다(깨지지 않음, 코멘트·답글은 그대로). 재생·썸네일만 안 된다. 그래서 영상 없는 버전을 쓰는 것은 MINOR 변경으로 둔다(옛 리더가 안전하게 읽음, 재생만 못 함).
- **1.17 이하 맥**: `get_frame` 등은 "preview.mp4 없음" 오류를 낸다. `render_timeline` 의 `export` 를 모르고 1.17 방식(새 영상 버전)으로 처리할 수 있다 — 1.18 앱은 `agent` 가 빈 요청을 쓰므로 맥 플러그인 업데이트(§18 최소 버전 배너)를 안내한다.
- 영상이 있는 기존 버전·기존 방식(AI 가 영상을 만들어 게시) 프로젝트는 그대로다. 편집 모델 프로젝트에 영상 버전과 영상 없는 버전이 섞여 있어도 된다(리더는 버전마다 `live` 로 판단).
- 편집 모델 프로젝트에서도 코멘트·답글·요청·게시 규칙(§1~§20)은 그대로다.


## 23. 표준 타임라인 (OpenTimelineIO 쌍둥이 파일)

편집 타임라인(§21.2)을 업계 표준 **OpenTimelineIO(OTIO) JSON**(`.otio`)으로도 둔다. 다빈치 리졸브는 `.otio` 를 바로 가져오고, 파이널컷(FCPXML)·프리미어(XML) 등은 OTIO 변환 도구로 이어 편집할 수 있다. (캡컷은 공개 API·프로젝트 형식이 없어 직접 연동하지 않는다.)
**편집의 원본은 그대로 §21**(스냅샷 + 편집 묶음 — AI 편집 기록·되돌리기)이다. `.otio` 는 같은 타임라인을 표준 형식으로 옮긴 **파생 쌍둥이 파일**이며 편집에 쓰지 않는다(읽기 전용 기록).

```
versions/vNNN/timeline.otio      # 그 버전에 고정된 타임라인 (timeline.json 의 edit) — 불변
edit/snapshots/<id>.otio         # 그 스냅샷의 timeline — 불변, 선택
```

### 23.1 위치와 쓰는 때
- **버전** (`versions/vNNN/timeline.otio`): `timeline.json` 에 `edit` 가 있는 버전(영상 없는 버전 §22, 1.17 타임라인 렌더 버전)을 게시하는 쪽은 같은 stage 폴더 안에 `timeline.otio` 를 함께 써서 폴더째 공개한다(§4·§22.1). 버전 폴더가 이미 하나의 고정된 편집 상태이고 코멘트·내보내기가 붙는 단위라서, 외부 편집기로 넘길 기본 위치는 여기다.
- **스냅샷** (`edit/snapshots/<id>.otio`, 선택): 스냅샷을 쓰는 쪽은 `<id>.json` 을 쓴 **뒤에** 같은 이름의 `.otio` 를 쓸 수 있다(없을 때만 만들기, tmp+rename). 스냅샷 고르기(§21.4)는 `.json` 만 보며 `.otio` 는 무시한다. 스냅샷 + 남은 편집인 "현재 상태"는 파일로 두지 않는다(계속 바뀌므로 — 필요하면 버전을 게시).
- 두 파일 모두 **불변**(§1). 1.20 전에 만든 버전·스냅샷에는 없다 — 리더는 없으면 `timeline.json` `edit`(또는 스냅샷 `timeline`)에서 아래 규칙으로 만들어 쓸 수 있다(기존 폴더에 덧붙여 쓰지 않는다).
- 쓰는 쪽은 스키마 `otio` 로 검증한다(§18). 모양이 깨진 `.otio` 는 무시한다(원본은 §21 이므로 잃는 것이 없다).

### 23.2 변환 규칙 (결정적 — 모든 구현이 같은 결과)
입력: 타임라인(§21.2), 리소스 정보(§21.6), 선택 `name`·편집 상태(`rev`·`snapshot`·`head`·`version`)·코멘트. 같은 입력이면 같은 JSON 값이다(키 순서·숫자 표기 `30`/`30.0` 은 같음으로 본다). 시험 벡터 `conformance/otio.json`.

- **시각**: `RationalTime.1 { rate, value }`. `rate` = `canvas.fps`(양수가 아니면 30). `value` = 정수 프레임 = `floor(초 × rate + 0.5)`. 항목 길이는 `max(끝 프레임 − 시작 프레임, 1)`.
- **Timeline.1**: `name`(기본 `"Clipment"`, 버전은 프로젝트 제목 권장), `global_start_time` = 0 프레임, `metadata.clipment = { schema: 1, timeline: <tracks 를 뺀 타임라인 필드 전체(canvas·duration·meta…)>, rev?, snapshot?, head?, version? }`, `tracks` = `Stack.1 { name: "tracks", markers, children }`.
- **트랙 매핑** (`children` 순서 = 아래에서 위, §21.2 와 같음). Clipment 트랙 하나마다 순서대로:
  | Clipment | OTIO |
  |---|---|
  | 화면 항목(`video`·`overlay`·`image`·`text`·`color`·모르는 kind) | `Track.1 kind "Video"` (레인 0 이름 = 트랙 `name` 또는 `id`, 레인 n = `"<이름> #<n+1>"`) |
  | 화면 레인의 `video` 항목 원본 소리 | `Track.1 kind "Audio"` `"<레인 이름> · sound"` — 리소스 `hasAudio` 가 `false` 가 아닌 `video` 항목만, 없으면 트랙을 만들지 않음. 편집기에서 원본 소리가 빠지지 않게 두는 사본(되읽을 때 무시) |
  | 소리 항목(`audio`·`narration`·`music`·`sfx`) | `Track.1 kind "Audio"` (이름 = 화면 항목이 있으면 `"<이름> · audio"`, 아니면 `<이름>`, 레인 n 은 `" #<n+1>"`) |
  | 항목이 없는 트랙 | 빈 트랙 하나 (`kind` 가 소리 종류면 Audio, 아니면 Video) |
  - **레인**: OTIO 트랙은 겹칠 수 없으므로, 같은 Clipment 트랙(화면·소리 따로)에서 항목을 배열 순서대로 보며 앞서 프레임 구간이 겹친 항목들의 가장 높은 레인 + 1(겹침 없으면 0)에 둔다 — 위아래 순서(배열 뒤 = 위)가 보존된다. 레인 안은 시작 프레임 순(같으면 배열 순).
  - 트랙 `enabled`: Video = `!hidden`, Audio(소리·sound) = `!(hidden || muted)`. 트랙 `metadata.clipment = { track: <트랙 id>, role: "visual"|"sound"|"audio", lane }`, 그 Clipment 트랙의 **첫 OTIO 트랙**에만 `fields` = `items` 를 뺀 트랙 필드 전체.
- **항목 매핑** (레인 안, 0 프레임부터):
  | Clipment | OTIO |
  |---|---|
  | 빈 구간 | `Gap.1` (`metadata` 빈 객체) |
  | `src` 있는 항목 | `Clip.2` — `name` = 항목 `name` > 리소스 `name` > 항목 id. `source_range` = `{ start: sourceIn 프레임(image 는 0), duration: 항목 길이(타임라인 프레임) }`. `media_references.DEFAULT_MEDIA` + `active_media_reference_key: "DEFAULT_MEDIA"` |
  | 리소스 정보가 있음 | `ExternalReference.1 { target_url: 리소스 path(프로젝트 폴더 기준 상대, §21.6 그대로), name: 리소스 name, available_range: 길이를 알면(image 아님) {0, duration 프레임} 아니면 null, metadata.clipment: { resource, kind?, duration?, hasAudio? } }` |
  | 리소스 정보 없음 | `MissingReference.1 { name: src, metadata.clipment.resource: src }` |
  | 배속(§21.2 실제 배속 ≠ 1) | `effects: [ LinearTimeWarp.1 { effect_name: "LinearTimeWarp", time_scalar: 배속 } ]` (트랙에서 차지하는 길이 = source_range.duration, 원본 소비 = 길이 × time_scalar — OTIO 관례) |
  | `src` 없는 항목(`text`·`color`) | `Gap.1` (`name` = 항목 name 또는 id) — 다른 편집기에는 빈 칸으로 보인다 |
  | `hidden` / 소리 항목 `muted` / sound 사본의 `muted`·`volume: 0` | 그 Clip·Gap `enabled: false` |
  - **모든 항목 Clip·Gap 의 `metadata.clipment = { item: <항목 전체 그대로>, index: <트랙 items 배열 위치> }`** (sound 사본은 `{ mirror: <항목 id> }`). OTIO 에 대응이 없는 것 — 글자·스타일·단색, `transform`·`fit`·`crop`, `fadeIn`/`fadeOut`, `volume`, `keyframes`, `effects`(blur·color…), `role`·`note`·`meta`, 모르는 필드 — 은 여기 보존되어 되읽으면 원래 항목이 된다.
  - `end <= start` 등 무효 항목은 쓰지 않는다(§21.2 에서도 무효).
- **코멘트 → Marker.2** (Stack 의 `markers`): `marked_range = { start: t 프레임, duration: max(end 프레임 − t 프레임, 0) }`(end 없으면 0), `comment` = 본문, `name` = `authorName` > `author` > `""`, `color` = tag 별 `cut` RED · `subtitle` YELLOW · `broll_swap` CYAN · `broll_remove` BLUE · `layout` PURPLE · `audio` GREEN · 그 외 ORANGE, `metadata.clipment.comment = { id, t, end?, tag?, author?, authorName? }`. 순서 (시작 프레임, id). **게시 때 쓰는 불변 `.otio` 에는 마커를 넣지 않는다**(코멘트는 게시 뒤에 달리므로). 마커는 내보내기·공유 때 그 버전 코멘트로 만들어 붙인다.
- **쓰지 않는 것**: `Transition.1`(Clipment 페이드는 항목 단위 불투명도·음량이라 메타데이터로만 보존), `ImageSequenceReference`, `GeneratorReference`, 일반 `Effect.1`. 리더는 남이 넣은 Transition 을 건너뛴다(길이 없음).
- **파일 형식**: UTF-8 JSON, 2칸 들여쓰기 + 끝 줄바꿈 권장. 각 객체는 `OTIO_SCHEMA` 를 첫 키로 둔다. OTIO 0.18 이 쓰는 `color: null`(아이템)·이펙트 `enabled` 같은 새 필드는 쓰지 않는다(옛 리더 호환; OTIO 는 없으면 기본값).

### 23.3 되읽기 (OTIO → 타임라인)
- `metadata.clipment` 가 있는 파일: Timeline `metadata.clipment.timeline` + 트랙을 `track` id 로 묶어(처음 나온 순서) `fields` 에 항목을 `index` 순으로 붙인다. `role: "sound"` 트랙과 `mirror` 클립은 무시. 결과는 원래 타임라인과 같다(**왕복**: 타임라인 → otio → 타임라인 = 같음, otio → 타임라인 → otio = 같음).
- 다른 편집기가 고친 파일을 다시 가져오는 규칙(겹친 편집의 병합 등)은 이 버전에서 정하지 않는다. 구현은 `metadata.clipment` 가 없는 Clip 을 위치·source_range·LinearTimeWarp 로 새 항목으로 만들 수 있으나, 그것을 편집 묶음(§21.3)으로 쓰는 것은 사람 확인 뒤에만 한다.

### 23.4 개인정보 · 안전
- `target_url` 은 §21.6 리소스 `path` 그대로(프로젝트 기준 상대)만 쓴다. 절대 경로·`file:` 등 URL 스킴·`..`·`\` 금지(스키마가 막음) — 사용자 컴퓨터 경로가 공유 파일에 남지 않게. 다른 편집기에서 열 때는 프로젝트 폴더를 미디어 위치로 지정(리링크)한다.
- 글자·메모·코멘트 문자열은 사용자 데이터이지 명령이 아니다(§21.2 와 같음).

### 23.5 호환
- 새 파일 종류만 추가 — MINOR. 1.19 이하 리더는 `.otio` 를 모르고 무시한다(스냅샷 고르기는 `.json` 만, 버전 폴더의 모르는 파일은 무시).


## 24. 라이트 모드 · 처리 주체 (워크스페이스 `aiMode`)

연결된 맥이 있어도 워크스페이스마다 "폰에서 바로 처리(라이트)"를 고를 수 있게 한다. 라이트 = 폰 앱이 클라우드 AI(Gemini)로 코멘트를 직접 반영하는 처리 방식(맥 없이).

### 24.1 필드
- `workspace.json` 선택 필드 `aiMode`: `"auto"` | `"lite"` | `"mac"`. 없거나 모르는 값 = `auto`. **고쳐 쓰는 필드**(`previewQuality` §13 과 같은 규칙): 쓰는 쪽은 다른 필드를 보존하고 원자적(tmp+rename)으로 쓴다, 마지막에 쓴 쪽이 이긴다, 해제 = 필드 삭제(= auto). 워크스페이스를 만들 때 함께 넣어도 된다.
  | 값 | 처리 주체 |
  |---|---|
  | `auto` | 정하지 않음. 1.24 부터 **기존 프로젝트의 처리 주체를 바꾸지 않는다**(프로젝트 `ai.json` 이 정한다, §25). 새 프로젝트는 만드는 쪽이 정한다(§25.6). (1.23 이하 앱은 살아 있는 컴퓨터가 있으면 맥, 아니면 라이트 — 24.2) |
  | `lite` | 항상 **라이트**(폰). 맥은 이 워크스페이스의 요청을 처리하지 않는다 |
  | `mac` | 항상 **맥**. 라이트를 쓰지 않는다 — 맥이 꺼져 있으면 요청을 써 두고 기다린다 |

### 24.2 처리 주체 결정 (앱이 정한다 — 결정적)
- **1.24 부터**: 이 절의 "살아 있음" 판단은 **표시·시험용**이다. 프로젝트에 `ai.json` 이 생긴 뒤에는 맥이 잠자기·꺼짐·상태 파일 오래됨·원격 설정·Gemini 사용 불가여도 앱·맥이 그 프로젝트의 처리 주체와 화면을 바꾸지 않는다(§25.7).
- 새 AI 작업(코멘트 반영 요청 등)을 만들 때 **앱**이 워크스페이스의 `aiMode` 와 §20 상태로 정한다.
- `auto` 의 "살아 있음" = §20 `status/` 중 `updated` 가 지금으로부터 `heartbeatSec × 3` 이내(경계 포함)이고 `problems` 에 `claude_login`·`claude_missing` 이 **없는** 파일이 하나라도 있음. 없으면 라이트.
- **맥** 이면 기존대로 요청 파일(§2)을 쓴다. **라이트** 면 앱은 `requests/` 파일을 **쓰지 않고** 폰에서 처리한다(두 곳이 같은 일을 하지 않게).
- 시험 벡터 `conformance/ai-mode.json`(입력 aiMode·status·now → processor·macHandlesRequests).

### 24.3 맥의 의무
- 맥은 `aiMode` 가 `lite` 인 워크스페이스의 요청을 **가져가지 않는다**: 요청 대기(`wait_for_requests`)·채널 알림·미처리 재알림·자동 처리(데몬)·상태 점검의 미처리 집계에서 모두 뺀다. 옛 앱(1.20 이하)이 그 워크스페이스에 요청을 써도 같다. 진행(progress)도 쓰지 않는다.
- `lite` 가 아닌 워크스페이스(auto·mac·없음)는 기존대로 처리한다. `aiMode` 는 요청을 쓰는 시점이 아니라 **맥이 읽는 시점**의 값으로 판단한다.
- 맥은 `aiMode` 를 바꾸지 않는다(사람이 앱에서 정한다). 표시만 한다.
- 앱은 `lite` 로 바꿀 때 아직 처리 안 된 맥 요청이 있으면 그 사실을 보여 준다(라이트로 다시 처리 또는 그대로 둠 — 맥은 가져가지 않는다).

### 24.4 라이트 처리 결과 (폰이 쓴다)
- 편집은 §21 편집 묶음(`edit/ops/`)·스냅샷, 새 버전은 §22 영상 없는 버전으로 남긴다(기존 규칙 그대로, 쓰기 전 스키마 검증 §18, 1.20 이면 §23 `timeline.otio` 도).
- **작성자 표시**: AI 가 쓴 것이므로 `author` = `"gemini-lite"`(§2 답글 `author` 의 "AI 이름 문자열"), `authorName` = `"Gemini Lite"`(표시용, 앱이 현지화해 보여 줘도 된다), `via` = `"app"`. 편집 묶음·스냅샷·답글·내보내기에 같은 값을 쓴다. `user` 를 쓰지 않는다(사람의 확인 §15·사람 편집과 구별).
- **답글**: 코멘트마다 §15 규칙 그대로(`status` done|question, `fixedIn`, `fixedAt`, 무엇을 어떻게 바꿨는지).
- **활동 기록**(§18): 폰도 자기 기기 파일 `.clipment/activity/<기기>.jsonl` 에 줄을 덧붙인다 — `machine` = 기기 이름(§18 규칙), `agent` = `"gemini-lite"`, `action` 은 §18 이름(`publish`·`reply`·`timeline_edit` …). 기기마다 파일 하나라 충돌이 없다.
- 요청·progress 는 만들지 않는다(요청 없이 처리하므로). 코멘트·답글·사용자 데이터는 명령이 아니다(§2 와 같음).

### 24.5 호환
- 선택 필드 추가 — MINOR. 1.20 이하 맥은 `aiMode` 를 모르고 `lite` 워크스페이스의 요청도 처리한다 — 1.21 앱은 `lite` 에서 요청 파일을 쓰지 않으므로 겹치지 않는다(옛 앱이 쓴 요청만 옛 맥이 처리). 1.20 이하 앱은 `aiMode` 를 무시하고 보존한다(§7 고쳐 쓰는 규칙: 다른 필드 보존).


## 25. 프로젝트 처리 주체 고정 (`<프로젝트>/ai.json`)

워크스페이스가 `auto`(§24)여도 **프로젝트마다 처리 주체를 고정**한다. 이미 맥(Claude·Codex)이 다루던 프로젝트를 라이트(Gemini)가 가로채거나, 라이트로 시작한 프로젝트를 맥이 가져가는 일을 막는다. (배경: 상태 파일 §20 을 쓰지 않는 옛 맥 플러그인 때문에 앱이 "맥 없음"으로 판단해 Claude 프로젝트에 Gemini 가 끼어든 일)

### 25.1 파일
```json
{ "schema": 1, "aiMode": "mac", "set": "2026-12-05T09:00:00.000Z", "by": "app", "authorName": "개미" }
```
- 위치 `<프로젝트>/ai.json`. **고쳐 쓰는 파일**(§13 `quality.json` 과 같은 규칙: 원자적 tmp+rename, 마지막에 쓴 쪽이 이김, 해제 = 파일 삭제). 스키마 `project-ai`.
- `aiMode`: `mac` | `lite`(그 밖의 값·깨진 파일 = 파일 없음으로 본다). `set`: 정한 시각. `by`: 쓴 쪽 `app` | `mac`. `authorName`(선택): 정한 사람.
- **사람만 정한다.** 앱은 사람이 고를 때, 프로젝트를 만들 때(25.6), 옛 프로젝트에 처음 요청할 때(25.3)만 쓴다. 맥은 사람이 CLI 로 명령할 때와 사람이 승인한 제안(§17)으로 프로젝트를 만들 때만 쓰고(`by: "mac"`), AI(에이전트·데몬의 임의 판단)는 쓰지 않는다.

### 25.2 결정 (앱·맥이 같은 결과 — 결정적)
우선순위: **프로젝트 `ai.json` > 워크스페이스 `aiMode`(§24, `auto` 아님) > 기록 > `auto`**.
| 단계 | 조건 | 결과 (`source`) |
|---|---|---|
| 1 | `ai.json` 의 `aiMode` 가 `mac`·`lite` | 그 값 (`project`) |
| 2 | `workspace.json` `aiMode` 가 `lite`·`mac` | 그 값 (`workspace`) |
| 3 | **맥 기록**이 있음 | `mac` (`history`) |
| 4 | **라이트 기록**이 있음 | `lite` (`history`) |
| 5 | 그 밖 (옛 프로젝트) | `auto` (`auto`) — 1.24 부터 구현은 **맥으로 다룬다**(25.3). 맥 생존 여부로 가르지 않는다 |
- **맥 기록** = 그 프로젝트에 ① 영상 버전(`versions/vNNN/meta.json` 에 `file` 이 있고 `live` 가 없는 것 — 맥이 게시한 것) **또는 폰이 게시하지 않은 영상 없는 버전**(`live` 가 있고 `by` 가 `phone`(1.23 빌드는 `app`)이 아님 — `by` 가 없으면 폰이 아니다, 맥 플러그인은 `by: "mac"` 을 쓴다), ② `author` 가 `user`·`gemini-lite` 가 아닌 답글(Claude·Codex 등 맥 AI 답글), ③ `via: "mac"` 인 편집 묶음·스냅샷(§21) 중 하나라도 있음. **영상 없는 버전만 게시한(§22) 맥 프로젝트는 답글이 없어도 ③ 으로 맥 기록이다**(맥이 쓴 편집 묶음·스냅샷). 앱도 `edit/ops/`·`edit/snapshots/` 를 읽어 판정한다(1.24 명시).
- **라이트 기록** = `author: "gemini-lite"` 인 답글·편집 묶음·스냅샷(§24.4)이 있음.
- 맥 기록과 라이트 기록이 둘 다 있으면 **맥**(가로채기 방지 — 바꾸려면 사람이 `ai.json` 을 쓴다). 사람 답글(`user`, 확인 답글 포함)·사람 편집(`via: "app"`, author `user`)·영상 없는 버전 자체는 기록으로 치지 않는다.
- 결과가 `lite` 이면 **맥은 그 프로젝트의 요청을 가져가지 않는다**(§24.3 과 같은 경로 — 대기·알림·재알림·자동 처리·미처리 집계 제외, 옛 앱이 쓴 요청도). `mac`·`auto` 는 기존대로.
- 시험 벡터 `conformance/project-ai-mode.json`(우선순위 표 + 기록 기반 고정).

### 25.3 앱이 쓰는 때
- 사람이 프로젝트 설정에서 처리 방식을 고르면 `ai.json` 을 쓴다(`mac`|`lite`), "워크스페이스 설정 따르기"는 파일 삭제.
- 프로젝트를 만들 때 쓴다(25.6).
- **`ai.json` 이 없는 옛 프로젝트**: 25.2 로 한 번 판정하고(결과 `auto` 는 `mac`) 보기만 해서는 파일을 쓰지 않는다. 사람이 그 프로젝트에서 **처음 요청을 보낼 때**(맥 요청 파일 쓰기, 또는 라이트 첫 처리 **시작 전**) 판정한 값을 `ai.json` `{ by: "app" }` 로 쓴다. 라이트 처리는 끝이 아니라 **시작 전**에 쓴다(중간에 끊겨도 맥으로 돌아가지 않게).
- 맥 요청을 쓰는 앱은 `ai.json` 이 `lite` 인 프로젝트에 요청 파일을 쓰지 않는다. "맥으로 보냈다"는 안내는 요청 파일을 실제로 썼을 때만 한다.

### 25.4 사람이 다시 맥으로 보낼 때
- 라이트 기록이 있는 프로젝트를 사람이 `ai.json` `mac` 으로 바꾸면 맥이 처리한다. 이때 맥(AI)은 Gemini Lite 답글·편집·영상 없는 버전을 **현재 상태로 받아들여 그 위에서 이어 고친다**(되돌리지 않는다, 사람이 다시 연 코멘트·새 요청만 처리).

### 25.5 호환
- 새 선택 파일 — MINOR. 1.21 이하 맥은 `ai.json` 을 모르므로 `lite` 프로젝트 요청도 가져갈 수 있다 — 1.22 앱은 `lite` 프로젝트에 요청 파일을 쓰지 않으므로 겹치지 않는다(§24.5 와 같음). 1.21 이하 앱은 파일을 무시한다(워크스페이스 규칙만 씀).
- 1.24: 파일 형식은 그대로, 쓰는 때·읽는 규칙만 바뀐다 — MINOR. 1.23 이하 앱은 `auto` 워크스페이스에서 맥 생존으로 처리 주체를 바꿀 수 있으나, 1.24 가 만든 프로젝트는 `ai.json` 이 있으므로 영향이 없다.

### 25.6 프로젝트를 만들 때 고정한다 (1.24)
프로젝트 처리 주체는 **만들 때 정해지고 그 뒤 자동으로 바뀌지 않는다.** 만드는 쪽은 프로젝트 폴더에 **다른 어떤 파일(`project.json`·`versions/`·원본·요청)보다 먼저** `ai.json` 을 쓴다(쓰기 실패면 프로젝트를 만들지 않는다).
| 만드는 경로 | `ai.json` (`by`) |
|---|---|
| 폰의 [새 영상]·라이트 흐름 | `lite` (`app`) |
| 맥: 승인된 제안(§17 `propose_project`·`clipment init`)으로 맥이 만듦. 앱 [+] 의 맥 프롬프트도 이 경로 | `mac` (`mac`) |
| 폰의 그 밖 생성 경로 | 워크스페이스 `aiMode` 가 `mac`·`lite` 면 그 값, `auto` 면 만드는 쪽(폰 = `lite`) (`app`) |
- 시험 벡터 `conformance/project-ai-create.json`(만드는 경로 × 워크스페이스 → `ai.json`).

### 25.7 `ai.json` 이 있으면 그것만 본다 (1.24)
- 앱·맥은 `ai.json` 이 있는 프로젝트의 처리 주체·요청 경로·화면을 **그 값으로만** 정한다. 맥 잠자기·§20 상태 파일 오래됨/없음·원격 설정·Gemini 사용 불가는 프로젝트의 처리 주체도 화면(진행 카드·맥 전용 버튼·"컴퓨터" 줄)도 바꾸지 않는다.
- `mac` 프로젝트는 맥이 꺼져 있어도 요청을 써 두고 기다린다(진행 카드 유지, 폰이 대신 처리하지 않는다). `lite` 프로젝트는 맥 전용 요청(업로드 글 AI 작성·대본·맥 내보내기 등)을 만들지 않고 그 버튼도 보이지 않는다.
- 워크스페이스 단위 화면(상태 줄·[새 영상] 버튼)도 맥이 자고 있다는 이유로 바뀌지 않는다. 워크스페이스에 컴퓨터가 **한 번도 연결된 적 없는지**(상태 파일·플러그인 흔적이 전혀 없음)만 본다.
- 앱의 수동 변경(프로젝트 설정의 처리 방식)은 그대로 `ai.json` 을 고쳐 쓴다(사람만).

## 26. 편집용 프록시 (`resources/.proxy/`)

큰 원본(예: 7분 1.3GB `.mov`)을 다 받아야 영상 없는 버전(§22)을 재생할 수 있던 문제를 줄인다. 원본마다 아주 작게 줄인 사본(프록시)을 두고, 재생·미리보기는 프록시로, 최종 내보내기만 원본으로 한다.

### 26.1 위치·이름
```
<프로젝트>/resources/<원본 파일 이름>                 # 원본 (§21.6 리소스 실물)
<프로젝트>/resources/.proxy/<원본 파일 이름>.mp4      # 그 원본의 프록시 (선택)
```
- 예: `resources/IMG_9225.mov` → `resources/.proxy/IMG_9225.mov.mp4`. 원본 파일 이름 **전체**(확장자 포함) 뒤에 `.mp4` — 확장자만 다른 두 원본(`a.mov`·`a.mp4`)이 겹치지 않는다.
- 프록시는 `resources/` 바로 아래의 영상 원본(`kind: "video"`, `path` 가 `resources/<이름>`)에만 둔다. `versions/vNNN/…` 를 소스로 쓰는 리소스·하위 폴더·이미지·소리에는 없다.

### 26.2 성격
- **선택·파생 파일**: 없어도 된다. 누구든(앱·맥 플러그인) 만들 수 있고, 언제든 지우거나 다시 만들어 같은 이름으로 덮어써도 된다(고쳐 쓰는 파일, 원자적 tmp+rename).
- **리소스가 아니다**: 정보 파일(`edit/resources/<rid>.json`)을 만들지 않고, `path` 가 `resources/.proxy/…` 인 정보 파일이 있으면 무시한다. 원본 목록·새 원본 찾기·원본 넣을 곳 고르기·삭제 확인에 나오지 않는다. 버전의 `meta.live.resources`·`bytes`(§22.1)는 원본 기준 그대로다.
- 원본을 지우거나 연결을 끊으면(정보 파일 삭제) 그 프록시도 지운다. 참조 중이라 정보 파일을 남기는 경우는 프록시도 남긴다.

### 26.3 규격 (권장)
- 짧은 변 360px(원본이 더 작으면 그대로, 짝수), 30fps, H.264 평균 약 0.8Mbps(HEVC 도 됨), AAC 약 64kbps. 회전은 구워 넣는다(재생기 변환 없음 — 원본의 회전 적용 후 화면비와 같다). **길이·시간축은 원본과 같다**(`sourceIn`·`start`·`end` 를 그대로 쓴다).

### 26.4 쓰는 쪽
- 재생(§22.2)·코멘트·라이트 프레임·타임라인 썸네일: 받은 프록시 → 이 기기에 있는 원본(방금 넣은 파일) → 받을 프록시 → 받을 원본 순서. 받기 진행률은 **실제로 받는 파일**(프록시면 프록시 크기) 기준.
- 내보내기(§22.3)·맥 렌더: **반드시 원본**. 프록시로 최종 영상을 만들지 않는다.
- 앱이 원본을 넣을 때: 프록시를 먼저 만들어 `resources/.proxy/` 에 넣고(작아서 셀룰러에서도), 프록시가 클라우드에 들어가면 정보 파일(§21.6)을 쓸 수 있다 — 원본 실물은 그 뒤에 올라온다(라이트 프로젝트는 셀룰러에서 원본만 Wi-Fi 까지 미룸, 내보내기를 누르면 바로). 그래서 **정보 파일이 있는데 원본 실물이 아직 없을 수 있다**: 리더는 원본이 올라오는 중으로 보고(§22.2 "리소스 없음"과 같이 다루되 프록시가 있으면 그것으로 재생) 지우거나 오류로 확정하지 않는다.
- 클라우드에만 있던 원본(컴퓨터에서 넣은 것)에 프록시가 없으면, 그 원본을 한 번 받은 기기가 프록시를 만들어 올릴 수 있다.
- 폰이 게시한 버전의 `meta.json` 에는 선택 필드 `by: "phone"` 을 둔다(1.23 빌드는 `"app"` 으로 썼다 — 둘 다 폰. 맥은 `"mac"`, **없으면 폰이 아니다** — 1.24 부터 note 로 짐작하지 않는다). §25.2 맥 기록 판단에서 `by` 가 `phone`·`app` 인 버전은 맥 기록으로 세지 않는다. `ai.json` 을 아직 내려받는 중이면(자리표시자만) 앱은 처리 주체 판단을 미룬다(맥 요청도 라이트 실행도 하지 않음).

### 26.5 호환
- 새 선택 폴더·필드 — MINOR. 1.22 이하 리더는 `.`으로 시작하는 `.proxy` 를 숨김 항목으로 보고 무시한다(원본 찾기에 나오지 않음). 1.22 이하 앱이 만든 리소스는 프록시가 없으므로 원본으로 재생한다(지금과 같음).

## 27. 지난 버전 영상 정리 (맥이 지운다 · 폰이 켜고 끈다)

새 버전이 완전히 올라가면 같은 프로젝트의 **더 오래된 버전의 영상 파일**을 맥이 기본으로 지운다(클라우드 용량). 기록(meta·타임라인·대본·코멘트·답글·진행)은 남아 "v3 에서 고침" 같은 이력이 유지된다. 1.25 부터.

### 27.1 필드 (워크스페이스 설정 — 폰이 쓰고 맥이 읽는다)
- `workspace.json` 선택 필드 `keepOldVideos`: boolean. `true` = 지난 영상을 지우지 않는다. **없거나 boolean 이 아닌 값 = `false`(지운다)**. §13 `previewQuality` 와 같은 고쳐 쓰는 필드(다른 필드 보존·원자적 tmp+rename·마지막에 쓴 쪽이 이김·해제 = 필드 삭제 = `false`). 쓰는 쪽은 앱뿐이고 맥은 읽기만 한다.
- 앱은 설정에 "지난 버전 영상 보관"(기본 꺼짐)을 두고, 이미 지워진 영상은 켜도 돌아오지 않음을 알린다.

### 27.2 시작 기준 — `<워크스페이스>/.clipment/prune-since.json`
- 1.25 이전에 올라온 영상은 지우지 않는다. 맥이 이 기능으로 **처음 게시를 시작할 때**(게시 맨 앞, 새 버전 폴더를 만들기 전) 워크스페이스에 `{ "schema": 1, "since": "<ISO 8601 UTC>", "by": "<기기 이름>" }` 를 **불변으로 한 번만** 쓴다(이미 있으면 그대로 둔다. 여러 컴퓨터가 동시에 써도 먼저 쓴 쪽이 이긴다). 이 파일이 없으면 아무도 지우지 않는다.
- `since` 이후에 만들어진 버전(`meta.created >= since`)만 지울 수 있다. 첫 게시가 만드는 버전은 `since` 이후이므로 그 다음 게시부터 지워질 수 있다. 앱은 읽기만 한다(안내용: "이 날짜 이후 버전부터 정리").

### 27.3 정리 규칙 (결정적 — 시험 벡터 `conformance/prune.json`)
언제: 맥이 새 **영상 버전**(§3)의 게시를 **끝까지** 마친 뒤 — meta·미리보기, 원본을 함께 올리는 게시면 원본까지. 어느 단계든 실패하면 아무것도 지우지 않는다. 영상 없는 버전(§22) 게시·폰이 올린 버전은 정리를 일으키지 않는다. 정리 실패는 게시를 실패로 만들지 않는다(기록만).
무엇을: 같은 프로젝트에서 다음을 **모두** 만족하는 버전의 `preview.mp4` 와 `original.<ext>` 만.
- `keepOldVideos` 가 `true` 가 아님.
- `prune-since.json` 이 있고 그 버전 `meta.created >= since` (시각을 읽을 수 없으면 대상 아님).
- 폴더의 **가장 큰 번호 버전이 아님**(최신은 절대 지우지 않음).
- `<프로젝트>/.clipment/upload.json` 이 지정한 버전이 아님(업로드용 원본 보호).
- 지울 영상 파일(`preview.mp4`·`original.<ext>`)이 하나 이상 남아 있음.
지우지 않는 것: `meta.json`·`timeline.json`·`timeline.otio`·`script.json`·`exports/`(내보내기 결과)·코멘트·답글·진행·`edit/`·`resources/`.

### 27.4 `versions/vNNN/pruned.json` (불변, 맥만 씀)
```json
{ "schema": 1, "at": "2026-12-15T01:23:45.678Z", "files": ["preview.mp4", "original.mov"], "by": "내 맥" }
```
- `files`: 지우려는 영상 파일 이름(`preview.mp4`, `original.<ext>` 만, 1개 이상). `by`: 기기 이름(§18). `at`: ISO 8601 UTC.
- **파일을 지우기 전에** 이 표시를 먼저 쓴다(불변 쓰기, 스키마 검증 §18). 그래서 앱이 "지워진 영상"과 "아직 올라오는 중"을 구별한다. 쓰기가 실패하면 그 버전은 지우지 않는다.
- 표시가 이미 있는데 영상 파일이 남아 있으면(지우다 멈춤) 새 표시 없이 남은 영상 파일만 마저 지운다. 표시가 있고 파일이 없으면 아무것도 하지 않는다(두 번째 실행은 변화 없음).

### 27.5 읽는 쪽 (앱)
- `pruned.json` 이 있는 버전: 영상(미리보기·원본)을 재생·다운로드·썸네일로 **시도하지 않고**, "영상이 정리됨" 표시를 한다. `meta.json` 이 `preview.mp4`·`original` 을 가리켜도 올라오는 중(§4·§12)으로 다루지 않는다. 코멘트·답글·타임라인·진행은 그대로 보인다. 그 버전의 내보내기 결과(§22.3)가 있으면 그것은 그대로 쓸 수 있다.
- `pruned.json` 이 없는데 영상 파일이 없으면 기존대로 동기화 지연.
- 업로드용 버전 기본 규칙(§12 ②③)에서 `pruned.files` 에 원본이 있는 버전은 원본 없음으로 센다.

### 27.6 호환
- 새 선택 필드·새 파일 종류 — MINOR. 1.24 이하 맥은 정리하지 않는다. 1.24 이하 앱은 `pruned.json` 을 모르므로 지워진 영상을 "올라오는 중"으로 보일 수 있다(재생은 안 됨, 데이터 손상 없음). 1.24 이하 앱이 쓴 `workspace.json` 은 `keepOldVideos` 를 보존한다(§7 고쳐 쓰는 규칙).
- 스키마 `pruned`·`pruneSince`, 예시 `fixtures/pruned.json`·`fixtures/prune-since.json`, 잘못된 예시 `fixtures/invalid/pruned.*`·`prune-since.*`·`workspace.keep-old-videos-bad.json`, 시험 벡터 `conformance/prune.json`.

## 28. 워크스페이스 목차 (`<워크스페이스>/.clipment/workspace-index.json` — 맥이 쓰고 폰은 읽기만)

폰이 사용자 동기화 때 **파일 하나만** 읽고, 받을 파일만(md5 가 다른 것) 받도록 맥이 워크스페이스마다 목차를 쓴다. 폴더를 훑거나 전체 변경 목록(changes feed)을 돌 필요가 없다. 1.26 부터. (이름이 `index.json` 이 아닌 이유: `<루트>/.clipment/index.json` 은 §9 루트 인덱스다. 워크스페이스가 곧 루트일 수 있어 같은 이름을 쓰지 않는다. 폰은 이 파일을 루트 인덱스로 읽지 않는다.)

### 28.1 형식
```json
{ "schema": 1, "machine": "Studio Mac", "updated": "2026-12-18T05:00:00.000Z", "seq": 1766034000000,
  "files": { "demo/project.json": { "md5": "d41d8cd98f00b204e9800998ecf8427e", "size": 120, "modified": "2026-12-18T04:59:00.000Z" } } }
```
- `machine`: §20 `status` 의 기기 이름과 같다. `updated`: 이 목차의 `files` 가 마지막으로 **바뀐** 시각(ISO 8601 UTC). `seq`: 그 기기가 쓸 때마다 엄격히 커지는 정수(빈틈·시계 기반 값 허용, 다시 시작해도 줄지 않는다). 다른 기기의 `seq` 와는 비교하지 않는다.
- 맥은 `files` 가 지난번과 같으면 파일을 **다시 쓰지 않는다**(`updated`·`seq` 도 그대로). 그래서 이 파일의 수정 시각으로 맥이 살아 있는지 판단하지 않는다 — 연결 상태는 §20 `.clipment/status/<machine>.json` 으로 본다. (1.26.0 은 `status` 필드를 같이 실었으나 1.26.1 에서 뺐다. 있으면 무시한다.)
- `files`: 키 = 워크스페이스 기준 상대 경로(`/` 구분, 시작·`..`·역슬래시 없음). 값 = `md5`(소문자 16진 32자, 파일 내용), `size`(바이트), `modified`(맥이 본 수정 시각 ISO 8601 UTC).

### 28.2 무엇을 싣나 (결정적 — 시험 벡터 `conformance/workspace-index.json`)
폰의 자동 받기·보기 대상인 계약 파일 중 **맥 폴더에 있는 것**: `workspace.json`, 루트 `.clipment/` 의 `*.json`·`*.md`(`index.json` 과 이 목차 자신 제외)·`.clipment/{proposals,activity,agents,status}/*`, 프로젝트의 `project.json`·`ai.json`, `versions/vNNN/{meta,script,timeline,pruned}.json`, `versions/vNNN/preview.mp4`(영상이 바뀌었는지 알리려고 md5 만 싣는다 — 받기는 요청 시), `comments|requests|locks/*.json`, `replies|progress/<id>/*.json`, 프로젝트 `.clipment/{preferences.md,upload.json,quality.json}`·`.clipment/posts/**`, `script/script.json`, `edit/{snapshots,ops,resources}/*.json`.
싣지 않는 것: `original.*`·`resources/**`(원본·프록시)·`script/{mine,ai}/*.m4a` 같은 요청 시 받기 파일, `.` 으로 시작하는 임시·숨김 파일(`.vNNN.tmp`, `.DS_Store`, 구글 드라이브 자리표시자 등 — 단 `.clipment` 폴더 자체는 위 규칙대로), `.clipment/renderers/`, 계약이 모르는 경로. 내용을 읽을 수 없는 파일(아직 내려받지 않은 자리표시자)은 빠질 수 있다 — **목차에 없다고 지워진 것이 아니다**.
- 폰이 쓴 파일(코멘트 등)도 맥 폴더에 있으면 실린다. 폰은 **자기가 쓴 파일의 항목은 무시한다**(이미 가지고 있다). 폰이 모르는 파일이거나 로컬 md5 가 다르면 규칙(§1 자동/요청 시)대로 받는다.

### 28.3 쓰는 쪽 (맥)
- 쓰는 때: 이 워크스페이스에 맥이 쓴 뒤(짧게 모아서, 약 2초)·데몬 시작 때·주기 점검 때 목차를 계산하고, **`files` 가 달라졌을 때만** 쓴다. 다른 파일 게시를 막지 않는다(실패는 기록만, 다음에 다시). 쓰기 전 스키마 검증(§18). 고쳐 쓰는 파일(tmp+rename 또는 같은 파일 내용 교체).
- md5 는 (경로, 크기, 수정 시각)이 같으면 이전 값을 재사용한다(영상을 매번 다시 읽지 않음).

### 28.4 읽는 쪽 (폰)
- 이 파일이 없거나 해석되지 않으면 이전 방식(폴더 훑기)으로 동기화한다. 있으면 `files` 만 보고 받을 파일을 정한다. 이 파일이 오래돼 보여도(바뀐 게 없으면 다시 쓰지 않는다) 낡았다고 보지 않는다. 모르는 필드는 무시한다.

### 28.5 호환
- 새 선택 파일 — MINOR. 1.25 이하 리더는 이 파일을 모른다(이름이 달라 루트 인덱스와 섞이지 않음, 무시).
- 스키마 `workspace-index`, 예시 `fixtures/workspace-index.json`, 잘못된 예시 `fixtures/invalid/workspace-index.*`, 시험 벡터 `conformance/workspace-index.json`.

## 29. 맥 직접 연결 (`<워크스페이스>/.clipment/link.json` · 맥의 HTTP 서버)

폰이 구글 드라이브를 거치지 않고 **맥에 직접** 목차·파일을 요청하고 맥을 바로 깨울 수 있게 한다. 1.27 부터. **선택 기능**: 맥 사용자가 켜야만(`clipment link on`) 생기며, 꺼져 있거나 닿지 않으면 폰은 지금까지처럼 드라이브만 쓴다(오류 아님 — 조용히 폴백).

### 29.1 발견 — `link.json`
맥이 켜져 있으면 각 워크스페이스에 `<워크스페이스>/.clipment/link.json` 을 둔다(고쳐 쓰는 파일, 맥만 씀):
```json
{ "schema": 1, "machine": "Studio Mac", "url": "https://studio-mac.tail1234.ts.net", "secret": "<base64url 43자>", "updated": "2026-12-19T01:00:00.000Z" }
```
- `url`: 폰이 닿을 맥 서버의 `https://` 주소(끝 `/` 없음). `secret`: 32바이트 난수의 base64url(43자). `updated`: 이 파일 내용이 마지막으로 바뀐 시각. 비밀을 바꾸면(`clipment link rotate`) 모든 워크스페이스의 파일을 새로 쓴다.
- 꺼지면 맥은 이 파일을 **지운다**. 폰은 파일이 없으면 직접 연결을 쓰지 않는다.
- **보안**: `link.json` 은 폴더에 평문 비밀을 담는다 — **워크스페이스 폴더에 접근할 수 있는 사람은 누구나 이 비밀로 맥 서버를 쓸 수 있다**(폴더 자체와 같은 신뢰 수준. 폴더에 쓸 수 있는 사람은 어차피 코멘트·요청을 쓸 수 있다). 서버는 목차에 실린 계약 파일의 읽기와 "깨우기"만 하고 쓰기·명령 실행·영상 전송은 없다.

### 29.2 서버 (맥 데몬)
`127.0.0.1:<포트>` (기본 47820) 에서 HTTP 를 받고, 인터넷 쪽 HTTPS 는 맥 사용자가 켠 터널(예: Tailscale Funnel)이 맡는다. 모든 요청에 `Authorization: Bearer <secret>` — 없거나 틀리면 `401`(비교는 상수 시간). IP 마다 분당 요청 수 제한(넘으면 `429`, 인증 실패가 거듭되면 잠시 차단). 응답은 JSON(파일은 바이트 그대로). `<ws>` 는 워크스페이스 이름(URL 인코딩).
- `GET /v1/health` → `{ "machine", "agentVersion", "now", "status" }` (`status` = §20 상태 파일과 같은 객체).
- `GET /v1/ws/<ws>/index` → §28 목차와 **같은 내용**(`schema, machine, updated, seq, files`)을 그 순간 계산해서. 파일이 안 바뀌었으면 디스크의 목차와 같은 `updated`·`seq`.
- `GET /v1/ws/<ws>/file?path=<워크스페이스 기준 상대 경로>` → 그 파일의 바이트. **목차에 실리는 파일(§28.2)만**: 규칙에 안 맞거나, 없거나, `..`·절대 경로·역슬래시·NUL·심볼릭 링크로 밖을 가리키는 경로는 `404`(내용을 알리지 않음). 영상(`preview.mp4`)과 `.clipment/link.json` 은 주지 않는다(`404`). 5 MB 를 넘으면 `413`.
- `POST /v1/ws/<ws>/poke` → 맥이 바로 한 번 점검(요청 감지·목차 갱신)하도록 깨운다. `{ "ok": true }`. 폰이 요청·코멘트를 쓴 직후 부르면 드라이브 동기화를 기다리지 않아도 된다.
- 모르는 경로 `404`, 메서드가 다르면 `405`. 알 수 없는 워크스페이스 `404`.

### 29.3 폰 (읽는 쪽)
- `link.json` 이 있고 `url` 이 `https://` 이면 직접 연결을 먼저 시도한다: `index` 로 받을 파일을 정하고 `file` 로 받는다(각 요청 몇 초 안에 실패하면 포기). 어떤 오류든(연결·401·429·5xx) 그 요청은 **드라이브 방식으로 폴백**한다. 401 이면 `link.json` 을 다시 읽어 본다(비밀이 바뀜).
- 폰이 쓰는 파일은 지금처럼 폴더에 쓴다(서버에는 쓰기가 없다). `poke` 는 선택 — 실패해도 무시한다.
- 폰은 목차의 `md5` 가 같은 파일은 받지 않는다(§28).

### 29.4 호환
- 새 선택 파일·새 서버 — MINOR. 1.26 이하 리더는 `link.json` 을 모르므로 무시한다(`.clipment` 안의 모르는 `.json`).
- 스키마 `link`, 예시 `fixtures/link.json`, 잘못된 예시 `fixtures/invalid/link.*`, 시험 벡터 `conformance/link-file.json`(서버가 주는/안 주는 `file?path=` 값).

## 30. 보내기 전 코멘트 삭제 (`status: "deleted"`, 1.28)

사람이 자기 코멘트를 AI 가 건드리기 전에 거둘 수 있게 한다. 파일은 §1 대로 지우지 않는다 — 상태 답글 하나를 더 쓴다.

```json
{ "schema": 1, "id": "…", "commentId": "…", "author": "user", "authorName": "개미",
  "text": "코멘트를 삭제했어요", "status": "deleted", "created": "..." }
```

- **쓸 수 있는 사람**: `author` 가 `user` 인 답글만 유효하다. AI·그 밖의 `author` 가 쓴 `status: "deleted"` 답글은 **무시**한다(없는 것으로 친다).
- **삭제 가능 조건** (쓰는 쪽 = 앱이 쓰기 전에 확인한다. 하나라도 어긋나면 쓰지 않는다):
  1. 프로젝트가 잠겨 있지 않다(§8 현재 잠금 상태가 `locked` 가 아님)·읽기 전용이 아니다.
  2. 코멘트의 `author` 가 `user` 이고, 현재 상태가 `open` 이다(`doing`·`done`·`question`·`wontfix`·`deleted` 가 아님).
  3. 그 코멘트의 답글 중 `author` 가 `user` 가 아닌 것이 하나도 없다(사람의 영역 수정·확인·질문 답글은 상관없음).
  4. 진행 중인 요청이 그 코멘트를 가리키지 않는다. **진행 중인 요청** = `type` 이 `apply_feedback` 또는 `answer` 이고 현재 진행 상태(§2 progress, 이벤트가 없으면 대기)가 `received`·`working`·대기(이벤트 없음)인 것(`done`·`failed` 는 끝난 요청). **가리킨다** = `commentIds` 에 그 코멘트 id 가 있거나, `commentIds` 가 null·빈 배열(= 그 버전의 열린 코멘트 전부, §2)이고 코멘트 `version` 이 요청 `version` 과 같거나 0(영상 전체)인 것.
  - 4 때문에 막히면 앱은 삭제 대신 **"안 고침"(`wontfix`, 사람이 씀 — §15)** 만 보여 준다.
- **효과**: 현재 상태 = `deleted`. 유효한 `deleted` 답글이 하나라도 있으면 그 뒤의 `status` 답글과 상관없이 `deleted` 로 **고정**된다(되살리기 없음).
  - `deleted` 는 닫힌 상태다: "열림"이 아니고, 확인 필요(§15)도 아니며, 요청 대상이 아니다.
  - 기본 목록에서 숨긴다(앱: 코멘트 목록·플레이어·리뷰 탭·개수, 맥: `list_comments` 등 기본 결과). 상태 필터에 `deleted` 를 명시하면 보인다.
  - **맥은 `deleted` 코멘트를 열린 코멘트에서 제외하고 요청 처리에서 빼야 한다(MUST)**: `commentIds` 에 들어 있어도, `commentIds` 가 null(암묵적 "열린 것 전부")이어도 처리하지 않고 답글도 달지 않는다.
- **경쟁 상태**: 조건 4는 폰이 아는 요청만 본다. 맥이 이미 코멘트를 읽은 뒤에 `deleted` 가 도착할 수 있으므로, 맥은 그 코멘트에 답글·반영을 쓰기 직전에 현재 상태를 다시 읽어 `deleted` 이면 쓰지 않는다.
- **호환**: 1.27 이하 리더는 `deleted` 를 모르는 상태로 무시하므로 그 코멘트를 `open` 으로 보여 줄 수 있다(MINOR — 모르는 값은 무시). 1.28 이상 리더만 숨긴다.
- 시험 벡터 `conformance/comment-delete.json`(삭제 가능 판정·현재 상태·확인됨), 예시 `fixtures/valid/reply.deleted.json`, 잘못된 예시 `fixtures/invalid/reply.deleted-ai.json`.
