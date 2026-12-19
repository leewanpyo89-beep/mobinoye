// 노동 방식 '아랫단계'(12-19 16:30 방향 변경): 원재료 캐기 + 원재료를 바로 가공하는 첫 단계만.
// - 목재·철괴·실크·옷감: 원재료를 쉬지 않고 캐서 바로 가공. 가장 적게 쌓인 줄부터 번갈아.
// - 가죽: 생가죽은 캐지 않고 가방에 있는 것을 전부 가공(교환·레벨업 몫도 안 남김).
// - 윗단계 가공·제작·요리·목표·레벨업·미션·교환 준비·낚시는 안 함. 예전 계획(lib/plan.mjs buildPlan)은 그대로 있고
//   설정 laborPlan을 '전체'로 바꾸면 다시 쓴다.
// - 개수 상한 없음. 멈추는 건 가방 기준(laborBagMax, 기본 85%)뿐. 밤(야근)엔 남은 원재료만 넣고 캐지 않음.
import { BAG_FULL_PCT, LONG_SLOTS, NIGHT_WAKE, STEP, blockText, completedPicks, connectorCmd, nextKstAt } from './plan.mjs';
import { DEFAULT_SLOTS, UNIT_MIN, VERIFY_RETRY_MS, alterKnown, facilityTimes, hm, nameAlter, nameKey, sameSig, visitPlan, workshopRows } from './workshop.mjs';

/**
 * 줄(가공품)마다 제일 아랫단계 레시피. 12-19 커넥터(가공 목록·가방 차이)로 확인한 값이고, 재료·나오는 수·시설은
 * 공방표(배운 값)가 있으면 그걸 먼저 쓴다. gather: false면 캐지 않고 가방에 있는 것만.
 * 이름으로 넣으므로 alter는 가공 목록의 이름 그대로('철괴'만 쓰면 철 광석 150개짜리 다른 레시피).
 */
export const RAW_LINES = [
  { product: '목재', alter: '목재', raw: '통나무', qty: 10, makes: 3, fac: '목재 가공 시설', gather: true },
  { product: '철괴', alter: '철괴(철 광석)', raw: '철 광석', qty: 10, makes: 3, fac: '금속 가공 시설', gather: true },
  { product: '실크', alter: '실크', raw: '거미줄', qty: 10, makes: 2, fac: '옷감 가공 시설', gather: true },
  { product: '옷감', alter: '옷감', raw: '양털', qty: 10, makes: 3, fac: '옷감 가공 시설', gather: true },
  { product: '가죽', alter: '가죽', raw: '생가죽', qty: 10, makes: 3, fac: '가죽 가공 시설', gather: false },
];
export const RAW_PRODUCTS = RAW_LINES.map((l) => l.product);

/** 시설이 도는 중이면 이만큼은 한 번에 넣을 수 있을 때만 간다(1~2건 넣으러 자주 가지 않게) */
export const MIN_FILL = 4;
/** 야근: 시설 자리가 이 안에 비면 기다렸다가 남은 원재료를 마저 넣는다 */
export const NIGHT_WAIT_MAX_MS = 60 * 60_000;
/** 야근(아랫단계) 최대 묶음 수 */
export const NIGHT_RAW_BATCH_MAX = 12;

/** 노동 방식이 '아랫단계'인지(설정이 없으면 아랫단계) */
export const rawMode = (settings) => !settings || settings.laborPlan !== '전체';

/** 아랫단계 노동과 상관있는 막힌 일 키인지(앱 '막힌 일'에는 이것만) */
export const rawKey = (key) => RAW_LINES.some((l) => key === 'alter:' + l.alter || (l.gather && key === 'gather:' + l.raw)) || String(key).startsWith('collect:');

const countOf = (bag, name) => {
  const k = nameKey(name);
  let n = 0;
  for (const [x, v] of Object.entries(bag || {})) if (nameKey(x) === k) n += Number(v) || 0;
  return n;
};

/**
 * 할 일 목록(아랫단계). buildPlan과 같은 모양을 돌려주고, 더 있는 것:
 * - noCut: true (채집을 시설 방문 시각에 끊지 않음: 캐기를 쉬지 않게)
 * - nightWaitAt: 야근인데 시설 자리가 없어 남은 원재료를 못 넣을 때, 자리가 비는 시각(ms, 없으면 null)
 * - stockLines: [{ product, have, coming, rawBag }] (기록용)
 * 순서: 받기(들를 때가 된 시설 + 지금 넣으러 갈 시설) → 원재료 넣기(가방에 있는 만큼, 시설 빈칸만큼) → 적게 쌓인 줄의 원재료 캐기(LONG_SLOTS개).
 */
export function buildRawPlan({ read, settings = {}, mode = '노동', blocked = {}, now = Date.now(), gatherLog = [], fishing = null, gatherable = null, shop = null, collectAvoid = {}, batch = 0 }) {
  const night = mode === '야근';
  const notes = [];
  const blocks = [];
  const tools = [];
  const unblocks = [];
  const bag = (n) => countOf(read.bag, n);
  const total = (n) => Math.max(countOf(read.items, n), bag(n)); // 쌓인 개수는 창고까지(앱 '가공템 개수'와 같게)
  const isBlocked = (key) => !!(blocked[key] && blocked[key].until > now);

  const unitMs = (Number(settings.laborUnitMin) > 0 ? Number(settings.laborUnitMin) : UNIT_MIN) * 60_000;
  const facs = facilityTimes(read.works, shop, { base: Number.isFinite(read.at) ? read.at : now, now, unitMs });
  const visit = visitPlan(facs, now);
  const due = new Set(visit.due ? visit.group : []);

  // 줄마다: 지금 넣을 수 있는 가공인지, 가방의 원재료로 몇 번 분량인지
  const rows = RAW_LINES.map((l) => {
    const group = (read.alter || []).filter((a) => a.name === l.alter);
    const a = nameAlter(group); // 이름으로 넣으면 들어가는 것(같은 이름이면 목록 첫 번째)
    const k = alterKnown(shop, l.alter);
    const input = k.inputs.find((i) => nameKey(i.name) === nameKey(l.raw));
    const qty = (input && input.qty) || l.qty;
    const r = { ...l, a, k, qty, makes: (a && a.makes) || k.makes || l.makes, fac: k.fac || l.fac, rawBag: bag(l.raw), have: total(l.product), why: '' };
    const sig = sameSig(group);
    r.same = sig && !(k.same && k.same.tried === sig) ? sig : ''; // 같은 이름 가공: 어느 것이 들어가는지 아직 확인 안 함
    if (!a) r.why = '가공 목록에 없어요';
    else if (!a.ok && a.reason && a.reason !== 'not_enough_ingredient' && a.reason !== 'queue_full') {
      r.why = blockText(a.reason, { how: '가공' });
      blocks.push({ key: 'alter:' + l.alter, reason: r.why });
    } else if (isBlocked('alter:' + l.alter)) {
      const b = blocked['alter:' + l.alter];
      // 시설 레벨 때문에 막았는데 목록에서 사라졌으면 바로 다시(buildPlan과 같은 규칙)
      if (b.same && !group.some((x) => x.reason === 'insufficient_facility_level')) unblocks.push('alter:' + l.alter);
      else r.why = '막혀서 쉬는 중';
    }
    // 재료가 하나 더 드는 레시피로 바뀌었으면(게임 업데이트) 넣지 않고 알림
    const other = k.inputs.filter((i) => nameKey(i.name) !== nameKey(l.raw) && bag(i.name) < i.qty);
    if (!r.why && other.length) r.why = `다른 재료도 필요해요(${other.map((i) => `${i.name} ${i.qty}`).join(', ')})`;
    r.runs = r.why ? 0 : Math.floor(r.rawBag / qty);
    if (r.why) notes.push(`${l.alter}: ${r.why}`);
    return r;
  });

  // 시설에서 곧 나올 것(가공 중·대기·안 받은 것)
  const coming = new Map();
  for (const w of read.works || []) {
    const r = w && rows.find((x) => x.alter === w.name);
    if (r) coming.set(r.product, (coming.get(r.product) || 0) + r.makes);
  }
  const piled = (r) => r.have + (coming.get(r.product) || 0);

  const lines = [];
  // 실행기가 켠 자동 낚시가 돌고 있으면 먼저 멈춤(아랫단계 노동은 낚시를 안 함)
  if (fishing) lines.push({ key: 'stop', kind: 'stop', name: '', how: '', text: '자동 낚시 멈춤', cmd: connectorCmd('stop_action'), step: STEP.collect, why: '낚시' });

  // 시설마다 지금 넣을 자리: 빈칸 + 이번에 받아서 비는 칸. 칸 수를 확인 안 했으면 1칸 더 넣어 봄(가득 참으로 배움)
  const roomOf = (fac) => {
    const f = facs.get(fac);
    const slots = f ? f.slots : DEFAULT_SLOTS;
    return { f, slots, free: slots - (f ? f.pending : 0) + (f && f.sure ? 0 : 1) };
  };
  const put = []; // { row, n }
  const used = new Map(); // 시설 → 이번에 넣는 수
  let nightWaitAt = null;
  // 같은 시설을 쓰는 줄(실크·옷감)은 적게 쌓인 것부터 자리를 씀
  for (const r of [...rows].sort((x, y) => piled(x) - piled(y))) {
    if (!r.runs) continue;
    const { f, slots, free } = roomOf(r.fac);
    const cap = free - (used.get(r.fac) || 0);
    const busy = !!f && f.pending > 0;
    const enough = cap >= Math.min(r.runs, MIN_FILL) || (!busy && cap > 0);
    const n = enough ? Math.min(r.runs, cap) : 0;
    if (n > 0) {
      put.push({ row: r, n });
      used.set(r.fac, (used.get(r.fac) || 0) + n);
    } else notes.push(`${r.alter}: ${r.fac} 자리 없음(${slots}칸) · ${r.raw} ${r.rawBag}개는 자리가 나면 넣어요`);
    if (night && n < r.runs) {
      const end = Math.max(now, f ? f.end : now) + (used.get(r.fac) || 0) * (r.k.sec || 60) * 1000;
      if (end - now <= NIGHT_WAIT_MAX_MS) nightWaitAt = Math.min(nightWaitAt ?? Infinity, end);
      else notes.push(`${r.alter}: ${r.fac}가 ${hm(end)}까지 차 있어서 남은 ${r.raw}는 아침에 넣어요`);
    }
  }

  // 받기: 들를 때가 된 시설(지금처럼) + 지금 원재료를 넣으러 가는 시설. 야근은 다 받되, 넣을 게 없으면 처음 한 번만
  const going = new Set(put.map((p) => p.row.fac));
  for (const c of completedPicks(read.works || [], collectAvoid)) {
    if (night ? !put.length && batch > 0 : !due.has(c.facility) && !going.has(c.facility)) continue;
    lines.push({
      key: 'collect:' + c.facility, kind: 'collect', name: c.facility, pick: c.name, how: '가공', text: `${c.facility} 가공품 받기`,
      cmd: connectorCmd('complete_altering_work', { displayName: c.name }), step: STEP.collect, why: '가공',
    });
  }

  // 원재료 넣기. 재료를 가방 차이로 확인한 적이 없으면 첫 번째만 확인용(실행기가 바로 앞뒤로 가방을 읽음)
  for (const { row: r, n } of put) {
    const verify = (r.k.src !== '확인' || !!r.same) && !(r.k.tried && now - r.k.tried < VERIFY_RETRY_MS);
    for (let j = 0; j < n; j++) {
      lines.push({
        key: 'alter:' + r.alter, kind: 'alter', name: r.alter, how: '가공', text: `${r.alter} 가공 넣기`, cmd: connectorCmd('execute_altering', { displayName: r.alter }),
        step: STEP.collect, why: '아랫단계', fac: r.fac, makes: r.makes, sec: r.k.sec || 0, ...(r.same ? { same: r.same } : {}), ...(verify && j === 0 ? { verify: true } : {}),
      });
    }
    r.left = r.rawBag - n * r.qty; // 이번에 넣고 남는 원재료
  }

  // 캐기: 낮에만, 가방 기준 아래일 때만
  const bagLimit = Number(settings.laborBagMax) > 0 ? Number(settings.laborBagMax) : BAG_FULL_PCT;
  const bagFull = typeof read.bagPct === 'number' && read.bagPct >= bagLimit;
  if (bagFull) notes.push(`가방 ${read.bagPct}%: 원재료 캐기는 쉬어요(가방 정리 필요)`);
  else if (!night) {
    const list = gatherable ? new Map(gatherable.map((g) => [nameKey(g.name), g])) : null;
    const lastBatch = [...(gatherLog || [])].reverse().find((g) => Array.isArray(g) && g.length) || [];
    const last = lastBatch[lastBatch.length - 1] || '';
    const can = [];
    for (const r of rows) {
      if (!r.gather || r.why) continue;
      const g = list ? list.get(nameKey(r.raw)) : { name: r.raw, toolOk: true };
      if (!g) {
        notes.push(`${r.raw}: 채집 목록에 없어요`);
        continue;
      }
      if (g.toolOk === false) {
        tools.push(g.name);
        notes.push(`${g.name}: 도구가 없어서 건너뛰어요`);
        continue;
      }
      if (isBlocked('gather:' + g.name)) {
        notes.push(`${g.name}: ${blocked['gather:' + g.name].reason || '막힘'}(쉬는 중)`);
        continue;
      }
      const left = r.left ?? r.rawBag;
      // 쌓인 양 = 가공품 + 시설에서 나올 것 + 가방 원재료로 만들 것
      const stock = piled(r) + Math.floor(r.rawBag / r.qty) * r.makes;
      can.push({ name: g.name, stock, full: left >= DEFAULT_SLOTS * r.qty ? 1 : 0, again: g.name === last ? 1 : 0, product: r.product });
    }
    // 원재료가 시설 한 번 채울 만큼 이미 남은 줄은 뒤로 → 방금 캔 것은 뒤로(번갈아) → 적게 쌓인 줄부터
    can.sort((x, y) => x.full - y.full || x.again - y.again || x.stock - y.stock);
    for (const c of can.slice(0, LONG_SLOTS)) {
      lines.push({ key: 'gather:' + c.name, kind: 'gather', name: c.name, how: '채집', text: `${c.name} 채집 (${c.product}용)`, cmd: connectorCmd('execute_gathering', { displayName: c.name }), step: STEP.base, why: '원재료' });
    }
  }

  return {
    lines, notes: [...new Set(notes)], blocks, unblocks, unknown: [], manual: [], buy: [], tools, levelUnknown: [], levelSkipped: false, levelWhy: [],
    visit, workshop: workshopRows(facs, visit), levelFacs: [], goalFacs: [], spare: null, bagFull: bagFull ? read.bagPct : null, bagLimit,
    wakeAt: night ? nextKstAt(now, NIGHT_WAKE) : null, scrapLow: null, raw: true, noCut: true, nightWaitAt,
    stockLines: rows.map((r) => ({ product: r.product, have: r.have, coming: coming.get(r.product) || 0, rawBag: r.rawBag })),
  };
}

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
