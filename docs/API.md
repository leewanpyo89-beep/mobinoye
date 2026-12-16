# 모비노예 서버 API 약속

서버는 Google Apps Script 웹앱(새 스프레드시트에 붙은 스크립트)이다. 화면(web/)과 실행기(runner/)가 이 문서를 기준으로 맞춘다.
이 문서를 바꾸면 apps-script/와 web/src/lib/types.ts를 함께 바꾼다.

## 1. 요청과 응답

- `POST <웹앱 주소>` 한 가지만 쓴다. `Content-Type: text/plain;charset=utf-8` (CORS 사전 요청을 피하려고), 본문은 JSON 문자열.
- 본문: `{ "token": "<SECRET_TOKEN>", "action": "<이름>", ...인자 }`
- 성공: `{ "ok": true, ...결과, "ms": <서버 안에서 걸린 시간(ms)> }`
- 실패: `{ "ok": false, "error": "<코드>", "message": "<한국어 한 줄>", "ms": <ms> }`
- `ms`는 느린 곳을 찾는 데만 쓴다(실행기 기록의 `서버 안 N초`). 화면은 안 쓴다.
- 요청에 `"timing": true`를 넣으면(토큰이 맞을 때만) 응답 `timing`에 단계별 ms(`잠금`, `탭 찾기`, `읽기 <탭>`, `캐시 읽기` 등)와 읽은 줄 수(`줄 <탭>`)를 준다. 데이터는 안 들어 있다. 화면·실행기는 안 쓴다.

| error | 뜻 | 화면 처리 |
|---|---|---|
| `forbidden` | 토큰 불일치 | 연결 화면을 다시 띄움 |
| `no_token_config` | 서버 스크립트 속성 SECRET_TOKEN이 비어 있음(모든 요청 거절) | "서버에 토큰 설정이 없어요" |
| `bad_request` | 인자 형식 오류 | 토스트 |
| `not_found` | 해당 id 없음 | 토스트 + 새로고침 |
| `stale_period` | 지난 기간에 체크하려 함 | 새로고침 |
| `busy` | 잠금 대기 10초 초과 | 잠시 뒤 다시 |
| `rate_limited` | 폰 연결 코드 시도 너무 많음 | 토스트 |
| `server_error` | 그 밖의 예외 | 토스트 |

- `doGet`은 데이터 없이 `모비노예 서버가 켜져 있어요` 글자만 돌려준다(배포 확인용).
- 쓰기 요청은 `LockService.getScriptLock()`을 10초 기다리고, 못 잡으면 `busy`.
- 빠르게(시트에서 탭 하나 읽기가 0.2초쯤이라 횟수를 줄인다): 한 요청 안에서는 같은 탭을 한 번만 읽고(탭 하나를 호출 한 번으로), 쓰기 요청은 필요한 표를 먼저 다 읽은 뒤 끝에 몰아서 쓴다. 계속 길어지는 탭(기준값 작업분·재료)에 줄을 붙일 때는 머리글만 읽는다.
- 표 캐시(요청 사이, `apps-script/TableCache.js`): 항목·설정·체크·PC상태·명령 탭은 잠금 밖에서 읽기만 할 때 CacheService에서 꺼낸다(새로고침은 캐시 호출 한 번). 재료 탭은 '마지막 재료' 값 하나만 둔다(접수 준비물처럼 잠금 안에서도 꺼냄). 탭마다 버전이 있어 지금 버전의 값만 쓴다: 읽는 쪽은 버전을 먼저 보고(없으면 정하고) 시트를 읽은 뒤 그 버전을 붙여 넣고, 쓰기 요청은 저장(flush)한 뒤 쓴 탭의 버전을 바꾸며 새 값을 넣는다. 그래서 앱·실행기로 바뀐 건 바로 보인다. 쓰기 요청은 표를 늘 시트에서 읽는다. 시트를 손으로 고치면 단순 트리거 `onEdit`이 그 탭 캐시를 버린다. 줄 삽입·삭제나 다른 프로그램으로 고친 것은 onEdit이 안 와서 늦어도 5분(캐시 유지 시간) 뒤에 보인다. 값이 크면 25000자씩 8조각까지 나눠 넣고, 넘으면 그 탭은 시트에서 읽는다.
- 토큰 비교는 길이와 상관없이 끝까지 비교한다(시간차 공격 방지).
- 응답과 오류 메시지에 토큰, 시트 ID, 배포 ID를 넣지 않는다.

## 2. 값 사전 (시트·API 공통, 한국어 그대로 쓴다)

| 이름 | 값 |
|---|---|
| 주기 Cycle | `매일` `매주` |
| 구분 Kind | `자동` `직접` |
| 체크 상태 CheckStatus | `완료` `검수 필요` `안 함` |
| 명령 상태 CmdStatus | `대기` `진행` `완료` `실패` `취소` |
| 명령 종류 CmdKind | `점호` `노동` `퇴근` `수거` `채집` `자유` `준비`(교환 준비) `팝업확인`(앱의 [눌렀어요]) `야근`(야근 걸기) |
| 명령 출처 CmdSource | `버튼` `명령창` `자동` |
| 커넥터 상태 Connector | `정상` `팝업` `끊김` `로그아웃` `알 수 없음` |

- 시각은 API에서 항상 epoch 밀리초 숫자(없으면 `null`). 시트에는 `yyyy-MM-dd HH:mm:ss`(한국시간) 글자로 쓴다.
- 기간키: 매일 `D2026-12-15`, 매주 `W2026-12-14` (계산은 Period.js / period.ts, 06:00 한국시간 기준).

## 3. 자료 모양 (types.ts와 같음)

```ts
Item = { id: string; title: string; desc: string; cycle: Cycle; kind: Kind; autoKey: string; order: number;
         town: string;                            // NPC가 있는 마을(빈칸 가능). 화면은 마을별로 묶음
         place: string;                           // 마을 안 장소(대장간·잡화점 등, 빈칸 가능, 20자)
         trades: Trade[] }                        // 교환·구매 정보(트레이시·말콤·코너는 빈 목록: 설정 값으로 계산)
Trade = { options: { name: string; qty: number }[][];   // 대신 낼 수 있는 재료 묶음('또는'), 비어 있으면 골드만
          gold: number|null;                     // 1회 골드(0 없음, null 가격 모름)
          times: number }                        // 기간(하루·한 주)당 횟수
CheckState = {
  auto?:   { status: CheckStatus; progress: string; memo: string; at: number }   // 자동 확인 결과. progress 예 '5/7'
  manual?: { status: CheckStatus; at: number }                                    // 손노동(직접) 표시
}
// 보이는 상태 = manual?.status ?? auto?.status ?? '안 함'
PcState = {
  lastReport: number|null; gameRunning: boolean|null; connector: Connector;
  currentCmdId: string; progress: string;          // 예 '경갑 제작 12/30'
  lastRollCall: number|null; lastRollCallOk: number|null;   // 마지막 점호 시도 / 마지막 성공
  popupMinutes: number|null;                        // 감독관 확인까지 추정(분)
  runnerStart: number|null; lastError: string;
  manualCook: string[]                              // 커넥터로 못 만드는 요리(곳간에 '직접 요리 필요')
  planNow: string; planNext: string                 // 노동: 지금 하는 일 / 다음 할 일 (각 60자)
  blocked: string[]                                 // 노동: 막혀서 쉬는 일 '호박 수프 (요리 레벨 부족)' (5개)
  buy: { name, need, bag, buy, for: string[] }[]    // 사다 주세요(20줄): 이번 주 남은 교환에 필요한 양 / 가방 / 살 개수(= 필요 − 가방, 0이면 가방에 있음) / 어디에 쓰는지(4개, 그대로 교환하면 '교환'). 채집 도구가 필요하면 '곤충 채집 도구'(필요 1, 어디에 = 채집물) 줄도
  bought: string[]                                  // 이번 주에 [샀어요]를 누른 이름
  workshop: { fac, slots, total, done, busy, end, visitAt }[]  // 가공 시설(12줄): 칸 수 / 지금 작업 수(끝났는데 안 받은 것 포함) / 끝난 수 / 가공 중인 것 / 다 끝나는 시각(ms) / 노동이 다음에 들르는 시각(ms, 노동 중일 때만)
}
Command = { id: string; text: string; kind: CmdKind; source: CmdSource; status: CmdStatus;
            result: string; progress: string; createdAt: number; startedAt: number|null; endedAt: number|null }
Materials = { at: number; dayKey: string; logs: number; hide: number; fineHide: number; fineHidePlus: number;
              gold: number; bagWeight: number; bagMax: number; alteringDone: number;
              bagItems: { [이름]: 가방 개수 } | null } | null   // 교환 준비물의 가방(창고 뺀) 개수. 못 읽었으면 null
Settings = {
  remoteName: string; remoteUrl: string;            // 원격 화면 앱 이름·링크 (https만)
  rollCallAlertHour: number;                        // '아직 점호 안 했어요' 시작 시각(기본 22)
  popupLimitMin: number;                            // 감독관 팝업 추정 한도(기본 60)
  tracyHideLimit: number; tracyHideLogs: number;    // 트레이시 생가죽 교환: 하루 10회, 통나무 1개씩
  tracyFineLimit: number; tracyFineLogs: number;    // 트레이시 상급 생가죽 교환: 하루 10회, 통나무 10개씩
  malcolmQty: number; malcolmGold: number;          // 말콤 생가죽 30개, 7,500골드
  connorQty: number; connorGold: number;            // 코너 상급 생가죽+ 30개, 18,000골드
  goldTolerance: number;                            // 골드 검산 허용 오차(기본 5,000)
  nameLogs: string; nameHide: string; nameFineHide: string; nameFineHidePlus: string;  // 게임 표시 이름
  modelRollCall: string; modelCollect: string; modelLabor: string; modelChat: string   // 실행기가 쓸 모델(노동 기본 haiku)
  laborBlockHours: number                           // 막힌 일을 쉬는 시간(1~48, 기본 3)
  laborLevelKeep: number                            // 레벨업 결과물 최대(1~999개, 기본 20): 레벨업으로 만든 것이 가방에 이보다 많으면(이번 주 교환에 쓸 양은 빼고) 그 레시피는 쉼
  laborBagMax: number                               // 가방 정리 기준(50~100%, 기본 85): 가방이 이만큼 차면 노동이 레벨업·기본 재료 채집을 쉬고(교환·미션 부족분만 캠) PC 알림, 앱 곳간에 '가방 정리 필요'
  laborLevelGather: number                          // 레벨업 채집 개수(5~100개, 기본 30): 채집 스킬 레벨업으로 한 번에 캘 개수
  laborUnitMin: number                              // 노동 한 단위(5~120분, 기본 20): 가공이 이보다 짧으면 다 끝난 뒤, 길면 마지막 작업이 시작할 때 들름
  laborFishMin: number                              // 자동 낚시를 켜고 기다리는 시간(1~60분, 기본 10)
  laborLevelFirst: string                           // 레벨업을 먼저 할 스킬(쉼표로 앞쪽부터, 100자, 기본 '중갑 제작, 경갑 제작', '없음'이면 레벨 낮은 순만)
  laborRecipes: { name; how: '요리'|'제작'|'가공'|'채집'|'낚시'|'직접'; makes; variant: number|null; inputs: {name, qty}[] }[]  // 교환 물품 제작표(80줄)
  laborBase: { name; min; max }[]                   // 기본 재료 최소·최대 보유량(40줄, max 기본 = min×2)
  laborLate: { name; target }[]                     // 후반 재료 목표 수량(60줄)
  laborLevel: { skill; how; name; variant: number|null; count: 1~20 }[]   // 레벨업 표(40줄, 스킬마다 하나)
  buyShops: { name; shop: string; price: number|null }[]   // 사다 주세요 상점표(40줄, 상점 40자·가격(골드) 중 하나는 있어야)
}
// 노동 목록 설정은 설정 탭에 JSON 글자로 저장한다. settingsSave는 배열(또는 JSON 글자)을 받아 줄마다 검사하고,
// 잘못되면 '교환 물품 제작표 2번째 줄: …'처럼 알려 준다. 시트 글자가 망가졌으면 빈 목록으로 읽는다.
Dashboard = {
  serverNow: number; dayKey: string; weekKey: string; nextDailyReset: number; nextWeeklyReset: number;
  items: Item[];                         // 삭제 안 된 것, cycle별 order 오름차순
  checks: { [itemId: string]: CheckState };   // 각 항목의 '현재 기간' 체크만 (매일→dayKey, 매주→weekKey)
  pc: PcState; commands: Command[];      // 최근 30개, createdAt 오름차순
  materials: Materials; settings: Settings;
  prep: Prep                             // 교환 준비물(Needs.js)
}
Prep = {
  rows: { name, need, bag: number|null, short: number|null, manualCook: boolean }[];  // 필요 / 가방 / 부족
  gold: { need: number; have: number|null; unknown: number };   // 골드 구매 합계, 가진 골드, 가격 모름 건수
  items: { [itemId]: { ready: boolean|null; short: { name, qty }[]; goldShort: number; goldUnknown: boolean } };
  names: string[]                        // 점호·노동이 가방 개수를 읽을 이름
  week: { name, need }[]                 // 이번 주 남은 교환에 필요한 양(사다 주세요용, 아래)
}
```

### 교환 준비물 계산 (apps-script/Needs.js)

- 필요 수 = 1회 재료 수 × 이번 기간에 남은 횟수. 남은 횟수: 완료면 0, 트레이시는 자동 진행도 'n/한도'만큼 뺌(직접 표시가 있으면 전체), 그 밖은 전체.
- 트레이시 = 통나무(설정 이름) × 설정 개수 × 한도, 말콤·코너 = 설정 골드 1회.
- 가방(inventory) 개수만 센다. 창고는 없는 셈.
- 여러 항목이 같은 재료를 쓰면 화면 순서(매일→매주, 순서)대로 가방 수량을 나눠 항목별 준비됨/부족을 정한다.
- '또는'이 있으면 남은 가방 수량으로 다 되는 첫 묶음, 없으면 첫 묶음.
- 준비됨(ready): 재료·골드가 다 있으면 true, 하나라도 모자라면 false, 가방을 아직 못 읽었거나 가격 모름이 섞이면 null.
- 이번 주 필요 수(`week`) = 1회 재료 수 × (이번 기간에 남은 횟수 + 일일 교환은 주간 초기화까지 남은 날 수 × 하루 횟수). '또는'은 첫 묶음 기준.

### 사다 주세요 (runner/lib/plan.mjs buyList)

- 실행기가 가방 전체를 읽을 때(노동 묶음·'노동 계획' 미리보기)마다 `prep.week`에서 제작표를 따라 내려가며 센다. 가방에 있는 만큼 빼고 모자란 만큼만 재료로 내려가고, 제작표가 `직접`인데 요리가 아닌 재료(셀러리·식용유 등)만 모은다. 채집·낚시 재료와 직접 요리('직접 요리 필요')는 빠진다.
- 레벨업 재료도 같은 방식으로 센다(교환 다음): 먼저 할 스킬 전부와 그다음 스킬 2개의 레벨업 한 번 분량(레벨업 표 횟수). 만들 물건이 가방에 있어도 재료부터 세고, 어디에 = '중갑 제작 레벨업'. 교환에도 쓰는 재료는 한 줄로 합친다.
- 레벨업 재료인데 제작표·가공 목록·채집 목록·레시피 어디에도 없는 것은 다음 묶음의 제작표 찾기에서 이름마다 하루에 한 번 찾아본다. 캘 수도 만들 수도 없으면 `직접`으로 적혀 사다 주세요에 올라가고, 제작이면 레시피가 적힌다(가공으로 나오면 적지 않음: 가공은 가공 목록·공방표로 계산).
- 살 개수 = 이번 주 필요 − 가방. 처음부터 가방에 넉넉한 재료는 넣지 않고, 모자랐다가 가방에 들어온 재료는 하루 동안 '가방에 있음'(자동 체크)으로 남긴다. 점호 때도 살 게 있는 재료(8개까지)의 가방 개수를 같이 읽어 고친다.
- [샀어요](`buyCheck`)는 이번 주에만 유효하다(창고에 넣었을 때 등). 앱은 살 게 새로 생기면 이 기기에서 한 번 알린다.

### 자동키 (autoKey)

| 자동키 | 뜻 |
|---|---|
| `mission:daily` / `mission:weekly` | 일일·주간 미션 진행도 (progress에 '완료 수/전체') |
| `barter:tracy_hide` | 트레이시 생가죽 교환 |
| `barter:tracy_fine` | 트레이시 상급 생가죽 교환 |
| `shop:malcolm_hide` | 말콤 생가죽 구매 |
| `shop:connor_fineplus` | 코너 상급 생가죽+ 구매 |
| `growth:abyss` / `growth:raid` | 성장 가이드(어비스·레이드). 게임 Target 이름과의 매핑은 2단계에서 확정 |
| `''` | 자동 확인 없음 (손노동 항목) |

## 4. 화면용 action

| action | 인자 | 결과 | 동작 |
|---|---|---|---|
| `dashboard` | – | `Dashboard` 필드 전부 | 시트는 읽기만. 캐시에 2분짜리 '앱 열림' 표시(아래 `runnerPoll`의 `appActive`) |
| `check` | `itemId`, `periodKey`, `op` | `{ check: CheckState }` | 아래 표 |
| `itemSave` | `item: { id?, title, desc, cycle, kind, autoKey, town?, place?, trades? }` | `{ item }` | id 없으면 새로 만듦(그 주기 맨 끝). 있으면 고침: 주기가 같으면 순서 유지, 주기가 바뀌면 새 주기 맨 끝 |
| `itemDelete` | `id` | `{}` | 삭제됨 칸에 시각 기록(되돌리기 가능) |
| `itemRestore` | `id` | `{ item }` | 삭제됨 칸 비움 |
| `itemReorder` | `cycle`, `ids: string[]` | `{}` | ids 순서대로 order 0,1,2… 다시 매김. 목록에 없는 항목은 뒤로 |
| `command` | `id`(앱이 만든 uuid), `kind`, `text`, `source` | `{ command }` | 명령 탭에 `대기`로 추가('앱 열림' 표시도). 같은 id가 있으면 그걸 돌려줌(두 번 눌러도 하나). `점호`·`수거`·`팝업확인`은 같은 종류가 `대기` 중이면 새로 만들지 않고 그걸 돌려줌. `퇴근`을 넣으면 `대기` 중인 `노동`·`채집`은 `취소`(결과 '퇴근으로 취소됐어요.'). text는 500자까지 |
| `commandCancel` | `id` | `{ command }` | `대기`일 때만 `취소`로. 아니면 그대로 돌려줌 |
| `settingsSave` | `settings: Partial<Settings>` | `{ settings }` | 아는 키만, 숫자는 숫자로. remoteUrl은 `https://`만 허용(아니면 bad_request) |
| `buyCheck` | `name`(40자), `done: boolean` | `{ bought: string[] }` | 사다 주세요 [샀어요] 표시(true)·취소(false). PC상태 `샀어요`에 { 이름: 주간키 }로 남기고 이번 주 것만 돌려준다(40개) |
| `pairStart` | – | `{ code, expiresAt }` | 폰 연결용 일회용 코드(8자, 5분) 발급 |
| `pairClaim` | `code` (**토큰 없이**) | `{ token }` | 코드가 맞으면 토큰을 주고 코드는 바로 지움. 실패가 10분에 20번 넘으면 `rate_limited` |

### check의 op

| op | 화면 버튼 | 결과 |
|---|---|---|
| `done` | 체크 / 완료로 표시 | manual = 완료 |
| `undo` | 체크 해제 / 완료 표시 해제 | 자동 결과가 완료면 manual = 안 함, 아니면 manual을 지움(자동 결과로 돌아감) |
| `approve` | 검수 통과 | manual = 완료 (자동 메모는 그대로 둠) |
| `reject` | 안 했어요 | manual = 안 함 |

- `periodKey`는 화면이 보고 있던 기간키. 현재 기간이거나 초기화 뒤 10분 안의 직전 기간만 받는다(아니면 `stale_period`).
- 자동 확인(2단계 실행기)은 auto 칸만 쓰고 manual은 절대 건드리지 않는다. 같은 기간에 auto가 이미 `완료`면 내리지 않는다.

## 5. 실행기용 action (집 PC runner/)

| action | 인자 | 결과 | 동작 |
|---|---|---|---|
| `runnerSync` | `runnerId`, `startedAt`, `claim`, `holding?: string[]`, `status: { gameRunning, connector, currentCmdId, progress, popupMinutes, lastError, manualCook?, planNow?, planNext?, blocked?, buy?, workshop? }` | `{ command: Command\|null, settings, serverNow, stopWaiting, memos: string[]\|null, prep: { names, need: {name, need}[], week: {name, need}[] }\|null }` | PC상태 탭에 상태 기록(마지막보고=서버 시각). `claim=true`(실행기가 다음 지시를 받을 수 있음)면 남아 있던 `진행` 지시는 `실패`로 닫고(단 `holding`에 있는 id = 실행기가 이어서 하는 노동은 그대로), `대기` 중 다음 지시를 `진행`으로 바꿔 돌려준다. `stopWaiting`: `퇴근`이 `대기` 중인지(실행 중인 작업을 멈추라는 신호). `memos`: 돌려준 지시가 `노동`·`준비`·`자유`면 메모 탭에서 사용 칸이 빈 최근 메모 40개. `prep`: 돌려준 지시가 `점호`·`노동`·`준비`·`자유`이거나 `holding`이 있으면 교환 준비물 이름·필요 수. `manualCook`(보냈을 때만)은 PC상태 `직접요리`에, `planNow`·`planNext`·`blocked`(보냈을 때만)는 `지금할일`·`다음할일`·`막힌일`(줄바꿈으로 나눔)에, `buy`(보냈을 때만, 20줄, 살 개수는 서버가 필요 − 가방으로 다시 셈)는 `사다주세요`(JSON)에, `workshop`(보냈을 때만, 12줄)은 `공방`(JSON)에 씀 |
| `runnerPoll` | 없음, 또는 `runnerSync` 인자 전부(`claim: true`) | `{ waiting, stopWaiting, appActive, sync? }` | 시트를 안 읽고 캐시만 봄(캐시에 없으면 시트로 셈). `waiting`: `대기` 지시가 있는지, `stopWaiting`: `퇴근`이 `대기` 중인지, `appActive`: 2분 안에 앱이 `dashboard`를 읽었거나 지시를 넣었는지(실행기는 이때 1.5초, 아니면 5초마다 확인). `runnerSync` 인자와 `claim: true`를 같이 보내면 `waiting`일 때 같은 요청에서 잠금을 잡고 `runnerSync`까지 해서 `sync`에 그 결과를 준다(접수 왕복 한 번 줄임). 대기 지시가 없으면 잠금 없이 끝남 |
| `runnerProgress` | `id`, `progress`(60자) | `{ command }` | 진행 중인 지시와 PC상태의 진행도 |
| `runnerResult` | `id`, `status`(`완료`\|`실패`), `result`(500자), `rollCall?` | `{ command, applied }` | `진행`인 지시만 끝냄. 점호 자료가 있으면 지시가 없어도 반영(아래). 마지막점호(시도)·마지막점호성공(읽은 시각) 기록 |
| `runnerEnqueueAuto` | `id` | `{ command, added }` | 출처 `자동` 점호 넣기. 점호가 `대기`·`진행` 중이면 안 넣음(실행기가 1시간마다·05:40) |
| `runnerWork` | `id`, `kind`, `startedAt`, `endedAt`, `before`, `after` (`{ items: {이름: 개수}, gold }`) | `{ recorded, delta }` | 실행기가 한 채집·가공·제작의 재료 차이(after−before)를 기준값 탭 `작업` 줄로 남김. 한쪽이라도 못 읽었거나 차이가 0이면 안 남김. 판정에서 이 차이를 뺀다 |
| `runnerMemo` | `id`, `memos: string[]`(10개, 각 200자) | `{ added }` | 노동·명령창 중 Claude가 쓴 `메모:` 줄을 메모 탭에 쌓음(같은 내용은 한 번). 사용 칸은 사용자가 CLAUDE.md에 합친 뒤 날짜를 적는 칸 |
| `runnerWorkshop` | `rows?: {kind, name, value}[]`(60줄, 이름 60자·값 200자), `want?: boolean` | `{ saved, rows: {kind, name, value, at}[]\|null }` | 공방표 탭에 실행기가 배운 가공 정보를 적음. `kind`는 `가공 재료`·`가공 시설`·`가공 시간`·`시설 칸`, 같은 종류·이름이면 값을 고침(같은 값은 안 씀, 탭은 400줄까지). `want`면 표 전체를 돌려줌(실행기가 처음 켜질 때 비어 있는 것만 채움). 값은 사람이 읽는 글: `철괴 3 + 숯 1 → 3개 · 가방 차이로 확인`, `금속 가공 시설`, `9000초 (2시간 30분)`, `8칸` |

- 지시 순서: 퇴근·야근·팝업확인 > 점호 > 수거·채집·자유 > 노동·준비, 같은 순위면 먼저 들어온 것. 퇴근·야근은 `대기` 중인 노동·채집·준비를 취소하고, `대기` 중이면 `stopWaiting`(하던 노동을 멈추라는 신호)이 켜진다. 야근엔 `prep`도 준다.
- 노동·교환 준비는 짧은 묶음으로 계속 돌고(실행기가 `holding`으로 붙잡음), 묶음 사이에 다른 지시를 먼저 한다. 퇴근이 오면 실행기가 하던 채집이면 바로 `stop_action`, 제작·가공은 지금 실행 중인 명령 1건이 끝나면 멈춘다. 퇴근 끝의 `stop_action`은 실행기가 켠 채집·자동 낚시가 돌 때만 보낸다(직접 켠 낚시·채집은 그대로).
- 야근 걸기(`야근`): 하던 노동을 멈추고(실행기가 켠 자동 낚시만 멈춤) 받기(들를 때가 아니어도 모든 시설) → 시설마다 긴 가공(`laborUnitMin`분보다 길고 시간을 아는 것: 교환 → 후반 재료)을 기상 시각(08:00 고정)까지 끝나는 만큼만 넣는다. 시설은 넣은 순서대로 하나씩 가공하므로 지금 작업이 다 끝나는 때부터 가공 시간을 더해 센다(상급 옷감+ 2시간 30분이면 23:00에 3건). 재료가 모자라면 그 재료 중 긴 가공으로 만드는 것(상급 옷감 등)만 넣는다. 채집·제작·레벨업·미션은 안 하고, 묶음 4개까지 하면 끝난다(결과: 넣은 가공). 밤엔 자동 점호만.
- 할 일은 실행기 코드(runner/lib/plan.mjs)가 정하고 Claude는 실행만 한다: 묶음마다 정해진 읽기 명령으로 가방·가공 현황·가공 목록·스킬·미션·골드를 읽고, 설정과 `prep.need`로 할 일 목록을 만들어, 가벼운 모델(modelLabor)이 그 명령만 글자 그대로 실행한다(감시 훅은 그 목록만 허용).
- 노동 순서: ① 가공 시설 받기(들를 때가 된 시설만) ② 미션 ③ 교환 물품 부족분(`prep.need` − 가방, 골드 항목은 빼고) ④ 레벨업(`laborLevelFirst` 스킬 먼저 → 레벨 낮은 순) ⑤ 기본 재료 최소 보유량 ⑥ 후반 재료 목표. 가공 빈칸도 이 순서로 채운다(먼저 할 스킬의 레벨업 재료 → 교환 → 다른 레벨업 재료 → 후반 재료, 시설에 넣는 순서도 같음). 먼저 할 스킬 레벨업 재료 몫: 레벨업만 미리 짜 보고 그 가공이 쓰는 시설마다 넣을 만큼(최대 2칸) 비워 두며, 교환·다른 레벨업·후반 재료는 그 칸을 안 쓴다. 교환 준비(`준비`)는 ①의 받기와 ③만 하고, 부족분이 없으면 끝난다.
- 가공 시설 방문: 시설마다 작업 수(끝났는데 안 받은 것 포함)와 남은 시간으로 다 끝나는 시각을 센다. 작업이 `laborUnitMin`분 안에 다 끝나면 다 끝난 뒤, 더 길면 마지막 작업이 시작할 때 들러서 받고 빈칸을 채운다(끝난 게 없고 1건뿐이면 그게 끝난 뒤). 5분 안에 들를 시설은 묶어서 한 번에 들른다. 들를 때가 아닌 시설엔 넣지 않는다(작업이 없는 시설은 넣을 게 있으면 바로). 빈칸 = 칸 수 − 지금 작업 수: 칸 수는 '가득 참'(queue_full)으로 배우고, 확인 전엔 7칸으로 보고 1칸 더 넣어 본다. 다음 방문이 가까우면 그 전에 끝날 일만 하고(요리·제작 먼저, 채집은 방문 시각에 멈춤, 채집할 게 없으면 레벨업 채집을 방문 시각까지), 할 일이 없으면 방문 시각까지 쉰다(최대 30분). 낮에는 `laborUnitMin`분보다 긴 후반 재료 가공과 긴 교환 가공(시간을 아는 것, 상급 옷감 50분·상급 옷감+ 2시간 30분 등)을 레벨업 재료가 쓰는 시설에 넣지 않고 야근으로 미룬다(그 재료는 낮에 모아 둠). 주간 교환 마감(월요일 06:00)이 24시간 안이면 긴 교환 가공도 넣는다. 가공 재료를 가방 차이로 확인하기 전에는 그 가공을 1번만 넣고, 넣기 바로 앞뒤로 가방을 읽어 확인한다.
- 레벨업: 먼저 할 스킬(`laborLevelFirst`)은 모두 해 보고 그중 하나라도 줄을 넣었으면 끝, 아니면 나머지에서 줄을 넣을 수 있는 첫 스킬 하나. 요리는 이번 주 교환 요리(`prep.week`) 중 모자란 것을 돌아가며(최근에 덜 한 것 → 많이 모자란 것, 한 번에 5개까지) 만들고, 다 있으면 레벨업 표 요리. 레벨업으로 만든 것이 가방에 `laborLevelKeep`개보다 많으면(이번 주 교환에 쓸 양은 빼고) 그 레시피는 쉰다. 미션 '요리'도 교환 요리 먼저. 레시피 재료가 없으면 다음 스킬로 넘어가지 않고 그 재료부터 채집·가공한다. 교환용 몫은 건드리지 않고, 교환용으로 잡혀 못 쓰는 재료(예: 합금강괴 가공에 드는 강철괴)는 교환용 + 여유 30개가 될 때까지 따로 더 만든다. 다음 스킬로 넘어가는 건 레벨·도구·레시피로 막혔거나 재료를 구할 길이 없을 때, 또는 같은 레벨업 제작을 연달아 3번 했을 때뿐(다른 레벨업이 없으면 한 묶음 쉬고 다시). 레벨업 줄에는 '(레벨업: 스킬 LvN)', 그 재료 줄에는 '(레벨업 재료: 스킬)'을 붙인다.
- 가방 개수만 센다(창고는 없는 셈). 교환용 몫(필요 수)은 레벨업·다른 제작·가공에 쓰지 않는다. 기본 재료는 최대 보유량에 닿으면 안 캐고, 같은 재료를 두 묶음 넘게 연달아 캐지 않는다.
- 막히면 다음 줄로: 재료가 모자라면 그 재료 구하기를 앞에 끼워 넣는다. 레벨·시설 레벨·도구·레시피로 막힌 일은 이유를 기록하고 `laborBlockHours`시간 쉰다. 노동은 퇴근할 때까지 계속 돈다(묶음 수 제한 없음). 끝나는 건 퇴근, 로그아웃·게임 꺼짐, Claude 사용량 한도·로그인 문제, 가방 가득 참(overweight), 정령의 날개 부족, 교환 준비(`준비`)는 부족분을 다 채웠을 때뿐. 1시간 팝업은 끝내지 않고 '팝업 대기'로 멈춘다(아래). 지금 할 일이 없거나 연달아 3묶음 한 일이 없으면 진행도를 '쉬는 중(HH:MM에 다시)'으로 두고 막힌 일이 먼저 풀리는 때까지(2~10분) 쉬었다가 다시 본다. 게임 상태를 연달아 못 읽거나 Claude가 커넥터를 못 부르면 5분 쉬었다가 다시(커넥터를 못 부르는 게 3번 연달아면 끝냄). 쉬는 중에 [노동 시작]을 다시 누르면 바로 다시 본다.
- 채집 개수: 채집 명령엔 개수를 줄 수 없어서(한 번에 100개까지, 그 자리의 다른 것도 나옴) 줄마다 목표를 정하고 그즈음 `stop_action`으로 멈춘다. 목표 = 모자란 양 + 여유(20%, 최소 5개, 교환·레벨업 재료·후반 재료·기본 재료 최대치까지), 채집 스킬 레벨업은 `laborLevelGather`개. 같은 채집이 여러 곳에 필요하면 목표를 더하고, 90개가 넘으면 멈추지 않는다. 멈출 시각 = 그 채집이 시작한 때 + 이동 시간 + 목표 × 개당 시간. 개당 시간·이동 시간은 채집물마다 결과(캔 개수·걸린 시간)로 배운다(처음은 개당 4초·이동 60초). 가공 시설 방문 시각과 겹치면 먼저 오는 때에 멈춘다. 멈춘 채집은 캔 만큼 한 일로 세고 막지 않는다.
- 가방 정리: 가방이 `laborBagMax`% 이상이면 레벨업 채집(재료·스킬)·기본 재료 채집·방문 전 짧은 채집은 쉬고 교환·미션 부족분만 캔다. PC에 '가방 정리 필요' 알림(6시간에 한 번), 앱 곳간 '사다 주세요' 위에 한 줄.
- 채집 도구: 도구 고장(`tool_broken`, 쓰던 도구가 다 닳음)은 막지 않고 다음 묶음에서 다시 한다(게임이 가방의 다른 도구를 고름, 그 전에 채집 목록을 새로 읽음). 30분 안에 또 고장이거나 도구 없음(`tool_missing`, 채집 목록 `ToolOk=false`)이면 그 채집은 `laborBlockHours`시간 쉬고, '스킬 도구'(예: 곤충 채집 도구)를 사다 주세요에 올리고 PC에 알림(도구마다 6시간에 한 번). 도구가 필요한 동안은 채집 목록을 30분마다 다시 읽어, 도구가 생기면(ToolOk) 바로 풀고 그 줄을 지운다.
- 9분 한도(`timeout`)·중간에 끝남(`result: stopped`): 캔 게 있으면(`gained`) 한 일로 세고, 하나도 못 했으면 그 일은 30분 쉰다(같은 노동에서 두 번째면 `laborBlockHours`시간). 단, 퇴근이나 가공 시설 방문 시각으로 멈춘 줄(`stopped`·`stopped_by_user`·`canceled`)은 캔 만큼만 세고 막지도 횟수에 세지도 않는다. 연달아 3묶음 한 일이 없으면 그동안 해 본 일(받기 빼고)을 30분 쉬게 해서 다음 묶음은 다른 일부터 한다.
- 교환 물품 제작표에 없는 교환 물품은 커넥터의 제작·가공·채집 조회로 찾아 `laborRecipes`에 더한다(재료도 3단계까지). 어디에도 없으면 `직접`(곳간 '직접 요리 필요'). 농어 같은 물고기는 자동 낚시(`laborFishMin`분 기다렸다가 멈춤).
- 빠르게: 정해진 일(점호·상태 읽기·제작표 찾기·재료 읽기·노동 실행·멈추기)은 번호 명령으로 한다. Claude는 `mbny 1`·`mbny r1`처럼 번호만 한 응답에 몰아 부르고(`--max-turns 1`, 결과는 실행기가 직접 읽어 끝 답이 없음), 감시 훅이 번호를 실행기가 정한 커넥터 명령으로만 바꿔 실행한다(번호마다 한 번만, 읽기는 출력 크기에 맞춰 셸 한 번에 묶음, 명령마다 끝 표시로 결과를 나눔). 빠진 번호는 두 번까지 다시, 하나도 못 부르면 예전 방식(하나씩)으로. 다음 작업용 Claude를 미리 켜 두고, 작업분 기록·상태 보고는 기다리지 않고 뒤에서 보낸다. 노동 중에는 묶음 사이에 `runnerPoll`만 보고 대기 지시가 있을 때만 접수한다. 채집 중 공격받아 넘어지면(`interrupted_by_attack`) 다음 묶음에서 그 채집부터 다시 하고, 연달아 3번이면 30분 쉰다.
- 묶음 실행이 끝나면 같은 Claude가 다음 묶음용 상태도 이어서 읽는다(Claude를 묶음당 한 번). 레시피·재료 사용처 조회는 6시간, 미션은 20분 저장해 두고 다시 쓴다. 가공품 받기는 시설마다 완료된 가공품 이름으로 부르고, 같은 이름 가공이 여럿이면 커넥터가 실행하는 첫 번째 기준으로 판단한다.
- 명령창 글에 '노동 계획'이 들어 있으면 실행하지 않고 지금 상태로 만든 할 일 목록만 결과로 돌려준다.
- 감독관 팝업은 미리 피하지 않는다(쉬어도 시간이 멈출 뿐 다시 세지지 않으므로 계속 일함). 가방 무게는 미리 따지지 않는다(결과에 표시만).
- 팝업 대기: 행동 명령이 팝업에 막히면 노동을 끝내지 않고 진행도를 '팝업 대기'로 두고 멈춘다(연결 상태가 `팝업`이 되면서 게임 PC 알림·앱 배너·앱 Windows 알림). 10분마다 묶음을 다시 해 보고, 앱의 [눌렀어요](`팝업확인` 지시)나 팝업 대기 중에 다시 누른 [노동 시작]이면 바로 다시 한다.
- 팝업 풀림 판단: 팝업이 떠 있어도 읽기 명령은 정상으로 돌아오므로 읽기 성공으로는 풀지 않는다. 행동 명령(채집·낚시·가공·제작·받기)이 성공하거나 실제로 시작됐을 때(공격받아 넘어짐·9분 한도·게임에서 멈춤 포함)나 [눌렀어요]일 때만 푼다. 팝업 때도 점호(읽기만)는 한다.
- 감독관 시간 추정(`popupMinutes`): 실행기의 커넥터 사용 시간 합을 `popupLimitMin`(기본 60)에서 뺀 값. 쉬어도 0으로 돌리지 않고 팝업이 풀렸을 때만 다시 센다(풀린 뒤에 쓴 시간부터).
- 노동·교환 준비가 끝나면 결과에 `준비한 것: 야채볶음 2, 통나무 40 · 가방 92%` 한 줄(가방에서 늘어난 교환 준비물).

### 점호 자료 rollCall (실행기가 커넥터 결과를 그대로 옮긴 것)

```ts
RollCall = {
  at: number;                                   // 읽기 시작 시각(PC). 서버 시각과 30분 넘게 다르면 서버 시각을 씀
  daily:  { title, cur, goal, done }[] | null;  // get_daily_missions
  weekly: { title, cur, goal, done }[] | null;  // get_weekly_missions
  growth: { target, dayType: 'Daily'|'Weekly', unlocked, done: boolean|null, remaining: number|null }[] | null;
  items:  { [표시이름]: 개수 } | null;            // get_items(설정의 게임 표시 이름 + 교환 준비물 이름으로 검색), 가방+창고 합계
  bagItems: { [표시이름]: 개수 } | null;          // 같은 검색 결과에서 가방(inventory)만
  gold: number | null; bag: { cur, max } | null; alteringDone: number | null;
}
```

### 판정 (apps-script/Judge.js)

- 자동 칸만 쓴다(직접 칸은 그대로). 같은 기간에 자동이 이미 `완료`면 내리지 않는다. 기간키는 `at` 기준.
- 미션: 완료 수/전체, 전부 완료면 `완료`. 메모에 남은 미션 4개까지.
- 성장 가이드: `growth:abyss`=어비스, `growth:raid`=레이드(주기에 맞는 DayType). 완료면 `완료`, 아니면 진행도 `남은 N회`. 목록에 없거나 잠겨 있으면 건드리지 않음.
- 재료 탭에 한 줄 기록(설정의 표시 이름으로 고른 통나무·생가죽·상급 생가죽·상급 생가죽+, 골드, 가방, 가공완료, 가방목록=bagItems JSON).
- 물물교환·상점: 오늘 기준값과의 차이 − 실행기 작업분(기준값 탭 `작업` 줄)으로 계산.
  - 기준값: 기준값 탭에 오늘(`하루`, 기간키) 줄이 있으면 그것. 없으면 직전 게임일의 마지막 재료 기록(초기화 30분 전 안쪽이면 `05:40 기록`, 아니면 `어제 마지막 확인`)을 골라 기준값 탭에 남긴다. 없으면 네 항목 모두 `검수 필요`.
  - 트레이시 상급: 상급 생가죽 +b → b/한도. 줄었거나 한도를 넘으면 `검수 필요`.
  - 트레이시 생가죽: 통나무 −(a×통나무개수 + b×상급 통나무개수) → a/한도. 통나무가 늘었거나, 단위가 안 맞거나, 한도를 넘으면 `검수 필요`.
  - 말콤: 생가죽 차이 − a = 0이면 `안 함`, 설정 개수(30)면 구매, 그 밖은 `검수 필요`. 코너: 상급 생가죽+ 차이로 같은 방식.
  - 산 것으로 보이면 골드 검산: 차이가 −(말콤 골드·코너 골드 합) ± 허용 오차 안이면 `완료`, 아니면 `검수 필요`.
  - 메모 끝에 `(기준: 종류 HH:MM)`.

## 6. 시트 탭 (머리글 이름으로 열을 찾는다. 모든 칸은 글자 형식 '@')

| 탭 | 머리글 |
|---|---|
| 항목 | id, 제목, 설명, 주기, 구분, 자동키, 순서, 삭제됨, 마을, 교환(Trade[] JSON), 장소 |
| 체크 | 항목id, 기간키, 자동상태, 자동진행도, 자동메모, 자동시각, 직접상태, 직접시각 |
| PC상태 | 키, 값 (키: 마지막보고, 게임실행, 커넥터상태, 현재작업id, 진행도, 마지막점호, 마지막점호성공, 감독관확인까지분, 실행기시작, 실행기id, 마지막오류, 직접요리, 지금할일, 다음할일, 막힌일, 사다주세요, 샀어요, 공방) |
| 명령 | id, 내용, 종류, 출처, 상태, 결과, 진행도, 만든시각, 시작시각, 끝난시각 |
| 재료 | 시각, 게임일, 통나무, 생가죽, 상급 생가죽, 상급 생가죽+, 골드, 가방무게, 가방최대, 가공완료, 명령id, 읽은시각, 가방목록 |
| 기준값 | 기준종류, 기간키, 종류, 시각, 통나무, 생가죽, 상급 생가죽, 상급 생가죽+, 골드, 명령id, 시작시각, 끝시각 |
| 설정 | 키, 값, 설명 |
| 메모 | 시각, 명령id, 내용, 사용 |
| 공방표 | 종류, 이름, 값, 시각 (실행기가 배운 가공 재료·가공 시설·가공 시간·시설 칸 수. 실행기 기억이 먼저이고 이 탭은 보기용·복구용) |

- `setup()`은 여러 번 실행해도 된다: 없는 탭·머리글만 추가하고, 항목이 비어 있으면 처음 항목 9개를, 설정에 없는 키만 기본값으로 넣는다.
- 명령 탭에서 끝난시각(없으면 만든시각)이 7일 지난 줄은 하루 한 번 지운다(`command` 처리 때 확인).

## 7. 처음 항목 (디자인 2차안 그대로)

| 주기 | 제목 | 설명 | 구분 | 자동키 |
|---|---|---|---|---|
| 매일 | 일일 미션 | 미션 진행도 · 자동 | 자동 | mission:daily |
| 매일 | 트레이시 · 생가죽 교환 | 통나무 1개씩 하루 10회 | 자동 | barter:tracy_hide |
| 매일 | 트레이시 · 상급 생가죽 교환 | 통나무 10개씩 하루 10회 | 자동 | barter:tracy_fine |
| 매일 | 말콤 · 생가죽 구매 | 상점 · 30개 | 자동 | shop:malcolm_hide |
| 매일 | 코너 · 상급 생가죽+ 구매 | 상점 · 30개 | 자동 | shop:connor_fineplus |
| 매일 | 아르바이트 | 커넥터로 못 읽어요 | 직접 | (없음) |
| 매주 | 주간 미션 | 미션 진행도 · 자동 | 자동 | mission:weekly |
| 매주 | 어비스 | 성장 가이드 | 자동 | growth:abyss |
| 매주 | 레이드 | 성장 가이드 | 자동 | growth:raid |
