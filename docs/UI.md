# 모비노예 화면 명세 (1단계)

디자인 기준: `C:\Users\wanpy\Desktop\WANPYO\mabinogi_mobile_companion_app__1_.tsx` (제미나이 2차안).
**색·간격·글자 크기·1px 구분선·체크박스·버튼 모양 같은 다크 스타일과 화면 구성은 그대로 쓴다.** 고칠 점만 아래대로 바꾼다.

## 0. 공통

- React + Vite + TypeScript + Tailwind v4(@tailwindcss/vite) + vite-plugin-pwa + lucide-react + qrcode.
- 화면은 디자인의 '모바일' 배치 하나만 쓴다. 어떤 폭이든 가운데에 최대 420px 너비로, 높이는 화면 전체(100dvh). PC 작은 창(360px 안팎)에서도 같은 화면.
- 맨 위 시연용 막대(모바일/PC 전환, 상태 시뮬레이션)와 'PC 창모드 사이드바·게임 화면 자리' 프레임은 없앤다.
- 가짜 숫자·가짜 대화·setTimeout 시뮬레이션은 모두 없애고 서버 데이터(`docs/API.md`, `src/lib/types.ts`)로만 그린다. 값이 없으면 '–'.
- 글꼴: Pretendard (디자인과 같은 jsDelivr CSS). 화면 문구와 주석은 한국어.
- **보안 규칙(꼭 지킬 것)**
  - 서버·게임·Claude에서 온 글은 React 텍스트로만 넣는다. `dangerouslySetInnerHTML`, `innerHTML`, `outerHTML`, `insertAdjacentHTML`, `document.write`, `eval`, `new Function`, `setHTMLUnsafe`·`parseHTMLUnsafe`, `createContextualFragment`, `srcdoc`, `DOMParser`, `javascript:` 주소 금지. `scripts/check-safe-dom.mjs`가 src를 검사하고 `npm run build` 전에 실행되게 한다(발견 시 실패).
  - 링크(원격 화면)는 `https://`로 시작할 때만 연다. `window.open(url, '_blank', 'noopener,noreferrer')`.
  - localStorage 키는 모두 `mobinoye.` 접두사(내비서와 같은 주소를 쓰므로). `localStorage.clear()` 금지.
  - 배포용 index.html에 CSP 메타 태그: `default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline' https://cdn.jsdelivr.net; font-src https://cdn.jsdelivr.net data:; img-src 'self' data:; connect-src 'self' https://script.google.com https://script.googleusercontent.com; manifest-src 'self'; worker-src 'self'; base-uri 'self'; form-action 'none'; object-src 'none'` (빌드 때만 넣어서 개발 서버는 안 막히게).
  - 토큰은 화면에 그대로 보여주지 않는다(설정 화면에서는 앞 4자만).

## 1. 연결 (처음 실행)

- localStorage에 `mobinoye.apiUrl`, `mobinoye.token`이 없으면 연결 화면만 보인다.
  - 입력 1개: "연결 코드" (PC에서 `tools/connect-code.ps1`이 클립보드에 넣어준 `MBNY1.<base64url(JSON {u, t})>`). 붙여넣고 [연결하기].
  - "직접 입력" 접기 안에: 서버 주소(…/exec), 토큰 두 칸.
  - [연결하기] → `dashboard`로 확인 → 성공하면 저장. `forbidden`이면 "토큰이 맞지 않아요", `no_token_config`면 "서버에 토큰 설정이 없어요".
  - 주소는 `https://script.google.com/macros/s/`로 시작해야 한다.
- 폰 연결: 주소창 해시 `#pair=<코드>&u=<서버주소(encodeURIComponent)>`로 열리면 **읽자마자 `history.replaceState`로 해시를 지우고**, `pairClaim`(토큰 없이)으로 토큰을 받아 저장한다. 실패하면 "연결 코드가 만료됐어요. PC에서 QR을 다시 띄워 주세요."
- 개발용 가짜 서버: `import.meta.env.DEV`이고 서버 주소가 `mock`이면 `src/lib/mock.ts`가 응답한다(메모리 상태, 지연 300ms). 배포 빌드에는 들어가지 않게(동적 import + DEV 조건).

## 2. 서버 통신 (`src/lib/api.ts`)

- `fetch(url, { method: 'POST', headers: { 'Content-Type': 'text/plain;charset=utf-8' }, body: JSON.stringify({ token, action, ...args }), redirect: 'follow' })`, 20초 시간 제한.
- `ok:false`면 `ApiError(code, message)`. `forbidden`이면 저장된 토큰을 지우지 말고 연결 화면을 다시 띄운다(입력값은 채워 둠).
- 서버 시각 보정: `dashboard` 응답의 `serverNow`와 요청 중간 시각의 차이를 `offset`으로 저장. 화면의 '지금'은 항상 `Date.now() + offset`.
- 캐시: 마지막 dashboard를 `mobinoye.cache.dashboard`에 저장하고, 시작할 때 먼저 그린다. 받기 실패 시 상단에 작은 회색 줄 "오프라인 · HH:MM 저장본".
- 새로고침: 화면이 보일 때 30초마다, 가려지면 5분마다. 지시가 `대기` 중이면 2초, 점호·수거·채집·명령창·퇴근이 `진행` 중이면 3초, 노동·교환 준비가 `진행` 중이면 10초마다. `visibilitychange`로 보이게 되면 바로 한 번. 변경 요청 직후에도 한 번.
- 체크·항목 변경은 화면에 먼저 반영(낙관적)하고, 실패하면 되돌리고 토스트.

## 3. 홈 화면 (디자인 renderMainHome 기준)

### 헤더
- 제목 `마비 숙제` → **`모비노예`**. 오른쪽에 설정 아이콘 버튼(Settings, 44px).
- `초기화까지 H시간 M분` → **`할당량 마감까지 H시간 M분`** (다음 일일 초기화까지, 서버 시각 기준, 15초마다 갱신).
- 날짜: 게임일 기준 `12월 15일 화요일` (`gameDayLabel`).
- `마지막 확인 15:20 · 1시간마다 자동 확인` → **`마지막 점호 HH:MM · 1시간마다 자동 점호`** (pc.lastRollCallOk, 없으면 `마지막 점호 –`).

### 알림 배너 (디자인 renderAlertBanner 모양, 한 번에 가장 중요한 하나)
우선순위 순서:
1. 결근: `pc.lastReport`가 없거나 지금-lastReport > 3분 → 빨강, WifiOff 아이콘, 제목 **`결근: 집 PC 응답 없음`**, 설명 "PC가 꺼져 있거나 실행기가 멈췄어요. 지시는 대기열에 남았다가 PC가 돌아오면 실행돼요."
2. 로그아웃: `pc.connector === '로그아웃'` → 주황, 제목 **`로그아웃: 원격 화면에서 로그인 필요`**, 설명 "다시 로그인할 때까지 자동 점호는 쉬어요.", [원격 화면 열기] 버튼.
3. 감독관: `pc.connector === '팝업'` → 주황, AlertTriangle, 제목 **`감독관 등장: 팝업 확인 필요`**, 설명 "게임 화면의 확인 팝업을 누른 뒤 [눌렀어요]를 눌러 주세요. 노동은 기다렸다가 이어서 해요.", [원격 화면 열기]·[눌렀어요] 버튼 나란히. [눌렀어요]는 `팝업확인` 지시를 넣고 '보냈어요'로 바뀜(PC가 받으면 연결 상태가 정상이 되어 배너가 사라짐).
4. 미점호: 한국시간이 `settings.rollCallAlertHour`(기본 22)시 ~ 다음 06시 사이이고, 오늘 항목 중 완료 아닌 것이 있고, `pc.lastRollCallOk`가 없거나 1시간 넘게 지났으면 → 주황, Clock, 제목 **`아직 점호 안 했어요`**, 설명 "초기화 전에 남은 노동을 확인해 주세요."
5. 끝: 오늘 항목이 1개 이상이고 모두 완료 → 초록 왼쪽 선, Check 아이콘, 제목 **`오늘 노동 끝! 퇴근하세요`**, X로 닫으면 그 게임일 동안 다시 안 뜸(`mobinoye.doneDismissed` = dayKey).

### 대리 출근 (집 PC) 블록 (디자인 '집 PC 상태' 블록)
- 첫 줄 왼쪽: 상태 점 + **`대리 출근 (집 PC) · <상태>`**. 상태 문구: 결근이면 `결근`, 아니면 gameRunning=false면 `게임 꺼짐`, connector 로그아웃→`로그아웃`, 팝업→`감독관 대기`, 끊김→`커넥터 끊김`, 그 밖엔 **`출근 중`**. 점 색: 결근 빨강, 로그아웃·팝업·끊김·게임 꺼짐 주황, 출근 중 초록.
- 첫 줄 오른쪽: `실행기 응답 HH:MM` (lastReport, 결근이면 `마지막 응답 HH:MM` 또는 `응답 기록 없음`).
- 진행 줄: 진행 중 명령(status 진행)이 있으면 `<종류 문구> · <pc.progress 또는 명령 progress>`, 진행도에 `N/M`이 있으면 그 숫자를 오른쪽에 크게 + 3px 막대. 없으면 `쉬는 중`과 빈 막대.
- 그 아래 왼쪽: **`감독관 확인까지 약 N분`** (popupMinutes 없으면 `감독관 확인까지 –`). 오른쪽: 대기/진행 중 명령이 있으면 `<문구> · 대기 중`/`진행 중`, 없으면 **`대기 중인 지시 없음`**.
- 노동·교환 준비 중이면 `<pc.planNow> → 다음: <pc.planNext>` 한 줄(작은 회색, 지금 하는 일만 흰색). `pc.blocked`가 있으면 줄마다 주황 `막힌 일: 호박 수프 (요리 레벨 부족)`.
- 최근 명령 상태 줄(디자인의 activeCommand 줄): 가장 최근 명령이 10분 안에 만들어졌거나 대기·진행 중이면 보여줌. 실패면 빨강 + result(예 "실패: 팝업 확인 필요"), X로 숨김(그 명령 id를 기억).
- 버튼: 윗줄 2칸 **`원격 화면 열기`** (원격 모달), **`점호`** (command kind 점호) / 아랫줄 3칸 **`노동 시작`** (kind 노동), **`교환 준비`** (kind 준비: 교환 준비물 부족분만 채움), **`퇴근`** (kind 퇴근). 누르면 토스트 "지시를 넣었어요. PC가 가져가면 시작해요." 진행 중인 노동·교환 준비가 있으면 그 버튼을 디자인의 '켜짐' 스타일로.
- 결근이어도 버튼은 누를 수 있다(대기열에 남음).

### 오늘의 노동 / 이번 주 노동 (디자인 renderTaskRow)
- 섹션 머리: `오늘` → **`오늘의 노동`** `완료수/전체` + `매일 06:00 초기화`; `이번 주` → **`이번 주 노동`** + `매주 월 06:00 초기화`.
- 머리를 누르면 접기·펴기(접혀도 `완료수/전체`는 보임). 기기마다 기억(`mobinoye.collapse.daily` / `.weekly` / `.store`). 그 칸 항목을 다 하면 저절로 접힘.
- 마을별로 묶음: 마을 없는 항목이 먼저, 그다음 마을 이름 작은 머리 + 그 마을 항목(항목 순서 그대로). 장소(대장간·잡화점 등)가 있으면 제목 옆에 작은 회색 칩.
- 줄 종류
  - 미션 줄 (autoKey가 `mission:`로 시작): 오른쪽 숫자 = auto.progress(없으면 `–`), 숫자 밑에 얇은(2px) 진행 막대, 숫자 옆에 작은 체크 버튼(누르는 영역 44px, op done/undo, 이름 `완료로 표시`/`완료 표시 해제`). 설명 문장·따로 줄 차지하는 버튼은 없음. 숫자는 클릭으로 안 바뀜.
  - 검수 필요 줄 (보이는 상태 `검수 필요`): 디자인 '확인 필요' 모양, 설명 줄에 auto.memo(이유 한 줄). 버튼 2개 **`검수 통과`**(approve) / **`안 했어요`**(reject).
  - 그 밖: 누르면 완료↔해제 (op done/undo).
- 오른쪽 작은 글자(디자인의 source): 검수 필요면 **`검수 필요`**, manual 있으면 구분이 자동이면 **`직접 표시`**(자동 판정은 그대로 연결됨) 직접이면 **`손노동`**, 아니면 auto 있으면 `자동`, 둘 다 없으면 구분이 직접이면 `손노동` 아니면 `자동`.
- 교환·구매 항목(prep.items에 있음)은 완료 전이면 설명 밑에 작게 **`준비됨`**(초록) 또는 **`부족: 야채볶음 2`**(주황, 2개까지 + `외 N`). 모르면(가방 못 읽음·가격 모름) 안 보임.
- 섹션 맨 아래 `+ 항목 추가 · 편집` 버튼은 이번 주 노동 아래 하나(디자인과 같음).

### 곳간·공방 (디자인 '재료 · 가공')
- 머리: **`곳간·공방`** + `준비된 줄/전체`(부족 0인 줄 + 골드), 오른쪽 `가방 N%`(살 게 있으면 그 앞에 주황 `사다 주세요 N`). 머리를 누르면 접기·펴기, 다 준비되면 저절로 접힘.
- 맨 위: 가방 N% 숫자와 4px 막대만(경고 색 없음).
- 표 `교환 준비물 | 필요 | 가방 | 부족` (dashboard.prep.rows): 필요 = 1회 재료 수 × 이번 기간에 남은 교환 횟수, 가방 = 가방(창고 뺀) 개수, 부족은 주황/0이면 초록. 커넥터로 못 만드는 요리는 이름 밑에 `직접 요리 필요`.
- 골드 줄: 골드 구매 합계 / 가진 골드 / 부족(가격 모름이 있으면 `가격 모름 N건 빼고`).
- 그 아래 회색 작게 `HH:MM 점호 기준 · 창고는 세지 않아요`.
- `사다 주세요` 칸(dashboard.pc.buy, 실행기가 계산. 접혀 있어도 살 게 있으면 보임): 머리 `사다 주세요` + 주황 `N개 남음`/초록 `다 챙겼어요`. 줄마다 `이름 N개`(살 개수 = 이번 주 남은 교환에 필요한 양 − 가방) + 회색 작게 `가든 샐러드에 써요 · 상점 · 개당 N골드 (합계)`(상점·가격은 상점표에 있는 것만). 오른쪽: [샀어요](이번 주만) → `✓ 샀어요 · 되돌리기`, 가방에 들어오면 `✓ 가방에 있음`(이름 옆 `가방 n/필요`, 하루 뒤 빠짐). 순서: 살 것 → 샀어요 → 가방에 있음. 아래 회색 작게 `이번 주 남은 교환 기준 · 가방에 들어오면 자동 체크 · 창고는 세지 않아요`. 살 게 새로 생기면 한 번 알림(앱을 보고 있으면 토스트, 다른 창이면 Windows 알림, 이 기기에서 처음 켤 때는 안 알림).
- 가공: `가공 완료 N건` / `가공 완료 없음`, 버튼 `받기`(kind 수거, text '가공품 수거'), 0건이면 비활성 `완료`. 접혀 있어도 받을 게 있으면 이 줄은 보임.

### 하단 고정 바
- `Claude에게 시키기` → **`Claude에게 떠넘기기`**.

## 4. Claude에게 떠넘기기 화면 (디자인 renderClaudeScreen)
- 위: `숙제로 돌아가기` → `돌아가기`. 제목 **`Claude에게 떠넘기기`**, 오른쪽 상태 점 + `집 PC · 출근 중` 등(홈과 같은 상태 문구) + 진행도.
- 빠른 지시 칩: **`점호`**(점호) **`노동 시작`**(노동) **`노동 계획`**(자유, 글 '노동 계획 보여줘': 실행 없이 할 일 목록만) **`교환 준비`**(준비) **`통나무 100개 캐와`**(채집) **`가공품 수거`**(수거) **`퇴근`**(퇴근).
- 대화: dashboard.commands를 시간순으로. 명령 하나 = '나' 줄(text, 만든 시각) + 'Claude' 줄(상태 글자 + 내용). 출처가 `자동`이면 '나' 대신 `자동`으로 표시.
  - Claude 줄 내용: result가 있으면 result, 진행이면 progress 또는 "하는 중이에요.", 대기면 "대기열에 넣었어요. PC가 가져가면 시작해요.", 취소면 "취소했어요." (짧은 보고체)
  - 대기 중인 명령에는 작은 `취소` 버튼(commandCancel).
- 입력창 예시: **`예) 통나무 100개 캐와`**. 보내면 kind `자유`, source `명령창`. 빈 글·500자 초과는 막음.
- 잠금 안내 문구는 그대로: "커넥터 작업만 하도록 잠겨 있어요. 파일이나 다른 프로그램은 못 건드려요."

## 5. 모달

### 원격 화면 열기
- 디자인 모양. 설명 "커넥터는 게임 화면을 보내주지 않아요. 화면을 직접 보려면 원격 앱을 열어주세요."
- 버튼 하나: `<settings.remoteName> 열기` → settings.remoteUrl (https만). Parsec 버튼은 없앤다. 아래 작게 "링크는 설정에서 바꿀 수 있어요."

### 항목 추가 · 편집 (디자인 manage 모달)
- 목록 탭: 오늘의 노동 → 이번 주 노동 순, 각 줄에 **위/아래 버튼**(ChevronUp/ChevronDown, 44px, 같은 주기 안에서만 이동 → itemReorder), 수정, 삭제.
- 삭제: 바로 목록에서 빼고 화면 아래 토스트 `'제목' 항목을 지웠어요` + **[되돌리기]** 버튼을 5초 보여줌 → 누르면 itemRestore.
- 폼: 제목, 보조 설명, 주기(매일/매주 — 화면 표기는 '오늘의 노동'/'이번 주 노동'), 구분(손노동=직접/자동), 구분이 자동일 때만 '자동 확인' 선택(`AUTO_KEYS`), 마을(20자), 장소(대장간·잡화점 등, 20자), 교환·구매(여러 줄 글: 한 줄에 교환 하나, `이름 개수`를 쉼표로 함께, `|`는 또는, `골드 N`/`골드 ?`, 끝의 `×N`은 기간당 횟수; 트레이시·말콤·코너는 설정 값을 써서 안 보임). 수정해도 **원래 자리 유지**(서버가 처리). 목록 줄 설명에 마을도 보임.

### 설정 (새로 추가, 디자인 모달 스타일)
- 원격 화면: 앱 이름, 링크(https만, 아니면 저장 막고 안내).
- 물물교환·상점 수량/가격: 트레이시 생가죽(하루 횟수, 통나무 개수), 트레이시 상급(하루 횟수, 통나무 개수), 말콤(개수, 골드), 코너(개수, 골드), 골드 허용 오차. 숫자 입력.
- 점호 알림 시작 시각(시).
- 노동 기준(여러 줄 글, 한 줄에 하나, 고친 칸만 보냄, 잘못되면 '제작표 3번째 줄: …' 안내): 교환 물품 제작표(`물품[#번호] | 방법 | 재료 a 2, b 3 | N개씩`), 기본 재료 보유량(`통나무 20~40`, 최대 생략 시 최소×2), 후반 재료 목표(`특급 목재 20`), 레벨업 표(`스킬 | 방법 | 대상 | 횟수`), 레벨업 먼저 할 스킬(한 줄 글, 쉼표로, 비우면 서버에 '없음'), 사다 주세요 상점표(`이름 | 상점 | 가격`, 아는 칸만), 막힌 일 쉬는 시간(시간), 자동 낚시 시간(분). 변환은 `web/src/lib/laborText.ts`.
- 폰 연결: [QR 만들기] → pairStart → `qrcode`로 `<origin><base>#pair=<code>&u=<encodeURIComponent(apiUrl)>`를 그려 `<img src=dataURL>`로 보여줌, 남은 시간 표시. 안내 "폰 카메라로 찍고 Chrome으로 여세요. 5분 동안 한 번만 쓸 수 있어요."
- 연결 정보: 서버 주소 앞부분만, 토큰 앞 4자만. [연결 끊기](이 기기에서만 지움, 확인 후).
- 저장 → settingsSave.

## 6. PWA
- `base: '/mobinoye/'`. manifest: name/short_name `모비노예`, `id: '/mobinoye/'`, `scope: '/mobinoye/'`, `start_url: '/mobinoye/'`, display `standalone`, theme/background `#0B0C0E`, lang `ko`, 아이콘 `icons/icon-192.png`, `icons/icon-512.png`, `icons/maskable-512.png`(purpose maskable).
- `registerType: 'autoUpdate'`, `injectRegister: false`, main.tsx에서 `virtual:pwa-register`의 `registerSW({ immediate: true, onRegisteredSW(url, r) { 1시간마다와 보이게 될 때 r.update() } })`. 모달이 열려 있지 않을 때만 새 버전으로 새로고침.
- Workbox: 앱 파일만 precache. 서버 요청(script.google.com)은 캐시하지 않는다(runtimeCaching 넣지 않음). `cleanupOutdatedCaches: true`.

## 7. 그 밖
- 토스트: 디자인 모양, 3.2초. 되돌리기 토스트는 버튼 포함 5초.
- 모든 버튼 최소 44px.
- 아이콘 파일은 `tools/make-icons.mjs`(Edge headless로 SVG→PNG)로 만든다: 어두운 배경 #0B0C0E 둥근 사각형, 초록 #34D399 체크 표시와 흰 글자 '모'.
