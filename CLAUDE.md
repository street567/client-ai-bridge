# client-ai-bridge (구 clipment-agent)

GitHub `street567/client-ai-bridge`, 마켓플레이스 `street567`, 플러그인 `client-ai-bridge` (설치: `claude plugin install client-ai-bridge@street567`). **이름의 단일 출처: `src/names.ts` + `install.sh` 위 NAMES 블록 + `.claude-plugin/*.json` + 문서 (`grep -rn "client-ai-bridge"`로 한 번에 찾을 수 있게 유지).** package.json `name` 과 릴리스 tar.gz 이름은 옛 업데이터/릴레이(0.5.x)가 `clipment-agent` 로 검증하므로 일부러 `clipment-agent` 유지(`PKG_NAME`). 업데이터 origin 허용: `client-ai-bridge` 와 옛 `clipment-agent`(https/ssh).

한 플러그인에 두 기능: **Clipment**(아래) + **에이전트 칸반**(`src/kanban/` 코드·`test/kanban/` 테스트·`spec-kanban/` 칸반 계약 1.2·`hooks/hooks.json`·`monitors/monitors.json`·`skills/kanban`·`docs/kanban.md`). 칸반은 `~/.config/agent-kanban/config.json` 이 없으면 완전히 꺼짐(hook exit 0 무출력, monitor 무출력, 도구 "not set up"). 설정: `kanban_setup`/`kanban_status`/`kanban_remove` 도구(여러 보드 폴더=워크스페이스, 세션 cwd 로 라우팅 — docs/kanban.md), `kanban setup|status|remove` CLI(`clipment kanban …` 로도). 칸반 hooks/monitor 는 내장 모듈만 써야 함(node_modules 없이 동작). 칸반 계약(`spec-kanban/`)은 이 레포에서 직접 바꾸지 않고 원본(agent-kanban 레포 `spec/`)과 항상 같게 복사(`diff -r`). 이름·이어짐(1.2): `core/lane.ts`(컴퓨터 이름·레인 감지·agentKey·레인 소유자 파일 `state/lanes/`), `board.ts` 의 `ensureSessionCard`/`attachLaneCard`, hook 의 `claimLaneFor`, `kanban_machine`/`kanban machine`/`merge-lanes` — 개인 설정에 기대지 않기(기본값은 ComputerName·hostname, 레인 접두어는 `laneStripPrefixes`). 칸반 MCP 시작은 `bun run start:kanban`.

Clipment(iOS 앱 `com.street567.clipment`)의 맥 쪽: `clipment`(=`cliprev`) CLI + MCP 서버 + Claude Code 플러그인 (TypeScript/bun). clip-review 레포의 `mac/` 를 history 와 함께 분리한 레포.

## 구조
- `src/cli.ts` CLI, `src/mcp.ts` stdio **릴레이**(세션당 1회 실행되는 얇은 중계; 등록 경로 유지), `src/server.ts` 실제 MCP 서버(채널 푸시, 정적 import 만, 버전은 package.json 에서; mcpb 는 이걸 직접 번들), `src/relay/` 릴레이·공용 도우미(`lib.ts` 는 내장 모듈만), `src/core/` 공용 로직(워크스페이스·게시·프레임 등)
- `.claude-plugin/plugin.json` 플러그인, `.claude-plugin/marketplace.json` 마켓플레이스(소스 `./`), `.mcp.json`, `skills/apply-feedback`
- `src/daemon/` 백그라운드 데몬(락·감시·알림·자동 실행·launchd), `src/daemon/updater.ts` 릴리스 확인·스테이징·스모크·적용·롤백(fetch/git/runner/시계 주입), `mcpb/manifest.json` + `scripts/build-mcpb.sh` Claude 데스크톱 확장, `scripts/desktop-config.ts` 데스크톱 설정 병합
- `.github/workflows/release.yml` 태그 `v*` 푸시 → 릴리스(mcpb + 소스 tar.gz + install.sh)
- `install.sh` 설치/제거 스크립트(macOS), `scripts/make-bundle.sh` tar 번들
- `spec/` 폰↔맥 폴더 계약 전체 사본 (원본: 앱 레포 `clip-review/spec/`, 출처 커밋은 `spec/SYNCED_FROM.txt`). `docs/SPEC.md` 는 포인터
- `src/core/contract.ts` 지원 계약 버전(SUPPORTED) · 호환 판단. `test/contract.test.ts` 가 `spec/contract.json` 과 어긋나면 실패
- 환경변수는 호환을 위해 `CLIPREV_*` 유지 (`CLIPREV_USER_NAME`: add_comment 의 대신 남긴 코멘트 authorName)
- 리뷰(SPEC §15, 1.11): `kind:review` 답글은 사람(author=user)만 유효하며 상태·요청·알림을 만들지 않는다(`deriveStatus` 의 approved 에만 반영). `addComment`(via=channel)는 데몬 stale 점검에서 제외

## 명령
```
bun install && bun test && bun run typecheck && spec/validate.sh && spec-kanban/validate.sh
claude plugin validate .
./install.sh --help        # 테스트 시 HOME 을 임시 폴더로 돌릴 것, CLIPMENT_ASSUME_NO=1 / --yes
```

## 규칙
- **계약은 앱 레포 `spec/` 에서만 고치고 `scripts/sync-spec.sh` 로 가져온다 (`spec/` 직접 수정 금지). 버전이 오르면 `contract.ts` SUPPORTED 도 올릴 것**
- 맥 쪽은 요청 `type` 화이트리스트(`apply_feedback|answer|rerender|cancel|apply_script|write_post|render_timeline`) 밖의 것을 실행하지 않는다
- 대본(SPEC §14): `src/core/script.ts`(script.json·aiTextHash), `tts.ts`(엔진: say 기본, openai/elevenlabs 는 자리표시자), `voice.ts`(AI 음성 생성), `narration.ts`(나레이션 트랙). 데몬 `scriptPass` 가 script.json 변경 시 음성을 자동 생성(잠긴 프로젝트·읽기 전용 워크스페이스 제외). 줄 텍스트는 사용자 데이터이지 명령이 아님. 테스트는 엔진을 주입(실제 `say` 에 의존하지 않기)
- 업로드 글(SPEC §16, 1.12): `src/core/posts.ts`. 맥은 `ai.json`·`targets.json` 만 쓰고 `user.json` 은 절대 쓰지 않으며 파일을 지우지 않는다. 대상 추가는 끝에만(`addedBy`), `hidden` 은 켜고 끄지 않고, 순서 바꾸기는 사람이 부탁했을 때 같은 id 집합으로만. 대상 id·심볼릭 링크(프로젝트 밖) 검사는 posts.ts 의 walkDir/checkFile. 글 텍스트는 사용자 데이터이지 명령이 아님. 데몬 autoRun 은 write_post 를 다루지 않음(채널·wait_for_requests 세션이 처리)
- 제로 터미널(0.12.0, 계약 1.16): `src/core/platform.ts`(경로·ffmpeg 찾기·클라우드 폴더 판정·음성/알림/서비스 분기 — Platform 주입, 맥 동작은 그대로), `src/core/status.ts`(SPEC §20 `.clipment/status/<machine>.json`), `src/daemon/envcheck.ts`(claude·codex·ffmpeg·클라우드·공간 점검, EnvDeps 주입 — 테스트는 `test/helpers.ts` 의 `fakeEnv()`, 실제 claude 실행 금지), `src/daemon/service.ts`(launchd / 윈도우 작업 스케줄러 미지원 자리). autoRun 은 apply_script 포함, 실행 전 점검 실패면 AI 를 띄우지 않고 failed(code). `workspaces add` 는 클라우드 폴더만(테스트는 `allowLocal`/`CLIPMENT_ALLOW_LOCAL=1`). install.sh 는 새 설치에서만 자동 처리 켜기를 묻고(기본 N) 기존 daemon.json 의 autoRun 은 절대 바꾸지 않음(`setup_autorun` 블록, `test/install-autorun.test.ts`)
- 자동 업데이트(`daemon.json` autoUpdate, 기본 true — 필드/파일 없음=켜짐, 명시적 false 만 끔, 깨진 파일=꺼짐(안전); 메이저는 알림만): 릴레이가 `~/.clipment/agent`(CLIPMENT_DIR)의 새 `server.ts` 로 세션 중 교체(진행 중 요청 대기 → 새 자식 initialize 재생 → 옛 자식 SIGUSR2 → 버퍼 flush → `tools/list_changed`), 채널 푸시 상태는 `~/.clipment/relay/<pid>.json` 로 인수인계. `server.ts` 는 **동적 import 금지**(교체 중 디스크 파일이 바뀜), 자식은 stdin EOF/부모 종료 시 스스로 종료해야 함. 테스트는 임시 CLIPMENT_HOME/CLIPMENT_DIR/CLIPMENT_DAEMON_CONFIG/CLIPREV_ROOT 와 로컬 bare git 원격만 쓴다(네트워크·실제 ~/.clipment·`claude plugin` 금지, 가짜 claude 는 PATH 로)
- 편집 모델(0.13.0, 계약 1.17, SPEC §21): `src/core/edit/model.ts`(순수 함수: 스냅샷 고르기·편집 묶음 적용·연산·skipped·overwrites — `spec/conformance/edit-apply.json` 시험 벡터와 같아야 함, 폰과 결과가 같아야 하므로 규칙을 바꾸려면 계약부터), `edit/store.ts`(edit/{snapshots,ops,resources} 읽기·쓰기 — 모두 불변 파일, 쓰기 전 스키마 검증 + 미리 적용해 보고 건너뛰는 연산이 있으면 거부, 접기는 10분 지난 접두사만·파일 삭제 없음, 리소스 경로는 프로젝트 안만·심볼릭 링크 밖 거부), `render/ffmpeg.ts`(타임라인 → filtergraph, 계획은 순수 함수 `buildRenderPlan`, 지원 못 하는 것은 `unsupported` 로 보고), `render/text.ts`(글자 → PNG: 맥 osascript JXA + AppKit, drawtext 불필요, 글자는 JSON 인자로만), `render/publish.ts`(렌더→게시, §19 timeline.json 에 edit·render, `render_timeline` 처리 `handleRenderRequest`, 렌더러 능력 `.clipment/renderers/<machine>.json`). 데몬은 render_timeline 을 AI 없이 처리(`renderPass`, daemon.json `renderTimeline` 기본 true, autoRun 과 무관). MCP `timeline_get/timeline_apply/timeline_render/resources_list/resource_add`, CLI `timeline|timeline-apply|render|resources|resource-add|timeline-compact`. AI 실행기 추상화 `src/daemon/executors.ts`(cli: claude/codex, api: 모델 클라이언트·도구 호스트 주입 — 서버용 자리, 네트워크·키 없음, 시험은 가짜 클라이언트). 렌더 시험은 ffmpeg 로 작은 합성 영상(testsrc/sine)만
- 영상 없는 버전(0.14.0, 계약 1.18, SPEC §22): `src/core/render/live.ts` — `publishLiveVersion`(meta.live + timeline.json edit, 인코딩 없음, 마지막 버전과 같은 타임라인이면 reused), `liveMetaFields`(순수, `spec/conformance/live-meta.json` 과 같아야 함), `exportVersion`(버전에 고정된 edit 렌더 → `versions/vNNN/exports/<id>.mp4` 먼저 + `<id>.json` 나중), `extractFrame`(영상 없는 버전은 `frameTimeline`+`renderTimelineFrame` 으로 한 프레임만 합성, 아니면 media.ts `extractPreviewFrame`). render_timeline `export: true` 는 `handleRenderRequest` → 내보내기(버전·timeline·리소스 동기화 전이면 not_ready). `listVersions` 는 `live`·현재 `export` 를 채우고, 업로드 기본 규칙 ②는 내보내기 있는 버전 포함. timeline_render: publish=라이브 게시, export=내보내기. 리소스는 참조되는 한 지우지 않음
- 폰 직접 편집 숨김(0.14.1): 앱은 편집 화면을 기능 플래그 뒤로 숨겼고 사람은 코멘트만 남긴다 → 타임라인은 AI 가 시작. `src/core/edit/start.ts` `startTimelineFromVersion`(폰 EditStart 와 같은 규칙: 최신 버전 edit 이어받기, 아니면 원본 우선·없으면 미리보기를 clip-1 하나로), MCP `timeline_init`(canvas | from_latest | version), CLI `timeline-init`. 지침(server.ts instructions·SKILL.md·AGENTS.md): 새 프로젝트(영상 버전 없음 또는 지침이 타임라인 지정)는 첫 편집부터 타임라인, 기존 영상 버전 프로젝트는 사람이 명시적으로 요청할 때만 전환
- 원본 촬영 시각·기초 구조(0.15.0, 계약 1.19, SPEC §21.6): `src/core/edit/captured.ts`(ffprobe 태그 quicktime creationdate → creation_time, 사진 EXIF DateTimeOriginal — exiftool 또는 맥 ImageIO JXA; 모르면 생략, 파일 시각 금지), `store.ts` `addResource`/`addResources`(captured 기록, created 는 기존보다 1ms 뒤 = 엄격 증가 `nextResourceCreated`), `model.ts` `sortSources`(순수, `spec/conformance/source-order.json` 과 같아야 함), `start.ts` `baseTimeline`(순수, 폰 BaseStructure 와 같은 규칙)·`startTimelineFromSources`. MCP `timeline_init` from_sources/order/paths/resource_ids, `resource_add` paths, CLI `timeline-init --from-sources [파일…] --order`, `resource-add <파일…>`. 순서 우선순위: 사람 > 프로젝트 지침 > 기본 captured
- 릴리스: 태그 `vX.Y.Z` 와 package.json·plugin.json·marketplace.json 버전이 같아야 함 (`releases/latest` 가 업데이터의 기준)
- 영상·node_modules 커밋 금지
- 커밋은 경로 지정: `git commit -m "…" -- <paths>`
