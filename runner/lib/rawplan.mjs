// 노동 방식 '아랫단계'(12-19 16:30 방향 변경, 두 번째 블록 기준): 시설을 제일 아랫단계 가공으로 늘 채워 둔다.
// - 목재·금속·옷감·가죽 시설의 대기칸을 원재료를 바로 가공하는 첫 단계(목재·철괴·실크·옷감·가죽)로 채움. 윗단계는 안 넣음.
// - 순서(12-19 18:05): 목재·철괴 > 실크·옷감 > 가죽. 빈 시설이 제일 급하고, 옷감·실크·가죽은 목재·철괴 시설이 둘 다 돌고 있고 곧 비지 않을 때만.
// - 칸이 빌 시각을 계산해 그 전에 원재료를 캐 두고, 시설에 가면 받기 + 넣을 수 있는 만큼 한 번에. 한 묶음은 5분 안(중간에 잘려도 급한 것부터 끝나게).
// - 레시피는 50개짜리(큰 묶음)가 되면 그것부터(철괴 '철괴'). 이름이 작은 것과 같으면 이름으로 넣어 보고 어느 것인지 확인해서 씀.
// - 목재 50개짜리는 커넥터로 못 고름(12-19 18:52 확인) → 작은 묶음은 안 넣고, 통나무를 빈 칸 수 × 150개 캐 두고 사람에게 '넣어 주세요'(hand). 다 빈 채로 15분이면 작은 묶음으로 반만.
// - 생가죽은 안 캐고 가방에 있는 것을 전부 가공. 실크와 옷감은 칸을 반씩 섞음(거미줄이 느려서, 모자라면 양털로 채움).
// - 더 넣을 것도 캐 둘 것도 없으면 남는 시간: 설정의 목표(요리·약품)를 예전 계획(lib/plan.mjs buildPlan)으로, 칸이 비는 시각 전까지만(buildSparePlan).
// - 무기·방어구 레벨업, 미션, 교환 준비는 안 함(코드는 그대로, 설정 laborPlan을 '전체'로 바꾸면 다시 씀).
// - 개수 상한 없음. 캐기를 멈추는 건 가방 기준(laborBagMax, 기본 85%)뿐. 야근 걸 때와 팝업이 뜨기 전에는 칸을 가득 채움.
// - 야근 때만 윗단계 긴 가공을 넣어 기상(08:00)까지 돌림(lib/nightlong.mjs). 낮에는 안 넣음.
import { BAG_FULL_PCT, GATHER_FULL, NIGHT_WAKE, STEP, blockText, buildPlan, completedPicks, connectorCmd, gatherTarget, nextKstAt, targetChain } from './plan.mjs';
import { planLongs } from './nightlong.mjs';
import { DEFAULT_SLOTS, UNIT_MIN, VERIFY_RETRY_MS, alterKnown, facilityTimes, nameAlter, nameKey, sameSig, visitPlan, workshopRows } from './workshop.mjs';

/**
 * 줄(가공품)마다 제일 아랫단계 레시피. 12-19 커넥터(가공 목록·가방 차이)로 확인한 값이고, 재료 수·시간·시설은
 * 공방표(배운 값)가 있으면 그걸 먼저 쓴다. gather: false면 캐지 않고 가방에 있는 것만.
 * alter: 작은 레시피 이름, big: 큰 묶음(50개짜리). 이름으로 넣으므로 가공 목록의 이름 그대로.
 * 철괴는 작은 것 '철괴(철 광석)'과 큰 것 '철괴'의 이름이 달라서 골라 넣을 수 있고, 나머지는 이름이 같아 커넥터가 목록 첫 번째를 넣는다.
 * with: 큰 묶음에 같이 드는 재료(12-19 가방 차이: 철괴 50개짜리에 석탄 5개). 모자라면 캐고, 못 캐면 작은 레시피로.
 * hand: 큰 묶음을 커넥터로 못 고르면 사람이 게임에서 넣음(12-19 19:30 결정, 목재 50개짜리 1건 675초).
 * rank: 채우는 순서(1 목재·철괴, 2 실크·옷감, 3 가죽). sec 0: 시간을 아직 모름(처음 넣으면 배움). trip: 캐러 한 번 가면 이만큼은 이어서 캠(이동이 60초라 자주 오가면 시설이 빔).
 */
export const RAW_LINES = [
  { product: '목재', rank: 1, alter: '목재', raw: '통나무', qty: 10, makes: 3, sec: 45, fac: '목재 가공 시설', gather: true, trip: 300, hand: true, big: { alter: '목재', qty: 150, makes: 50, sec: 675 } },
  { product: '철괴', rank: 1, alter: '철괴(철 광석)', raw: '철 광석', qty: 10, makes: 3, sec: 30, fac: '금속 가공 시설', gather: true, trip: 300, big: { alter: '철괴', qty: 150, makes: 50, sec: 450, with: [{ name: '석탄', qty: 5 }] } },
  { product: '실크', rank: 2, alter: '실크', raw: '거미줄', qty: 10, makes: 2, sec: 90, fac: '옷감 가공 시설', gather: true, slow: true, trip: 0, big: { alter: '실크', qty: 150, makes: 34, sec: 0 } },
  { product: '옷감', rank: 2, alter: '옷감', raw: '양털', qty: 10, makes: 3, sec: 0, fac: '옷감 가공 시설', gather: true, trip: 300, big: { alter: '옷감', qty: 150, makes: 50, sec: 0 } },
  { product: '가죽', rank: 3, alter: '가죽', raw: '생가죽', qty: 10, makes: 3, sec: 0, fac: '가죽 가공 시설', gather: false, trip: 0, big: { alter: '가죽', qty: 150, makes: 50, sec: 0 } },
];
export const RAW_PRODUCTS = RAW_LINES.map((l) => l.product);
/** 아랫단계 가공으로만 채우는 시설 4곳 */
export const RAW_FACS = [...new Set(RAW_LINES.map((l) => l.fac))];
/** 한 번에 이만큼 넘게 나오면 큰 묶음 */
export const BIG_MAKES = 20;
/** 이름이 같은 큰 묶음을 다시 시험해 보는 간격(이름으로 넣으니 작은 것이 들어갔을 때). 사람이 넣는 목재(hand)는 다시 시험 안 함 */
export const BIG_RETRY_MS = 7 * 86_400_000;
/** 시간을 모르는 아랫단계 가공 어림(초) */
const SEC_GUESS = 60;
/** 아직 안 배운 채집물의 개당 시간(초, 12-17~19 기록)과 이동 시간 */
const PER_S = { 통나무: 0.94, '철 광석': 1.08, 석탄: 0.66, 거미줄: 4.9, 양털: 0.5 };
const TRAVEL_S = 60;
/** 야근 긴 가공 재료(상급 양털 등)의 개당 시간을 아직 안 배웠을 때(초), 한 묶음에 캐는 시간(초) */
const NIGHT_PER_S = 5;
const NIGHT_LONG_BATCH_S = 12 * 60;
/** 야근: 시설이 이만큼 넘게 더 돌면 목재·옷감처럼 금방 끝나는 것의 원재료는 더 안 캠 */
const NIGHT_LONG_OK_MS = 60 * 60_000;
const SAME_SPOT_S = 15;
/** 한 번 채집에 캐는 양(커넥터 한도) */
const PER_CALL = 100;

/** 앞으로 이 시간 안에 빌 칸까지 원재료를 캐 둔다 */
export const LOOK_MS = 8 * 60_000;
/** 한 묶음에 캐는 시간(이만큼마다 시설을 다시 채움). 짧게: 게임 창·팝업에 잘려도 잃는 게 적음. 야근은 길게 */
export const BATCH_MS = 250_000;
const NIGHT_BATCH_MS = 8 * 60_000;
/** 낮에 한 자리에서 이어 캐는 양(2번). 같이 드는 재료(석탄)는 한 번에 이만큼 */
const DAY_TRIP = 200;
const EXTRA_TRIP = 100;
/** 시설에 한 번 다녀오는 시간(이동·받기)과 1건 넣는 시간(12-19 기록: 받기 + 7건 넣기 60초쯤) */
const VISIT_MS = 25_000;
const PUT_MS = 6_000;
/** 묶음 사이에 가방을 읽고 계획하는 시간 */
const PLAN_MS = 20_000;
/** 비기 전에 캐서 돌아올 여유가 이보다 적으면 '곧 빔' */
const SOON_MS = 60_000;
const BATCH_MIN_MS = 150_000;
const GATHER_LINES_MAX = 5;
/** 시설이 도는 중이면 넣을 것이 이만큼(가공 시간)은 돼야 간다(1~2건 넣으러 자주 가지 않게) */
export const GO_RUN_MS = 3 * 60_000;
/** 남는 시간에 다른 일을 하다가 돌아올 때: 빈칸이 이만큼(가공 시간) 생기거나 다 끝나기 1분 전 */
export const SPARE_RUN_MS = 5 * 60_000;
/** 팝업이 뜨기 전 이때부터는 금방 끝나는 시설(목재 10개짜리·옷감)도 가득: 그 원재료만 캐서 팝업 전에 넣음 */
export const PREP_MS = 10 * 60_000;
/** 팝업 예상 시각 이만큼 전에는 시설에 가서 넣음 */
const PREP_PUT_MS = 3 * 60_000;
/** 팝업이 이 안에 뜨면 오래 도는 시설 채우기를 옷감보다 먼저(8칸 원재료 캐는 데 25분쯤) */
export const LONG_PREP_MS = 35 * 60_000;
/** 이보다 길면 오래 도는 가공(초) */
const LONG_SEC = 300;
/** 거미줄을 이만큼의 묶음 동안 안 캤으면 한 번 캔다(실크도 섞이게) */
export const SILK_EVERY = 4;
/** 야근(아랫단계): 칸을 채우는 최대 묶음 수·시간 */
export const NIGHT_RAW_BATCH_MAX = 20;
export const NIGHT_FILL_MAX_MS = 70 * 60_000;

/** 사람이 넣는 시설(목재): 다 빈 채로 이만큼 지나면 작은 묶음으로 칸의 반만 채움 */
export const HAND_WAIT_MS = 15 * 60_000;
/** 사람이 넣을 통나무를 미리 캐는 건 가방이 기준보다 이만큼(%p) 낮을 때까지(철 광석 캘 자리를 남김). 그 위로는 1건 몫만 */
const HAND_BAG_GAP = 5;
/** 알림: 이만큼(건) 모였거나 빈 칸 몫이 다 모였을 때, 시설이 이 시간 안에 비거나 칸의 반 넘게 넣을 수 있으면 */
const HAND_MIN = 3;
const HAND_SOON_MS = 10 * 60_000;

/** 노동 방식이 '아랫단계'인지(설정이 없으면 아랫단계) */
export const rawMode = (settings) => !settings || settings.laborPlan !== '전체';

/** 아랫단계 노동과 상관있는 막힌 일 키인지(앱 '막힌 일'에는 이것만): 원재료·아랫단계 가공·받기 + 남는 시간에 하는 목표 사슬 */
export function rawKey(key, settings = null) {
  const k = String(key);
  if (k.startsWith('collect:')) return true;
  if (RAW_LINES.some((l) => k === 'alter:' + l.alter || k === 'alter:' + l.big.alter || (l.gather && k === 'gather:' + l.raw))) return true;
  if (!settings) return false;
  const name = k.split(':').slice(1).join(':');
  const chain = new Set(targetChain(settings));
  if (chain.has(name)) return true;
  return (Array.isArray(settings.laborRecipes) ? settings.laborRecipes : []).some((r) => r && chain.has(r.name) && (r.inputs || []).some((i) => i && i.name === name));
}

const countOf = (bag, name) => {
  const k = nameKey(name);
  let n = 0;
  for (const [x, v] of Object.entries(bag || {})) if (nameKey(x) === k) n += Number(v) || 0;
  return n;
};
const OPEN = new Set(['', 'not_enough_ingredient', 'queue_full']);

/**
 * 이 줄에서 지금 쓸 레시피: 큰 묶음이 열려 있고(시설 레벨) 골라 넣을 수 있으면 그것, 아니면 작은 것.
 * 이름이 같은 큰 묶음은 가방 차이로 확인한 뒤에만(shop.alter[이름].same.big 'yes'), 확인 전이면 bigTry(한 번 시험).
 * hand: 큰 묶음이 열려 있는데 커넥터로는 못 고름('no') → 사람이 게임에서 넣을 것 { qty, makes, sec }
 */
export function recipeOf(l, alters, shop, { isBlocked = () => false, now = Date.now() } = {}) {
  const named = (n) => (alters || []).filter((a) => a && a.name === n);
  const isBig = (a) => (a.makes || 0) >= BIG_MAKES;
  const group = named(l.alter);
  const sameName = l.big.alter === l.alter;
  const small = group.find((a) => !isBig(a)) || null;
  const big = named(l.big.alter).find(isBig) || null;
  const rawQty = (inputs, field) => {
    const i = (inputs || []).find((x) => x && nameKey(x.name) === nameKey(l.raw));
    return i ? i[field] || 0 : 0;
  };
  const guess = l.sec || SEC_GUESS;
  const k = alterKnown(shop, l.alter);
  const bigOpen = !!big && (big.ok || OPEN.has(big.reason || '')) && !isBlocked('alter:' + l.big.alter);
  const kb = sameName ? k : alterKnown(shop, l.big.alter);
  const bigRow = big && {
    alter: l.big.alter, entry: big, big: true, makes: big.makes || l.big.makes, k: kb,
    qty: [rawQty(big.missing, 'req'), rawQty(kb.inputs, 'qty')].find((q) => q >= 100) || l.big.qty,
    sec: kb.sec >= guess * 4 ? kb.sec : l.big.sec || Math.round(guess * ((big.makes || l.big.makes) / l.makes) * 0.9),
  };
  const mark = (k.same && k.same.big) || '';
  if (bigOpen && (!sameName || mark === 'yes')) return bigRow;
  const kq = rawQty(k.inputs, 'qty');
  const known = k.sec > 0 && k.sec < guess * 4;
  return {
    alter: l.alter, entry: small || group[0] || null, big: false, makes: (small && small.makes) || l.makes, k,
    qty: kq > 0 && kq < 100 ? kq : l.qty, sec: known ? k.sec : guess, est: !known && !l.sec,
    bigTry: bigOpen && sameName && !(mark === 'no' && (l.hand || now - (k.same.bigAt || 0) < BIG_RETRY_MS)) ? { qty: bigRow.qty, makes: bigRow.makes } : null,
    hand: l.hand && sameName && mark === 'no' && big && (big.ok || OPEN.has(big.reason || '')) ? { qty: bigRow.qty, makes: bigRow.makes, sec: bigRow.sec } : null,
    bigWhy: !big || bigOpen ? '' : big.reason === 'insufficient_facility_level' ? '시설 레벨 부족' : '막힘',
  };
}

/** 이름이 같은 큰 묶음 시험 결과를 공방표에 남김(가방에서 실제로 줄어든 원재료로): 'yes' 큰 것 | 'no' 작은 것 */
export function learnBig(shop, line, used, now = Date.now()) {
  const e = shop && shop.alter && shop.alter[line.name];
  if (!e || !line.bigTry || !(used > 0)) return '';
  const went = used >= line.bigTry.qty * 0.9 ? 'yes' : 'no';
  e.same = { ...(e.same || {}), big: went, bigAt: now };
  if (went === 'yes') e.makes = line.bigTry.makes;
  return went;
}

/**
 * 할 일 목록(아랫단계). buildPlan과 같은 모양을 돌려주고, 더 있는 것:
 * - raw: true, noCut: 원재료를 캐는 묶음이면 true(채집을 시설 방문 시각에 끊지 않음)
 * - spare: 낮인데 더 캘 것이 없음 → 부르는 쪽이 buildSparePlan으로 요리·약품을 붙임. visit.at = 시설로 돌아올 시각
 * - nightDone: 야근인데 이번에 넣으면 끝(더 캘 것도 기다릴 것도 없음), nightWaitAt: 앞 단계가 끝나거나 자리가 날 때까지 기다릴 시각
 * - quick: 야근 마지막 묶음(금방 끝나는 목재·옷감의 원재료를 캠). 다음 묶음에 quickDone: true로 돌려주면 넣고 끝냄
 * - longs: 야근 긴 가공 [{ fac, planned: [이름], end }] (기록용)
 * - fill: [{ fac, slots, used, end }] 이번에 넣은 뒤 시설마다 찬 칸과 다 끝나는 시각
 * - stockLines: [{ product, have, coming, rawBag }] (기록용)
 * - hand: [{ fac, name, makes, qty, raw, have, more }] 사람이 게임에서 넣을 큰 묶음(목재 50개짜리). more: 원재료를 더 캐는 중. 지금 몇 건인지는 handNow
 * 순서: 시설마다 받기 → 넣을 수 있는 만큼 넣기(먼저 비는 시설부터) → 곧 빌 칸의 원재료 캐기(먼저 비는 시설부터, 한 묶음 BATCH_MS만큼).
 * rates: 채집물마다 배운 { per, travel }, popupAt: 팝업이 뜰 예상 시각(ms, 모르면 null), nightMs: 야근을 건 지 지난 시간,
 * need: 교환에 남겨 둘 것 [{ name, need }] (야근 긴 가공이 안 씀), emptyAt: 시설 → 다 비기 시작한 시각(ms, lib/workshop.mjs emptySince)
 */
export function buildRawPlan({
  read, settings = {}, mode = '노동', blocked = {}, now = Date.now(), gatherLog = [], fishing = null, gatherable = null, shop = null,
  collectAvoid = {}, batch = 0, rates = null, popupAt = null, nightMs = 0, need: keepList = [], quickDone = false, emptyAt = {},
}) {
  const night = mode === '야근';
  const prep = !night && Number.isFinite(popupAt) && popupAt - now < PREP_MS;
  const notes = [];
  const blocks = [];
  const tools = [];
  const unblocks = [];
  const bag = (n) => countOf(read.bag, n);
  const total = (n) => Math.max(countOf(read.items, n), bag(n)); // 쌓인 개수는 창고까지(앱 '가공템 개수'와 같게)
  const isBlocked = (key) => !!(blocked[key] && blocked[key].until > now);
  const unitMs = (Number(settings.laborUnitMin) > 0 ? Number(settings.laborUnitMin) : UNIT_MIN) * 60_000;
  const facs = facilityTimes(read.works, shop, { base: Number.isFinite(read.at) ? read.at : now, now, unitMs });

  // 줄마다: 지금 쓸 레시피, 넣을 수 있는지, 가방의 원재료로 몇 번 분량인지
  const list = gatherable ? new Map(gatherable.map((g) => [nameKey(g.name), g])) : null;
  const bagLimit = Number(settings.laborBagMax) > 0 ? Number(settings.laborBagMax) : BAG_FULL_PCT;
  const bagFull = typeof read.bagPct === 'number' && read.bagPct >= bagLimit;
  const digOf = (name) => {
    const g = list ? list.get(nameKey(name)) : { name, toolOk: true };
    return g && g.toolOk !== false && !isBlocked('gather:' + g.name) ? g.name : '';
  };
  const extraOf = (l, rec) => {
    const own = rec.k.inputs.filter((i) => nameKey(i.name) !== nameKey(l.raw));
    return (own.length || !rec.big || rec.k.src === '확인' ? own : l.big.with || []).map((i) => {
      const rate = (rates && rates[i.name]) || null;
      return { name: i.name, qty: i.qty, left: bag(i.name), gather: digOf(i.name), per: rate && rate.per > 0 ? rate.per : PER_S[i.name] || 1, travel: rate && rate.travel > 0 ? Math.min(rate.travel, 180) : TRAVEL_S };
    });
  };
  const rows = RAW_LINES.map((l) => {
    let rec = recipeOf(l, read.alter, shop, { isBlocked, now });
    let extra = extraOf(l, rec);
    const lack = rec.big && extra.filter((x) => x.left < x.qty && (!x.gather || bagFull));
    if (lack && lack.length && l.alter !== l.big.alter) {
      // 같이 드는 재료를 못 구하면 작은 레시피로
      notes.push(`${rec.alter} ${rec.makes}개짜리: ${lack.map((x) => x.name).join('·')}이(가) 없어서 작은 것으로 넣어요`);
      rec = recipeOf(l, read.alter, shop, { isBlocked: (key) => key === 'alter:' + l.big.alter || isBlocked(key), now });
      extra = extraOf(l, rec);
    }
    const { k, entry: a } = rec;
    const group = (read.alter || []).filter((x) => x.name === rec.alter);
    const key = 'alter:' + rec.alter;
    const r = { ...l, ...rec, smallAlter: l.alter, bigAlter: l.big.alter, key, fac: k.fac || l.fac, rawBag: bag(l.raw), have: total(l.product), why: '', canGather: false, extra };
    const sig = sameSig(group);
    r.same = sig && !(k.same && k.same.tried === sig) ? sig : ''; // 같은 이름 가공: 어느 것이 들어가는지 아직 확인 안 함
    r.sig = sig;
    if (!a) r.why = '가공 목록에 없어요';
    else if (!a.ok && !OPEN.has(a.reason || '')) {
      r.why = blockText(a.reason, { how: '가공' });
      blocks.push({ key, reason: r.why });
    } else if (isBlocked(key)) {
      const b = blocked[key];
      // 시설 레벨 때문에 막았는데 목록에서 사라졌으면 바로 다시(buildPlan과 같은 규칙)
      if (b.same && !group.some((x) => x.reason === 'insufficient_facility_level')) unblocks.push(key);
      else if (r.hand) r.noSmall = true; // 사람이 넣는 큰 묶음의 원재료는 계속 캠
      else r.why = '막혀서 쉬는 중';
    }
    // 재료가 하나 더 드는 레시피로 바뀌었으면(게임 업데이트) 넣지 않고 알림
    const other = extra.filter((x) => x.left < x.qty && !x.gather);
    if (!r.why && other.length) r.why = `다른 재료도 필요해요(${other.map((i) => `${i.name} ${i.qty}`).join(', ')})`;
    r.runs = r.why ? 0 : Math.min(Math.floor(r.rawBag / r.qty), ...extra.map((x) => Math.floor(x.left / x.qty)));
    r.left = r.rawBag;
    if (r.why) notes.push(`${rec.alter}: ${r.why}`);
    // 캘 수 있는지(도구·막힘)
    if (l.gather && !r.why) {
      const g = list ? list.get(nameKey(l.raw)) : { name: l.raw, toolOk: true };
      const gb = g && blocked['gather:' + g.name];
      if (!g) notes.push(`${l.raw}: 채집 목록에 없어요`);
      else if (g.toolOk === false) {
        tools.push(g.name);
        notes.push(`${g.name}: 도구가 없어서 건너뛰어요`);
      } else if (gb && gb.until > now) notes.push(`${g.name}: ${gb.reason || '막힘'}(쉬는 중)`);
      else r.canGather = true;
      r.gatherName = g ? g.name : l.raw;
    }
    const rate = (rates && rates[r.gatherName || l.raw]) || null;
    r.per = rate && rate.per > 0 ? rate.per : PER_S[l.raw] || 1;
    r.travel = rate && rate.travel > 0 ? Math.min(rate.travel, 180) : TRAVEL_S;
    // 이름이 같은 50개짜리(목재)를 시험하기 전: 150개가 모일 때까지 작은 것으로 쓰지 않음
    if (r.bigTry && r.canGather && !bagFull && !night && !prep && r.rank === 1 && r.rawBag < r.bigTry.qty) {
      r.hold = true;
      r.runs = 0;
      notes.push(`${r.alter}: ${r.raw} ${r.bigTry.qty}개가 모이면 ${r.bigTry.makes}개짜리부터 시험해요(지금 ${r.rawBag}개)`);
    }
    return r;
  });

  // 시설에서 곧 나올 것(가공 중·대기·안 받은 것). 이름이 같은 큰 묶음은 남은 시간으로 가림
  const coming = new Map();
  for (const w of read.works || []) {
    const r = w && rows.find((x) => x.smallAlter === w.name || x.bigAlter === w.name);
    if (!r) continue;
    const big = r.smallAlter !== r.bigAlter ? w.name === r.bigAlter : (w.left || 0) > (r.big ? r.sec / 10 : r.sec * 1.5);
    coming.set(r.product, (coming.get(r.product) || 0) + (big ? RAW_LINES.find((l) => l.product === r.product).big.makes : RAW_LINES.find((l) => l.product === r.product).makes));
  }

  // 시설마다: 칸 수, 지금 넣을 자리(끝난 것은 이번에 받아서 비움), 다 끝나는 시각
  const places = new Map();
  for (const r of rows) {
    if (places.has(r.fac)) continue;
    const f = facs.get(r.fac) || null;
    const slots = f ? f.slots : DEFAULT_SLOTS;
    const pending = f ? f.pending : 0;
    places.set(r.fac, {
      fac: r.fac, f, slots, pending, rows: rows.filter((x) => x.fac === r.fac),
      // 칸 수를 확인 안 했으면 1칸 더 넣어 봄(가득 참으로 배움)
      free: Math.max(0, slots - pending + (f && f.sure ? 0 : 1)),
      ends: f ? f.queue.map((q) => q.end) : [], end: f && pending ? Math.max(now, f.end) : now, put: [], queue: f ? f.queue : [],
    });
  }

  /** 가방의 원재료로 실행기가 지금 넣을 수 있는 횟수. 사람이 넣는 시설은 작은 묶음을 허락한 때(small)만 */
  const ready = (r) => (r.why || r.hold || (r.hand && !r.small) ? 0 : Math.min(Math.floor(r.left / r.qty), ...r.extra.map((x) => Math.floor(x.left / x.qty))));
  // 사람이 넣는 시설(목재 50개짜리): 다 빈 채로 HAND_WAIT_MS가 지났을 때만 작은 묶음
  for (const p of places.values()) {
    const r = p.rows.find((x) => x.hand && !x.why) || null;
    p.hand = r;
    if (!r) continue;
    p.smallAt = (p.pending ? p.end : Math.min(now, Number(emptyAt[p.fac]) || now)) + HAND_WAIT_MS;
    r.small = !p.pending && now >= p.smallAt && !r.noSmall;
    r.runs = ready(r);
  }

  // 야근: 윗단계 긴 가공으로 기상까지. 먼저 넣고, 남는 칸만 아랫단계로
  const stopNight = night && nightMs > NIGHT_FILL_MAX_MS;
  const wakeAt = night ? nextKstAt(now, NIGHT_WAKE) : null;
  const keepOf = new Map((keepList || []).filter((x) => x && x.need > 0).map((x) => [nameKey(x.name), x.need]));
  const longs = night ? planLongs({
    places: [...places.values()], read, shop, settings, now, wakeAt, unitMs, isBlocked, reserve: (k) => keepOf.get(k) || 0,
    raws: new Set(RAW_LINES.flatMap((l) => [l.product, l.alter, l.big.alter])), noWait: stopNight, budgetMs: Math.max(0, NIGHT_FILL_MAX_MS - nightMs),
    gatherOf: (n) => {
      const g = list && list.get(nameKey(n));
      if (!g || bagFull || stopNight || isBlocked('gather:' + g.name)) return null;
      if (g.toolOk === false) {
        if (!tools.includes(g.name)) {
          tools.push(g.name);
          notes.push(`${g.name}: 도구가 없어서 긴 가공 재료를 못 캐요`);
        }
        return null;
      }
      const rate = (rates && rates[g.name]) || null;
      return { name: g.name, per: rate && rate.per > 0 ? rate.per : PER_S[g.name] || NIGHT_PER_S, travel: rate && rate.travel > 0 ? Math.min(rate.travel, 180) : TRAVEL_S };
    },
  }) : null;
  const waiting = longs ? [...longs.byFac.values()].some((x) => x.waiting > 0) : false;
  if (longs) {
    for (const p of places.values()) {
      const x = longs.byFac.get(p.fac);
      p.long = x;
      p.longPut = x.put;
      p.free -= x.put.length;
      for (const w of x.put) p.ends.push(w.end);
      if (x.put.length) p.end = x.put[x.put.length - 1].end;
      if (!x.planned.length && !x.put.length) notes.push(`${p.fac}: 기상까지 돌릴 긴 가공이 없어요(재료·레시피)`);
    }
    // 긴 가공에 쓸 양털 등은 아랫단계 가공에 안 씀
    for (const r of rows) {
      r.held = Math.min(r.rawBag, longs.takes.get(nameKey(r.raw)) || 0);
      r.left = r.rawBag - r.held;
      for (const x of r.extra) x.left = Math.max(0, x.left - (longs.takes.get(nameKey(x.name)) || 0));
      if (r.hand && places.get(r.fac).longPut.length) r.small = false;
      if (!r.why) r.runs = ready(r);
    }
  }

  const lines = [];
  // 실행기가 켠 자동 낚시가 돌고 있으면 먼저 멈춤(다른 행동을 하면 어차피 끊김)
  if (fishing) lines.push({ key: 'stop', kind: 'stop', name: '', how: '', text: '자동 낚시 멈춤', cmd: connectorCmd('stop_action'), step: STEP.collect, why: '낚시' });

  // 낮의 순서: 목재·철괴 시설(rank 1)이 늘 먼저, 실크·옷감(2), 가죽(3)은 그 두 시설이 돌고 있고 곧 비지 않을 때만.
  // fetch: 원재료가 없을 때 한 번 넣을 만큼 캐 오는 시간. 여유(slack) = 시설이 비기 전에 캐서 돌아오려면 몇 ms 뒤에 떠나야 하는지(빈 시설은 0보다 작음)
  const ranked = [...places.values()].sort((a, b) => a.rows[0].rank - b.rows[0].rank || (a.pending ? a.end : 0) - (b.pending ? b.end : 0));
  const dryOfP = (p) => p.end + p.rows.reduce((s, r) => s + ready(r) * r.sec * 1000, 0);
  const dig = (per, travel, n) => (n > 0 ? (travel + Math.min(Math.ceil(n / PER_CALL) * PER_CALL, 200) * per) * 1000 : 0);
  const fetchMs = (p) => {
    if (p.hand) return dig(p.hand.per, p.hand.travel, p.hand.hand.qty - p.hand.left); // 사람이 1건 넣을 통나무
    const r = p.rows.find((x) => x.canGather) || p.rows[0];
    const raw = (r.hold ? r.bigTry.qty : r.qty) - r.left;
    return (ready(r) > 0 ? dig(r.per, r.travel, r.qty) : dig(r.per, r.travel, raw)) + r.extra.reduce((s, x) => s + (x.left < x.qty ? dig(x.per, x.travel, EXTRA_TRIP) : 0), 0);
  };
  const slack = (p) => Math.min(dryOfP(p) - fetchMs(p), p.end) - VISIT_MS - now;
  const mains = ranked.filter((p) => p.rows[0].rank === 1 && p.rows.some((r) => !r.why && ((r.canGather && !bagFull) || ready(r) > 0)));
  /** 사람이 넣는 시설: 넣을 원재료가 1건 몫은 있음 → 실행기가 할 일은 끝났으니 다른 시설을 붙잡지 않음 */
  const handOk = (p, got = 0) => !!p.hand && p.hand.left + got >= p.hand.hand.qty;
  /** 목재·철괴 시설이 둘 다 돌고 있고, 다른 일에 ms를 써도 비기 전에 돌아올 수 있는지 */
  const safe = (ms, but = null) => mains.every((p) => p === but || handOk(p) || (p.end > now && slack(p) >= ms));

  // 넣기: 시설마다 넣을 수 있는 만큼 한 번에. 실크·옷감은 칸을 반씩, 모자라면 있는 것으로 채움
  let putMs = 0;
  for (const p of ranked) {
    const able = p.rows.filter((r) => r.runs > 0);
    if (!able.length || !(p.free > 0)) {
      for (const r of able) notes.push(`${r.alter}: ${p.fac} 자리 없음(${p.slots}칸) · ${r.raw} ${r.rawBag}개는 자리가 나면 넣어요`);
      continue;
    }
    const n = new Map(able.map((r) => [r, 0]));
    let cap = p.hand ? Math.min(p.free, Math.ceil(p.slots / 2)) : p.free; // 사람이 넣을 자리는 남겨 둠
    // 야근: 긴 가공을 넣을 준비 중이면(재료 캐기·앞 단계) 그동안 시설이 놀지 않을 만큼만(LOOK_MS어치)
    if (night && p.long.waiting) cap = Math.min(cap, Math.max(0, Math.floor((LOOK_MS - (p.end - now)) / (Math.min(...able.map((r) => r.sec)) * 1000))));
    if (cap <= 0) continue;
    const slow = able.length > 1 ? able.find((r) => r.slow) : null;
    const give = (r, want) => {
      // 큰 묶음을 시험할 때: 큰 것이 들어가면 그만큼 줄어드니 나머지는 남는 원재료만큼만
      const max = r.bigTry && r.rawBag >= r.bigTry.qty ? 1 + Math.floor((r.rawBag - r.bigTry.qty) / r.qty) : r.runs;
      const q = Math.max(0, Math.min(want, max - n.get(r), cap));
      n.set(r, n.get(r) + q);
      cap -= q;
    };
    if (slow) give(slow, Math.ceil(p.free / 2));
    for (const r of able.filter((x) => x !== slow)) give(r, Infinity);
    if (slow) give(slow, Infinity);
    const run = [...n].reduce((s, [r, q]) => s + q * r.sec * 1000, 0);
    const go = run > 0 && (night || prep || !p.pending || run >= GO_RUN_MS || p.end - now < BATCH_MS);
    if (!go) {
      if (run > 0) notes.push(`${p.fac}: 빈칸이 더 나면 한 번에 넣어요`);
      continue;
    }
    const ms = VISIT_MS + [...n.values()].reduce((s, q) => s + q, 0) * PUT_MS;
    // 팝업 전에는 두 시설이 돌고만 있으면 넣어 둠(곧 눌러야 이어지니 가진 것은 다 넣음)
    p.held = !night && p.rows[0].rank > 1 && !(prep ? mains.every((m) => m.hand || m.end - now > putMs + ms) : safe(putMs + ms));
    if (p.held) {
      notes.push(`${p.fac}: 목재·철괴 시설부터 채우고 넣어요`);
      continue;
    }
    putMs += ms;
    for (const [r, q] of n) {
      r.put = q;
      r.left -= q * r.qty;
      for (const x of r.extra) x.left -= q * x.qty;
      for (let j = 0; j < q; j++) {
        p.end += r.sec * 1000;
        p.ends.push(p.end);
        p.put.push(r);
      }
    }
  }

  // 받기 + 넣기 줄: 목재·철괴 시설(빈 것 먼저) → 옷감 → 가죽. 시설 하나를 끝내고 다음 시설로(오가는 시간 줄이기)
  const main = new Map([...facs].filter(([f]) => places.has(f)));
  const due = visitPlan(main, now);
  const picks = completedPicks(read.works || [], collectAvoid);
  const collect = (c) => lines.push({
    key: 'collect:' + c.facility, kind: 'collect', name: c.facility, pick: c.name, how: '가공', text: `${c.facility} 가공품 받기`,
    cmd: connectorCmd('complete_altering_work', { displayName: c.name }), step: STEP.collect, why: '가공',
  });
  for (const p of ranked) {
    const c = picks.find((x) => x.facility === p.fac);
    // 사람이 넣는 시설은 넣으러 안 가니, 끝난 것이 모이면 받아서 칸을 비워 둠
    const clear = p.hand && p.f && (p.f.done >= 2 || (p.f.done > 0 && (!p.pending || prep))) && safe(putMs + VISIT_MS, p);
    if (c && (p.put.length || (p.longPut && p.longPut.length) || (night && batch === 0) || clear || (due.due && due.group.includes(p.fac) && safe(putMs + VISIT_MS)))) collect(c);
    for (const w of p.longPut || []) {
      lines.push({
        key: 'alter:' + w.name, kind: 'alter', name: w.name, how: '가공', text: `${w.name} 가공 넣기 (야근 ${w.kind})`,
        cmd: connectorCmd('execute_altering', { displayName: w.name }), step: STEP.late, why: '야근', fac: p.fac, makes: w.makes, sec: w.sec,
        ...(w.verify ? { verify: true, ...(w.same ? { same: w.same } : {}) } : {}),
      });
    }
    const first = new Set();
    for (const r of p.put) {
      const k = r.k;
      const bigTry = r.bigTry && r.rawBag >= r.bigTry.qty ? r.bigTry : null;
      const verify = !first.has(r) && (bigTry || ((k.src !== '확인' || !!r.same) && !(k.tried && now - k.tried < VERIFY_RETRY_MS)));
      first.add(r);
      lines.push({
        key: r.key, kind: 'alter', name: r.alter, how: '가공', text: `${r.alter}${r.big ? ` ${r.makes}개짜리` : ''} 가공 넣기`, cmd: connectorCmd('execute_altering', { displayName: r.alter }),
        step: STEP.collect, why: '아랫단계', fac: r.fac, makes: r.makes, sec: r.sec,
        // 재료를 가방 차이로 확인한 적이 없거나 큰 묶음을 시험할 때 첫 번째만 확인용(실행기가 바로 앞뒤로 가방을 읽음)
        ...(verify ? { verify: true, ...(r.same || bigTry ? { same: r.same || r.sig } : {}), ...(bigTry ? { bigTry } : {}) } : {}),
      });
    }
  }
  // 야근을 걸 때는 다른 시설에서 끝난 것도 한 번 받음
  if (night && batch === 0) for (const c of picks) if (!places.has(c.facility)) collect(c);

  // 캐기: 곧 빌 칸에 넣을 원재료. 가방 기준 아래일 때만
  const freeAt = (p, t) => Math.max(0, p.slots - p.ends.filter((e) => e > t).length);
  const wants = [];
  /** 철괴 50개짜리의 석탄처럼 같이 드는 재료: 2번 넣을 것보다 적으면 원재료와 같은 급함으로 캠 */
  const wantExtra = (p, r, o) => {
    for (const x of r.extra) if (x.gather && x.left < x.qty * 2) wants.push({ r: { ...r, per: x.per, travel: x.travel, gatherName: x.gather, slow: false, trip: 0, qty: x.qty, left: x.left, what: x.name }, p, need: EXTRA_TRIP, got: 0, extra: true, ...o });
  };
  if (bagFull) notes.push(`가방 ${read.bagPct}%: 원재료 캐기는 쉬어요(가방 정리 필요)`);
  else if (!night) {
    for (const p of ranked) {
      const can = p.rows.filter((r) => r.canGather);
      if (!can.length) continue;
      if (p.hand) {
        // 사람이 넣을 몫: 빈 칸(곧 빌 칸까지) 수 × 150개. 가방이 거의 차면 1건 몫만(철 광석 자리를 남김)
        const r = p.hand;
        const open = freeAt(p, now + LOOK_MS);
        const near = typeof read.bagPct === 'number' && read.bagPct >= bagLimit - HAND_BAG_GAP;
        if (near && open > 1) notes.push(`가방 ${read.bagPct}%: ${r.raw}은(는) ${r.hand.qty}개까지만 캐 둬요`);
        const need = (near ? Math.min(open, 1) : open) * r.hand.qty - r.left;
        p.more = need > 0;
        if (need > 0) wants.push({ r, p, need, got: 0, long: true, main: true });
        continue;
      }
      const long = can.some((r) => r.sec >= LONG_SEC);
      let runs = freeAt(p, now + LOOK_MS);
      if (prep && popupAt - now > PREP_PUT_MS && !long) runs = p.slots; // 팝업 전: 짧은 것도 넣을 때 칸이 다 차게
      const slow = can.find((r) => r.slow) || null;
      const fast = can.find((r) => !r.slow) || null;
      // 거미줄은 느려서: 팝업 전에는 안 캐고, 칸의 반까지만
      const slowRuns = slow ? (fast ? (prep ? 0 : Math.floor(runs / 2)) : runs) : 0;
      const o = { long, main: p.rows[0].rank === 1 };
      if (fast) {
        if (runs > 0) wantExtra(p, fast, o);
        const slowHand = slow ? Math.min(slowRuns, Math.floor(slow.left / slow.qty)) : 0;
        let need = (runs - slowHand) * fast.qty - fast.left;
        if (fast.bigTry && (need > 0 || fast.hold)) need = Math.max(need, fast.bigTry.qty + 20 - fast.left); // 시험할 150개가 모일 때까지
        if (need > 0) wants.push({ r: fast, p, need: Math.max(need, prep ? 0 : fast.trip), got: 0, ...o });
      }
      if (slow && slowRuns > 0) {
        const need = slowRuns * slow.qty - slow.left;
        // 옷감 차례가 드무니 번갈아: 요즘 양털은 캤는데 거미줄은 안 캤을 때만 거미줄 먼저
        const dug = (name, list) => list.some((g) => Array.isArray(g) && g.includes(name));
        const hungry = !!fast && (gatherLog || []).length >= SILK_EVERY && !dug(slow.gatherName, gatherLog.slice(-SILK_EVERY)) && dug(fast.gatherName, gatherLog);
        if (need > 0) wants.push({ r: slow, p, need, got: 0, ...o, hungry });
      }
    }
  } else if (!stopNight && !longs.gathers.length) {
    // 지난 묶음에 짧은 가공(목재 10개짜리·옷감)의 원재료를 캤으면 이번에 넣고 끝(다시 긴 것을 캐러 가면 그사이 짧은 것이 다 끝남)
    for (const p of quickDone ? [] : ranked) {
      const r = p.rows.find((x) => x.canGather && !x.slow); // 거미줄은 느려서 야근에는 안 캠
      if (!r || p.hand) continue; // 사람이 넣는 시설: 자는 동안은 못 넣으니 안 캠
      const long = r.sec >= LONG_SEC;
      // 긴 가공으로 기상까지 도는 시설은 더 안 캠. 다른 시설이 긴 가공을 기다리면 금방 끝나는 것은 나중에
      if (p.long.reach || p.long.waiting || (waiting && !long)) continue;
      let runs = freeAt(p, now);
      // 긴 가공은 채우는 동안 1칸이 끝나니 1칸 몫을 더 캠. 짧은 것은 마지막에 한 번 가득
      if (long && runs > 0) runs += 1;
      if (!long && p.end - now > NIGHT_LONG_OK_MS) continue; // 긴 가공이 몇 시간 돌면 금방 끝나는 것은 더 안 캠
      if (!long && runs > 0) runs = p.slots;
      const o = { long, main: p.rows[0].rank === 1 };
      if (runs > 0) wantExtra(p, r, o);
      let need = runs * r.qty - r.left;
      if (need > 0 && r.bigTry) need = Math.max(need, r.bigTry.qty + 20 - r.left);
      if (need > 0) wants.push({ r, p, need, got: 0, ...o });
    }
  }
  // 야근: 긴 가공의 재료부터. 빨리 캐는 것부터 한 묶음(시설을 다시 채울 때까지)만큼
  if (longs && longs.gathers.length) {
    let spent = 0;
    let count = 0;
    for (const g of longs.gathers) {
      for (let left = g.qty; left > 0 && count < GATHER_LINES_MAX; left -= PER_CALL) {
        const target = left < GATHER_FULL ? gatherTarget(left) : null;
        const t = (target || PER_CALL) * g.per + g.travel;
        if (count && spent + t > NIGHT_LONG_BATCH_S) break;
        spent += t;
        count++;
        lines.push({
          key: 'gather:' + g.name, kind: 'gather', name: g.name, how: '채집', text: `${g.name} 채집 (야근 긴 가공 재료)`, cmd: connectorCmd('execute_gathering', { displayName: g.name }),
          step: STEP.base, why: '야근 재료', ...(target ? { target } : {}),
        });
      }
    }
  }
  // 캘 순서(낮): ① 비었거나 곧 빌 목재·철괴 시설(빈 것 → 여유가 적은 것 → 빨리 캐는 것) ② 옷감·실크: 두 시설이 다 돌고 있고 캐고 와도 안 빌 때만
  // ③ 목재·철괴 더 채우기. 팝업이 35분 안이면 ③이 ②보다 먼저(늦게 눌러도 목재·철괴는 돌게).
  // 한 묶음은 짧게(BATCH_MS): 한 자리에서 1~2번 캐고 바로 시설에 넣음 → 중간에 잘려도 급한 것은 이미 끝남.
  const picksG = [];
  if (wants.length) {
    const soon = !night && Number.isFinite(popupAt) && popupAt - now < LONG_PREP_MS;
    if (night && wants.some((w) => w.long)) wants.splice(0, wants.length, ...wants.filter((w) => w.long)); // 짧은 건 맨 마지막에(먼저 넣으면 그사이 다 끝남)
    // 원재료가 준비된 목재·철괴 시설이 먼저 비면 그 전에 돌아옴
    const back = night ? [] : mains.filter((p) => p.rows.some((r) => ready(r) > 0)).map((p) => p.end - now - putMs - VISIT_MS);
    const budget = (night ? NIGHT_BATCH_MS : Math.max(BATCH_MIN_MS, Math.min(prep ? popupAt - now - PREP_PUT_MS : BATCH_MS, ...back))) / 1000;
    const trip = (w) => (night || prep ? 0 : Math.min(w.r.trip || 0, DAY_TRIP));
    const gotMs = (w) => Math.floor((w.r.left + w.got) / w.r.qty) * w.r.sec * 1000;
    let spent = 0;
    let at = '';
    const timeOf = (w) => {
      const left = w.need - w.got;
      const target = (w.r.slow || w.extra) && left < GATHER_FULL ? gatherTarget(left) : null;
      return { target, n: target || PER_CALL, t: (w.r.gatherName === at ? SAME_SPOT_S : w.r.travel) + (target || PER_CALL) * w.r.per };
    };
    // 시설마다 이번 묶음에 캔 것까지 친 여유
    const used = () => (night ? 0 : putMs + PLAN_MS) + spent * 1000;
    const room = (p) => (p.hand
      ? p.end - VISIT_MS - now - used() - dig(p.hand.per, p.hand.travel, p.hand.hand.qty - p.hand.left - gotOf(p, p.hand.gatherName))
      : slack(p) - used() + wants.filter((w) => w.p === p && w.got && !w.extra).reduce((s, w) => s + gotMs(w), 0));
    const handFull = (p) => handOk(p, p.hand ? gotOf(p, p.hand.gatherName) : 0);
    // 이번 묶음에 캔 것까지 치면 그 시설에 넣을 수 있는지(50개짜리는 150개, 같이 드는 석탄까지)
    const gotOf = (p, name) => wants.filter((w) => w.p === p && w.r.gatherName === name).reduce((s, w) => s + w.got, 0);
    const fillable = (p) => p.rows.some((r) => !r.why && r.canGather && r.left + gotOf(p, r.gatherName) >= (r.hold ? r.bigTry.qty : r.qty)
      && r.extra.every((x) => x.left + (x.gather ? gotOf(p, x.gather) : 0) >= x.qty));
    const step = (w) => {
      if (night) return 0;
      if (w.r.hand) {
        // 1건 몫도 없이 곧 비면 다른 목재·철괴 줄과 같은 급함. 그다음은 시설이 비기 전에 빈 칸 몫이 다 모이게(철괴와 번갈아 캐니 시간을 두 배로 봄)
        if (!handFull(w.p) && room(w.p) <= SOON_MS) return 0;
        return soon || w.p.end - now - used() - 2000 * (w.r.travel + (w.need - w.got) * w.r.per) <= HAND_SOON_MS ? 1 : 3;
      }
      if (w.main) return w.p.end <= now && !w.got ? -1 : room(w.p) <= SOON_MS ? 0 : soon ? 1 : 3;
      const t = timeOf(w).t * 1000;
      return mains.every((p) => handFull(p) || (p.end > now && room(p) >= t)) ? 2 : 9;
    };
    while (picksG.length < GATHER_LINES_MAX) {
      const open = wants.filter((w) => w.got < w.need);
      const can = open.map((w) => ({ w, s: step(w) }));
      // 목재·철괴에 캘 것이 하나도 없으면(도구 없음 등) 옷감을 붙잡아 두지 않음
      const list2 = can.some((x) => x.s < 9) ? can.filter((x) => x.s < 9) : open.some((w) => w.main) || picksG.length ? [] : can;
      if (!list2.length) break;
      // 똑같이 급하면 실행기가 바로 넣을 수 있는 것부터(사람이 넣을 통나무는 그다음)
      list2.sort((a, b) => a.s - b.s || (a.s ? 0 : (a.w.r.hand ? 1 : 0) - (b.w.r.hand ? 1 : 0)) || (b.w.r.hold ? 1 : 0) - (a.w.r.hold ? 1 : 0) || (b.w.hungry ? 1 : 0) - (a.w.hungry ? 1 : 0) || (b.w.extra ? 1 : 0) - (a.w.extra ? 1 : 0)
        || (a.s < 0 || night ? 0 : room(a.w.p) - room(b.w.p)) || a.w.r.per - b.w.r.per);
      // 한 번 갔으면 정한 만큼(trip, 50개짜리면 150개가 모일 때까지) 이어서 캠
      const w = list2.map((x) => x.w).find((x) => x.r.gatherName === at && !x.extra && (x.got < trip(x) || x.got < (x.r.hold ? x.r.bigTry.qty : x.r.hand ? x.r.hand.qty : x.r.qty) - x.r.left)) || list2[0].w; // 옷감은 이어 캐면 목재·철괴가 빌 때(9) 멈춤
      const { target, n, t } = timeOf(w);
      if (picksG.length && spent + t > budget * 1.2) break;
      const was = handFull(w.p);
      spent += t;
      at = w.r.gatherName;
      w.got += n;
      w.hungry = false;
      picksG.push({ r: w.r, target });
      if (!night && w.main && w.p.end <= now && (w.p.hand ? !was && handFull(w.p) : fillable(w.p))) break; // 빈 시설에 넣을 만큼 모였으면 더 캐지 말고 바로 넣으러 감(사람이 넣는 것은 바로 알림)
    }
    // 같은 자리 채집은 붙여서(이동 줄이기)
    const seen = [...new Set(picksG.map((g) => g.r.gatherName))];
    for (const name of seen) {
      for (const { r, target } of picksG.filter((g) => g.r.gatherName === name)) {
        lines.push({
          key: 'gather:' + name, kind: 'gather', name, how: '채집', text: `${name} 채집 (${r.what ? r.alter : r.product}용)`, cmd: connectorCmd('execute_gathering', { displayName: name }),
          step: STEP.base, why: '원재료', ...(target ? { target } : {}),
        });
      }
    }
  }

  // 시설로 돌아올 시각: 원재료가 준비된(또는 캘 수 있는) 시설에 빈칸이 SPARE_RUN_MS어치 생기거나 다 끝나기 1분 전 중 이른 때
  const backs = [];
  for (const p of places.values()) {
    if (p.hand) {
      // 사람이 넣는 시설은 넣으러 안 감. 다 빈 채로 15분이 되는 때만
      if (!p.hand.noSmall) backs.push({ fac: p.fac, at: Math.max(now + 30_000, p.put.length ? p.end + HAND_WAIT_MS : p.smallAt) });
      continue;
    }
    const r = p.rows.filter((x) => !x.why && (x.left >= x.qty || x.canGather)).sort((a, b) => a.sec - b.sec)[0];
    const later = p.ends.filter((e) => e > now).sort((a, b) => a - b);
    if (!r || !later.length) continue;
    const need = Math.max(1, Math.ceil(SPARE_RUN_MS / (r.sec * 1000)) - freeAt(p, now));
    backs.push({ fac: p.fac, at: Math.max(now + 30_000, Math.min(later[Math.min(need, later.length) - 1], p.end - 60_000)) });
  }
  backs.sort((a, b) => a.at - b.at);
  let backAt = backs.length ? Math.min(backs[0].at, now + LOOK_MS + 120_000) : null;
  if (prep && backAt) backAt = Math.min(backAt, Math.max(now + 60_000, popupAt - PREP_PUT_MS));
  const visit = { group: backs.length ? backs.filter((b) => b.at <= backAt + 30_000).map((b) => b.fac).concat(backs[0].fac).filter((f, i, a) => a.indexOf(f) === i) : [], at: backAt, due: false, next: backAt };

  const digs = picksG.length > 0 || !!(longs && longs.gathers.length);
  const waits = longs ? [...longs.byFac.values()].filter((x) => x.waiting > 0) : [];
  return {
    lines, notes: [...new Set(notes)], blocks, unblocks, unknown: [], manual: [], buy: [], tools, levelUnknown: [], levelSkipped: false, levelWhy: [],
    visit, workshop: workshopRows(facs, visit), levelFacs: [], goalFacs: [], spare: null, bagFull: bagFull ? read.bagPct : null, bagLimit,
    wakeAt, scrapLow: null, raw: true, noCut: digs, prep,
    free: !night && !digs, nightDone: night && !digs && !waits.length,
    nightWaitAt: night && !digs && waits.length ? Math.max(now + 30_000, Math.min(...waits.map((x) => x.waitAt || now + 60_000))) : null,
    quick: night && picksG.some((g) => g.r.sec < LONG_SEC),
    longs: longs ? [...longs.byFac].filter(([, x]) => x.planned.length).map(([fac, x]) => ({ fac, planned: x.planned, feeds: x.feeds, end: x.planEnd, waiting: x.waiting })) : [],
    fill: [...places.values()].map((p) => ({ fac: p.fac, slots: p.slots, used: p.pending + p.put.length + (p.longPut ? p.longPut.length : 0), end: p.ends.length ? p.end : null })),
    hand: [...places.values()].filter((p) => p.hand).map((p) => ({ fac: p.fac, name: p.hand.product, makes: p.hand.hand.makes, qty: p.hand.hand.qty, raw: p.hand.raw, have: p.hand.left, more: !!p.more })),
    stockLines: rows.map((r) => ({ product: r.product, have: r.have, coming: coming.get(r.product) || 0, rawBag: r.rawBag })),
  };
}

/**
 * 남는 시간(raw.free): 설정의 목표(요리·약품)를 예전 계획으로 짜서 뒤에 붙인다 — 그 재료 채집(낚시 포함), 식재료·약품 시설 채우기, 제작까지.
 * 무기·방어구 레벨업·미션·교환·기본 재료는 안 넘겨서 안 함. 아랫단계 시설 4곳에는 아무것도 안 넣고, 시설로 돌아올 시각(raw.visit.at)에 끊음.
 */
export function buildSparePlan(raw, { read, settings = {}, ...args }) {
  const mine = (fac) => RAW_FACS.includes(fac);
  const g = buildPlan({
    ...args, need: [], week: [], mode: '노동', levelLog: [],
    read: { ...read, works: (read.works || []).filter((w) => w && !mine(w.facility)), skills: [], missions: [] },
    settings: { ...settings, laborBase: [], laborLate: [] },
  });
  const lines = g.lines.filter((l) => l.kind !== 'stop' && !(l.kind === 'alter' && mine(l.fac)) && !(l.kind === 'collect' && mine(l.name)));
  const gv = g.visit && g.visit.due ? g.visit.next : g.visit && g.visit.at;
  const at = [raw.visit.at, gv].filter((t) => Number.isFinite(t) && t > 0);
  return {
    ...raw, lines: [...raw.lines, ...lines], spare: g.spare || null, noCut: false, spareTime: true,
    notes: [...new Set([...raw.notes, ...g.notes])], blocks: [...raw.blocks, ...g.blocks], unblocks: [...new Set([...raw.unblocks, ...g.unblocks])],
    tools: [...new Set([...raw.tools, ...g.tools])], unknown: g.unknown, manual: g.manual, buy: g.buy,
    visit: { ...raw.visit, at: at.length ? Math.min(...at) : null, next: at.length ? Math.min(...at) : null },
  };
}

// ---------- 사람이 게임에서 넣을 큰 묶음(목재 50개짜리) ----------

/**
 * 지금 몇 건 넣을 수 있는지. h: buildRawPlan의 hand 한 줄, cur: 마지막으로 확인한 가공 현황({ at, works }), wait: 팝업 대기 중(더 안 캠)
 * → { name, makes, n, raw, have, free, due } | null(넣을 것이 없음). free: 빈 칸(끝난 것은 받으면 비므로 빈 칸으로), due: 알릴 때
 */
export function handNow(h, cur, shop, { now = Date.now(), wait = false } = {}) {
  if (!h || !cur || !(h.qty > 0)) return null;
  const f = facilityTimes(cur.works, shop, { base: cur.at, now }).get(h.fac);
  const ends = f ? f.queue.filter((q) => q.end > now).map((q) => q.end) : [];
  const busy = ends.length + (f ? f.pending - f.queue.length : 0);
  const slots = f ? f.slots : DEFAULT_SLOTS;
  const free = Math.max(0, slots - busy);
  const n = Math.min(free, Math.floor((h.have || 0) / h.qty));
  if (n <= 0) return null;
  const enough = wait || !h.more || n >= Math.min(free, HAND_MIN);
  const soon = wait || !busy || (ends.length === busy && Math.max(...ends) - now <= HAND_SOON_MS) || n >= Math.ceil(slots / 2);
  return { name: h.name, makes: h.makes, n, raw: h.raw, have: h.have, free, due: enough && soon };
}

/** '목재 50개짜리 3개 넣어 주세요(통나무 충분)' */
export const handText = (x) => `${x.name} ${x.makes}개짜리 ${x.n}개 넣어 주세요(${x.raw} 충분)`;

// ---------- 가공템 개수와 오늘 늘어난 수(앱 첫 화면) ----------

/**
 * 가공템 개수 기억 고치기. prev: { day, at, bagPct, total: {이름: 개수}, today: {이름: 늘어난 수} } | null, items: 이름 → 개수(가방+창고).
 * 오늘 늘어난 수 = 게임일(06:00~06:00) 동안 앞 읽기보다 늘어난 만큼을 더한 것. 쓰거나 팔아서 준 것은 빼지 않고, 가방↔창고로 옮긴 것은 안 셈.
 */
export function stockNext(prev, items, { now = Date.now(), bagPct = null } = {}) {
  const day = nextKstAt(now, '06:00');
  const old = prev && typeof prev === 'object' && prev.total ? prev : null;
  const total = {};
  const today = {};
  for (const p of RAW_PRODUCTS) {
    total[p] = countOf(items, p);
    const was = old && Number.isFinite(old.total[p]) ? old.total[p] : null;
    today[p] = (old && old.day === day && old.today && Number(old.today[p]) ? Number(old.today[p]) : 0) + (was === null ? 0 : Math.max(0, total[p] - was));
  }
  return { day, at: now, bagPct: typeof bagPct === 'number' ? bagPct : old ? old.bagPct ?? null : null, total, today };
}

/** 서버로 보낼 모양: { at, bagPct, items: [{ name, qty, today }], notes: ['거미줄: …'] }. tools: 도구가 필요한 채집물(state.tools) */
export function stockView(stock, tools = {}, now = Date.now()) {
  if (!stock || !stock.total) return null;
  const same = stock.day === nextKstAt(now, '06:00');
  const raws = new Set(RAW_LINES.filter((l) => l.gather).map((l) => l.raw));
  const notes = [];
  for (const [tool, v] of Object.entries(tools || {})) {
    const names = ((v && v.items) || []).filter((n) => raws.has(n));
    // 도구 이름을 모르면 '거미줄 채집 도구'라서 괄호를 안 붙임
    if (names.length) notes.push(`${names.join('·')}: 도구가 없어서 못 캐요${/ 채집 도구$/.test(tool) ? '' : `(${tool} 필요)`}`);
  }
  return {
    at: stock.at, bagPct: stock.bagPct ?? null,
    items: RAW_PRODUCTS.map((p) => ({ name: p, qty: stock.total[p] || 0, today: same ? stock.today[p] || 0 : 0 })),
    notes: notes.slice(0, 3),
  };
}

/** 같은 글이 이어지면 묶어 세기: ['목재 넣기', '목재 넣기', '받기'] → ['목재 넣기×2', '받기'] */
export function tally(list) {
  const m = new Map();
  for (const x of list) m.set(x, (m.get(x) || 0) + 1);
  return [...m].map(([x, n]) => (n > 1 ? `${x}×${n}` : x));
}

/** 노동 끝 요약: 이번 노동에서 늘어난 가공템 '목재 +21, 철괴 +18' (없으면 '') */
export function stockMade(from, to) {
  if (!from || !to) return '';
  return RAW_PRODUCTS.map((p) => [p, (to.day === from.day ? (to.today[p] || 0) - (from.today[p] || 0) : to.today[p] || 0)])
    .filter(([, n]) => n > 0).map(([p, n]) => `${p} +${n}`).join(', ');
}
