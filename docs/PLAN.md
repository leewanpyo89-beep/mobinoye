# 모비노예 전체 계획과 결정 사항

지시서의 단계(1 → 2 → 3)마다 멈추고 보고한다. 사용자가 OK하면 다음 단계로 간다.

## 확정된 결정 (2026-12-15)

| 주제 | 결정 |
|---|---|
| 폴더 | `Desktop\WANPYO\MOBINOYE` (바탕화면은 OneDrive 동기화 폴더가 아님을 확인) |
| 물물교환 판정 | Claude는 숫자만 읽고, 판정은 서버 코드(Judge.js)가 계산 |
| 판정 기준값 | 05:40 스냅숏(초기화 직전) → 없으면 **어제 마지막 확인**. 계산된 개수가 하루 한도를 넘으면 `검수 필요` |
| 노동 메모 | 시트 `메모` 탭에 저장해 다음 실행에 넣어줌. CLAUDE.md 합치기는 대화창에서 요청할 때만 |
| 노동 중 대기열 | 노동은 짧은 묶음(스킬 하나)으로 돌리고, 묶음 사이에 다른 지시 먼저. 순서: 퇴근 > 점호 > 수거·채집·명령창 > 노동 이어하기 |
| 퇴근 | 채집은 즉시 멈춤(stop_action), 제작·가공은 지금 1건이 끝난 뒤 멈춤. 대기 중인 노동·채집 지시는 취소, 점호는 유지 |
| 알림 | 앱 안 배너 + PC 앱이 열려 있을 때 Windows 알림. 폰 푸시는 이번에 제외 |
| 모델 | 점호·수거·퇴근 haiku, 노동·명령창 sonnet (설정에서 변경) |
| 마비노기 CLAUDE.md | 새 절 없이 기존 '막히면' 줄에 "앱 실행 땐 알림·질문 대신 결과에 이유 한 줄"만 합침 |
| 로그아웃 | 폰으로 접속해 PC 게임이 튕기면(프로세스는 있는데 커넥터 실패) 커넥터 상태 `로그아웃`, 앱에 '로그아웃: 원격 화면에서 로그인 필요'. 다시 로그인이 확인될 때까지 자동 점호 쉼 |
| 헤드리스 Read | 꼭 필요한 경로만 허용, 홈 폴더 로그인 파일(.clasprc.json, .claude 등) 차단. 필요 없으면 Read 자체를 뺌 |

## 2단계 (실행기 + 점호 자동 체크) 설계 요약

- 실행기: `runner/` Node.js, 로그인 시 작업 스케줄러로 숨김 실행(배터리에서도 실행, 시간 제한 없음, 중복 실행 안 함, 죽으면 다시 실행). 로그 `%LOCALAPPDATA%\Mobinoye\logs`(주소·토큰 가림).
- 30초마다 `runnerSync`(상태 보고 + 다음 지시 가져가기). 게임 실행 여부는 `MabinogiMobile.exe` 프로세스. 커넥터 상태는 최근 실행 결과와 `last-response.json`(읽기만)로 판단. 실행기는 커넥터 CLI를 직접 부르지 않는다.
- 헤드리스 Claude 제한: `--restricted --tools Bash` (+Read는 꼭 필요할 때만) `--strict-mcp-config --permission-mode dontAsk --permission-prompts none`, 빈 작업 폴더, 작업별 `--settings`의 PreToolUse 감시 훅(`runner/guard.js`)이 허용된 커넥터 명령 하나만 통과(ls·cat·파이프·변수·리다이렉트 차단), 환경변수의 토큰 제거, claude.ai 커넥터 끔(`ENABLE_CLAUDEAI_MCP_SERVERS=false`), 지시문은 stdin, 명령창 글은 데이터로 감싸고 마비노기와 무관하면 거절.
- 한글 본문: 감시 훅이 base64로 자동 변환(허용 도구는 늘리지 않음). 한글 응답은 감시 훅(PostToolUse)이 \uXXXX를 풀어 덧붙이는 방식을 먼저 시험 → 되면 Read 제거, 안 되면 `last-response.json` 한 파일만 Read 허용.
- 시간 제한: `CLAUDE_CODE_DISABLE_BACKGROUND_TASKS=1`, `BASH_DEFAULT_TIMEOUT_MS`·`BASH_MAX_TIMEOUT_MS`=660000, `CLAUDE_CODE_GIT_BASH_PATH` 지정.
- 진행도: Claude가 `진행: 경갑 12/30` 줄을 출력 → 스트림에서 읽어 `runnerProgress`.
- 팝업: 커넥터 `blocked`(continuous_run_limit 등) → '실패: 팝업 확인 필요', PC상태 팝업. 감독관 확인까지 = 커넥터 사용 시간 합(초기 추정 55분, 팝업 때마다 보정).
- 로그아웃 감지: 게임 프로세스는 있는데 커넥터가 연결 실패(game_off 등) → `로그아웃`. 자동 점호 쉼. 사용자가 점호·지시를 넣어 성공하거나, `last-response.json`에 정상 응답이 새로 생기면 해제.
- 자동 점호: 게임 켜짐 + 진행 중 작업 없음 + 로그아웃·팝업 아님 → 1시간마다. 05:40에도(06:00 전에 시작 못 하면 건너뜀). 결과는 읽은 시각의 게임일에 기록.
- Claude가 한 채집·가공: 작업 전후 재료를 읽어 차이를 기준값 탭에 기록.
- 전원: 노트북 덮개 설정 확인 방법을 2단계 보고에 넣는다(전원 연결 시 덮개를 닫아도 아무것도 안 함, 절전 안 함).
  - 확인: `powercfg /query SCHEME_CURRENT SUB_BUTTONS LIDACTION` (AC 값 0 = 아무것도 안 함), `powercfg /query SCHEME_CURRENT SUB_SLEEP STANDBYIDLE` (AC 0 = 안 함)
  - 바꾸기(사용자 허락 후): `powercfg /setacvalueindex SCHEME_CURRENT SUB_BUTTONS LIDACTION 0`, `powercfg /change standby-timeout-ac 0`, `powercfg /setactive SCHEME_CURRENT`

### 2단계 구현 메모 (2026-12-15)

- 헤드리스 시험: 허용 규칙(--allowedTools) 없이 감시 훅의 '허용'만으로 실행됨 → 훅이 망가지면 dontAsk가 전부 거절(실패 시 닫힘). ls·cat·';' 붙인 명령·stop_action 모두 거절 확인.
- 점호는 Claude가 커넥터 명령 9개를 그대로 실행하고, 실행기가 스트림의 원문 결과를 JSON.parse로 읽는다(\uXXXX 문제 없음 → Read 도구 불필요). haiku 약 18초.
- 한글 이해가 필요한 노동·명령창(3단계)은 PostToolUse 훅으로 \uXXXX를 풀어 덧붙이는 방식이 시험에서 동작함.
- 작업 스케줄러: `tools/install-runner.cmd`(로그인 시 + 5분마다 확인, conhost --headless로 창 없이). 기록은 `%LOCALAPPDATA%\Mobinoye\logs`(30일 지난 것만 지움).

## 3단계 (버튼·명령창·1시간 자동 점호·알림) — 사용자가 직접 할 일

- 크롬 원격 데스크톱: 집 PC에 호스트 설치·원격 액세스 켜기(PIN 설정), 폰에 'Chrome 원격 데스크톱' 앱 설치 후 같은 구글 계정으로 접속 확인.
- 넥슨 자동 로그인: 게임이 튕겼을 때 원격 화면에서 다시 로그인하기 쉬운지(넥슨플러그·게임 자동 로그인 설정) 확인.
- PC 모비노예 앱에서 Windows 알림 권한 허용.
- 설정 → Windows 알림 → [알림 켜기].

## 3단계 구현 메모

- 지시별 Claude 권한(감시 훅 runner/guard.cjs): 점호·재료 읽기·멈추기는 정해진 명령 글자 그대로만. 노동·명령창·채집·수거는 '<커넥터> <허용 명령> [본문]' 한 줄만 받고, 본문은 훅이 base64로 다시 써서 쉘이 해석할 틈이 없음. write_chat·연주는 어디서도 안 됨. Read·Write 도구 없음.
- 노동: sonnet, 마비노기 CLAUDE.md(읽기만) + 시트 메모를 시스템 지시로 넘김. 묶음당 실행 명령 3번까지, 묶음 사이에 다른 지시 먼저. 실행 명령 없는 묶음이 2번 이어지거나 40묶음이면 끝.
- 메모: Claude는 파일을 못 고치므로 '메모:' 줄을 쓰면 시트 메모 탭에 쌓임. CLAUDE.md에 합칠 땐 사용자가 정리하고 사용 칸에 날짜.
- 진행도: Claude 글의 '진행: 경갑 12/30' 줄을 5초 묶어 runnerProgress로.
- 작업분: 채집·노동·명령창 전후로 재료를 읽어 runnerWork(기준값 탭 '작업')로 남기고 물물교환 판정에서 뺌.
- 퇴근: 대기 중 노동·채집은 서버가 취소. 실행 중이면 30초 안에 신호를 받아 채집은 즉시 stop_action, 제작·가공은 지금 명령 1건 뒤 멈춤.
- 자동 점호: 게임이 켜져 있고 로그아웃·팝업이 아니고 일이 없으면 마지막 점호 1시간 뒤, 그리고 05:40~06:00에 하루 한 번(노동 중이어도).
- 감독관 팝업 추정: 실행기의 커넥터 사용 시간 합(20분 넘게 쉬면 다시 셈)을 설정 '감독관 팝업 한도(분)'에서 뺀 값. 다른 Claude 창에서 쓴 시간은 못 셈.
- 마비노기 CLAUDE.md '막히면' 줄 끝에 "앱 실행 땐 알림·질문 대신 결과에 이유 한 줄"만 합침.

## 남은 확인 거리

- 내비서 `apps-script/Code.js` 로컬 미커밋 변경은 다른 PC에서 이미 올린 커밋(f507488)과 같은 내용(10:06 clasp pull로 보임). 내비서 작업을 다시 할 때 정리 필요.
- 내비서 보안 검사(2026-12-15): XSS 구멍은 없음. 다만 공유 링크(?text=)가 확인 없이 자동 전송되는 문제와, 문자 본문으로 삭제·잔액 수정이 실행될 수 있는 프롬프트 주입 문제가 있음(수정은 사용자 확인 후).
