// 야근 때만 넣는 윗단계 긴 가공 고르기(12-19 저녁, 사용자: "야근때만 긴가공을 허용해").
// 아랫단계만으로는 8칸을 채워도 1시간이면 다 끝나서, 야근을 걸 때만 시설 4곳을 기상 시각(08:00)까지 긴 가공으로 채운다.
// - 후보: 설정 후반 재료(laborLate)와 그 재료 사슬에 든 가공 중 노동 한 단위(20분)보다 길고, 재료·시설·시간을 확인한 것만.
// - 낮은 단계부터(50분짜리). 남은 칸으로 기상까지 못 채우면 그때만 더 긴 것(2시간 30분~4시간).
// - 모자란 재료는 캐서 채운다(교환용 몫은 안 씀). 긴 가공의 바로 앞 단계(강철괴·목재+ 등 짧은 가공)는 이때 필요한 만큼만 먼저 넣는다.
// - 커넥터는 이름만 받으므로 같은 이름이 여럿이면 가방 차이로 확인한 것만 여러 번 넣고, 아니면 1번만 넣어 확인한다.
import { VERIFY_RETRY_MS, alterKnown, estimateSec, nameKey, sameSig } from './workshop.mjs';

const OPEN = new Set(['', 'not_enough_ingredient', 'queue_full']);
/** 지금 도는 것 중 이 안에 끝나는 칸은 긴 가공을 넣을 칸으로 친다 */
export const SOON_MS = 20 * 60_000;
/** 기상까지 이보다 적게 남았으면 긴 가공을 더 안 찾음 */
export const REACH_MS = 45 * 60_000;
/** 긴 가공 하나의 재료를 캐는 시간이 가공 시간의 이 비율을 넘으면 안 함 */
export const COST_MAX = 0.25;
/** 이 비율 아래면 '금방 캐는 것'으로 보고 낮은 단계부터 고름 */
const COST_CHEAP = 0.05;
const DEPTH_MAX = 2;

/**
 * places: [{ fac, slots, free, end, ends, queue }] (free = 지금 넣을 수 있는 칸, end = 시설이 다 끝나는 때, ends = 작업마다 끝나는 때, queue = [{ name, end }])
 * gatherOf(이름) → { name, per, travel } | null(못 캠), reserve(이름) → 남겨 둘 개수, raws: 아랫단계 가공품·가공 이름(앞 단계로 다시 만들지 않음)
 * budgetMs: 재료 캐는 데 쓸 수 있는 시간, noWait: 더 기다리지 않음(앞 단계·나중에 나올 것을 안 씀)
 * 돌려줌: { byFac: Map(fac → { put: [넣을 것], waiting: 아직 못 넣은 수, waitAt, reach }), gathers: [{ name, qty, per, travel, for }], takes: Map(이름 키 → 쓸 개수), text }
 */
export function planLongs({ places, read, shop, settings = {}, now, wakeAt, unitMs, isBlocked = () => false, reserve = () => 0, gatherOf = () => null, raws = new Set(), budgetMs = 0, noWait = false }) {
  const alters = read.alter || [];
  const groupOf = (n) => alters.filter((a) => a && nameKey(a.name) === nameKey(n));
  const facSet = new Set(places.map((p) => p.fac));
  const rawKeys = new Set([...raws].map(nameKey));
  const recipe = (n) => {
    const g = groupOf(n);
    const a = g[0];
    if (!a || rawKeys.has(nameKey(n)) || isBlocked('alter:' + a.name)) return null;
    const k = alterKnown(shop, a.name);
    if (!facSet.has(k.fac)) return null;
    const sig = sameSig(g);
    const sec = k.sec > 0 ? k.sec : estimateSec(shop, a.name);
    const sure = k.src === '확인' && k.sec > 0 && k.inputs.length > 0;
    return {
      name: a.name, fac: k.fac, sec, inputs: k.inputs, makes: a.makes || k.makes || 1, sure, ok: !!a.ok, open: a.ok || OPEN.has(a.reason || ''),
      same: sig && !(k.same && k.same.tried === sig) ? sig : '', tried: !!(k.tried && now - k.tried < VERIFY_RETRY_MS),
    };
  };
  // 쓸 수 있는 가공 = 후반 재료 목표와 그 재료 사슬(설정이 비어 있으면 긴 가공도 없음)
  const allowed = new Map();
  const walk = (n, d) => {
    const g = groupOf(n);
    if (!g.length || allowed.has(nameKey(g[0].name)) || d > 8) return;
    allowed.set(nameKey(g[0].name), g[0].name);
    const k = alterKnown(shop, g[0].name);
    for (const i of [...k.inputs, ...(g[0].missing || [])]) if (i && i.name) walk(i.name, d + 1);
  };
  for (const t of Array.isArray(settings.laborLate) ? settings.laborLate : []) if (t && t.name) walk(t.name, 0);
  const recipes = [...allowed.values()].map(recipe).filter((r) => r && r.open && r.sec > 0);
  const longs = recipes.filter((r) => r.sure && r.sec * 1000 > unitMs);
  const shorts = new Map(recipes.filter((r) => r.sure && r.sec * 1000 <= unitMs).map((r) => [nameKey(r.name), r]));

  // 손에 있는 것 = 가방 + 이번에 받을 것(시설 4곳의 끝난 가공) − 교환용 몫. 나중에 나올 것 = 앞 단계 중 아직 도는 것
  const hand = new Map();
  for (const [n, q] of Object.entries(read.bag || {})) hand.set(nameKey(n), (hand.get(nameKey(n)) || 0) + (Number(q) || 0));
  const later = new Map();
  const laterEnd = new Map();
  for (const w of read.works || []) {
    if (!w || !facSet.has(w.facility)) continue;
    const key = nameKey(w.name);
    const g = groupOf(w.name);
    const makes = g.length ? Math.min(...g.map((a) => a.makes || 1)) : 1;
    if (w.done) hand.set(key, (hand.get(key) || 0) + makes);
    else if (shorts.has(key) && !noWait) {
      later.set(key, (later.get(key) || 0) + makes);
      const p = places.find((x) => x.fac === w.facility);
      laterEnd.set(key, Math.max(now, ...((p && p.queue) || []).filter((q) => nameKey(q.name) === key).map((q) => q.end)));
    }
  }
  for (const [k, q] of hand) hand.set(k, Math.max(0, q - (reserve(k) || 0)));

  const fresh = () => ({ stock: new Map(hand), later: new Map(later), gather: new Map(), feed: new Map(), takes: new Map() });
  const clone = (s) => ({ stock: new Map(s.stock), later: new Map(s.later), gather: new Map(s.gather), feed: new Map(s.feed), takes: new Map(s.takes) });
  /** s에서 name을 qty개 쓰는 셈으로 치고, 모자란 만큼 캐는 시간(초)을 돌려준다. 구할 길이 없으면 null */
  const need = (s, name, qty, fac, depth) => {
    const key = nameKey(name);
    s.takes.set(key, (s.takes.get(key) || 0) + qty);
    let lack = qty;
    for (const m of [s.stock, s.later]) {
      const q = Math.min(lack, m.get(key) || 0);
      if (q > 0) m.set(key, m.get(key) - q);
      lack -= q;
    }
    if (lack <= 0) return 0;
    const g = gatherOf(name);
    if (g) {
      const had = s.gather.get(g.name);
      s.gather.set(g.name, { ...g, qty: (had ? had.qty : 0) + lack });
      return lack * g.per + (had ? 0 : g.travel);
    }
    const f = shorts.get(key);
    if (!f || f.fac !== fac || noWait || depth >= DEPTH_MAX || f.same) return null;
    const works = Math.ceil(lack / f.makes);
    let cost = 0;
    for (const i of f.inputs) {
      const c = need(s, i.name, i.qty * works, fac, depth + 1);
      if (c === null) return null;
      cost += c;
    }
    const had = s.feed.get(key);
    s.feed.set(key, { r: f, works: (had ? had.works : 0) + works });
    s.stock.set(key, (s.stock.get(key) || 0) + works * f.makes - lack);
    return cost;
  };

  // 고르기: 시설마다 기상까지 남은 시간을 남은 칸으로 나눈 것보다 긴 것 중 가장 낮은 단계. 재료를 빨리 구하는 시설부터
  let s = fresh();
  let spent = 0;
  const rows = places.map((p) => ({
    p, end: Math.max(now, p.end), slots: p.slots - p.ends.filter((e) => e > now + SOON_MS).length, works: [], stop: false,
  }));
  for (let guard = 0; guard < 60; guard++) {
    let best = null;
    for (const r of rows) {
      const T = (wakeAt - r.end) / 1000;
      if (r.stop || r.slots <= 0 || T * 1000 < REACH_MS) continue;
      const opts = [];
      for (const c of longs) {
        if (c.fac !== r.p.fac || c.sec > T || (c.same && (c.tried || r.works.some((w) => w.name === c.name)))) continue;
        const t = clone(s);
        let cost = 0;
        for (const i of c.inputs) {
          const x = cost === null ? null : need(t, i.name, i.qty, c.fac, 0);
          cost = x === null ? null : cost + x;
        }
        if (cost === null || cost > c.sec * COST_MAX || (spent + cost) * 1000 > budgetMs && cost > 0) continue;
        opts.push({ r, c, t, cost, ratio: cost / c.sec });
      }
      if (!opts.length) {
        r.stop = true;
        continue;
      }
      const enough = opts.filter((o) => o.c.sec >= T / r.slots);
      const cheap = (o) => (o.ratio <= COST_CHEAP ? 0 : 1);
      const pick = enough.length
        ? enough.sort((a, b) => cheap(a) - cheap(b) || (cheap(a) ? a.ratio - b.ratio : a.c.sec - b.c.sec) || a.ratio - b.ratio)[0]
        : opts.sort((a, b) => b.c.sec - a.c.sec || a.ratio - b.ratio)[0];
      if (!best || pick.ratio < best.ratio) best = pick;
    }
    if (!best) break;
    s = best.t;
    spent += best.cost;
    best.r.works.push(best.c);
    best.r.slots--;
    best.r.end += best.c.sec * 1000;
  }

  // 넣기: 앞 단계가 남았으면 그것부터(긴 것 뒤에 넣으면 몇 시간 기다림), 다 있으면 긴 가공. 재료가 지금 손에 있는 것만
  const real = new Map(hand);
  const take = (c) => {
    const sum = new Map();
    for (const i of c.inputs) sum.set(nameKey(i.name), (sum.get(nameKey(i.name)) || 0) + i.qty);
    if ([...sum].some(([k, q]) => (real.get(k) || 0) < q)) return false;
    for (const [k, q] of sum) real.set(k, real.get(k) - q);
    return true;
  };
  const byFac = new Map();
  for (const r of rows) {
    const p = r.p;
    let free = p.free;
    let end = Math.max(now, p.end);
    const put = [];
    const add = (c, kind) => {
      end += c.sec * 1000;
      free--;
      put.push({ name: c.name, sec: c.sec, makes: c.makes, end, kind, ...(c.same || !c.sure ? { verify: true, ...(c.same ? { same: c.same } : {}) } : {}) });
    };
    const feeds = [...s.feed.values()].filter((f) => f.r.fac === p.fac);
    // 아직 도는 앞 단계를 기다려야 하는지(그 이름을 이번 긴 가공이 쓰고, 손에 있는 것만으로 모자람)
    const waitLater = [...later.keys()].filter((k) => (s.later.get(k) || 0) < later.get(k) && r.works.some((c) => c.inputs.some((i) => nameKey(i.name) === k)));
    let left = 0;
    for (const f of feeds) for (let i = 0; i < f.works; i++) if (free > 0 && take(f.r)) add(f.r, '앞 단계');
      else left++;
    const hold = feeds.length > 0 || waitLater.length > 0;
    for (const c of r.works) if (!hold && free > 0 && take(c)) add(c, '긴 가공');
      else left++;
    // 앞 단계 레시피를 아직 모르면(옷감+ 등) 지금 넣을 수 있다고 나올 때 1번만 넣어 재료를 배움(다음 야근부터 씀)
    const probe = !noWait && free > left && !put.some((x) => x.verify)
      ? recipes.find((x) => x.fac === p.fac && !x.sure && x.ok && !x.tried && x.sec * 1000 <= unitMs && take(x)) : null;
    if (probe) add(probe, '확인');
    const soon = p.ends.filter((e) => e > now).sort((a, b) => a - b);
    const waitAt = !left ? null : hold ? (waitLater.length ? Math.max(...waitLater.map((k) => laterEnd.get(k) || now)) : end) : free > 0 ? null : soon[0] || null;
    byFac.set(p.fac, { put, waiting: left, waitAt, planned: r.works.map((c) => c.name), feeds: feeds.map((f) => ({ name: f.r.name, works: f.works })), planEnd: r.end, reach: wakeAt - r.end < REACH_MS });
  }
  const gathers = [...s.gather.values()].sort((a, b) => a.qty * a.per - b.qty * b.per);
  return { byFac, gathers, takes: s.takes, cost: Math.round(spent) };
}
