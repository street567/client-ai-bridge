# 계약 변경 이력

버전 규칙 (SPEC §10): **MAJOR** 깨지는 변경(옛 리더가 안전하게 읽거나 쓸 수 없음) · **MINOR** 추가만(모르는 필드는 무시) · **PATCH** 문구·예시 정리.
1.0.0~1.5.0 은 git 이력(`docs/SPEC-mvp.md`)에서 복원했다.

## 1.28.0 — 보내기 전 코멘트 삭제 · 사람이 직접 완료·안 고침
- §30 reply `status` 에 `deleted` 추가(작성자 `user` 만 유효). 삭제 가능 조건: 잠기지 않음 · 내 코멘트이고 `open` · 사람이 아닌 작성자의 답글 없음 · 진행 중 요청(`apply_feedback`·`answer`, 대기·received·working)이 가리키지 않음(`commentIds` 에 있거나 암묵적 "열린 것 전부"의 버전과 같음/영상 전체). 효과: 닫힌 상태로 고정, 기본 목록·열린 코멘트·요청 처리에서 제외(맥 MUST). 진행 중 요청이 가리키면 앱은 "안 고침"만 보인다.
- §15 **사람이 직접 쓴 `done`·`wontfix`(상태를 정한 답글의 `author` 가 `user`)는 별도 `review` 없이 확인됨**. 그 뒤의 `pending` 확인 답글은 확인을 푼다. `deleted` 는 확인 필요가 아니다.
- 스키마 `reply`(`status` enum + `deleted` 면 `author` = `user`), 예시 `fixtures/valid/reply.deleted.json`, 잘못된 예시 `fixtures/invalid/reply.deleted-ai.json`, 시험 벡터 `conformance/comment-delete.json`. MINOR (옛 리더는 `deleted` 를 모르는 상태로 무시).
- 앱 전용(계약 변경 없음): 이전 버전 코멘트를 "이전 버전" 접힘 묶음으로 보기.

## 1.27.0 — 맥 직접 연결 (선택, `link.json` + 맥 HTTP 서버)
- §29 맥 사용자가 켜면(`clipment link on`) 데몬이 `127.0.0.1:<포트>` 에서 HTTP 서버를 열고 터널(Tailscale Funnel)로 `https://` 에 노출한다. 각 워크스페이스에 `.clipment/link.json` `{schema, machine, url, secret, updated}` 를 둔다(끄면 지움, 비밀 교체 `link rotate`). 폰은 `url` 로 `GET /v1/health`·`GET /v1/ws/<ws>/index`(§28 목차 즉시 계산)·`GET /v1/ws/<ws>/file?path=`(목차에 실리는 파일만, 영상·link.json 제외, 5MB 상한)·`POST /v1/ws/<ws>/poke`(맥 즉시 점검)를 `Authorization: Bearer <secret>` 로 부른다. 닿지 않거나 오류면 드라이브 방식으로 폴백. 쓰기·명령 실행 없음.
- 보안: `link.json` 의 비밀은 폴더에 평문 — 워크스페이스 폴더에 접근할 수 있는 사람은 비밀을 쓸 수 있다(폴더 자체와 같은 신뢰).
- 스키마 `link`, 예시 `fixtures/link.json`, 잘못된 예시 `fixtures/invalid/link.*`, 시험 벡터 `conformance/link-file.json`. MINOR.

## 1.26.1 — 목차 쓰는 양 줄이기 (PATCH)
- §28 워크스페이스 목차에서 `status` 필드를 뺐다(있으면 무시). 맥은 `files` 가 바뀔 때만 목차를 다시 쓰고 `updated`·`seq` 도 그때만 오른다 → 목차의 수정 시각으로 맥 생존을 판단하지 않는다(§20 상태 파일을 본다). 스키마 `status` 제거(선택), 예시 갱신. 1.26.0 목차를 읽던 쪽은 `status` 를 무시하면 된다.

## 1.26.0 — 워크스페이스 목차 (`.clipment/workspace-index.json`)
- §28 맥이 워크스페이스마다 `<워크스페이스>/.clipment/workspace-index.json` 을 쓴다(폰은 읽기만): `{schema, machine, updated, seq, status, files}`. `status` 는 §20 상태 파일과 같은 객체, `files` 는 폰이 자동으로 받는 계약 파일(+ `preview.mp4` md5)의 `{md5, size, modified}`. 폰은 이 파일 하나만 읽고 md5 가 다른 파일만 받는다(폴더 훑기·changes feed 불필요). 자기가 쓴 파일 항목은 무시, 목차에 없다고 지워진 것은 아니다. 없거나 오래되면(`heartbeatSec` 3배) 이전 방식.
- 이름이 `index.json` 이 아닌 이유: `<루트>/.clipment/index.json`(§9 루트 인덱스, `DriveProbe` 가 루트 판정에 쓴다)과 겹치지 않게.
- 스키마 `workspace-index`, 예시 `fixtures/workspace-index.json`, 잘못된 예시 `fixtures/invalid/workspace-index.*`, 시험 벡터 `conformance/workspace-index.json`. MINOR.

## 1.25.0 — 지난 버전 영상 정리 (맥이 지운다, 폰이 켜고 끈다)
- §27 새 버전 게시가 끝까지 성공하면 같은 프로젝트의 **더 오래된 버전의 `preview.mp4`·`original.<ext>`** 를 맥이 기본으로 지운다. meta·타임라인·대본·코멘트·답글·진행·내보내기는 남는다. 최신 버전·`upload.json` 지정 버전은 지우지 않는다. 영상 없는 버전(§22) 게시·폰 게시는 정리를 일으키지 않는다. 정리 실패는 게시를 실패로 만들지 않는다.
- §27.1 `workspace.json` 선택 필드 `keepOldVideos`(boolean, 기본 없음 = false = 지움). 고쳐 쓰는 필드, 앱만 쓴다.
- §27.2 `<워크스페이스>/.clipment/prune-since.json` `{schema:1, since, by}` — 맥이 처음 게시를 시작할 때 한 번 쓰는 불변 파일. `meta.created >= since` 인 버전만 지울 수 있다(1.25 이전 영상은 지우지 않음).
- §27.4 `versions/vNNN/pruned.json` `{schema:1, at, files, by}` 불변 — 파일을 지우기 **전에** 먼저 쓴다. 앱은 이 표시가 있으면 영상을 시도하지 않고 "정리됨" 으로 보인다(올라오는 중 아님). §12 업로드용 버전 기본 규칙에서 지워진 원본은 원본 없음으로 센다.
- 스키마 `pruned`·`prune-since`·`workspace.keepOldVideos`, 예시 `fixtures/pruned.json`·`fixtures/prune-since.json`·`fixtures/valid/workspace.keep-old-videos.json`, 잘못된 예시 `fixtures/invalid/pruned.*`·`prune-since.*`·`workspace.keep-old-videos-bad.json`, 시험 벡터 `conformance/prune.json`. MINOR.

## 1.24.0 — 처리 주체는 프로젝트를 만들 때 고정 (자동 전환 없음)
- §25.6 프로젝트를 만드는 쪽이 **다른 어떤 파일보다 먼저** `ai.json` 을 쓴다: 폰 새 영상·라이트 흐름 = `lite`, 맥(승인된 제안 §17·`clipment init`·앱 [+] 맥 프롬프트) = `mac`, 폰의 그 밖 경로 = 워크스페이스 `mac`·`lite` 값(`auto` 면 폰 = `lite`). 쓰기 실패면 만들지 않는다. 시험 벡터 `conformance/project-ai-create.json`.
- §25.7 `ai.json` 이 있으면 그 값만 본다. 맥 잠자기·상태 파일 오래됨·원격 설정·Gemini 사용 불가가 프로젝트·화면(진행 카드, 맥 전용 버튼, 워크스페이스 상태 줄·[새 영상])을 바꾸지 않는다. `mac` 프로젝트는 맥이 꺼져 있어도 요청을 써 두고 기다린다, `lite` 프로젝트는 맥 전용 요청·버튼을 만들지 않는다.
- §25.2 옛 프로젝트(`ai.json` 없음): 기록 규칙 그대로(영상 없는 맥 버전은 `via: "mac"` 편집 묶음·스냅샷으로 맥 기록 — 앱도 읽도록 명시), 결과가 `auto` 면 맥으로 다룬다. §25.3 보기만 해서는 쓰지 않고 **처음 요청을 보낼 때**(라이트는 처리 시작 전) 판정값을 `ai.json` 에 쓴다. §24.1·§24.2 의 "auto = 맥 생존으로 가름"은 표시·시험용으로만 남는다.
- §26.4·§25.2 `meta.by` 에 `phone` 추가(1.23 빌드의 `app` 도 폰). **`by` 가 없는 영상 없는 버전은 폰이 아니다** → 맥 기록(플러그인은 `by: "mac"` 을 쓴다). 앱의 "note 가 Gemini Lite 면 폰" 같은 짐작 규칙은 없앴다. 시험 벡터 `project-ai-mode.json` 갱신.
- §16 업로드 글 기본 대상이 **영상 비율**을 따른다(앱이 1.23 이전(12-06)부터 그렇게 동작 — 계약을 맞춤): 세로 쇼츠·릴스, 가로 유튜브, 정사각 유튜브·릴스, 모름 쇼츠·릴스. 정해진 대상 id 에 `x` 추가. 맥 플러그인·CLI 도 같은 규칙.
- §21.6 앱 전용 파일 `edit/resources-dismissed.json`(숨긴 원본 기록, 맥은 무시) — 원본 [연결만 제거] 뒤 "다시 묻지 않기"가 기기를 넘어 같다.
- 파일 형식 스키마 변경: `meta.by` enum 에 `phone` 추가뿐(쓰는 때·읽는 규칙 위주). MINOR.

## 1.23.0 — 편집용 프록시 (`resources/.proxy/`)
- §26 원본마다 선택·파생 프록시 `resources/.proxy/<원본 파일 이름>.mp4`(짧은 변 360·30fps·H.264 ~0.8Mbps·AAC ~64kbps, 회전 구움, 길이 같음). 누구나 만들고 지우고 다시 만들 수 있음. 리소스가 아님(정보 파일 없음·`path` 가 `.proxy` 인 정보 파일 무시·원본 목록에 안 나옴). 원본 제거 시 함께 지움.
- 재생·프레임·썸네일은 프록시 우선, 내보내기·맥 렌더는 원본만. 앱은 프록시를 먼저 올리고 정보 파일을 쓸 수 있어 원본 실물이 뒤에 올 수 있다(리더는 올라오는 중으로 본다).
- `meta.json` 선택 필드 `by: "app"|"mac"`. 폰이 게시한 버전(`by: "app"`, 옛 폰 note)은 §25.2 맥 기록이 아니다. `ai.json` 내려받는 중이면 앱은 판단을 미룬다.
- 스키마 `meta.by`. MINOR.

## 1.22.0 — 프로젝트 처리 주체 고정 (`<프로젝트>/ai.json`)
- (문구 보강, 버전 그대로) §7 사람이 폰에서 직접 만드는 프로젝트: 앱이 `project.json`(§2 그대로)+`versions/` 를 만들 수 있고 라이트면 `ai.json` lite 도 씀. §17 은 AI 제안의 경우. 하위 호환(맥은 같은 스키마로 읽음).
- §25 고쳐 쓰는 파일 `<프로젝트>/ai.json` `{schema:1, aiMode: mac|lite, set, by: app|mac, authorName?}`(quality.json 과 같은 규칙, 해제 = 삭제). 사람만 정한다(앱, 맥은 사람의 CLI 명령만 — AI 는 쓰지 않음).
- 결정 우선순위: 프로젝트 ai.json > 워크스페이스 aiMode(lite|mac) > 기록(맥 기록 = 영상 버전·user/gemini-lite 아닌 답글·via mac 편집 → mac, 라이트 기록 = gemini-lite 답글·편집 → lite, 둘 다면 mac) > auto. lite 면 맥은 그 프로젝트 요청을 가져가지 않음(§24.3 경로). 앱은 auto 프로젝트를 라이트로 처음 처리할 때 ai.json lite 를 쓴다. 사람이 라이트 프로젝트를 mac 으로 바꾸면 맥은 Gemini 결과 위에서 이어 고친다.
- 스키마 `project-ai`, 예시 `fixtures/project-ai.json`, 잘못된 예시 `fixtures/invalid/project-ai.*`, 시험 벡터 `conformance/project-ai-mode.json`. MINOR.

## 1.21.0 — 라이트 모드 · 처리 주체 (워크스페이스 aiMode)
- §24 `workspace.json` 선택 필드 `aiMode`: `auto`(기본 — 살아 있는 컴퓨터(§20 heartbeat×3 이내, claude_login·claude_missing 없음)가 있으면 맥, 아니면 라이트) | `lite`(항상 폰 라이트, 맥은 그 워크스페이스 요청을 가져가지 않음 — 대기·알림·재알림·자동 처리·미처리 집계 제외, 옛 앱이 쓴 요청도) | `mac`(항상 맥, 없으면 기다림). previewQuality 와 같은 고쳐 쓰는 필드(다른 필드 보존·원자적·마지막이 이김·해제 = 삭제). 앱이 처리 주체를 정하고 라이트면 requests/ 를 쓰지 않는다.
- 라이트 결과: §21 편집·§22 영상 없는 버전·§15 답글, 작성자 `author: "gemini-lite"`·`authorName: "Gemini Lite"`·`via: "app"`, 활동 기록은 폰 기기 파일(`agent: "gemini-lite"`) — §18 활동 기록을 폰도 쓴다.
- 스키마 `workspace.aiMode`, 예시 `fixtures/valid/workspace.ai-mode-lite.json`, 잘못된 예시 `fixtures/invalid/workspace.ai-mode-bad.json`, 시험 벡터 `conformance/ai-mode.json`. MINOR.

## 1.20.0 — 표준 타임라인 (OpenTimelineIO 쌍둥이 파일)
- §23 편집 타임라인을 업계 표준 OTIO JSON 으로도 둔다: `versions/vNNN/timeline.otio`(timeline.json 에 edit 가 있는 버전을 게시할 때 같은 stage 에서 함께, 불변) + 선택 `edit/snapshots/<id>.otio`(스냅샷 .json 뒤에, 불변). 편집 원본은 그대로 §21(스냅샷·편집 묶음) — .otio 는 파생 기록, 다빈치 리졸브 직접 가져오기·FCPXML/프리미어는 OTIO 변환 경로.
- 결정적 변환 규칙: RationalTime(rate = canvas.fps, 없으면 30, 정수 프레임 floor(초×fps+0.5)), 화면 항목 → Video 트랙·소리 항목 → Audio 트랙, 겹치는 항목은 레인(위아래 순서 보존), video 항목 원본 소리는 "· sound" Audio 사본, src → Clip.2 + ExternalReference.1(target_url = 리소스 상대 path)/MissingReference.1, 빈 구간·글자·단색 → Gap.1, 배속 → LinearTimeWarp.1, 숨김·음소거 → enabled false, 코멘트 → Marker.2(tag 색; 게시 파일에는 넣지 않음). OTIO 에 없는 것은 metadata.clipment.item 에 항목 전체 보존(왕복 동일). Transition.1 은 쓰지 않음.
- 스키마 `otio`(Clipment 가 쓰는 부분의 모양, target_url 은 상대 경로만), 예시 `fixtures/otio.json`, 잘못된 예시 `fixtures/invalid/otio.*`, 시험 벡터 `conformance/otio.json`. MINOR(옛 리더는 .otio 무시).

## 1.19.0 — 원본 촬영 시각 · 기초 구조 순서
- §21.6 리소스 선택 필드 `captured`(촬영 시각, ISO 8601, 원본 메타데이터 기준, 모르면 생략). 여러 원본을 한 번에 넣으면 고른 순서대로 `created` 가 엄격히 증가 → 넣은 순서 = (`created`, `id`).
- §21.6 기초 구조: 타임라인 없는 프로젝트의 첫 스냅샷을 원본으로 만들 때 순서 `captured`(촬영 시간순, 없으면 created 대신, 시점 비교, 동률 id) 또는 `added`(넣은 순서). 영상 트랙 하나에 이어 붙임(사진 3초, 소리만 있는 원본은 소리 트랙). 시험 벡터 `conformance/source-order.json`.
- 예시 `fixtures/valid/edit-resource.captured.json`, 잘못된 예시 `fixtures/invalid/edit-resource.captured-empty.json`. MINOR(옛 리더는 `captured` 를 무시).

## 1.18.0 — 영상 없는 버전 (타임라인으로 재생 · 인코딩은 내보내기 때만)
- §22 편집 모델 프로젝트의 새 버전 = `versions/vNNN/meta.json`(+ `live{rev,snapshot,head,resources[],bytes}`, `file`·`original` 없음, width/height/fps = canvas) + `timeline.json`(`edit` 필수, 옛 리더용 `items`). 영상을 인코딩하지 않는다. 폰은 리소스 원본을 받아(진행률 = `live.bytes`) 그 버전에 고정된 `edit` 로 실시간 합성 재생, 코멘트 시각은 그 타임라인 기준. 파생 규칙 시험 벡터 `conformance/live-meta.json`.
- §22.3 내보내기(업로드용 인코딩) 결과는 **그 버전 폴더 안** `versions/vNNN/exports/<id>.mp4` + `<id>.json`(불변, 영상 먼저·정보 나중, 현재 = (created,id) 최대). 스키마 `export`. 요청 `render_timeline` 에 선택 `export: true`(버전에 고정된 edit 를 렌더, `upload` 면 그 버전을 업로드용 지정). `export` 없는 형식은 1.17 호환용으로 유지.
- §12 업로드용 버전 기본 규칙 ②에 "내보내기 있는 버전" 포함, 업로드 파일 = 원본 > 현재 내보내기.
- §22.4 리소스 보존: 어느 버전·스냅샷·편집이 참조하는 리소스(실물·정보 파일, `versions/vNNN/` 경로 소스 포함)는 지우지 않는다.
- §22.5 호환: 1.17 이하 앱은 그 버전을 "영상 파일 없음"으로 보여 준다(깨지지 않음) — MINOR.
- §21.4 명시: `overwrites` 보고 순서 = 적용 순서(한 연산 안은 `unset` 배열 순서 → `set` 키 오름차순, 파일 안 키 순서와 무관). 시험 벡터 사례 추가.
- §21.2 명시: `color` 항목의 색 = `style.color`, 없으면 항목 `color`(옛 쓰기), 둘 다 없으면 검정.
- `validate.sh`: `fixtures/valid/<스키마>.<사례>.json` 추가 유효 예시도 검증(`meta.live`, `request.export`). 잘못된 예시 `meta.live-*`·`export.*`·`request.export-not-bool`.

## 1.17.0 — 편집 타임라인 (스냅샷 + 불변 편집 로그 · 리소스 ID · 렌더러 능력 · 맥에서 렌더)
- §21 `<프로젝트>/edit/`: 타임라인 = 편집의 단일 원본. `snapshots/<id>.json`(불변 스냅샷: rev·parent·folded·timeline) + `ops/<id>.json`(불변 편집 묶음: ops[] — add/update/remove/move_track, add/update/remove/move/split_item, set_timeline; update 는 점 경로 필드 패치) + `resources/<rid>.json`(불변 리소스 정보: 프로젝트 기준 상대 경로·종류·길이·크기·해시, 공개 메타 = 경로·이름 뺀 것). 고쳐 쓰는 편집 파일은 두지 않는다(iCloud 충돌 안전).
- 타임라인 형식: canvas · tracks(아래→위) · items(id·kind·src·start/end·sourceIn/sourceOut·speed·volume·fadeIn/fadeOut·fit·transform{x,y,scale,rotation,opacity,crop}·text/style·keyframes·effects[{type,params}] 열린 배열). 모르는 필드·op·effect 는 보존하고, 렌더러는 지원 못 하는 것을 `unsupported` 로 보고(조용히 버리지 않음).
- 결정적 계산(§21.4): 사슬이 완전한 스냅샷 중 (rev, created, id) 최대 + 접히지 않은 편집을 (created, id) 순으로 적용, 연산 단위 건너뛰기(`skipped`), 같은 필드 동시 수정은 나중 것이 이기고 모르고 덮어쓴 것은 `overwrites` 로 보고. 접기(§21.5)는 누구나, 10분 지난 접두사만, 1.17 은 파일을 지우지 않음. 시험 벡터 `conformance/edit-apply.json`.
- §21.7 렌더러 능력 `<워크스페이스>/.clipment/renderers/<machine>.json`(맥만), 요청 type `render_timeline`(`head`·`rev`·`quality`·`upload`) — whitelist 확장. 타임라인으로 만든 버전의 §19 `timeline.json` 에 `edit`(그 타임라인 전체)·`render`(renderer·unsupported) 추가(기존 `items` 유지).
- 스키마 `edit-snapshot`·`edit-op`·`edit-resource`·`renderer`, `request`·`timeline` 확장, 잘못된 예시 `fixtures/invalid/edit-*`·`renderer.*`.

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
