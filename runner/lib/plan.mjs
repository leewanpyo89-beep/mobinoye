// 노동 할 일 목록 (모비노예 노동 규칙 — 최종)
// - 할 일은 코드가 정한다: 묶음마다 게임 상태(가방·가공 현황·미션·스킬)를 읽고, 설정(제작표·기본 재료·후반 재료·레벨업 표)과
//   곳간의 교환 준비물 필요 수로 '할 일 목록'을 순서대로 만든다. Claude는 목록의 커넥터 명령을 글자 그대로 실행만 한다.
// - 순서: ① 가공 시설(끝난 것 받기, 빈자리 채우기: 교환 → 후반 재료 → 레벨업) ② 미션 ③ 교환 물품 부족분
//         ④ 기본 재료 최소 보유량 ⑤ 후반 재료 목표 ⑥ 레벨업(먼저 할 스킬 → 레벨 낮은 순, 재료가 없으면 재료부터)
// - 가방 개수만 센다(창고는 없는 셈). 교환용으로 잡아둔 몫은 다른 제작·가공·레벨업에 쓰지 않는다.
// - 실제로 해 보고 막힌 일(레벨·시설·도구·레시피)은 쉬고, 목록만 보고 안 되는 일은 이번 묶음에서만 뺀다.
//   재료가 모자라면 그 재료 구하기를 앞에 끼워 넣는다.
import { CLI } from './config.mjs';
import { isPopup, sumItems } from './rollcall.mjs';
import {
  DEFAULT_SLOTS, UNIT_MIN, VERIFY_RETRY_MS, alterKnown, baseName, estimateSec, facilityTimes, hm, levelFacsOf, mergeInputs, nameAlter, nameKey, pickAlter, sameSig, visitPlan,
  workshopRows,
} from './workshop.mjs';

export { baseName, nameKey };

const b64 = (s) => 'base64:' + Buffer.from(s, 'utf8').toString('base64');

/** 커넥터 명령 한 줄 (본문은 base64로: 감시 훅의 '그대로 같은 명령만' 목록과 글자까지 같아야 한다) */
export function connectorCmd(name, body) {
  if (body === undefined || body === null) return `${CLI} ${name}`;
  return `${CLI} ${name} ${b64(typeof body === 'string' ? body : JSON.stringify(body))}`;
}

export const HOWS = ['요리', '제작', '가공', '채집', '낚시', '직접'];
/** 낚시로만 얻는 것(자동 낚시를 켜고 기다렸다가 멈춘다) */
export const FISH_RE = /(잉어|붕어|사랑어|자루퍼|잡어|은어|송어|금린어|연어|고등어|초롱아귀|메기|유령고기|농어)$/;
/** 요리 이름 끝말(커넥터 레시피에는 요리/제작 구분이 없어서 이름으로 본다) */
export const FOOD_RE = /(볶음|스테이크|수플레|매운탕|샐러드|수프|스프|주스|파이|빵|스튜|구이|죽|케이크|쿠키|밥|국수|탕|찜|튀김|샌드위치|피자|푸딩|잼|소스|라떼|차|쉐이크|머핀|타르트|오믈렛|리조또|파스타|카레|그라탕)$/;
/** 끝말만 요리 같은 재료(설탕·생가죽·상급 가죽은 Ingredient) */
const NOT_FOOD_RE = /(설탕|가죽)$/;
/** 요리인지: 가방에서 분류를 읽었으면 그것으로(Food만 요리), 모르면 이름 끝말로 */
export const isFood = (name, cats = {}) =>
  (cats && Object.prototype.hasOwnProperty.call(cats, name) ? cats[name] === 'Food' : FOOD_RE.test(name) && !NOT_FOOD_RE.test(name));
const SKIP_SKILLS = new Set(['연금술', '아르바이트']);
/** 마비노기 규칙: 나머지 스킬이 이 셋보다 높아질 때까지 미룬다 */
const LATER_SKILLS = new Set(['일상 채집', '추수', '호미질']);
const LATE_METALS = ['특수강괴', '은합금괴', '운철괴', '백금강괴'];
/** 쓰는 양을 모르는 가공이 교환용 재료를 쓸 수도 있을 때, 가방에 교환 필요 수보다 이만큼 더 있어야 넣는다 */
export const RESERVE_MARGIN = 30;
const MAX_CRAFT_COUNT = 20;
/**
 * 할 일 단계(앞이 먼저, 가공 칸도 이 순서로 씀): ① 받기 ② 미션 ③ 교환 ④ 레벨업 ⑤ 기본 재료 ⑥ 후반 재료.
 * 가공 넣기 수는 시설 빈칸으로 정한다(같은 가공 3번·한 묶음 6건 제한은 없앰, docs/LABOR-ISSUES.md 4번).
 */
export const STEP = { collect: 1, mission: 2, trade: 3, level: 4, base: 5, late: 6, target: 7 };
const STEP_WHY = ['', '가공', '미션', '교환', '레벨업', '기본 재료', '후반 재료', '목표'];
/**
 * 실제 순서(12-18 새 우선순위, 번호는 예전 그대로): 받기 → 목표 → 레벨업(제작 스킬 6개) → 미션·교환 → 기본 재료 → 후반 재료.
 * 정렬·가공 칸·긴 일 자리를 이 순서로 쓴다(미션·교환·기본 재료·후반 재료는 목표·레벨업이 안 쓰는 여력만).
 */
const STEP_ORDER = { 1: 0, 7: 1, 4: 2, 2: 3, 3: 3, 5: 4, 6: 5 };
/** 레벨업은 제작 스킬 6개만(12-18): 채집 스킬은 사용자가 직접 올리고, 요리·물약 조제는 목표를 만들며 오른다 */
export const LEVEL_SKILLS = ['대장 기술', '목공', '매직 크래프트', '중갑 제작', '경갑 제작', '천옷 제작'];
/** 같은 이름 레시피가 여럿일 때 먼저 고를 것: 이 재료를 쓰는 레시피. 그 재료(구할 길 없음)가 모자라면 다른 레시피(12-18 나 → 가) */
export const PREFER_INPUT = { '상급 마법 유탄 부품': '황야의 마나석' };
/** 긴 일 빈자리(⑦)에 목표 재료를 미리 캘 때: 다음 이만큼 만들 몫 */
export const TARGET_AHEAD = 2;
/** 연금술 부스러기가 이보다 적으면 알림(목표 재료, 교환용 몫은 늘 먼저 남겨 둠) */
export const SCRAP_NAME = '연금술 부스러기';
export const SCRAP_LOW = 5000;
const MAX_DEPTH = 5; // 재료의 재료로 내려가는 깊이(제작 → 가공 → 교환용 재료 더 만들기 → 가공 → 채집)
export const LEVEL_STREAK_MAX = 3; // 같은 레벨업 제작은 연달아 이만큼까지
export const LEVEL_KEEP = 20; // 레벨업으로 만든 것이 가방에 이보다 많으면(이번 주 교환에 쓸 양은 빼고) 그 레시피는 쉼(설정 laborLevelKeep)
/** 레벨업을 먼저 할 스킬 기본값(설정 laborLevelFirst, 쉼표로 앞쪽부터) */
export const DEFAULT_LEVEL_FIRST = '중갑 제작, 경갑 제작';

/** 레벨업 표 기본값 (설정에서 고칠 수 있음) */
export const DEFAULT_LEVEL = [
  { skill: '나무 베기', how: '채집', name: '특급 통나무', variant: null, count: 1 },
  { skill: '광석 캐기', how: '채집', name: '운철 광석', variant: null, count: 1 },
  { skill: '약초 채집', how: '채집', name: '진정초', variant: null, count: 1 },
  { skill: '곤충 채집', how: '채집', name: '초파리', variant: null, count: 1 },
  { skill: '양털 깎기', how: '채집', name: '최상급 양털+', variant: null, count: 1 },
  { skill: '낚시', how: '낚시', name: '농어', variant: null, count: 1 },
  { skill: '요리', how: '요리', name: '야채볶음', variant: null, count: 2 },
  { skill: '물약 조제', how: '제작', name: '회복 물약', variant: null, count: 5 },
  { skill: '대장 기술', how: '제작', name: '숏소드', variant: null, count: 3 },
  { skill: '목공', how: '제작', name: '라이트 크로스보우S', variant: null, count: 3 },
  { skill: '매직 크래프트', how: '제작', name: '크리스탈 스태프S', variant: null, count: 3 },
  { skill: '경갑 제작', how: '제작', name: '가죽 갑옷 장갑S', variant: null, count: 3 },
  { skill: '중갑 제작', how: '제작', name: '사슬 갑옷 장갑S', variant: null, count: 3 },
  { skill: '천옷 제작', how: '제작', name: '전투복 장갑S', variant: null, count: 3 },
];
export const DEFAULT_BASE_MIN = 20;
/** 기록 '레벨업 못 한 스킬'에 남길 수(4개면 천옷 제작처럼 뒤 스킬 이유가 안 보였음) */
export const LEVEL_WHY_MAX = 7;
export const BAG_FULL_PCT = 85; // 가방이 이만큼(%) 차면 레벨업·기본 재료 채집은 쉼(설정 laborBagMax)
export const LONG_SLOTS = 2; // 한 묶음에 하는 긴 일(채집·요리·제작) 수
export const LATE_AHEAD = 2; // 후반 재료 가공은 다음 이만큼(건)에 드는 재료만 구함(29번: 시설은 1건씩, 긴 가공이라 그 뒤 몫은 한참 뒤에 씀)
export const GATHER_FULL = 90; // 목표가 이보다 많으면 멈추지 않음(커넥터는 한 번에 100개까지 캠)
export const GATHER_PER_S = 4; // 처음 캐는 채집물의 개당 시간(초) 어림
export const GATHER_TRAVEL_S = 60; // 처음 캐는 채집물의 이동 시간(초) 어림

/** 채집 목표 개수: 모자란 양 + 여유(20%, 최소 5개). 많으면 null(100개까지 다 캠) */
export function gatherTarget(qty) {
  if (!(qty > 0)) return null;
  const t = Math.ceil(qty) + Math.max(5, Math.ceil(qty * 0.2));
  return t > GATHER_FULL ? null : t;
}

/**
 * 채집 개당 시간 배우기(채집물마다): rate { per: 초/개, travel: 이동 초, n, t }
 * 많이 캔 결과(30개 이상)로 개당 시간을, 끝까지 간 적게 캔 결과로 이동 시간을 고친다(지수 평균, 처음 값은 그대로 씀).
 * opts.cut: 실행기가 멈춘 결과면 'target'(목표 어림) | 'visit'(가공 시설 방문 시각) | 'other'(퇴근·게임에서 멈춤 등), 끝까지 갔으면 null.
 * - 멈춘 결과는 이동 시간을 배우지 않는다: 멈춘 시각은 실행기가 정한 것이라 '적게 캠 = 이동이 길다'가 아니다
 *   (12-17 초파리 2개 194초로 이동 186초 → 243초까지 늘어 목표 30개에 22·24개, 진정초는 42~60개). 30개 이상이면 개당 시간만.
 * - 목표 어림으로 멈췄는데 30개 미만: 목표의 80%도 못 캤으면 여유(slack)를 모자란 개수 × 개당 시간만큼 늘리고(0개 포함,
 *   12-17 우유 목표 9개에 0개), 130% 넘게 캤으면 넘친 만큼 줄인다(0~5분). 다음 어림 = 이동 + 여유 + 목표 × 개당 시간.
 * - 끝까지 간 결과가 30개 미만인데 9분 한도 근처(500초 이상)면 느린 채집이라 개당 시간을 배운다(이동 시간이 아님).
 */
export const GATHER_SLACK_MAX = 300;
export function learnGatherRate(rate, gained, sec, { cut = null, target = 0 } = {}) {
  if (!(gained >= 0) || !(sec > 0)) return rate || null;
  if (!(gained > 0) && !(cut === 'target' && target > 0)) return rate || null;
  const r = rate && rate.per > 0 ? { ...rate } : { per: GATHER_PER_S, travel: GATHER_TRAVEL_S, n: 0, t: 0 };
  const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
  const slack = Number(r.slack) || 0; // 늘 넘치는 채집은 0 아래(이동 어림을 줄인 셈, 34번)
  const learnPer = () => {
    const per = clamp((sec - r.travel - slack) / gained, 0.5, 60);
    r.per = r.n ? r.per * 0.6 + per * 0.4 : per;
    r.n = (r.n || 0) + 1;
  };
  // 목표 어림으로 멈췄는데 130% 넘게 캤으면 여유를 줄인다: 0 아래로도(이동 어림의 GATHER_SLACK_NEG까지). 30개 넘게 캤어도(12-18 진정초
  // 목표 30에 46·46·38개: 이동 어림 109초가 실제보다 길었음). 개당 시간은 30개 넘으면 따로 배움
  const over = cut === 'target' && target > 0 && gained > target * 1.3;
  if (gained >= 30) learnPer();
  if (over) r.slack = Math.max(-r.travel * GATHER_SLACK_NEG, slack - (gained - target) * r.per);
  else if (gained >= 30) {
    // 개당 시간만 배움
  } else if (cut === 'target' && target > 0) {
    if (gained < target * 0.8) r.slack = Math.min(GATHER_SLACK_MAX, slack + (target - gained) * r.per);
  } else if (!cut) {
    if (sec >= 500) learnPer();
    else {
      const travel = clamp(sec - gained * r.per, 0, 300);
      r.travel = r.t ? r.travel * 0.6 + travel * 0.4 : travel;
      r.t = (r.t || 0) + 1;
    }
  }
  r.per = Math.round(r.per * 100) / 100;
  r.travel = Math.round(r.travel);
  if (r.slack) r.slack = Math.round(r.slack);
  if (!r.slack) delete r.slack;
  return r;
}

/** 늘 넘치는 채집의 여유는 이동 어림의 이만큼까지 0 아래로 줄인다(34번) */
export const GATHER_SLACK_NEG = 0.6;
/** 멈춤(stop_action)은 새 Claude로 보내서 게임에 닿기까지 5~7초: 어림 시각보다 이만큼 먼저 보낸다(34번) */
export const STOP_LEAD_S = 5;
/** 멈춤이 안 먹었을 때 다시 보내는 횟수(첫 멈춤 빼고)와 간격(34번) */
export const STOP_RETRY_MAX = 2;
export const STOP_RETRY_MS = 20_000;

/**
 * 목표 개수에 닿을 시각(ms): 시작 + 이동 + 여유(늘 넘치면 0 아래) + 목표 × 개당 시간 − 멈춤이 닿는 시간(STOP_LEAD_S).
 * 시작에서 최소 10초. 목표가 없으면 null
 */
export function gatherDueAt(startedAt, target, rate) {
  if (!(target > 0) || !Number.isFinite(startedAt)) return null;
  const per = rate && rate.per > 0 ? rate.per : GATHER_PER_S;
  const travel = rate && rate.travel >= 0 ? rate.travel : GATHER_TRAVEL_S;
  const slack = rate && Number.isFinite(rate.slack) ? Math.max(-travel * GATHER_SLACK_NEG, rate.slack) : 0;
  return startedAt + Math.round(Math.max(10, travel + slack + target * per - STOP_LEAD_S) * 1000);
}

/**
 * 멈춤을 다시 보낼지(34번): 멈춤을 보낸 채집 호출이 아직 안 끝났고(still), get_activity가 '멈출 행동 있음'(busy === true)이고,
 * 팝업 표시가 없고, 다시 보낸 횟수(tries)가 STOP_RETRY_MAX보다 적을 때만. 못 읽었으면(busy null) 안 보냄
 */
export function stopAgain({ still = false, busy = null, popup = false, tries = 0 } = {}) {
  return !!still && busy === true && !popup && tries < STOP_RETRY_MAX;
}

/**
 * 묶음 뒤 '자동 낚시 중' 기억(35번). results: 줄마다 { kind, name, ok, error }(실행 순서).
 * 멈춤 줄이 성공이거나 invalid_state(이미 멈춰 있음)면 지움. 다른 행동(채집·제작·가공 넣기·받기)이 하나라도 성공하면
 * 낚시는 그때 끊겼으니 지움. 낚시 줄이 성공하면 그 낚시로 새로 기억(낚시 뒤 줄은 다음 묶음이라 마지막 성공이 이김)
 */
export function fishingAfter(prev, results) {
  let fish = prev || null;
  for (const r of results || []) {
    if (!r) continue;
    if (r.kind === 'stop') {
      if (r.ok || r.error === 'invalid_state') fish = null;
    } else if (r.kind === 'fish') {
      if (r.ok) fish = r.name || fish;
    } else if (r.ok && ['gather', 'craft', 'alter', 'collect'].includes(r.kind)) fish = null;
  }
  return fish;
}

/** 먼저 할 스킬 레벨업 재료 몫으로 시설마다 비워 두는 칸(최대) */
export const PRI_RESERVE_MAX = 2;
/** 야근: 기상 시각(한국시간, 고정). 시설마다 이때까지 끝나는 긴 가공만 넣는다 */
export const NIGHT_WAKE = '08:00';
/** 주간 교환 마감이 이 안이면 낮에도 긴 교환 가공을 레벨업 재료 시설에 넣는다 */
export const WEEK_URGENT_MS = 24 * 3_600_000;
const KST_MS = 9 * 3_600_000;
const DAY_MS = 86_400_000;
/** 이번 게임주가 끝나는 때 = 다음 월요일 06:00(한국시간). web/src/lib/period.ts nextWeeklyReset과 같은 계산 */
export function weekEndsAt(now) {
  const shift = 6 * 3_600_000;
  const dayStart = Math.floor((now + KST_MS - shift) / DAY_MS) * DAY_MS;
  const dow = new Date(dayStart).getUTCDay();
  return dayStart - ((dow + 6) % 7) * DAY_MS + 7 * DAY_MS - KST_MS + shift;
}
/** 시설 레벨 부족으로 실제로 못 넣은 가공(같은 이름이 아닌 것)은 이만큼 쉼 */
export const FAC_BLOCK_MS = 30 * 60_000;
/**
 * 실제로 해 보고 막힘(classifyCall outcome 'block')일 때 언제까지 쉴지 → { until, reason, same?, alert? }
 * - 가공이 시설 레벨 부족: 같은 이름 가공을 이름으로 넣다 막혔으면 '커넥터로 못 넣음'으로 다음 06:00까지
 *   (그사이 목록에서 시설 레벨 부족이 사라지면 계획이 바로 풂), 아니면 30분. 둘 다 알림.
 * - 그 밖: hours(설정 laborBlockHours)
 */
export function blockFor(line, code, { now, hours }) {
  if (line && line.kind === 'alter' && code === 'insufficient_facility_level') {
    if (line.same) return { until: nextKstAt(now, '06:00'), reason: '커넥터로 못 넣음(같은 이름 레시피)', same: line.same, alert: true };
    return { until: now + FAC_BLOCK_MS, reason: blockText(code, line), alert: true };
  }
  return { until: now + hours, reason: blockText(code, line) };
}

/** now 다음에 오는 한국시간 hh:mm(지금이 그 시각이면 내일) */
export function nextKstAt(now, hhmm) {
  const [h, m] = String(hhmm).split(':').map(Number);
  let at = Math.floor((now + KST_MS) / DAY_MS) * DAY_MS + ((h || 0) * 60 + (m || 0)) * 60_000 - KST_MS;
  if (at <= now) at += DAY_MS;
  return at;
}
export const DEFAULT_LATE_TARGET = 20;

function parseJson(s) {
  try {
    return JSON.parse(String(s).trim());
  } catch {
    return undefined;
  }
}
/** { status, body } 모양이면 body, 아니면 그대로 */
function unwrap(v) {
  return v && typeof v === 'object' && !Array.isArray(v) && 'body' in v && ('status' in v || Object.keys(v).length <= 2) ? v.body : v;
}
const num = (v) => (typeof v === 'number' && isFinite(v) ? v : null);
const str = (v) => (typeof v === 'string' ? v : '');

// ---------- 읽기 ----------

/** 가방 읽기(get_items) 결과 하나 → 가방 { 이름: 개수 } (못 읽으면 null). 가공 재료 확인(넣기 전후)에 씀 */
export function bagOfCall(call) {
  if (!call || call.exitCode !== 0 || isPopup(call.stdout)) return null;
  const v = parseJson(call.stdout);
  if (v === undefined) return null;
  const b = unwrap(v);
  return Array.isArray(b) ? sumItems(b).bag : null;
}
/** 골드 읽기(get_currencies) 결과 하나 → 골드(못 읽으면 null). 채집 앞뒤 골드 차이(럭키 골드)에 씀 */
export function goldOfCall(call) {
  if (!call || call.exitCode !== 0 || isPopup(call.stdout)) return null;
  const v = parseJson(call.stdout);
  if (v === undefined) return null;
  const b = unwrap(v);
  const g = Array.isArray(b) ? b.find((e) => e && e.DisplayName === '골드') : null;
  return g ? num(g.Amount) : null;
}
/** 가방 읽기 명령(묶음 끝 읽기와 같은 명령) */
export const ITEMS_CMD = connectorCmd('get_items');
/** 골드 읽기 명령(묶음 시작 읽기의 currencies와 같은 명령) */
export const GOLD_CMD = connectorCmd('get_currencies');
/** 지금 하는 행동 읽기(stop_action 결과를 못 알아봤을 때 확인용) */
export const ACTIVITY_CMD = connectorCmd('get_activity');

/**
 * stop_action 결과 → 'accepted'(멈춤 확인) | 'none'(이미 멈춰 있음) | 'error'(못 알아봄). 14번:
 * 커넥터는 멈추면 종료 코드 0에 {"message":"Stop confirmed; no stoppable action remains."}만 돌려준다(12-17 21번, 'accepted' 글자 없음).
 * 멈출 행동이 없으면 invalid_state(rejected).
 */
export function stopOutcome(call) {
  if (!call || call.denied) return 'error';
  const text = String(call.stdout || '');
  if (/invalid_state/.test(text)) return 'none';
  if (call.exitCode !== 0) return 'error';
  const v = parseJson(text);
  const msg = (v && typeof v === 'object' && (typeof v.message === 'string' ? v.message : v.body && typeof v.body.message === 'string' ? v.body.message : '')) || '';
  if ((v && v.status === 'accepted') || /stop confirmed|no stoppable action remains/i.test(msg)) return 'accepted';
  return 'error';
}

/**
 * get_activity 결과로 지금 멈출 행동이 있는지: true(게임의 멈춤 버튼이 보임·자동 진행·연주 중) | false(없음) | null(못 읽음).
 * stop_action은 멈춤 버튼(Mode.MainButtonState = Stop)이 보일 때만 듣는다(커넥터 설명).
 */
export function activityStoppable(call) {
  if (!call || call.denied || call.exitCode !== 0 || isPopup(call.stdout)) return null;
  const v = unwrap(parseJson(call.stdout));
  if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
  const get = (o, k) => {
    if (!o || typeof o !== 'object') return undefined;
    const key = Object.keys(o).find((x) => x.toLowerCase() === k.toLowerCase());
    return key === undefined ? undefined : o[key];
  };
  const mode = get(v, 'Mode');
  const btn = get(mode, 'MainButtonState');
  if (typeof btn !== 'string') return null;
  return btn === 'Stop' || get(get(v, 'autoPlay'), 'IsAutoPlaying') === true || get(get(v, 'Performance'), 'IsPlaying') === true;
}

/**
 * 채집 줄 바로 앞뒤에 가방 읽기를 끼운다(채집 작업분 = 앞뒤 가방 차이, 20번). 이어진 채집은 사이 읽기 하나를 같이 쓰고,
 * 바로 앞이 이미 가방 읽기면(가공 재료 확인의 '후' 등) 그걸 쓴다.
 */
export function withBagReads(run, cmd = ITEMS_CMD, goldCmd = GOLD_CMD) {
  const out = [];
  let k = 0;
  let m = 0;
  const read = () => ({ key: 'read:items:g' + ++k, kind: 'read', name: '', how: '', text: '가방 읽기(채집 전후)', cmd });
  const gold = () => ({ key: 'read:gold:g' + ++m, kind: 'read', name: '', how: '', text: '골드 읽기(채집 전후)', cmd: goldCmd });
  const isRead = (l) => !!l && l.kind === 'read' && l.cmd === cmd;
  const isGold = (l) => !!goldCmd && !!l && l.kind === 'read' && l.cmd === goldCmd;
  // 바로 앞에 붙어 있는 읽기(가방·골드) 중에 test에 맞는 게 있는지
  const tailHas = (test) => {
    for (let i = out.length - 1; i >= 0 && (isRead(out[i]) || isGold(out[i])); i--) if (test(out[i])) return true;
    return false;
  };
  for (const l of run || []) {
    if (l && l.kind === 'gather') {
      // 앞: 골드·가방(이미 붙어 있으면 그대로). 뒤: 골드 → 가방(가방이 끝이라 다음 가공 재료 확인의 앞 읽기로도 씀)
      if (goldCmd && !tailHas(isGold)) out.push(gold());
      if (!tailHas(isRead)) out.push(read());
      out.push(l);
      if (goldCmd) out.push(gold());
      out.push(read());
    } else if (!(isRead(l) && isRead(out[out.length - 1]))) out.push(l); // 읽기 둘이 붙으면 하나로
  }
  return out;
}

/**
 * 묶음 시작 때 읽을 명령(정해진 것만): 가방 전체, 가공 현황, 가공 목록, 내 정보(스킬·가방 무게), 미션·성장 가이드, 골드
 * withGather: 채집 목록(가끔), craftNames: 제작·요리 레시피를 볼 이름, useNames: 교환용 재료를 쓰는 가공을 찾을 이름
 */
export function planReadCommands({ withGather = false, withMissions = true, craftNames = [], useNames = [] } = {}) {
  const list = [
    { key: 'items', cmd: connectorCmd('get_items') },
    { key: 'works', cmd: connectorCmd('get_altering_works') },
    { key: 'alter', cmd: connectorCmd('get_alterable_items') },
    { key: 'info', cmd: connectorCmd('get_my_info') },
    { key: 'currencies', cmd: connectorCmd('get_currencies') },
  ];
  if (withMissions) {
    list.push({ key: 'daily', cmd: connectorCmd('get_daily_missions') });
    list.push({ key: 'weekly', cmd: connectorCmd('get_weekly_missions') });
    list.push({ key: 'growth', cmd: connectorCmd('get_growth_guide') });
  }
  if (withGather) list.push({ key: 'gather', cmd: connectorCmd('get_gatherable_items') });
  for (const n of [...new Set(craftNames)].slice(0, 12)) list.push({ key: 'craft:' + n, cmd: connectorCmd('get_craftable_items', n) });
  for (const n of [...new Set(useNames)].slice(0, 8)) list.push({ key: 'uses:' + n, cmd: connectorCmd('get_alterable_items', n) });
  return list;
}

function craftRecipes(v) {
  const b = unwrap(v);
  const items = b && Array.isArray(b.items) ? b.items : [];
  return items
    .filter((i) => i && typeof i.DisplayName === 'string')
    .map((i) => ({
      name: i.DisplayName,
      variant: num(i.Variant),
      ok: i.Craftable === true,
      makes: num(i.ProducedPerCraft) || 1,
      reason: str(i.Reason),
      inputs: (Array.isArray(i.Ingredients) ? i.Ingredients : [])
        .filter((x) => x && typeof x.DisplayName === 'string' && num(x.Required) !== null)
        .map((x) => ({ name: x.DisplayName, qty: x.Required })),
    }));
}

function alterRecipes(v) {
  const b = unwrap(v);
  const items = b && Array.isArray(b.items) ? b.items : [];
  return items
    .filter((i) => i && typeof i.DisplayName === 'string')
    .map((i) => ({
      name: i.DisplayName,
      ok: i.Alterable === true,
      makes: num(i.ProducedPerWork) || 1,
      reason: str(i.Reason),
      missing: (Array.isArray(i.MissingIngredients) ? i.MissingIngredients : [])
        .filter((x) => x && typeof x.DisplayName === 'string')
        .map((x) => ({ name: x.DisplayName, req: num(x.Required) || 0, own: num(x.Owned) || 0 })),
    }));
}

/**
 * 읽은 결과 → 게임 상태. 가방·가공 목록·내 정보·가공 현황 중 하나라도 못 읽으면 ok=false.
 * items/bag/gold/bagPct는 작업 전후 기록(runnerWork)에도 그대로 쓴다.
 */
export function parseRead(list, calls) {
  const by = new Map(calls.map((c) => [c.command, c]));
  const out = {
    ok: true, problems: [], items: {}, bag: {}, cats: {}, gold: null, bagPct: null, satiety: null,
    skills: [], works: [], completed: [], alter: [], missions: null, missionsOk: {}, growth: null, gather: null, craft: {}, uses: {},
  };
  for (const x of list) {
    const c = by.get(x.cmd);
    const v = c && c.exitCode === 0 ? parseJson(c.stdout) : undefined;
    if (v === undefined || isPopup(c && c.stdout)) {
      out.problems.push(x.key);
      continue;
    }
    const b = unwrap(v);
    if (x.key === 'items') {
      if (!Array.isArray(b)) { out.problems.push(x.key); continue; }
      const s = sumItems(b);
      out.items = s.items;
      out.bag = s.bag;
      for (const it of b) if (it && typeof it.DisplayName === 'string' && typeof it.Category === 'string') out.cats[it.DisplayName] = it.Category;
    } else if (x.key === 'currencies') {
      const g = Array.isArray(b) ? b.find((e) => e && e.DisplayName === '골드') : null;
      out.gold = g ? num(g.Amount) : null;
    } else if (x.key === 'works') {
      const w = b && Array.isArray(b.works) ? b.works : null;
      if (!w) { out.problems.push(x.key); continue; }
      out.works = w.filter((i) => i && typeof i.DisplayName === 'string').map((i) => ({
        name: i.DisplayName, facility: str(i.FacilityName), done: i.IsCompleted === true, state: str(i.State), left: num(i.RemainingSeconds) || 0,
      }));
      out.completed = completedPicks(out.works);
    } else if (x.key === 'alter') {
      if (!b || !Array.isArray(b.items)) { out.problems.push(x.key); continue; }
      out.alter = alterRecipes(b);
    } else if (x.key === 'info') {
      const vit = b && b.Vitals;
      const ls = b && Array.isArray(b.LivingSkills) ? b.LivingSkills : null;
      if (!ls) { out.problems.push(x.key); continue; }
      const cur = vit && num(vit.InventoryWeightCurrent);
      const max = vit && num(vit.InventoryWeightMax);
      if (cur !== null && max) out.bagPct = Math.round((cur / max) * 100);
      out.satiety = vit ? num(vit.SatietyRatio) : null;
      out.skills = ls.filter((s) => s && typeof s.DisplayName === 'string' && num(s.Level) !== null).map((s) => ({
        name: s.DisplayName, level: s.Level, ratio: num(s.MaxExp) ? (num(s.Exp) || 0) / s.MaxExp : null,
      }));
    } else if (x.key === 'daily' || x.key === 'weekly') {
      const arr = Array.isArray(b) ? b : [];
      if (!out.missions) out.missions = [];
      out.missionsOk[x.key] = Array.isArray(b);
      for (const m of arr) {
        if (!m || typeof m.Title !== 'string') continue;
        out.missions.push({ cycle: x.key, title: m.Title, desc: str(m.Description), cur: num(m.CurrentCount) || 0, goal: num(m.GoalCount) || 0, done: m.IsCompleted === true });
      }
    } else if (x.key === 'growth') {
      // 점호와 같은 모양(서버 판정용): 성장 가이드 어비스·레이드 등
      const c = b && Array.isArray(b.Contents) ? b.Contents : null;
      if (!c) { out.problems.push(x.key); continue; }
      out.growth = c.filter((g) => g && typeof g === 'object').map((g) => ({
        target: String(g.Target ?? ''), dayType: g.DayType === 'Weekly' ? 'Weekly' : 'Daily', unlocked: g.IsUnlocked !== false,
        done: typeof g.IsCompleted === 'boolean' ? g.IsCompleted : null, remaining: num(g.RemainingCount),
      }));
    } else if (x.key === 'gather') {
      const it = b && Array.isArray(b.items) ? b.items : null;
      if (!it) { out.problems.push(x.key); continue; }
      out.gather = it.filter((i) => i && typeof i.DisplayName === 'string').map((i) => ({ name: i.DisplayName, toolOk: i.ToolOk !== false }));
    } else if (x.key.startsWith('craft:')) {
      out.craft[x.key.slice(6)] = craftRecipes(b);
    } else if (x.key.startsWith('uses:')) {
      const n = x.key.slice(5);
      out.uses[n] = alterRecipes(b).map((r) => r.name).filter((r) => r !== n);
    }
  }
  out.ok = !out.problems.some((k) => ['items', 'works', 'alter', 'info'].includes(k));
  return out;
}

/**
 * 받을 가공품: 시설마다 완료된 작업의 가공품 이름 하나 → [{ facility, name, again }]
 * complete_altering_work는 가공품 이름으로 시설을 고르고, 그 이름이 아직 진행 중이면 not_completed_yet으로 거절한다.
 * 그래서 아직 가공 중이 아닌 이름 → 괄호 없는 이름 순으로 고른다(12-16 금속 시설 받기 헛걸음: 괄호 이름이 의심됨).
 * avoid: { 시설: 최근 받기에 실패한 이름 } → 다른 이름을 고르고, 다른 게 없으면 again: true(같은 이름으로 다시)
 */
export function completedPicks(works, avoid = {}) {
  const out = [];
  const facilities = [...new Set(works.filter((w) => w.done && w.facility).map((w) => w.facility))];
  for (const f of facilities) {
    const at = works.filter((w) => w.facility === f);
    const pending = new Set(at.filter((w) => !w.done).map((w) => w.name));
    const score = (w) => (pending.has(w.name) ? 2 : 0) + (/[()]/.test(w.name) ? 1 : 0);
    const done = at.filter((w) => w.done).sort((a, b) => score(a) - score(b));
    const bad = avoid && avoid[f];
    const pick = done.find((w) => w.name !== bad) || done[0];
    out.push({ facility: f, name: pick.name, ...(bad && pick.name === bad ? { again: true } : {}) });
  }
  return out;
}

/** 작업 전후 기록(runnerWork)용 재료 모양: 서버가 300개까지만 받으므로 names(재료·교환 준비물)만 남긴다 */
export function snapshotOf(read, names, at = Date.now()) {
  if (!read || !read.ok || read.gold === null) return null;
  const pick = (m) => {
    const o = {};
    for (const n of names) o[n] = m[n] || 0;
    return o;
  };
  return { items: pick(read.items), bag: pick(read.bag), gold: read.gold, bagPct: read.bagPct, at };
}

/** 이번 묶음에 레시피를 볼 이름: 교환 물품 중 요리·제작 + 레벨업 표에서 낮은 스킬 몇 개(스킬을 모르면 전부) */
export function readTargets(settings, need, skills, week = null) {
  const recipes = recipeMap(settings);
  const craftNames = [];
  for (const r of need || []) {
    const row = recipes.get(r.name);
    if (row && (row.how === '요리' || row.how === '제작')) craftNames.push(r.name);
  }
  // 요리 레벨업은 이번 주 교환 요리 중 모자란 것을 돌아가며 만듦 → 그 레시피도 봄
  for (const r of week || []) {
    const row = r && recipes.get(r.name);
    if (row && row.how === '요리' && !craftNames.includes(r.name)) craftNames.push(r.name);
  }
  // 목표와 그 사슬(제작표에서 요리·제작으로 만드는 재료): 레벨업보다 먼저
  for (const n of targetChain(settings)) if (!craftNames.includes(n)) craftNames.push(n);
  const level = levelTable(settings);
  const first = levelFirst(settings);
  // 레벨업 스킬 순서대로 전부(먼저 할 스킬 → 레벨 낮은 순, 제작 스킬 6개만). 예전엔 '먼저 할 스킬 + 낮은 3개'만 봐서, 앞 스킬이 막혀
  // 뒤 스킬(천옷 제작 전투복 장갑S)까지 내려가면 '재료를 몰라요(제작표)'(12-17 12:48부터, 24번). 한 번에 12개까지·6시간 저장
  const order = skills && skills.length ? skillOrder(skills, first).map((s) => s.name) : null;
  const lv = level.filter((e) => (e.how === '요리' || e.how === '제작') && LEVEL_SKILLS.includes(e.skill) && (!order || order.includes(e.skill)));
  if (order) lv.sort((a, b) => order.indexOf(a.skill) - order.indexOf(b.skill));
  for (const e of lv) craftNames.push(e.name);
  const useNames = (need || []).filter((r) => r.need > 0).map((r) => r.name);
  return { craftNames, useNames };
}

// ---------- 설정 ----------

function recipeMap(settings) {
  const m = new Map();
  for (const r of Array.isArray(settings && settings.laborRecipes) ? settings.laborRecipes : []) {
    if (r && typeof r.name === 'string' && !m.has(r.name)) m.set(r.name, r);
  }
  return m;
}
function levelTable(settings) {
  const t = Array.isArray(settings && settings.laborLevel) ? settings.laborLevel : [];
  return t.length ? t : DEFAULT_LEVEL;
}
/** 채집물에 필요한 도구 이름(사다 주세요·알림용): 레벨업 표에 그 채집물이 있으면 '스킬 도구', 없으면 '채집물 채집 도구' */
export function toolNameOf(item, settings) {
  const e = levelTable(settings).find((x) => x && x.name === item && (x.how === '채집' || x.how === '낚시'));
  return e ? `${e.skill} 도구` : `${item} 채집 도구`;
}

/**
 * 목표(계속 만들 것): 설정 laborTargets 중 유지 수가 1 이상인 것 → [{ name, keep }].
 * 기본값(최상급 치명타 비약 15·상급 산성 마법 유탄 15·파이크퍼치 필레 리소토 5)은 서버 설정 기본값(apps-script/Settings.js)에 있다.
 */
export function targetsOf(settings) {
  const t = settings && settings.laborTargets;
  const list = Array.isArray(t) ? t : [];
  return list
    .filter((x) => x && typeof x.name === 'string' && x.name.trim() && Number(x.keep) > 0)
    .map((x) => ({ name: x.name.trim(), keep: Math.floor(Number(x.keep)) }));
}

/** 목표 사슬 중 제작표에서 요리·제작으로 만드는 것(레시피를 읽을 이름): 목표 → 재료(제작표 inputs)로 내려감 */
export function targetChain(settings) {
  const recipes = recipeMap(settings);
  const out = [];
  const seenName = new Set();
  const walk = (n, d) => {
    if (d > MAX_DEPTH || seenName.has(n)) return;
    seenName.add(n);
    const row = recipes.get(n);
    if (!row || row.how === '요리' || row.how === '제작') out.push(n);
    for (const i of (row && Array.isArray(row.inputs) ? row.inputs : [])) if (i && i.name) walk(i.name, d + 1);
  };
  for (const t of targetsOf(settings)) walk(t.name, 0);
  return out;
}

/** 레벨업을 먼저 할 스킬 이름들(설정 순서). 설정이 없으면 기본값, '없음'·빈 글이면 없음 */
export function levelFirst(settings) {
  const v = settings && typeof settings.laborLevelFirst === 'string' ? settings.laborLevelFirst : DEFAULT_LEVEL_FIRST;
  return [...new Set(v.split(/[,，\n]/).map((x) => x.trim()).filter((x) => x && x !== '없음'))];
}

/**
 * 레벨업 순서: 먼저 할 스킬(first, 설정 순서) → 나머지는 레벨 낮은 순(같으면 경험치 비율 낮은 순).
 * 연금술·아르바이트·만렙은 빼고, 일상 채집·추수·호미질은 나머지 스킬이 모두 더 높아진 뒤에만.
 */
export function skillOrder(skills, first = []) {
  const live = skills.filter((s) => !SKIP_SKILLS.has(s.name) && s.ratio !== null);
  const pri = first.map((n) => live.find((s) => s.name === n)).filter(Boolean);
  const rest = live.filter((s) => !first.includes(s.name));
  const main = rest.filter((s) => !LATER_SKILLS.has(s.name));
  const minMain = main.length ? Math.min(...main.map((s) => s.level)) : Infinity;
  const later = rest.filter((s) => LATER_SKILLS.has(s.name) && s.level < minMain);
  const by = (a, b) => a.level - b.level || a.ratio - b.ratio;
  return [...pri, ...[...main, ...later].sort(by)];
}

// ---------- 할 일 목록 ----------

const BLOCK_TEXT = {
  insufficient_living_skill_level: '레벨 부족',
  insufficient_facility_level: '시설 레벨 부족',
  insufficient_decor_score: '데코 점수 부족',
  tool_missing: '도구 없음',
  tool_broken: '도구 고장',
  not_found: '레시피 없음',
  not_available: '지금은 못 함',
  requires_user_interaction: '게임에서 직접 해야 함',
  ingredient_locked: '재료 잠김',
  insufficient_transfer_cost: '재료 옮기는 비용 부족',
  crafting_locked: '제작 잠김',
  no_route: '갈 수 없는 곳',
  not_in_field: '필드가 아님',
  facility_not_found: '시설 없음',
  required_consumable_missing: '소모품 없음',
  ambiguous_recipe: '레시피가 여러 개',
  invalid_count: '제작 횟수 초과',
  not_enough_ingredient: '재료 부족',
  interrupted_by_attack: '공격받아 넘어짐',
  timeout: '9분 안에 못 끝냄',
  stopped: '중간에 끝남',
  queue_full: '가공 대기열 가득',
};
/** 막힌 이유 글: 요리면 '요리 레벨 부족'처럼 */
export function blockText(code, line) {
  const t = BLOCK_TEXT[code] || code || '알 수 없는 이유';
  if (code === 'insufficient_living_skill_level') {
    if (line && line.skill) return `${line.skill} 레벨 부족`;
    if (line && line.how === '요리') return '요리 레벨 부족';
    if (line && line.how === '채집') return '채집 레벨 부족';
  }
  return t;
}

/**
 * 이름으로 찾기 도우미(계획·사다 주세요 공용). 게임 목록마다 띄어쓰기가 다를 수 있어서('철 괴'·'철괴') 띄어쓰기는 무시하고 찾는다.
 * recipes: 제작표 Map(이름 → 줄), shop: 공방표(가공 재료·시설·시간·칸 수, lib/workshop.mjs)
 */
function lookups(read, recipes, gatherable, shop = null) {
  const bagByKey = new Map();
  for (const [k, v] of Object.entries(read.bag || {})) bagByKey.set(nameKey(k), (bagByKey.get(nameKey(k)) || 0) + (v || 0));
  const bag = (n) => (Object.prototype.hasOwnProperty.call(read.bag || {}, n) ? read.bag[n] : bagByKey.get(nameKey(n))) || 0;
  const gatherSet = gatherable ? new Map(gatherable.map((g) => [g.name, g])) : null;
  const gatherByKey = gatherable ? new Map(gatherable.map((g) => [nameKey(g.name), g])) : null;
  /** 채집 목록의 그 재료(정확한 이름으로 명령을 보내려고) */
  const gatherOf = (n) => (gatherSet ? gatherSet.get(n) || gatherByKey.get(nameKey(n)) || null : null);
  // 같은 이름 가공(LABOR-ISSUES 22·33번): 이름마다 전부 두고(alterAll), 그 이름의 대표는 '이름으로 넣으면 들어가는 것' = 목록 첫 번째
  // (execute_altering은 이름만 받고, 게임은 첫 번째를 넣는다: 12-18 최상급 가죽은 두 번째가 되는데 첫 번째가 들어가 7번 재료 부족).
  // 처음 넣을 때는 가방 차이로 실제로 들어간 재료를 확인한다(sameTry)
  const alterAll = new Map();
  for (const a of read.alter || []) alterAll.set(a.name, [...(alterAll.get(a.name) || []), a]);
  const alterBy = new Map();
  for (const [n, l] of alterAll) alterBy.set(n, nameAlter(l));
  /**
   * 가공품 이름으로 가공 찾기. 가공 목록에는 '철괴(철 광석)'·'철괴(광석)'처럼 괄호로 재료를 밝힌 이름과, 이름이 딱 '철괴'인
   * 다른 레시피(×50, 시설 레벨 부족)가 같이 있다 → 정확한 이름과 괄호 앞 이름이 같은 이름들의 대표(alterBy) 중 pickAlter로 고른다.
   * avoid(가공 이름): 막힌 것(다른 게 있으면 그걸 고름)
   */
  const alterOf = (name, avoid = null) => {
    const k = nameKey(name);
    const names = [...alterAll.keys()].filter((n) => nameKey(n) === k || nameKey(baseName(n)) === k);
    if (!names.length) return null;
    const free = avoid ? names.filter((n) => !avoid(n)) : names;
    return pickAlter((free.length ? free : names).map((n) => alterBy.get(n)), shop);
  };
  const craftBy = (name, variant) => {
    for (const list of Object.values(read.craft || {})) {
      for (const r of list) if (r.name === name && (variant == null || r.variant === variant)) return r;
    }
    return null;
  };
  /** 같은 이름 요리·제작 레시피 전부(변형 번호마다 하나, 읽은 순서) */
  const craftAll = (name) => {
    const out = [];
    const vs = new Set();
    for (const list of Object.values(read.craft || {})) {
      for (const r of list) {
        if (r.name !== name || vs.has(r.variant)) continue;
        vs.add(r.variant);
        out.push(r);
      }
    }
    return out;
  };
  /** 어떻게 얻는지: 제작표 → 가공 목록 → 채집 목록 → 제작 목록 순 */
  const howOf = (name) => {
    const row = recipes.get(name);
    if (row && HOWS.includes(row.how)) return row.how;
    if (alterOf(name)) return '가공';
    if (gatherOf(name)) return FISH_RE.test(name) ? '낚시' : '채집';
    if (craftBy(name, null)) return '제작';
    return null;
  };
  /** 가공 하나의 재료·생산량·시간(공방표, 없으면 기본값). 시간을 모르면 같은 등급으로 어림(est) */
  const know = (name) => {
    const k = alterKnown(shop, name);
    if (k.sec > 0) return k;
    const est = estimateSec(shop, name);
    return est > 0 ? { ...k, sec: est, est: true } : k;
  };
  // 시설에 넣어 둔 가공(가공 중·대기·끝났는데 안 받음)으로 곧 들어올 양: 가공품 이름(괄호 뗌) → 개수
  const incoming = new Map();
  for (const w of read.works || []) {
    if (!w || !w.name) continue;
    const a = alterBy.get(w.name);
    const per = (a && a.makes) || know(w.name).makes || 1;
    const k = nameKey(baseName(w.name));
    incoming.set(k, (incoming.get(k) || 0) + per);
  }
  return { bag, gatherSet, gatherOf, alterAll, alterBy, alterOf, craftBy, craftAll, howOf, know, incoming };
}

export const BUY_MAX = 20;

/** 채집할 때 1번에 1개씩 드는 소모품(37번). 게임 답에 이름이 나오면 배운 이름(state.consumables)이 먼저 */
export const GATHER_CONSUMABLE = { 우유: '빈 병', '물이 든 병': '빈 병' };
export const CONSUMABLE_REASON = '소모품 없음';
/** 그 채집물에 드는 소모품 이름(모르면 ''). learned: { 채집물: { name } } */
export function consumableOf(item, learned = null) {
  const l = learned && Object.prototype.hasOwnProperty.call(learned, item) ? learned[item] : null;
  if (l && l.name) return l.name;
  return Object.prototype.hasOwnProperty.call(GATHER_CONSUMABLE, item) ? GATHER_CONSUMABLE[item] : '';
}
/** 소모품 없음 답(message)에서 소모품 이름 찾기: 따옴표·괄호 안의 한글 이름 중 그 채집물이 아닌 것. 없으면 '' */
export function consumableFromMessage(message, item) {
  const s = String(message || '');
  for (const m of s.matchAll(/['"‘“「\[(]([^'"’”」\])]{1,30})['"’”」\])]/g)) {
    const n = m[1].trim();
    if (/[가-힣]/.test(n) && nameKey(n) !== nameKey(item)) return n;
  }
  return '';
}

/**
 * 사다 주세요: 이번 주 남은 교환에 필요한데 채집·가공·제작으로 못 구하는 재료(제작표 '직접', 요리가 아닌 것).
 * week: 서버 prep.week [{ name, need }](일일 교환은 남은 날 수만큼) → [{ name, need, bag, buy, for: [교환 물품] }]
 * 위에서부터 '필요 − 가방'으로 내려가며 세고(같은 재료는 합침), 직접 구할 재료는 가방에 있어도 총 필요 수로 센다
 * (살 개수 = 필요 − 가방, 0이면 자동 체크).
 * 채집에 드는 소모품(빈 병 등, consumables: 배운 이름)도 센다: 캐야 하는 개수만큼. 교환·레벨업 재료에 목표(laborTargets) 사슬까지
 * (목표의 '직접' 재료는 여기에 안 올림). stuck: 소모품이 없어 지금 막힌 채집 [{ name, qty, why }] (다른 데서 안 셌을 때만 더함)
 */
export function buyList({ read, settings = {}, week = [], gatherable = null, shop = null, consumables = null, stuck = [] }) {
  const recipes = recipeMap(settings);
  const { bag, alterOf, craftBy, howOf, know, incoming } = lookups(read, recipes, gatherable, shop);
  const cats = read.cats || {};
  const left = new Map(); // 가방에서 아직 다른 곳에 안 쓴 양(여러 교환이 같은 재료를 쓸 때 나눔)
  const inLeft = new Map(); // 시설에서 곧 받을 양 중 아직 안 쓴 것
  const take = (n, q) => {
    const k = nameKey(n);
    const have = left.has(k) ? left.get(k) : bag(n);
    const u = Math.min(have, q);
    left.set(k, have - u);
    const k2 = nameKey(baseName(n));
    const coming = inLeft.has(k2) ? inLeft.get(k2) : incoming.get(k2) || 0;
    const u2 = Math.min(coming, q - u);
    inLeft.set(k2, coming - u2);
    return q - u - u2;
  };
  const out = new Map();
  const direct = (n) => howOf(n) === '직접' && !isFood(n, cats);
  const add = (name, q, top) => {
    const k = nameKey(name);
    if (!out.has(k)) out.set(k, { name, need: 0, for: new Set() });
    const x = out.get(k);
    x.need += q;
    x.for.add(top);
  };
  // name이 q개 필요: 직접 구할 재료면 총량을 세고, 아니면 가방에서 빼고 모자란 만큼 만드는 재료로 내려간다.
  // top: 어디에 쓰는지(교환 물품 바로 아래 단계의 이름, 교환 물품을 그대로 사는 거면 '교환', 레벨업이면 '중갑 제작 레벨업')
  // 캘 수도 만들 수도 없는지는 제작표의 '직접'으로만 본다(레벨업 재료도 처음 보면 실행기가 찾아봐서 제작표에 넣음)
  let goalOnly = false; // 목표 사슬을 세는 중: 소모품만 올림
  const counted = new Set(); // 소모품을 센 채집물
  const need = (name, q, top, depth) => {
    if (q <= 0 || depth > MAX_DEPTH) return;
    if (direct(name)) return goalOnly ? undefined : add(name, q, depth === 0 ? '교환' : top);
    const short = take(name, q);
    if (short <= 0) return;
    const how = howOf(name);
    const row = recipes.get(name);
    const rowInputs = row && Array.isArray(row.inputs) ? row.inputs : [];
    if (how === '요리' || how === '제작') {
      const live = craftBy(name, row && row.variant != null ? row.variant : null);
      const makes = (live && live.makes) || (row && row.makes) || 1;
      const inputs = live ? live.inputs : rowInputs;
      const count = Math.ceil(short / makes);
      for (const i of inputs) need(i.name, i.qty * count, top, depth + 1);
    } else if (how === '가공') {
      // 제작표에 재료가 적혀 있으면 그것으로, 아니면 공방표(배운 재료) + 가공 목록의 모자란 재료로
      const a = rowInputs.length ? null : alterOf(name);
      const k = a ? know(a.name) : { inputs: [], makes: 0 };
      const works = Math.ceil(short / ((rowInputs.length ? row.makes : (a && a.makes) || k.makes) || 1));
      const inputs = rowInputs.length ? rowInputs.map((i) => ({ name: i.name, qty: i.qty }))
        : mergeInputs(k.inputs, a && !a.ok ? (a.missing || []).map((m) => ({ name: m.name, qty: m.req })) : []);
      for (const i of inputs) need(i.name, i.qty * works, top, depth + 1);
    }
    // 채집·낚시는 직접 캐니 사다 주세요가 아님. 다만 채집에 드는 소모품(빈 병)은 캘 개수만큼 사야 함
    else if (how === '채집') {
      const c = consumableOf(name, consumables);
      if (c) {
        add(c, short, depth === 0 ? '교환' : top);
        counted.add(nameKey(name));
      }
    }
  };
  for (const r of week || []) if (r && typeof r.name === 'string' && r.need > 0) need(r.name, r.need, r.name, 0);
  // 레벨업 재료(교환 다음): 먼저 할 스킬 전부 + 그다음 스킬 2개의 레벨업 한 번 분량(표의 횟수).
  // 만들 물건은 가방에 있어도 새로 만드니(경험치) 그 재료부터 센다
  if (Array.isArray(read.skills) && read.skills.length) {
    const table = levelTable(settings);
    const firsts = levelFirst(settings);
    const order = skillOrder(read.skills, firsts);
    const pick = [...order.filter((x) => firsts.includes(x.name)), ...order.filter((x) => !firsts.includes(x.name)).slice(0, 2)];
    for (const sk of pick) {
      const e = table.find((x) => x && x.skill === sk.name);
      if (!e || (e.how !== '요리' && e.how !== '제작' && e.how !== '가공')) continue;
      const top = `${sk.name} 레벨업`;
      const row = recipes.get(e.name);
      if (e.how === '가공') {
        const a = alterOf(e.name);
        const k = know(a ? a.name : e.name);
        const inputs = mergeInputs(k.inputs, a && !a.ok ? (a.missing || []).map((m) => ({ name: m.name, qty: m.req })) : []);
        for (const i of inputs) need(i.name, i.qty, top, 1);
        continue;
      }
      const live = craftBy(e.name, e.variant != null ? e.variant : row && row.variant != null ? row.variant : null);
      const inputs = live ? live.inputs : row && Array.isArray(row.inputs) ? row.inputs : [];
      for (const i of inputs) need(i.name, i.qty * (e.count || 1), top, 1);
    }
  }
  // 목표(계속 만들 것): 유지 수까지 모자란 만큼의 사슬. 맨 위가 레벨로 막혔으면 재료 1번 몫만(계획과 같게)
  goalOnly = true;
  for (const t of targetsOf(settings)) {
    const row = recipes.get(t.name);
    const live = craftBy(t.name, row && row.variant != null ? row.variant : null);
    if (bag(t.name) < t.keep && live && !live.ok && live.reason && live.reason !== 'not_enough_ingredient') {
      for (const i of live.inputs) need(i.name, i.qty, t.name, 1);
    } else need(t.name, t.keep, t.name, 0);
  }
  goalOnly = false;
  for (const s of stuck || []) {
    const c = s && s.qty > 0 ? consumableOf(s.name, consumables) : '';
    if (c && !counted.has(nameKey(s.name))) add(c, s.qty, s.why || s.name);
  }
  return [...out.values()].slice(0, BUY_MAX).map((x) => {
    const b = bag(x.name);
    return { name: x.name, need: x.need, bag: b, buy: Math.max(0, x.need - b), for: [...x.for].slice(0, 4) };
  });
}

export const BUY_KEEP_MS = 24 * 60 * 60_000;

/**
 * 사다 주세요 목록 다듬기: 살 게 있는 줄 + 모자랐다가 가방에 들어온 줄(하루 동안 '자동 체크'로 남김).
 * 처음부터 가방에 넉넉했던 재료는 넣지 않는다. short: 이름 → 마지막으로 모자랐던 시각. 돌려줌 { rows, short }
 */
export function keepBuy(rows, short = {}, now = Date.now()) {
  const s = { ...(short && typeof short === 'object' ? short : {}) };
  for (const r of rows) if (r.buy > 0) s[r.name] = now;
  for (const k of Object.keys(s)) if (!(now - s[k] < BUY_KEEP_MS)) delete s[k];
  return { rows: rows.filter((r) => r.buy > 0 || s[r.name]), short: s };
}

/** 점호로 읽은 가방 개수(검색한 이름 names만)로 사다 주세요 줄의 가방·살 개수를 고친다 */
export function refreshBuyBag(rows, bagItems, names) {
  if (!bagItems || !Array.isArray(rows)) return rows || [];
  const asked = new Set(names.map(nameKey));
  const byKey = new Map();
  for (const [k, v] of Object.entries(bagItems)) byKey.set(nameKey(k), (byKey.get(nameKey(k)) || 0) + (v || 0));
  return rows.map((r) => {
    if (!asked.has(nameKey(r.name))) return r;
    const b = byKey.get(nameKey(r.name)) || 0;
    return { ...r, bag: b, buy: Math.max(0, r.need - b) };
  });
}

/**
 * 할 일 목록 만들기.
 * input: { read, settings, need: [{name, need}], mode: '노동'|'준비'|'야근', blocked: { key: { until, reason } }, now,
 *          gatherLog: [[이번 묶음에 채집한 이름들], ...], fishing: 낚시 중인 이름|null, gatherable: [{name, toolOk}]|null }
 * 돌려줌: { lines, notes, blocks: [{ key, reason }], unknown: [제작표에 없는 이름], manual: [직접 요리 필요], buy: [직접 구할 것],
 *          levelSkipped: 같은 레벨업 제작을 연달아 해서 이번엔 레벨업을 못 넣음, levelWhy: ['스킬(대상): 못 한 이유'],
 *          visit: { group, at, due, next } 가공 시설 방문(lib/workshop.mjs visitPlan), workshop: 앱 공방 줄,
 *          levelFacs: 이번에 레벨업 재료 가공이 쓴 시설, spare: 방문 전 짧게 할 레벨업 채집(채집 줄이 없을 때),
 *          wakeAt: 야근이면 기상 시각 }
 * 야근(mode '야근'): 받기 → 시설마다 긴 가공(교환 → 후반 재료)을 기상 시각(NIGHT_WAKE)까지 끝나는 만큼만. 채집·제작·레벨업은 안 함.
 * 낮(노동): 먼저 할 스킬의 레벨업 재료 가공 몫으로 그 시설 칸을 비워 두고(최대 PRI_RESERVE_MAX칸, 실제로 넣을 만큼만)
 *   그 가공을 먼저 넣는다. 레벨업 재료 시설에는 긴 교환 가공을 넣지 않고 야근으로 미룬다(주간 마감 24시간 안이면 넣음).
 *   line: { key, step(STEP), kind: collect|alter|craft|gather|fish|stop, name, how, count, text, cmd, why, skill?, levelUp?, pri?, verify?, fac?, target? }
 * levelLog: 최근 레벨업으로 한 줄의 key(연달아 같은 제작 막기용, 오래된 것부터)
 * collectAvoid: { 시설: 최근 받기에 실패한 가공품 이름 } (다른 이름으로 받기)
 */
export function buildPlan({ read, settings = {}, need = [], week = null, mode = '노동', blocked = {}, now = Date.now(), gatherLog = [], fishing = null, gatherable = null, levelLog = [], shop = null, collectAvoid = {}, _probe = false }) {
  const prepOnly = mode === '준비';
  const night = mode === '야근';
  const wakeAt = night ? nextKstAt(now, NIGHT_WAKE) : null;
  const recipes = recipeMap(settings);
  const lines = [];
  const notes = [];
  const blocks = [];
  const unknown = new Set();
  const manual = new Set();
  const buy = new Set();
  const tools = new Set(); // 하려던 채집인데 채집 목록에서 도구가 없거나 고장(ToolOk=false)인 것
  const levelUnknown = new Set(); // 레벨업 재료인데 제작표·가공·채집·레시피 어디에도 없는 것(실행기가 찾아봄)
  const used = new Map(); // 이번 목록에서 쓰기로 한 양
  const seen = new Set();
  let seq = 0;

  const { bag, gatherSet, gatherOf, alterAll, alterBy, alterOf, craftBy, craftAll, howOf, know, incoming } = lookups(read, recipes, gatherable, shop);
  // 가공 시설 방문 규칙: 시설마다 방문 시각을 계산해서, 지금 들를 시설(묶음)에만 받기·넣기를 한다
  const unitMs = (Number(settings.laborUnitMin) > 0 ? Number(settings.laborUnitMin) : UNIT_MIN) * 60_000;
  const facs = facilityTimes(read.works, shop, { base: Number.isFinite(read.at) ? read.at : now, now, unitMs });
  const visit = visitPlan(facs, now);
  const dueSet = new Set(visit.due ? visit.group : []);
  const collecting = new Set(); // 이번에 받기 줄을 넣은 시설(받으면 끝난 칸이 빔)
  const facUsed = new Map(); // 이번 목록에서 시설마다 넣기로 한 수
  const levelFacs = new Set(prepOnly ? [] : levelFacsOf(shop, now)); // 레벨업 재료를 가공하는 시설(최근)
  const planLevelFacs = new Set(); // 이번 목록에서 레벨업 재료 가공이 쓰는 시설
  // 먼저 할 스킬(기본 중갑·경갑) 레벨업 재료 몫: 레벨업만 미리 짜 보고(교환·미션은 빼고) 그 가공이 쓰는 시설마다
  // 넣을 만큼 칸을 비워 둔다(최대 PRI_RESERVE_MAX칸). 교환·다른 레벨업·후반 재료는 그 몫을 뺀 칸만 쓴다.
  // 미리 짠 레벨업 재료 시설은 낮에 긴 교환 가공을 넣지 않는 데도 쓴다(레벨업보다 교환이 먼저 짜이므로).
  const priSkills = new Set(prepOnly || night ? [] : levelFirst(settings));
  const probe = !_probe && priSkills.size && (read.skills || []).length
    ? buildPlan({ read, settings, need, week, mode, blocked, now, gatherLog, fishing, gatherable, levelLog, shop, collectAvoid, _probe: true })
    : null;
  const priHold = new Map(probe ? Object.entries(probe.priSlots) : []);
  const probeFacs = new Set(probe ? probe.levelFacs : []);
  const priUsed = new Map(); // 먼저 할 스킬 레벨업 재료가 이번에 쓴 칸
  // 목표(계속 만들 것, 12-18 새 우선순위): 노동 낮만. 사슬에 든 이름(끝난 목표 가공은 바로 받음)과 그 가공 시설
  // (낮엔 긴 후반 재료·교환 가공을 안 넣어서 목표 재료 가공이 몇 시간씩 밀리지 않게)
  const goals = prepOnly || night ? [] : targetsOf(settings);
  const goalNames = new Set();
  const goalFacs = new Set();
  const goalWalk = (n, d) => {
    const k = nameKey(n);
    if (d > MAX_DEPTH || goalNames.has(k)) return;
    goalNames.add(k);
    const row = recipes.get(n);
    const crafts = craftAll(n);
    const ins = [...crafts.flatMap((r) => r.inputs), ...(row && Array.isArray(row.inputs) ? row.inputs : [])];
    const a = !crafts.length && (!row || row.how === '가공') ? alterOf(n) : null;
    if (a) {
      const k2 = know(a.name);
      if (k2.fac) goalFacs.add(k2.fac);
      ins.push(...k2.inputs, ...(a.missing || []));
    }
    for (const i of ins) if (i && i.name) goalWalk(i.name, d + 1);
  };
  for (const t of goals) goalWalk(t.name, 0);
  /**
   * 가공 넣기 자리: name을 want번 넣고 싶을 때 지금 넣을 수 있는 수(0이면 안 넣음, 이유는 notes).
   * - 시설을 모르면 1번(넣어 보고 시설을 배움). 작업이 없는 시설은 넣을 게 있으면 바로 감.
   * - 작업이 있는 시설은 방문 시각이 된 묶음일 때만(시설엔 필요할 때만 감).
   * - 빈칸 = 칸 수 − 작업 수(끝났는데 안 받은 것도 칸을 차지함, 이번에 받으면 그 칸은 빔).
   *   칸 수를 '가득 참'으로 확인하지 않았으면 1칸 더 넣어 봄(늘었으면 배우고, 가득 참이면 그 수로 확인).
   */
  const room = (name, fac, want, pri = false) => {
    if (want <= 0) return 0;
    if (dry) return want; // 사슬 채집 재료 셈(18번): 가공은 들어간 셈으로 치고 그 아래로 내려감
    if (!fac) {
      // 시설을 모름: 이 가공은 1번만 넣어 보고 시설을 배움
      if (facUsed.get('?' + name)) return 0;
      facUsed.set('?' + name, 1);
      return 1;
    }
    const f = facs.get(fac);
    // pri: true(먼저 할 스킬 레벨업 재료) | 'goal'(목표 재료: 먼저 짜므로 비워 둔 칸도 씀) | false.
    // 이번에 받으러 가는 시설(끝난 목표 가공을 바로 받는 시설 포함)은 방문 시각 전이어도 넣는다
    if (!night && f && f.visitAt != null && !dueSet.has(fac) && !collecting.has(fac)) {
      const at = visit.group.includes(fac) ? visit.at : f.visitAt;
      notes.push(`${name}: ${fac} 다음 방문 ${hm(Math.max(at, now))}에 넣어요`);
      return 0;
    }
    const slots = f ? f.slots : DEFAULT_SLOTS;
    const taken = f ? (collecting.has(fac) ? f.pending : f.total) : 0;
    const hold = pri ? 0 : Math.max(0, (priHold.get(fac) || 0) - (priUsed.get(fac) || 0));
    const free = slots - taken + (f && f.sure ? 0 : 1) - (facUsed.get(fac) || 0);
    const cap = free - hold;
    if (cap <= 0) {
      notes.push(free > 0 ? `${name}: ${fac} 남은 ${free}칸은 먼저 할 레벨업 재료 몫` : `${name}: 가공 자리 없음(${fac} ${slots}칸)`);
      return 0;
    }
    const n = Math.min(want, cap);
    facUsed.set(fac, (facUsed.get(fac) || 0) + n);
    if (pri === true) priUsed.set(fac, (priUsed.get(fac) || 0) + n);
    return n;
  };
  /**
   * 낮(노동)에는 긴 후반 재료를 레벨업 재료를 가공하는 시설에 넣지 않는다: 시설은 1건씩 차례로 가공해서
   * 레벨업 재료(실크 등)가 몇 시간씩 밀린다(12-16 '실크: 가공 자리 없음' 30번 넘게). 가공 시간을 모르면 긴 것으로 본다.
   * 시설을 모르면 1번 넣어 보고 시설을 배운다(room이 1번만).
   */
  const lateTooLong = (k) => {
    const lf = new Set([...levelFacs, ...planLevelFacs, ...probeFacs, ...goalFacs]);
    if (!lf.size) return false;
    // 시설을 모르면 레벨업 재료 시설일 수 있다고 본다(12-18 12:51 최상급 실크: 시설을 배우려고 1번 넣었더니
    // 옷감 가공 시설이었고, 시간도 몰라서 그 시설을 16:26까지 막음). 레벨업 재료 시설이 없을 때만 넣어 보고 배운다.
    if (k.fac && !lf.has(k.fac)) return false;
    // 가공 시간을 모르면(같은 등급으로 어림한 값도) 긴 것으로 본다
    return !(k.sec > 0 && !k.est && k.sec * 1000 <= unitMs);
  };
  /** 낮에 안 넣는 이유: 시설·시간을 몰라서면 그 이유, 알면 null(부르는 쪽 문구) */
  const unsureLong = (name, k) =>
    !k.fac ? `${name}: 가공 시설을 몰라(${goals.length ? '목표·' : ''}레벨업 재료 시설일 수 있음) 낮엔 안 넣어요`
      : !(k.sec > 0) || k.est ? `${name}: 가공 시간을 몰라 긴 가공으로 보고 낮엔 ${facWord(k.fac)}(${k.fac})에 안 넣어요`
        : null;
  /** 낮에 긴 가공을 안 넣는 시설 이름: 목표 재료 시설(레벨업 재료 시설이 아니면) | 레벨업 재료 시설 */
  const facWord = (fac) => (goalFacs.has(fac) && !levelFacs.has(fac) && !planLevelFacs.has(fac) && !probeFacs.has(fac) ? '목표 재료 시설' : '레벨업 재료 시설');
  /** 낮에 레벨업 재료 시설에 안 넣을 긴 교환 가공(시간·시설을 모르면 긴 것으로 봄). 주간 마감 24시간 안이면 넣음 */
  const weekUrgent = weekEndsAt(now) - now < WEEK_URGENT_MS;
  const tradeTooLong = (k) => !prepOnly && !night && !weekUrgent && lateTooLong(k);
  const inUsed = new Map(); // 시설에서 곧 받을 양 중 이번 목록에서 셈에 넣은 양
  /** 가공품 name이 시설에서 q개 들어오는 셈으로 치고, 그만큼 뺀 나머지를 돌려준다 */
  const takeIncoming = (n, q) => {
    const k = nameKey(baseName(n));
    const u = Math.min(q, Math.max(0, (incoming.get(k) || 0) - (inUsed.get(k) || 0)));
    if (u > 0) inUsed.set(k, (inUsed.get(k) || 0) + u);
    return q - u;
  };
  const reserved = new Map((need || []).filter((r) => r && r.need > 0).map((r) => [r.name, r.need]));
  const reservedByKey = new Map([...reserved].map(([n, q]) => [nameKey(n), q]));
  /** 다른 일에 써도 되는 양 = 가방 − 교환용 몫 − 이번 목록에서 이미 쓰기로 한 양 */
  const avail = (n) => Math.max(0, bag(n) - (reserved.get(n) ?? reservedByKey.get(nameKey(n)) ?? 0) - (used.get(nameKey(n)) || 0));
  const use = (n, q) => used.set(nameKey(n), (used.get(nameKey(n)) || 0) + q);
  // 이번 주 남은 교환에 쓸 양(서버 prep.week)
  const weekNeed = new Map();
  for (const r of Array.isArray(week) ? week : []) if (r && r.name && r.need > 0) weekNeed.set(nameKey(r.name), r.need);
  const keep = Number(settings.laborLevelKeep) > 0 ? Number(settings.laborLevelKeep) : LEVEL_KEEP;
  // 가방이 차면 레벨업·기본 재료 채집은 쉼(교환·미션 부족분만 캠)
  const bagLimit = Number(settings.laborBagMax) > 0 ? Number(settings.laborBagMax) : BAG_FULL_PCT;
  const bagFull = typeof read.bagPct === 'number' && read.bagPct >= bagLimit;
  const bagNote = () => notes.push(`가방 ${read.bagPct}%: 레벨업·기본 재료 채집은 쉬어요(가방 정리 필요)`);
  if (bagFull && !prepOnly && !night) bagNote(); // 가방 때문에 쉬는 이유는 늘 남김(채집 줄을 짜기 전에도)
  /** 레벨업으로 만든 것이 가방에 너무 많음: 이번 주 교환에 쓸 양 + keep 넘음 → 그 레시피는 쉼 */
  const tooMany = (n) => bag(n) > keep + (weekNeed.get(nameKey(n)) || 0);
  const keepNote = (n) => `${n}: 가방에 ${bag(n)}개(레벨업으로 ${keep}개 넘게 있음)라 쉬어요`;
  /**
   * 요리 후보: 이번 주 교환 요리 중 모자란 것(최근 레벨업에 덜 쓴 것 → 많이 모자란 것 먼저) → 레벨업 표 요리(table).
   * 교환 요리를 만들면 경험치도 얻고 교환 준비도 된다.
   */
  const cookChoices = (tableFood) => {
    const recent = (n) => levelLog.filter((k) => k === 'craft:' + n).length;
    const foods = (Array.isArray(week) ? week : [])
      .filter((r) => r && r.name && r.need > 0 && (recipes.get(r.name) || {}).how === '요리')
      .map((r) => ({ name: r.name, short: r.need - bag(r.name) }))
      .filter((x) => x.short > 0)
      .sort((a, b) => recent(a.name) - recent(b.name) || b.short - a.short);
    if (tableFood && !foods.some((x) => x.name === tableFood)) foods.push({ name: tableFood, short: 0, table: true });
    return foods;
  };
  const unblocks = new Set();
  const isBlocked = (key) => {
    const b = blocked[key];
    if (!b || !(b.until > now)) return false;
    // 소모품 없음(37번): 막힐 때보다 그 소모품이 가방에 늘었으면(사 왔으면) 바로 다시
    if (b.use && bag(b.use) > (b.had || 0)) {
      unblocks.add(key);
      return false;
    }
    return true;
  };
  // 같은 이름 가공을 이름으로 넣었더니 시설 레벨 부족 레시피가 들어가 '커넥터로 못 넣음'으로 막은 것(blocked[…].same):
  // 목록에서 그 이름의 시설 레벨 부족이 사라지면(시설 레벨업 등) 06:00까지 기다리지 않고 바로 다시(unblocks → 실행기가 풂)
  const alterBlocked = (n) => {
    const key = 'alter:' + n;
    if (!isBlocked(key)) return false;
    if (blocked[key].same && !(alterAll.get(n) || []).some((a) => a.reason === 'insufficient_facility_level')) {
      unblocks.add(key);
      return false;
    }
    return true;
  };
  /** 같은 이름 가공인데 이름으로 넣었을 때 무엇이 들어가는지 아직 확인 안 함(지금 모양 기준) → 그 모양 */
  const sameUnsure = (n) => {
    const sig = sameSig(alterAll.get(n));
    const t = sig ? know(n).same : null;
    return sig && !(t && t.tried === sig) ? sig : '';
  };
  const baseList = Array.isArray(settings.laborBase) ? settings.laborBase : [];
  const baseOf = (n) => baseList.find((b) => b && b.name === n) || null;
  const atMax = (n) => {
    const b = baseOf(n);
    return b ? bag(n) >= (b.max || b.min * 2) : false;
  };
  // 같은 재료는 두 묶음 넘게 연달아 캐지 않는다
  const tooOften = (n) => gatherLog.length >= 2 && gatherLog.slice(-2).every((g) => Array.isArray(g) && g.includes(n));

  let dry = false; // 사슬 채집 재료 셈 중(가공·제작 줄은 넣지 않고 채집 줄만 남김)
  let dryAlone = false; // 빈자리 후보 셈(⑦): 이미 있는 채집 줄의 목표는 안 건드림
  const push = (line) => {
    if (dry && line.kind !== 'gather') return true;
    if (line.kind !== 'alter' && seen.has(line.key)) {
      // 같은 채집이 다른 곳에도 필요: 목표를 더함(어느 한쪽이 끝까지면 끝까지)
      const old = line.kind === 'gather' && !dryAlone ? lines.find((l) => l.key === line.key) : null;
      if (old && 'target' in old) {
        const sum = old.target == null || line.target == null ? null : old.target + line.target;
        old.target = sum == null || sum > GATHER_FULL ? null : sum;
      }
      return false;
    }
    seen.add(line.key);
    if (line.kind === 'alter' && line.sec == null) line = { ...line, sec: know(line.name).sec || 0 }; // 짧은 것 먼저 넣으려고
    lines.push({ ...line, seq: seq++ });
    return true;
  };
  const why = (step) => STEP_WHY[step];

  const L = {
    collect: (c) => ({ key: 'collect:' + c.facility, kind: 'collect', name: c.facility, pick: c.name, how: '가공', text: `${c.facility} 가공품 받기`, cmd: connectorCmd('complete_altering_work', { displayName: c.name }) }),
    alter: (name, tail) => ({ key: 'alter:' + name, kind: 'alter', name, how: '가공', text: `${name} 가공 넣기${tail ? ' (' + tail + ')' : ''}`, cmd: connectorCmd('execute_altering', { displayName: name }) }),
    craft: (name, variant, count, makes, how, tail) => ({
      key: 'craft:' + name, kind: 'craft', name, how, count, variant: variant ?? null,
      text: `${name} ${count * makes}개 ${how === '요리' ? '요리' : '제작'}${tail ? ' (' + tail + ')' : ''}`,
      cmd: connectorCmd('execute_crafting', variant != null ? { displayName: name, variant, craftCount: count } : { displayName: name, craftCount: count }),
    }),
    gather: (name, tail) => ({ key: 'gather:' + name, kind: 'gather', name, how: '채집', text: `${name} 채집${tail ? ' (' + tail + ')' : ''}`, cmd: connectorCmd('execute_gathering', { displayName: name }) }),
    fish: (name) => ({ key: 'gather:' + name, kind: 'fish', name, how: '낚시', text: `${name} 자동 낚시`, cmd: connectorCmd('execute_gathering', { displayName: name }) }),
    stop: () => ({ key: 'stop', kind: 'stop', name: '', how: '', text: '자동 낚시 멈춤', cmd: connectorCmd('stop_action') }),
  };

  /** 교환용 재료를 쓸 수 있는 가공인데 그 재료에 여유가 없으면 [재료, 교환용 몫], 아니면 null (쓰는 양을 몰라서) */
  const reserveLock = (name, purposeStep) => {
    if (purposeStep === STEP.trade) return null;
    for (const [r, q] of reserved) {
      const users = read.uses[r];
      if (Array.isArray(users) && users.includes(name) && bag(r) < q + RESERVE_MARGIN) return [r, q];
    }
    return null;
  };
  /** 가공 넣기: 교환용 재료를 쓸 수 있는 가공은 여유가 있을 때만 */
  const reserveSafeAlter = (name, purposeStep) => {
    const lock = reserveLock(name, purposeStep);
    if (lock) notes.push(`${name}: ${lock[0]}는 교환용이라 이번엔 가공 안 함`);
    return !lock;
  };

  /**
   * 야근 가공 넣기: 긴 가공(노동 한 단위보다 길고 시간을 아는 것)만, 시설마다 기상 시각까지 끝나는 만큼만.
   * 시설은 넣은 순서대로 하나씩 가공하므로 시설이 다 끝나는 때(nightEnd)에 가공 시간을 더해 가며 센다.
   * 재료가 모자라면 그 재료 중 긴 가공으로 만드는 것(예: 상급 옷감+ ← 상급 옷감)만 넣는다.
   */
  const nightEnd = new Map();
  const nightAlter = (name, a, k, rest, tag, depth) => {
    if (!a.ok && a.reason && a.reason !== 'not_enough_ingredient' && a.reason !== 'queue_full') {
      notes.push(`${name}: ${blockText(a.reason, { how: '가공' })}`);
      return false;
    }
    if (!(k.sec > 0)) {
      notes.push(`${name}: 가공 시간을 몰라 밤엔 안 넣어요`);
      return false;
    }
    if (k.sec * 1000 <= unitMs) {
      notes.push(`${name}: 짧은 가공이라 낮에 넣어요`);
      return false;
    }
    if (!k.fac) {
      notes.push(`${name}: 가공 시설을 몰라 밤엔 안 넣어요`);
      return false;
    }
    const f = facs.get(k.fac);
    const end = nightEnd.get(k.fac) ?? Math.max(now, f ? f.end : now);
    const fit = Math.floor((wakeAt - end) / (k.sec * 1000));
    if (fit <= 0) {
      notes.push(`${name}: ${k.fac}는 기상(${hm(wakeAt)})까지 더 넣을 시간이 없어요`);
      return false;
    }
    const want = Math.min(fit, Math.ceil(rest / (a.makes || k.makes || 1)));
    const inputs = mergeInputs(k.inputs, a.ok ? [] : (a.missing || []).filter((m) => m.req > 0).map((m) => ({ name: m.name, qty: m.req })));
    let n = inputs.length ? Math.min(want, ...inputs.map((i) => Math.floor(avail(i.name) / i.qty))) : a.ok ? 1 : 0;
    if (n <= 0) {
      let any = false;
      for (const i of inputs) {
        const lack = i.qty * want - avail(i.name);
        if (lack > 0) any = obtain(i.name, lack, tag.step, depth + 1) || any;
      }
      if (!any) notes.push(`${name}: 재료가 모자라 밤엔 못 넣어요`);
      return any;
    }
    const same = sameUnsure(name); // 같은 이름 가공: 처음 한 번은 가방 차이로 확인(22번 나)
    const verify = (k.src !== '확인' || !!same) && !(k.tried && now - k.tried < VERIFY_RETRY_MS);
    if (verify) n = 1; // 재료를 가방 차이로 확인하기 전에는 1번만
    const m = room(name, k.fac, n);
    if (!m) return false;
    for (const i of inputs) use(i.name, i.qty * m);
    nightEnd.set(k.fac, end + m * k.sec * 1000);
    let pushed = false;
    for (let j = 0; j < m; j++) {
      const v = verify && j === 0 ? { verify: true } : {};
      pushed = push({ ...L.alter(name, `야근: ${hm(end + (j + 1) * k.sec * 1000)} 끝`), ...tag, fac: k.fac, makes: a.makes, ...(same ? { same } : {}), ...v }) || pushed;
    }
    return pushed;
  };

  /**
   * 같은 이름 요리·제작 레시피 고르기: 제작표의 번호(이름#번호) → 먼저 고를 재료를 쓰는 것(PREFER_INPUT) → 지금 되는 것 → 첫 번째.
   * 고른 레시피에 구할 길이 없는 재료(직접·모름)가 모자라면 그게 안 모자란 다른 레시피(12-18: 상급 마법 유탄 부품은 나(황야의 마나석)
   * 먼저, 황야가 모자라면 가). 하나뿐이면 그것, 없으면 null
   */
  const pickCraft = (name, row) => {
    const all = craftAll(name);
    if (all.length <= 1) return all[0] || null;
    const pin = PREFER_INPUT[name];
    const pref = (row && row.variant != null ? all.find((r) => r.variant === row.variant) : null)
      || (pin ? all.find((r) => r.inputs.some((i) => nameKey(i.name) === nameKey(pin))) : null)
      || all.find((r) => r.ok) || all[0];
    const stuck = (r) => r.inputs.some((i) => avail(i.name) < i.qty && (howOf(i.name) === '직접' || howOf(i.name) === null));
    if (!stuck(pref)) return pref;
    return all.find((r) => r !== pref && !stuck(r) && (r.ok || !r.reason || r.reason === 'not_enough_ingredient')) || pref;
  };

  /**
   * name을 qty만큼 구하는 일을 목록에 넣는다(재료가 모자라면 재료 구하기를 먼저).
   * 돌려줌: 줄을 하나라도 넣었으면 true
   */
  const obtain = (name, qty, step, depth = 0, extra = {}) => {
    if (qty <= 0 || depth > MAX_DEPTH) return false;
    const how = (extra.how && HOWS.includes(extra.how) ? extra.how : null) || howOf(name);
    const lvUp = step === STEP.level && depth === 0;
    const goalStep = step === STEP.target; // 목표(계속 만들 것)와 그 재료
    const pri = step === STEP.level && !!extra.skill && priSkills.has(extra.skill); // 먼저 할 스킬의 레벨업(재료 포함)
    const slotPri = pri ? true : goalStep ? 'goal' : false; // 가공 칸: 먼저 할 스킬·목표는 비워 둔 칸도 씀
    const tag = { step, why: why(step), ...(extra.skill ? { skill: extra.skill } : {}), ...(lvUp ? { levelUp: true } : {}), ...(pri ? { pri: true } : {}), ...(goalStep && extra.goal ? { goal: extra.goal } : {}) };
    // 재료 구하기로 내려갈 때는 스킬(목표)만 넘긴다(횟수·방법은 그 물건 것이 아님)
    const sub = extra.skill ? { skill: extra.skill, level: extra.level } : extra.goal ? { goal: extra.goal } : {};
    // 레벨업 줄은 왜 하는지 보이게: 만드는 줄은 '레벨업: 스킬 LvN', 그 재료 줄은 '레벨업 재료: 스킬'. 목표는 '목표: 가방 n/유지 수'·'목표 재료: 목표'
    const lvTail = step === STEP.level && extra.skill
      ? (lvUp ? `레벨업: ${extra.skill}${typeof extra.level === 'number' ? ' Lv' + extra.level : ''}` : `레벨업 재료: ${extra.skill}`)
      : goalStep && extra.goal
        ? (depth === 0 ? `목표: 가방 ${bag(name)}/${extra.keep || '?'}` : `목표 재료: ${extra.goal}`)
        : '';
    if (how === null) {
      if (step === STEP.trade) unknown.add(name);
      // 가공·채집 목록을 다 읽었을 때만(못 읽어서 모르는 건 찾아보지 않음). 목표는 목표 이름도 찾아봄
      else if (((step === STEP.level && depth > 0) || goalStep) && (read.alter || []).length && gatherSet) levelUnknown.add(name);
      notes.push(`${name}: 만드는 방법을 몰라요(제작표)`);
      return false;
    }
    if (how === '직접') {
      if (isFood(name, read.cats)) {
        manual.add(name);
        notes.push(`${name}: 직접 요리 필요`);
      } else {
        buy.add(name);
        notes.push(`${name}: 직접 구해야 해요(상점·교환 등)`);
      }
      return false;
    }
    // 야근: 가공 넣기만(채집·낚시·요리·제작은 밤엔 안 함)
    if (night && how !== '가공') return false;
    if (how === '채집' || how === '낚시') {
      const g = gatherOf(name);
      if (g) name = g.name; // 채집 목록의 정확한 이름으로
      // 이미 막혀 있으면(도구 없음 포함) 다시 알리지 않음
      if (isBlocked('gather:' + name)) {
        if (step === STEP.level || step === STEP.target) notes.push(`${name}: 막혀서 쉬는 중`);
        return false;
      }
      if (g && g.toolOk === false) {
        blocks.push({ key: 'gather:' + name, reason: '도구 없음·고장' });
        tools.add(name);
        return false;
      }
      // 후반 재료 채집도 같은 재료는 두 묶음 넘게 연달아 캐지 않음(29번 나)
      if (step === STEP.late && tooOften(name)) {
        notes.push(`${name}: 두 묶음 연달아 캐서 이번엔 다른 일`);
        return false;
      }
      // 레벨업 재료는 모자란 만큼이라 최대치를 넘겨도 캔다
      if (step !== STEP.trade && !((step === STEP.level || goalStep) && depth > 0) && atMax(name)) return false;
      if (bagFull && step !== STEP.trade && step !== STEP.mission) {
        bagNote();
        return false;
      }
      if (how === '낚시') return push({ ...L.fish(name), ...tag });
      const short = step === STEP.trade || step === STEP.mission ? { short: Math.ceil(qty) } : {}; // 넘어져서 못 캐면 사다 주세요에 올릴 양
      return push({ ...L.gather(name, step === STEP.trade || step === STEP.mission ? `부족 ${qty}개` : lvTail), ...tag, target: gatherTarget(qty), ...short });
    }
    if (how === '가공') {
      const a = alterOf(name, alterBlocked);
      if (!a) {
        notes.push(`${name}: 가공 목록에 없어요`);
        return false;
      }
      const product = name; // 구하려는 가공품(시설에서 곧 받을 양은 이 이름으로 셈)
      name = a.name; // 가공 목록의 정확한 이름(예: 철괴 → 철괴(철 광석))으로 넣는다
      // 레벨업 재료 가공이 막혔거나(시설 레벨·쉬는 중) 이번에 못 넣어도 그 시설은 레벨업 재료 시설: 낮에 긴 가공을 안 넣어서
      // 막힘이 풀렸을 때 시설이 몇 시간씩 묶여 있지 않게(23번)
      if (step === STEP.level && know(name).fac) planLevelFacs.add(know(name).fac);
      if (goalStep && know(name).fac) goalFacs.add(know(name).fac);
      if (alterBlocked(name)) {
        if (step === STEP.level || goalStep) notes.push(`${name}: 막혀서 쉬는 중`);
        return false;
      }
      // 시설에 넣어 둔 가공(가공 중·대기·안 받음)으로 곧 들어올 양은 빼고 센다(같은 가공을 또 넣지 않게)
      const rest = takeIncoming(product, qty);
      if (rest <= 0) {
        if (step === STEP.level || goalStep) notes.push(`${baseName(product)}: 시설에서 받을 것으로 충분(가공 중)`);
        return false;
      }
      const k = know(name);
      if (step === STEP.level && k.fac) planLevelFacs.add(k.fac);
      if (night) return nightAlter(name, a, k, rest, tag, depth);
      if (step === STEP.late && !prepOnly && lateTooLong(k)) {
        notes.push(unsureLong(name, k) || `${name}: 긴 가공이라 낮엔 ${facWord(k.fac)}(${k.fac})에 안 넣어요`);
        return false;
      }
      const want = Math.ceil(rest / (a.makes || k.makes || 1));
      // 이 가공의 재료: 공방표(배운 재료) + 가공 목록의 모자란 재료
      const inputs = mergeInputs(k.inputs, a.ok ? [] : (a.missing || []).filter((m) => m.req > 0).map((m) => ({ name: m.name, qty: m.req })));
      /** n번 넣을 재료 중 모자란 몫부터 구함(교환용 몫은 안 건드리고 따로 더 구함) */
      const getInputs = (n) => {
        let any = false;
        // 후반 재료(29번 가): 다음 LATE_AHEAD건에 드는 만큼만(가방에 그만큼 있으면 안 구함)
        const m = step === STEP.late ? Math.min(n, LATE_AHEAD) : n;
        for (const i of inputs) {
          const lack = i.qty * m - avail(i.name);
          if (lack > 0) any = obtain(i.name, lack, step, depth + 1, sub) || any;
        }
        return any;
      };
      if (step === STEP.trade && tradeTooLong(k)) {
        notes.push(unsureLong(name, k) || `${name}: 긴 가공(${Math.round(k.sec / 60)}분)이라 낮엔 ${facWord(k.fac)}(${k.fac})에 안 넣고 야근 때 넣어요`);
        // 밤에 넣을 재료는 낮에 모아 둔다(모자란 몫만 구하고, 있는 몫은 다른 일에 안 씀)
        const any = getInputs(want);
        for (const i of inputs) use(i.name, Math.min(avail(i.name), i.qty * want));
        return any;
      }
      if (a.ok || (dry && a.reason === 'queue_full')) {
        // 재료를 가방 차이로 확인한 적이 없으면 확인용으로 표시(실행기가 그 가공 1번만 따로 넣고 전후 가방을 비교).
        // 같은 이름 가공이 여럿이면(지금 모양으로) 처음 한 번은 꼭 확인: 이름으로 넣으면 어느 레시피가 들어가는지 모름(22번 나)
        const same = sameUnsure(name);
        let verify = (k.src !== '확인' || !!same) && !(k.tried && now - k.tried < VERIFY_RETRY_MS);
        const sameTag = same ? { same } : {};
        if (!inputs.length) {
          // 재료를 모름: 교환용 재료를 쓸 수도 있으니 여유가 있을 때만, 1번만 넣고 배움
          const lock = reserveLock(name, step);
          if (lock) {
            const [r, q] = lock;
            if (step === STEP.level || goalStep) {
              // 레벨업·목표: 교환용 몫은 건드리지 않고, 그 재료를 따로 더 만든다(교환용 + 여유분이 될 때까지)
              notes.push(`${name}: ${r}는 교환용이라 ${r}부터 따로 더 만들어요`);
              return obtain(r, q + RESERVE_MARGIN - bag(r), step, depth + 1, sub);
            }
            notes.push(`${name}: ${r}는 교환용이라 이번엔 가공 안 함`);
            return false;
          }
          if (!room(name, k.fac, 1, slotPri)) return false;
          return push({ ...L.alter(name, lvTail), ...tag, fac: k.fac, makes: a.makes, ...sameTag, ...(verify ? { verify: true } : {}) });
        }
        // 재료로 되는 만큼만 넣고, 모자란 몫은 그 재료부터 구한다
        let n = Math.min(want, Math.min(...inputs.map((i) => Math.floor(avail(i.name) / i.qty))));
        const mark = lines.length;
        const any = n < want ? getInputs(want) : false;
        // 낮: 레벨업 사슬의 긴 단계(합금강괴 50분)는 앞 단계가 다 모인 뒤에, 필요한 만큼 한 번에.
        // 이번에 같은 시설에 짧은 앞 단계(강철괴·철괴)를 넣으면 긴 단계는 다음 방문에(시설은 넣은 순서대로 하나씩 가공:
        // 긴 것 뒤에서 짧은 단계가 기다리지 않게, 12-16 17:50 합금강괴 3건 뒤 강철괴·철괴가 20:26까지 기다림)
        if (n > 0 && n < want && (step === STEP.level || goalStep) && !prepOnly && !night && !(k.sec > 0 && k.sec * 1000 <= unitMs)
          && lines.slice(mark).some((l) => l.kind === 'alter' && l.fac === k.fac && l.sec > 0 && l.sec * 1000 <= unitMs)) {
          for (const i of inputs) use(i.name, i.qty * n); // 지금 있는 재료는 이 가공 몫으로 남겨 둠
          notes.push(`${name}: ${k.fac}에 짧은 앞 단계를 먼저 넣고, 긴 가공은 재료가 다 모인 다음 방문에 넣어요`);
          return any;
        }
        if (n <= 0) {
          // 게임은 넣을 수 있다는데 알던 재료로는 모자람: 가방에 있는데 교환용·이번 목록 몫이면 안 넣고,
          // 가방에도 없으면 알던 재료가 틀린 것 → 1번만 넣어 보고 가방 차이로 다시 확인
          const inBag = Math.min(...inputs.map((i) => Math.floor(bag(i.name) / i.qty)));
          if (inBag > 0 || (k.tried && now - k.tried < VERIFY_RETRY_MS)) {
            if (!any) notes.push(`${name}: 재료 모자람(${inputs.map((i) => `${i.name} ${i.qty}`).join(', ')})`);
            return any;
          }
          n = 1;
          verify = true;
        }
        // 재료를 가방 차이로 확인하기 전에는 1번만(확인한 뒤에 나머지를 넣음: 모르는 재료가 더 들 수 있음)
        if (verify) n = 1;
        // 재료는 지금 못 넣어도(다음 방문 때) 이 가공 몫으로 남겨 둔다
        for (const i of inputs) use(i.name, i.qty * n);
        const m = room(name, k.fac, n, slotPri);
        let pushed = false;
        // 재료 확인은 첫 줄만(실행기가 그 줄 앞뒤로 가방을 읽음), 나머지는 그대로 넣기
        for (let j = 0; j < m; j++) pushed = push({ ...L.alter(name, lvTail), ...tag, fac: k.fac, makes: a.makes, ...sameTag, ...(verify && j === 0 ? { verify: true } : {}) }) || pushed;
        return pushed || any;
      }
      if (a.reason === 'queue_full') {
        notes.push(`${name}: 가공 자리 없음`);
        return false;
      }
      // 재료 부족: 필요한 횟수만큼의 재료부터(그때 모자란 재료 + 공방표로 아는 재료)
      if (a.reason === 'not_enough_ingredient') return getInputs(want);
      // 목록만 보고 안 됨(시설·스킬 레벨 등): 시간으로 막지 않고 이번 묶음에서만 뺀다(실행기가 기록만)
      blocks.push({ key: 'alter:' + name, reason: blockText(a.reason, { how: '가공' }) });
      return false;
    }
    // 요리·제작
    if (isBlocked('craft:' + name)) {
      if (step === STEP.level) notes.push(`${name}: 막혀서 쉬는 중`);
      return false;
    }
    const row = recipes.get(name);
    const live = pickCraft(name, row);
    const makes = (live && live.makes) || (row && row.makes) || 1;
    const inputs = live ? live.inputs : row && Array.isArray(row.inputs) ? row.inputs : null;
    if (live && !live.ok && live.reason && live.reason !== 'not_enough_ingredient') {
      blocks.push({ key: 'craft:' + name, reason: blockText(live.reason, { how, skill: extra.skill }) });
      return false;
    }
    if (!inputs) {
      if (step === STEP.trade) unknown.add(name);
      notes.push(`${name}: 재료를 몰라요(제작표)`);
      return false;
    }
    const count = Math.max(1, Math.min(MAX_CRAFT_COUNT, extra.count || Math.ceil(qty / makes)));
    let lacking = false;
    let any = false;
    for (const i of inputs) {
      const lack = i.qty * count - avail(i.name);
      if (lack > 0) {
        lacking = true;
        any = obtain(i.name, lack, step, depth + 1, sub) || any;
      }
    }
    if (lacking) return any;
    for (const i of inputs) use(i.name, i.qty * count);
    const variant = live ? live.variant : row ? row.variant : null;
    // 같은 이름 레시피가 여럿이면 어느 것인지 보이게(커넥터는 variant로 그 레시피를 만듦, 없으면 ambiguous_recipe로 거절)
    const many = live && craftAll(name).length > 1;
    const vTail = many ? `레시피 ${variant}: ${inputs.slice(0, 3).map((i) => i.name).join('·')}` : '';
    return push({ ...L.craft(name, variant, count, makes, how, [lvTail, vTail].filter(Boolean).join(', ')), ...tag });
  };

  // 0. 자동 낚시 중이면 먼저 멈춘다(다른 행동을 하면 어차피 끊김)
  if (fishing) push({ ...L.stop(), step: STEP.collect, why: '낚시' });

  // ① 가공: 끝난 것 받기 — 방문 시각이 된 시설(묶음)만. 끝난 목표 재료 가공이 있는 시설은 방문 시각 전이어도 바로 받는다(12-18).
  //    빈칸 채우기는 아래 단계에서 넣고, 정렬로 받기 바로 뒤에 온다
  for (const f of completedPicks(read.works || [], collectAvoid)) {
    const goalDone = goals.length > 0 && (read.works || []).some((w) => w.facility === f.facility && w.done && goalNames.has(nameKey(baseName(w.name))));
    if (!night && !dueSet.has(f.facility) && !goalDone) continue;
    push({ ...L.collect(f), step: STEP.collect, why: !night && !dueSet.has(f.facility) ? '목표 재료 받기' : why(STEP.collect) });
    collecting.add(f.facility);
  }

  /**
   * 목표 하나(12-18): 가방이 유지 수보다 적으면 사슬 아래부터 만든다(재료가 모자라면 재료부터: 가공·채집·아래 단계 제작).
   * 한 번에 지금 재료로 되는 만큼(없으면 1번 몫의 재료부터). runs를 주면 그만큼(⑦ 빈자리 후보).
   * 맨 위 제작이 시설·스킬 레벨로 막혔으면(최상급 치명타 비약: 약품 제작대 레벨 부족) 그 재료를 1번 만들 만큼만 준비해 둔다.
   */
  const goalObtain = (t, runs = 0) => {
    const short = t.keep - bag(t.name);
    if (short <= 0) return false;
    const row = recipes.get(t.name);
    const top = pickCraft(t.name, row);
    const extra = { goal: t.name, keep: t.keep };
    if (top && !top.ok && top.reason && top.reason !== 'not_enough_ingredient') {
      if (!dry) notes.push(`${t.name}: ${blockText(top.reason, { how: '제작' })}라 재료만 1번 만들 만큼 준비해요`);
      let any = false;
      for (const i of top.inputs) {
        const lack = i.qty - avail(i.name);
        if (lack > 0) any = obtain(i.name, lack, STEP.target, 1, extra) || any;
        else use(i.name, i.qty); // 준비해 둔 몫은 다른 일에 안 씀
      }
      return any;
    }
    const makes = (top && top.makes) || (row && row.makes) || 1;
    let count = runs;
    if (!count) {
      const ins = top ? top.inputs : row && Array.isArray(row.inputs) ? row.inputs : [];
      const can = ins.length ? Math.min(...ins.map((i) => Math.floor(avail(i.name) / i.qty))) : 0;
      count = can > 0 ? Math.min(can, Math.ceil(short / makes)) : 1;
    }
    return obtain(t.name, short, STEP.target, 0, { ...extra, count });
  };

  // ★ 목표 (노동 낮만, 12-18 새 우선순위 ①②): 목표 재료 가공을 시설에 먼저 넣고(비워 둔 칸도 씀), 목표 제작은 사슬 아래부터.
  //   교환용 몫은 쓰지 않는다(연금술 부스러기도 교환 몫을 먼저 남김)
  if (!_probe) for (const t of goals) goalObtain(t);
  const scrapLow = goals.length && goalNames.has(nameKey(SCRAP_NAME)) && bag(SCRAP_NAME) < SCRAP_LOW ? bag(SCRAP_NAME) : null;
  if (scrapLow != null) notes.push(`${SCRAP_NAME} ${scrapLow}개: ${SCRAP_LOW}개 아래예요(교환용 몫을 먼저 남겨요)`);

  // ④ 레벨업 (노동만, 목표 다음, 제작 스킬 6개만 — 채집 스킬 레벨업은 안 함, 12-18): 먼저 할 스킬(설정, 기본 중갑·경갑 제작)은
  //    모두 해 보고, 그중 하나라도 줄을 넣었으면 끝. 아니면 나머지를 레벨 낮은 순으로 보다가 줄을 넣은 스킬 하나.
  //    재료가 없으면 다음 스킬로 넘어가지 않고 그 재료부터 채집·가공한다(교환용 몫은 안 건드림, 모자라면 따로 더 만듦).
  //    다음 스킬로 넘어가는 건 막혔거나(레벨·도구·레시피) 재료를 구할 길이 없을 때, 같은 제작을 연달아 3번 했을 때,
  //    레벨업으로 만든 것이 가방에 너무 많을 때(tooMany)뿐.
  let levelSkipped = false;
  const levelWhy = []; // 앞에서 못 한 레벨업 스킬과 이유(기록용, LEVEL_WHY_MAX개까지)
  const levelSkills = () => skillOrder((read.skills || []).filter((s) => LEVEL_SKILLS.includes(s.name)), levelFirst(settings));
  const levelRow = (table, s) => table.find((x) => x && x.skill === s.name && (x.how === '제작' || x.how === '가공'));
  if (!prepOnly && !night && read.skills.length) {
    const table = levelTable(settings);
    const streak = (key) => levelLog.length >= LEVEL_STREAK_MAX && levelLog.slice(-LEVEL_STREAK_MAX).every((k) => k === key);
    const firsts = new Set(levelFirst(settings));
    let priDone = false; // 먼저 할 스킬 중 줄을 넣은 게 있음
    for (const s of levelSkills()) {
      const isPri = firsts.has(s.name);
      if (priDone && !isPri) break;
      const e = levelRow(table, s);
      if (!e) continue;
      const before = lines.length;
      const nb = notes.length;
      const bb = blocks.length;
      const extra = { skill: s.name, level: s.level, count: e.count, how: e.how };
      if (streak((e.how === '가공' ? 'alter:' : 'craft:') + e.name)) {
        notes.push(`${e.name}: 레벨업으로 연달아 ${LEVEL_STREAK_MAX}번 해서 이번엔 다른 스킬`);
        if (levelWhy.length < LEVEL_WHY_MAX) levelWhy.push(`${s.name}(${e.name}): 연달아 ${LEVEL_STREAK_MAX}번 해서 이번엔 다른 스킬`);
        levelSkipped = true;
        continue;
      }
      if (tooMany(e.name)) {
        notes.push(keepNote(e.name));
        if (levelWhy.length < LEVEL_WHY_MAX) levelWhy.push(`${s.name}(${e.name}): 가방에 ${bag(e.name)}개라 쉼`);
        continue;
      }
      obtain(e.name, e.how === '가공' ? 1 : e.count || 1, STEP.level, 0, extra);
      // 먼저 할 스킬이 가공 자리(시설 칸·방문 시각) 때문에 줄을 못 넣었으면, 다른 스킬로 넘어가기 전에
      // 그 사슬 맨 아래 채집 재료(철 광석 등)부터 모자란 만큼 캔다(19번 목표 개수)
      if (isPri && !_probe && lines.length === before && notes.slice(nb).some((x) => /가공 자리 없음|다음 방문/.test(x))) {
        chainGather(e, extra);
      }
      if (lines.length > before) {
        levelSkipped = false;
        if (isPri) {
          priDone = true; // 먼저 할 스킬은 둘 다(모두) 해 봄
          continue;
        }
        break;
      }
      if (levelWhy.length < LEVEL_WHY_MAX) {
        const r = [...new Set([...notes.slice(nb), ...blocks.slice(bb).map((b) => `${b.key.split(':').slice(1).join(':')}: ${b.reason}`)])];
        levelWhy.push(`${s.name}(${e.name}): ${r.length ? r.slice(0, 4).join(', ') : '이번 목록에 이미 있거나 넣을 줄 없음'}`);
      }
    }
  }

  // 미리 짜 보기: 먼저 할 스킬 레벨업 재료 가공이 시설마다 넣을 칸(최대 PRI_RESERVE_MAX)과 레벨업 재료 시설
  if (_probe) {
    const priSlots = {};
    for (const l of lines) if (l.kind === 'alter' && l.pri && l.fac) priSlots[l.fac] = Math.min(PRI_RESERVE_MAX, (priSlots[l.fac] || 0) + 1);
    return { priSlots, levelFacs: [...planLevelFacs] };
  }

  /**
   * 사슬 채집 재료(18번): 시설에 자리가 있다고 치고 레벨업 대상을 다시 따라 내려가서, 가공·제작 줄은 버리고
   * 그 아래 모자란 채집 줄만 남긴다(목표 = 모자란 양 + 여유, 19번). 쓰기로 한 양·곧 받을 양 셈은 되돌린다.
   */
  function chainGather(e, extra) {
    const keepUsed = new Map(used);
    const keepIn = new Map(inUsed);
    const nn = notes.length;
    const before = lines.length;
    dry = true;
    try {
      obtain(e.name, e.how === '가공' ? 1 : e.count || 1, STEP.level, 0, extra);
    } finally {
      dry = false;
    }
    used.clear();
    for (const [k, v] of keepUsed) used.set(k, v);
    inUsed.clear();
    for (const [k, v] of keepIn) inUsed.set(k, v);
    notes.length = nn;
    const got = lines.slice(before).map((l) => l.name);
    if (got.length) notes.push(`${extra.skill}: 가공 자리가 없어 그 재료(${got.join(', ')})부터 캐요`);
  }

  // ② 미션 (노동만, 목표·레벨업이 안 쓰는 여력에)
  if (!prepOnly && !night) {
    for (const m of read.missions || []) {
      if (m.done || m.goal <= m.cur) continue;
      const left = m.goal - m.cur;
      const label = `미션: ${m.title} ${m.cur}/${m.goal}`;
      if (/채집/.test(m.desc)) {
        const pick = pickBase(true);
        if (pick) push({ ...L.gather(pick, label), step: STEP.mission, why: why(STEP.mission) });
      } else if (/요리/.test(m.desc)) {
        // 이번 주 교환 요리 중 모자란 것 먼저, 없으면 레벨업 표 요리(미션이라 가방 개수는 안 봄)
        const e = levelTable(settings).find((x) => x.how === '요리');
        for (const c of cookChoices(e ? e.name : '')) {
          const n = Math.min(left, MAX_CRAFT_COUNT, c.table ? left : c.short);
          if (obtain(c.name, n, STEP.mission, 0, { count: n, how: '요리' })) break;
        }
      } else if (/가공/.test(m.desc)) {
        // 아무 가공 1건: 후반 재료 먼저, 낮엔 레벨업 재료 시설에 긴 가공은 안 넣음
        const late = (Array.isArray(settings.laborLate) ? settings.laborLate : []).map((x) => x.name);
        // 같은 이름 가공은 이름으로 넣었을 때 무엇이 들어가는지 확인한 것만(확인은 계획의 다른 줄이 함)
        const firsts = [...alterBy.values()].filter((x) => x.ok && !lateTooLong(know(x.name)) && !sameUnsure(x.name) && !alterBlocked(x.name));
        const a = firsts.find((x) => late.includes(x.name)) || firsts[0];
        if (a && reserveSafeAlter(a.name, STEP.mission) && room(a.name, know(a.name).fac, 1)) {
          push({ ...L.alter(a.name), step: STEP.mission, why: why(STEP.mission), fac: know(a.name).fac });
        }
      }
      // 던전·몬스터·음식 먹기 같은 미션은 커넥터로 못 해서 넘어간다
    }
  }

  // ③ 교환 물품 부족분 (곳간의 '부족' = 필요 − 가방, 목표·레벨업이 안 쓰는 여력에). 일일 교환은 언제든, 주간 교환 몫(weekly)은
  //    주간 마감 24시간 안에만(교환 준비 '준비'는 다). 교환용 몫(reserved)은 늘 전부 남겨 둔다
  for (const r of need || []) {
    if (!r || !(r.need > 0)) continue;
    const wk = !prepOnly && !weekUrgent && r.weekly > 0 ? Math.min(r.weekly, r.need) : 0;
    const short = r.need - wk - bag(r.name);
    if (short > 0) obtain(r.name, short, STEP.trade);
    else if (wk > 0 && r.need - bag(r.name) > 0) notes.push(`${r.name}: 주간 교환 몫은 마감 24시간 전부터 구해요`);
  }

  // ⑤ 기본 재료 최소 보유량 (노동만): 최소 아래인 것 중 비율이 가장 낮은 것 하나, 돌아가며
  function pickBase(forMission, skip = null) {
    const cands = baseList
      .filter((b) => b && b.name && !isBlocked('gather:' + b.name) && !tooOften(b.name) && !atMax(b.name))
      .filter((b) => !skip || !skip.has('gather:' + b.name))
      .filter((b) => (gatherSet ? gatherSet.has(b.name) && gatherSet.get(b.name).toolOk !== false : true))
      .filter((b) => !FISH_RE.test(b.name))
      .map((b) => ({ name: b.name, r: (bag(b.name) + 1) / Math.max(1, b.min) }))
      .filter((b) => forMission || b.r <= 1)
      .sort((a, b) => a.r - b.r);
    return cands.length ? cands[0].name : null;
  }
  const baseLine = (b, fill = false) => {
    const e = baseOf(b);
    return { ...L.gather(b, `최소 ${e.min} 아래: ${bag(b)}개`), step: STEP.base, why: why(STEP.base), target: gatherTarget((e.max || e.min * 2) - bag(b)), ...(fill ? { fill: true } : {}) };
  };
  if (!prepOnly && !night) {
    const b = bagFull ? null : pickBase(false);
    if (b) push(baseLine(b));
  }

  // ⑥ 후반 재료 목표 (노동만): 낮엔 긴 가공을 목표·레벨업 재료 시설에 안 넣음(lateTooLong)
  if (!prepOnly) {
    for (const t of Array.isArray(settings.laborLate) ? settings.laborLate : []) {
      if (!t || !t.name) continue;
      const short = t.target - bag(t.name);
      if (short > 0) obtain(t.name, short, STEP.late);
    }
  }

  // ⑦ 긴 일 빈자리 (노동 낮만, 12-18 새 순서): 이번 긴 일(채집·요리·제작)이 LONG_SLOTS보다 적으면 서 있지 않게
  //    ① 목표 재료 채집(다음 TARGET_AHEAD번 만들 몫) → ② 제작 레벨업 재료 채집(사슬 맨 아래, 레벨 낮은 순) → ③ 기본 재료 최소 아래.
  //    채집 스킬 레벨업·후반 재료 채집으로는 안 채움. 자동 낚시가 있으면 그 뒤는 다음 묶음이라 안 채움.
  //    채집 줄이 하나도 없으면 첫 후보를 spare로(방문이 가까우면 실행기가 방문 시각에 멈추는 짧은 채집으로 씀)
  const fillCands = [];
  if (!prepOnly && !night && !bagFull) {
    /** 시설에 자리가 있다고 치고 따라 내려가서 채집 줄만 후보로(목록·쓰기로 한 양·막힘은 그대로 되돌림) */
    const dryRun = (fn) => {
      const keepUsed = new Map(used);
      const keepIn = new Map(inUsed);
      const keepSeen = new Set(seen);
      const nn = notes.length;
      const nb = blocks.length;
      const before = lines.length;
      dry = true;
      dryAlone = true;
      try {
        fn();
      } finally {
        dry = false;
        dryAlone = false;
      }
      used.clear();
      for (const [k, v] of keepUsed) used.set(k, v);
      inUsed.clear();
      for (const [k, v] of keepIn) inUsed.set(k, v);
      notes.length = nn;
      blocks.length = nb;
      seen.clear();
      for (const k of keepSeen) seen.add(k);
      return lines.splice(before).filter((l) => l.kind === 'gather').map((l) => ({ ...l, fill: true }));
    };
    for (const t of goals) fillCands.push(...dryRun(() => goalObtain(t, TARGET_AHEAD)));
    if (read.skills.length) {
      const table = levelTable(settings);
      for (const s of levelSkills()) {
        const e = levelRow(table, s);
        if (!e || tooMany(e.name) || isBlocked((e.how === '가공' ? 'alter:' : 'craft:') + e.name)) continue;
        fillCands.push(...dryRun(() => obtain(e.name, e.how === '가공' ? 1 : e.count || 1, STEP.level, 0, { skill: s.name, level: s.level, count: e.count, how: e.how })));
      }
    }
    if (!lines.some((l) => l.kind === 'fish')) {
      const longN = () => lines.filter((l) => l.kind === 'gather' || l.kind === 'craft').length;
      for (const c of fillCands) {
        if (longN() >= LONG_SLOTS) break;
        if (!seen.has(c.key)) push(c);
      }
      while (longN() < LONG_SLOTS) {
        const b = pickBase(false, seen);
        if (!b || !push(baseLine(b, true))) break;
      }
    }
  }

  // 방문 전 짧게 할 채집(채집 줄이 없을 때, 실행기가 방문 시각에 멈춤: 목표 개수를 줄인 셈): ⑦ 후보 중 아직 안 넣은 첫 것
  let spare = null;
  if (!lines.some((l) => l.kind === 'gather')) {
    spare = fillCands.find((c) => !seen.has(c.key)) || null;
    if (!spare && !prepOnly && !night && !bagFull) {
      const b = pickBase(false, seen);
      if (b) spare = baseLine(b);
    }
  }

  // 정렬: 자동 낚시 멈춤 → 받기 → 가공 넣기 → 나머지는 순서(STEP_ORDER: 목표 → 레벨업 → 미션·교환 → 기본 재료 → 후반 재료).
  // 가공은 시설이 넣은 순서대로 하나씩 하므로 짧은 가공(노동 한 단위 안) 먼저, 긴 가공(모르면 긴 것으로) 나중.
  // 같은 길이끼리는 목표 재료 → 먼저 할 스킬 레벨업 재료 → 그 밖(순서대로)
  const rank = (l) => (l.kind === 'stop' ? 0 : l.kind === 'collect' ? 1 : l.kind === 'alter' ? 2 : 3);
  const long = (l) => (l.kind === 'alter' && !(l.sec > 0 && l.sec * 1000 <= unitMs) ? 1 : 0);
  const first = (l) => (l.kind !== 'alter' ? 0 : l.step === STEP.target ? 0 : l.pri ? 1 : 2);
  const ord = (l) => STEP_ORDER[l.step] ?? 9;
  lines.sort((a, b) => rank(a) - rank(b) || long(a) - long(b) || first(a) - first(b) || ord(a) - ord(b) || a.seq - b.seq);
  return {
    lines: lines.map(({ seq: _s, ...l }) => l), notes: [...new Set(notes)], blocks, unblocks: [...unblocks], unknown: [...unknown], manual: [...manual], buy: [...buy], tools: [...tools], levelUnknown: [...levelUnknown], levelSkipped, levelWhy,
    visit, workshop: workshopRows(facs, visit), levelFacs: [...new Set([...planLevelFacs, ...probeFacs])], goalFacs: [...goalFacs], spare, bagFull: bagFull ? read.bagPct : null, bagLimit, wakeAt, scrapLow,
  };
}

/**
 * 할 일이 없어 쉴 때 기록에 남길 이유(27번 가): 가방(한도 넘음) · 레벨업 못 한 스킬 · 참고 앞 3개.
 * 12-17 13:20~14:26에 가방 때문에 64분 쉬었는데 기록엔 이유가 없었다.
 */
export function restReason(plan) {
  const parts = [];
  if (plan.bagFull != null) parts.push(`가방 ${plan.bagFull}%(한도 ${plan.bagLimit}%)라 채집 쉬어요`);
  if (plan.levelWhy && plan.levelWhy.length) parts.push('레벨업 못 한 스킬: ' + plan.levelWhy.join(' / '));
  const notes = (plan.notes || []).filter((x) => !/^가방 \d+%/.test(x)).slice(0, 3);
  if (notes.length) parts.push('참고: ' + notes.join(' / '));
  return parts.length ? parts.join(' · ') : '넣을 줄이 없어요(막힌 일·방문 시각만)';
}

/** 채집 한 번의 최대 시간(게임 한도 9분) */
export const GATHER_MAX_MS = 9 * 60_000;
/** 다음 가공 시설 방문까지 이보다 짧으면 채집을 새로 시작하지 않는다(가는 데만 걸림) */
export const MIN_GATHER_MS = 3 * 60_000;
/** 요리·제작 한 줄 어림(짧음) */
export const CRAFT_MS = 90_000;

/**
 * 이번 묶음에 실제로 실행할 줄: 낚시 멈춤·받기·가공 넣기(시설 빈칸만큼, 계획에서 정함) + 오래 걸리는 일 최대 maxLong.
 * 자동 낚시는 시작하면 끝나지 않으므로 그 뒤 줄은 다음 묶음으로 미룬다.
 * nextAt(다음 가공 시설 방문 시각)이 가까우면(채집 2번 + 3분 안) 그 전에 끝날 일만: 요리·제작은 짧아서 먼저,
 * 채집은 1번만 하고 방문 시각에 멈추도록 cutAt을 단다(하던 일을 끊지 않으려고 목표 개수를 줄인 셈).
 * 채집 줄이 없으면 spare(레벨업 채집)를 쓴다. 남은 시간이 MIN_GATHER_MS보다 짧으면 채집은 안 함(실행기는 방문 시각까지 쉼).
 */
export function execLines(lines, { maxLong = LONG_SLOTS, now = Date.now(), nextAt = null, spare = null } = {}) {
  const budget = nextAt ? nextAt - now : Infinity;
  const tight = budget < 2 * GATHER_MAX_MS + MIN_GATHER_MS;
  const quick = [];
  const longs = [];
  for (const l of lines) {
    if (l.kind === 'gather' || l.kind === 'craft' || l.kind === 'fish') {
      if (longs.length >= maxLong) continue;
      if (tight && l.kind === 'gather' && longs.some((x) => x.kind === 'gather')) continue; // 방문이 가까우면 채집은 1번만
      longs.push(l);
      if (l.kind === 'fish') break;
      continue;
    }
    quick.push(l);
  }
  // 자동 낚시도 방문 시각 전에 끝나게(실행기가 그때까지만 기다렸다가 다음 묶음에서 멈추고 들름)
  if (!tight) return [...quick, ...longs.map((l) => (l.kind === 'fish' && nextAt ? { ...l, cutAt: nextAt } : l))];
  // 방문이 가까우면: 요리·제작(짧음)을 먼저 하고, 채집은 맨 뒤에서 방문 시각에 멈춤
  if (!longs.some((x) => x.kind === 'gather' || x.kind === 'fish') && spare && longs.length < maxLong) longs.push(spare);
  const crafts = [];
  let left = budget;
  for (const l of longs.filter((x) => x.kind === 'craft')) {
    if (left < CRAFT_MS) break;
    crafts.push(l);
    left -= CRAFT_MS;
  }
  const tail = [];
  const g = longs.find((x) => x.kind === 'gather');
  if (g && left >= MIN_GATHER_MS) tail.push(left < GATHER_MAX_MS + 30_000 ? { ...g, cutAt: nextAt } : g);
  // 자동 낚시는 시작만 하고 방문 시각까지 기다림(다음 묶음에서 멈추고 들름). 채집이 방문 시각까지 하거나
  // 남은 시간이 MIN_GATHER_MS보다 짧으면 안 켬(12-18 12:52 방문 3분 전에 켜서 10분 기다림, 13:03 방문 시각에 또 켬)
  const f = longs.find((x) => x.kind === 'fish');
  if (f && !tail.length && left >= MIN_GATHER_MS) tail.push({ ...f, cutAt: nextAt });
  return [...quick, ...crafts, ...tail];
}

/**
 * 자동 낚시를 켠 뒤 다음 묶음까지 기다릴 때: 설정한 낚시 시간(분), 다음 가공 시설 방문 시각(cutAt)이 먼저면
 * 그 시각 + wakeMs(그때 다 끝나 있게)까지만. 그 묶음이 낚시를 멈추고 시설에 들른다.
 */
export function fishWaitUntil(now, fishMin, cutAt = null, wakeMs = 5000) {
  const end = now + Math.max(1, Number(fishMin) || 10) * 60_000;
  return cutAt ? Math.min(end, cutAt + wakeMs) : end;
}

/**
 * 채집 중 공격받아 넘어짐(25번, 12-17 달걀 6번: 바로 다시 가면 또 넘어짐). 그 채집물만 쉰다(다른 일은 계속).
 * 처음엔 FALL_REST_MS, 하루(06:00 기준) FALL_DAY_MAX번째면 다음 06:00까지(사람에게 넘김: 알림·사다 주세요).
 * prev: 지난 기록 { day: 그날이 끝나는 06:00, n }. 돌려줌 { rec, n, allDay, until, reason }
 */
export const FALL_REST_MS = 3_600_000;
export const FALL_DAY_MAX = 2;
export function fallBlock(prev, now, tries = 1) {
  const day = nextKstAt(now, '06:00');
  const n = (prev && prev.day === day ? prev.n || 0 : 0) + Math.max(1, tries || 1);
  const allDay = n >= FALL_DAY_MAX;
  return { rec: { day, n }, n, allDay, until: allDay ? day : now + FALL_REST_MS, reason: allDay ? `공격받아 넘어짐(오늘 ${n}번)` : '공격받아 넘어짐' };
}

/**
 * 다시 할 줄(key)을 오래 걸리는 일 중 맨 앞으로: 받기·가공 넣기 같은 빠른 줄 바로 뒤.
 * 계획에 그 줄이 없으면(이제 필요 없음) 그대로. 새 배열을 돌려준다.
 */
export function retryFirst(lines, key) {
  const i = key ? lines.findIndex((l) => l.key === key) : -1;
  if (i < 0) return lines;
  const rest = lines.filter((_, k) => k !== i);
  const at = rest.findIndex((l) => l.kind === 'gather' || l.kind === 'craft' || l.kind === 'fish');
  rest.splice(at < 0 ? rest.length : at, 0, lines[i]);
  return rest;
}

// ---------- 실행 결과 ----------

const SKIP_CODES = new Set(['queue_full', 'timeout', 'canceled', 'interrupted_by_attack', 'stopped_by_user', 'no_completed_work', 'no_completed_work_at_facility', 'not_completed_yet', 'no_altering', 'invalid_state', 'not_enough_ingredient']);

/**
 * 명령 결과 하나 → { outcome: ok|skip|block|stop, code, reason }
 * stop(노동 전체 멈춤)은 팝업, 로그아웃·게임 꺼짐, 가방 가득 참(과 정령의 날개 없음)뿐.
 */
export function classifyCall(call) {
  if (!call || call.denied) return { outcome: 'skip', code: 'denied', reason: '실행 안 됨' };
  if (call.exitCode === 5) return { outcome: 'stop', code: 'disconnected', reason: '로그아웃·게임 꺼짐' };
  if (isPopup(call.stdout)) return { outcome: 'stop', code: 'popup', reason: '1시간 팝업' };
  const v = parseJson(call.stdout);
  const body = v && typeof v === 'object' && v.body && typeof v.body === 'object' ? v.body : v;
  const code = (v && typeof v.error === 'string' && v.error) || (body && typeof body.error === 'string' && body.error) || '';
  if (code === 'overweight') return { outcome: 'stop', code, reason: '가방 가득 참' };
  if (code === 'not_enough_currency' || code === 'cost_payment_failed') return { outcome: 'stop', code, reason: '정령의 날개 부족' };
  if (!code) {
    if (call.exitCode !== 0 && call.exitCode !== null) return { outcome: 'skip', code: 'exit' + call.exitCode, reason: '커넥터 오류' };
    const res = body && typeof body.result === 'string' ? body.result : '';
    if (res === 'stopped' || res === 'stopped_by_user') return { outcome: 'skip', code: res, reason: '중간에 멈춤' };
    if (v && v.status === 'rejected') return { outcome: 'skip', code: 'rejected', reason: '거절됨' };
    return { outcome: 'ok', code: '', reason: '' };
  }
  if (SKIP_CODES.has(code)) return { outcome: code === 'not_enough_ingredient' ? 'block' : 'skip', code, reason: blockText(code) };
  return { outcome: 'block', code, reason: blockText(code) };
}

// 중간에 멈춰서 끝난 결과(실행기의 stop_action·게임에서 멈춤)
const STOPPED_CODES = new Set(['stopped', 'stopped_by_user', 'canceled']);
/**
 * 멈춰서 끝난 줄을 어떻게 셀지(실행 결과 c = classifyCall):
 * - 'cut': 가공 시설 방문 시각에 실행기가 멈춘 채집(그 사이 다 캐서 성공으로 끝났어도)
 * - 'quit': 퇴근으로 멈춘 줄. 사람이 멈춘 것이라 막지도 않고 '9분 한도·중간에 끝남' 횟수에도 안 셈
 * - null: 그 밖(원래 처리)
 */
export function stoppedBy(c, { cut = false, quitting = false } = {}) {
  if (!c) return null;
  if (cut && (STOPPED_CODES.has(c.code) || c.outcome === 'ok')) return 'cut';
  if (quitting && STOPPED_CODES.has(c.code)) return 'quit';
  return null;
}

// 캐릭터를 움직이는 명령(채집·낚시·가공·제작·요리·받기)
const ACTION_RE = /\s(execute_gathering|execute_altering|execute_crafting|complete_altering_work)(\s|$)/;
// 행동이 실제로 시작됐다는 뜻의 오류(공격받아 넘어짐, 9분 한도, 게임에서 사용자가 멈춤)
const RAN_CODES = new Set(['interrupted_by_attack', 'timeout', 'stopped_by_user']);

/**
 * 감독관 팝업이 풀렸다는 증거: 행동 명령이 성공한(또는 실제로 시작된) 첫 호출의 번호, 없으면 -1.
 * 팝업이 떠 있어도 읽기 명령은 정상으로 돌아오므로 읽기 성공은 증거가 아니다.
 */
export function actionCleared(calls) {
  return (calls || []).findIndex((c) => {
    if (!c || c.denied || !ACTION_RE.test(' ' + c.command)) return false;
    const r = classifyCall(c);
    return r.outcome === 'ok' || RAN_CODES.has(r.code);
  });
}

/** 커넥터 답의 설명 글(message), 없으면 ''. 기록용이라 짧게 자름 */
export function messageOf(call, max = 80) {
  const v = call ? parseJson(call.stdout) : undefined;
  const body = v && typeof v === 'object' && v.body && typeof v.body === 'object' ? v.body : v;
  const m = (body && typeof body.message === 'string' && body.message) || (v && typeof v.message === 'string' && v.message) || '';
  return m.replace(/\s+/g, ' ').trim().slice(0, max);
}

/** 커넥터 답을 기록용 한 줄로: JSON이면 다시 써서 한글이 보이게(\uXXXX 풀림), 아니면 공백만 줄임. 종료 코드를 앞에 붙임 */
export function rawOf(call, max = 600) {
  if (!call) return '(호출 없음)';
  const v = parseJson(call.stdout);
  const text = v !== undefined ? JSON.stringify(v) : String(call.stdout || '').replace(/\s+/g, ' ').trim();
  return `종료 코드 ${call.exitCode} · ${text.slice(0, max) || '(빈 출력)'}${text.length > max ? '…' : ''}`;
}

/** 행동 결과의 '얼마나 했는지'(채집 gained). 없으면 null */
export function gainedOf(call) {
  const v = call ? parseJson(call.stdout) : undefined;
  const body = v && typeof v === 'object' && v.body && typeof v.body === 'object' ? v.body : v;
  const g = body && typeof body === 'object' ? body.gained : undefined;
  return typeof g === 'number' && isFinite(g) ? g : null;
}

/** 호출들이 커넥터를 쓴 시간(ms, 겹치는 건 한 번만) */
export function usageOf(calls, since = 0) {
  let ms = 0;
  let end = since;
  for (const c of calls || []) {
    if (!c || c.denied || !c.startedAt || !c.endedAt) continue;
    ms += Math.max(0, c.endedAt - Math.max(c.startedAt, end));
    end = Math.max(end, c.endedAt);
  }
  return ms;
}

/**
 * 실행한 줄과 결과 짝짓기: 같은 명령이 여러 번이면 순서대로.
 * 공격받아 넘어진 바로 뒤의 같은 명령은 그 줄을 다시 한 것으로 묶는다 → { line, call: 마지막 결과, tries }
 */
export function matchCalls(lines, calls) {
  const queue = calls.filter((c) => !c.denied).slice();
  return lines.map((l) => {
    const i = queue.findIndex((c) => c.command === l.cmd);
    if (i < 0) return { line: l, call: null, tries: 0 };
    let [c] = queue.splice(i, 1);
    let tries = 1;
    while (classifyCall(c).code === 'interrupted_by_attack' && queue[i] && queue[i].command === l.cmd) {
      [c] = queue.splice(i, 1);
      tries++;
    }
    return { line: l, call: c, tries };
  });
}

/** 미리보기 글: '① 상급 옷감 가공 넣기 / ③ 야채볶음 2개 요리 ...' (최대 n줄) */
export function planText(plan, n = 10) {
  const mark = ['', '①', '②', '③', '④', '⑤', '⑥', '★'];
  const groups = [];
  for (const l of plan.lines) {
    const t = `${mark[l.step] || ''} ${l.text}`.trim();
    const last = groups[groups.length - 1];
    if (last && last.t === t) last.n++;
    else groups.push({ t, n: 1 });
  }
  const ls = groups.slice(0, n).map((g) => (g.n > 1 ? `${g.t} ×${g.n}` : g.t));
  const more = groups.length > n ? ` 외 ${groups.length - n}줄` : '';
  return ls.length ? ls.join(' / ') + more : '할 일이 없어요';
}

// ---------- 교환 물품 제작표 만들기 ----------

/** 이름마다 제작·가공·채집 목록을 찾아보는 명령 */
export function recipeLookupCommands(names) {
  const list = [];
  for (const n of names.slice(0, 8)) {
    list.push({ key: 'c:' + n, cmd: connectorCmd('get_craftable_items', n) });
    list.push({ key: 'a:' + n, cmd: connectorCmd('get_alterable_items', n) });
    list.push({ key: 'g:' + n, cmd: connectorCmd('get_gatherable_items', n) });
  }
  return list;
}

/**
 * 찾아본 결과 → 제작표 줄 [{ name, how, makes, variant, inputs }] 와 다음에 찾아볼 재료 이름들.
 * cats: 가방 아이템 분류(Food면 '요리'). 어디에도 없으면 '직접'(직접 요리 필요).
 */
export function recipesFromLookup(names, list, calls, cats = {}) {
  const by = new Map(calls.map((c) => [c.command, c]));
  const get = (key) => {
    const x = list.find((y) => y.key === key);
    const c = x && by.get(x.cmd);
    return c && c.exitCode === 0 ? parseJson(c.stdout) : undefined;
  };
  const rows = [];
  const next = new Set();
  const failed = [];
  for (const n of names.slice(0, 8)) {
    const c = get('c:' + n);
    const a = get('a:' + n);
    const g = get('g:' + n);
    if (c === undefined && a === undefined && g === undefined) {
      failed.push(n);
      continue;
    }
    const gl = g && unwrap(g) && Array.isArray(unwrap(g).items) ? unwrap(g).items : [];
    const cr = c !== undefined ? craftRecipes(c).filter((r) => r.name === n) : [];
    const ar = a !== undefined ? alterRecipes(a).filter((r) => r.name === n) : [];
    if (gl.some((i) => i && i.DisplayName === n)) {
      rows.push({ name: n, how: FISH_RE.test(n) ? '낚시' : '채집', makes: 1, variant: null, inputs: [] });
    } else if (cr.length) {
      // 같은 이름 여럿: 먼저 고를 재료(PREFER_INPUT)를 쓰는 것 → 지금 되는 것 → 첫 번째
      const pin = PREFER_INPUT[n];
      const r = (pin && cr.find((x) => x.inputs.some((i) => nameKey(i.name) === nameKey(pin)))) || cr.find((x) => x.ok) || cr[0];
      rows.push({ name: n, how: isFood(n, cats) ? '요리' : '제작', makes: r.makes, variant: cr.length > 1 ? r.variant : null, inputs: r.inputs });
      for (const i of r.inputs) next.add(i.name);
    } else if (ar.length) {
      const r = nameAlter(ar); // 이름으로 넣으면 들어가는 것(33번)
      const inputs = r.missing.map((m) => ({ name: m.name, qty: m.req }));
      rows.push({ name: n, how: '가공', makes: r.makes, variant: null, inputs });
      for (const i of inputs) next.add(i.name);
    } else {
      rows.push({ name: n, how: '직접', makes: 1, variant: null, inputs: [] });
    }
  }
  return { rows, next: [...next], failed };
}

/** 후반 재료 기본 목록: 가공 목록에서 상급·최상급·특급 가공품과 상위 금속 */
export function defaultLate(read) {
  const names = [];
  const seenName = new Set();
  for (const a of read.alter) {
    if (seenName.has(a.name)) continue;
    seenName.add(a.name);
    if ((/^(상급|최상급|특급) /.test(a.name) || LATE_METALS.includes(a.name)) && !names.includes(a.name)) names.push(a.name);
  }
  return names.slice(0, 40).map((name) => ({ name, target: DEFAULT_LATE_TARGET }));
}

/** 기본 재료 기본 목록: 제작표에서 채집으로 얻는 재료(낚시 빼고) */
export function defaultBase(recipes) {
  const out = [];
  for (const r of recipes) {
    if (r && r.how === '채집' && !out.some((b) => b.name === r.name)) out.push({ name: r.name, min: DEFAULT_BASE_MIN, max: DEFAULT_BASE_MIN * 2 });
  }
  return out.slice(0, 30);
}
