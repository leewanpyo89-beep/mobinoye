// 노동 작업분: 실행기 명령이 바꾼 양만 센다.
// 예전에는 묶음 시작~끝(쉬는 시간·팝업 대기 포함) 가방 차이로 재서, 그사이 직접 한 교환·구매·판매가
// 실행기 몫으로 빠졌다(12-16 18:48~18:59 팝업 대기 중 통나무 −116 · 골드 +2018). 그래서 트레이시·말콤·코너가 자동 체크되지 않았다.
//  - 가공 넣기: 배운 재료 × 1번(넣는 순간 가방에서 빠짐)
//  - 받기: 결과의 rewards + criticalRewards
//  - 제작·요리: rewards(없으면 이름 × 만드는 수) − 레시피 재료 × craftCount
//  - 채집: 채집 바로 앞뒤 가방 읽기의 차이 중 늘어난 것 전부(같은 자리에서 같이 나오는 것까지, 20번).
//    앞뒤 읽기가 없으면(퇴근으로 끊김 등) 캔 개수(gained, 그 이름만).
//  - 골드: 결과의 cost가 골드면 그만큼 뺌. 채집은 바로 앞뒤 골드 읽기 차이 중 늘어난 것(시즌3 럭키 골드, 12-18)
import { GOLD_CMD, ITEMS_CMD, bagOfCall, classifyCall, gainedOf, goldOfCall } from './plan.mjs';
import { alterKnown } from './workshop.mjs';

function parseJson(s) {
  try {
    return JSON.parse(String(s).trim());
  } catch {
    return undefined;
  }
}

function bodyOf(call) {
  const v = call ? parseJson(call.stdout) : undefined;
  return v && typeof v === 'object' && v.body && typeof v.body === 'object' ? v.body : v && typeof v === 'object' ? v : null;
}

const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const NAME_KEYS = ['DisplayName', 'displayName', 'Name', 'name', 'ItemName', 'itemName'];
const COUNT_KEYS = ['Count', 'count', 'Amount', 'amount', 'Quantity', 'quantity', 'Qty', 'qty'];

/**
 * 보상 목록 읽기(모양이 문서에 없어 넓게): [{ DisplayName|Name|name…, Count|Amount|Quantity… }] 또는 { 이름: 개수 }.
 * → [{ name, qty }]
 */
export function rewardItems(v) {
  const out = [];
  if (Array.isArray(v)) {
    for (const r of v) {
      if (!r || typeof r !== 'object') continue;
      const name = NAME_KEYS.map((k) => r[k]).find((x) => typeof x === 'string' && x.trim());
      const qty = COUNT_KEYS.map((k) => num(r[k])).find((x) => x !== null && x !== undefined);
      if (name) out.push({ name: name.trim(), qty: qty ?? 1 });
    }
  } else if (v && typeof v === 'object') {
    for (const [name, q] of Object.entries(v)) if (num(q) !== null) out.push({ name, qty: q });
  }
  return out;
}

/** 결과의 골드 비용(없으면 0): cost가 숫자거나 { currency|Currency|name: '골드', spent|Spent|amount|Amount } */
export function goldCost(body) {
  const c = body && body.cost;
  if (num(c) !== null) return c;
  if (!c || typeof c !== 'object') return 0;
  const cur = [c.currency, c.Currency, c.name, c.DisplayName].find((x) => typeof x === 'string');
  if (cur && !/골드|gold/i.test(cur)) return 0;
  const spent = [c.spent, c.Spent, c.amount, c.Amount, c.used, c.Used].map(num).find((x) => x !== null && x !== undefined);
  return spent ?? 0;
}

/**
 * 이번 묶음에서 실행기 명령이 바꾼 양.
 * calls: 이번 묶음 호출들(읽기 포함), lines: 실행한 줄들(cmd로 찾음), shop: 공방표(배운 가공 재료), craft: 읽은 제작 레시피 { 이름: [{variant, inputs, makes}] }
 * → { items: { 이름: 변화 }, gold, unknown: [재료를 몰라 못 센 가공·제작 이름] }
 */
export function workChange(calls, lines, { shop, craft = {} } = {}) {
  const byCmd = new Map();
  for (const l of lines || []) if (l && l.cmd && !byCmd.has(l.cmd)) byCmd.set(l.cmd, l);
  const items = {};
  const unknown = [];
  let gold = 0;
  const add = (name, n) => {
    if (!name || !n) return;
    items[name] = (items[name] || 0) + n;
    if (items[name] === 0) delete items[name];
  };
  const list = calls || [];
  const isReadCall = (c) => !!c && !c.denied && (c.command === ITEMS_CMD || c.command === GOLD_CMD);
  /** 채집 호출 바로 앞(step −1)·뒤(+1)에 붙은 읽기들에서 가장 가까운 가방·골드 */
  const near = (idx, step) => {
    let bag = null;
    let gold = null;
    for (let j = idx + step; j >= 0 && j < list.length && isReadCall(list[j]); j += step) {
      // 사이에 읽기만 있으니 못 읽은 게 있으면 그 옆 읽기를 씀
      if (list[j].command === ITEMS_CMD) bag = bag || bagOfCall(list[j]);
      else gold = gold ?? goldOfCall(list[j]);
    }
    return { bag, gold };
  };
  list.forEach((call, idx) => {
    const line = call && !call.denied ? byCmd.get(call.command) : null;
    if (!line || !['gather', 'alter', 'collect', 'craft'].includes(line.kind)) return;
    if (line.kind === 'gather') {
      const pre = near(idx, -1);
      const post = near(idx, 1);
      // 럭키 골드: 바로 앞뒤 골드 차이 중 늘어난 것(채집 중에 직접 쓴 골드는 안 셈)
      if (pre.gold !== null && post.gold !== null && post.gold > pre.gold) gold += post.gold - pre.gold;
      // 캔 만큼은 결과가 어떻든 가방에 들어감(멈춤·9분 한도·넘어짐 포함): 바로 앞뒤 가방 차이 중 늘어난 것
      const before = pre.bag;
      const after = before ? post.bag : null;
      if (before && after) {
        for (const [n, v] of Object.entries(after)) if (v > (before[n] || 0)) add(n, v - (before[n] || 0));
        return;
      }
      const g = gainedOf(call);
      if (g > 0) add(line.name, g);
      return;
    }
    const c = classifyCall(call);
    if (c.outcome !== 'ok') return;
    const body = bodyOf(call);
    gold -= goldCost(body);
    if (line.kind === 'alter') {
      const k = alterKnown(shop, line.name);
      if (!k.inputs.length) unknown.push(line.name);
      for (const i of k.inputs) add(i.name, -i.qty);
    } else if (line.kind === 'collect') {
      for (const r of [...rewardItems(body && body.rewards), ...rewardItems(body && body.criticalRewards)]) add(r.name, r.qty);
    } else if (line.kind === 'craft') {
      const list = Array.isArray(craft[line.name]) ? craft[line.name] : [];
      const recipe = list.find((x) => line.variant != null && x.variant === line.variant) || list[0] || null;
      const times = num(body && body.craftCount) ?? line.count ?? 1;
      if (!recipe) unknown.push(line.name);
      else for (const i of recipe.inputs) add(i.name, -i.qty * times);
      const got = [...rewardItems(body && body.rewards), ...rewardItems(body && body.criticalRewards)];
      if (got.length) for (const r of got) add(r.name, r.qty);
      else add(line.name, times * ((recipe && recipe.makes) || 1));
    }
  });
  return { items, gold, unknown: [...new Set(unknown)] };
}

/** 야근 계획에서 아직 못 넣은 긴 가공 → 시설별 '옷감 가공 시설(상급 옷감+ 2건)' */
export function nightLeft(plan, put) {
  if (!plan || !Array.isArray(plan.lines)) return [];
  const want = new Map();
  for (const l of plan.lines) {
    if (l.kind !== 'alter') continue;
    const k = `${l.fac || '시설 모름'}\u0000${l.name}`;
    want.set(k, (want.get(k) || 0) + 1);
  }
  const used = { ...put };
  const byFac = new Map();
  for (const [k, n] of want) {
    const [fac, name] = k.split('\u0000');
    const done = Math.min(n, used[name] || 0);
    used[name] = (used[name] || 0) - done;
    if (n - done > 0) byFac.set(fac, [...(byFac.get(fac) || []), `${name} ${n - done}건`]);
  }
  return [...byFac].map(([fac, xs]) => `${fac}(${xs.join(', ')})`);
}
