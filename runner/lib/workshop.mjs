// 공방표: 게임이 알려주지 않는 가공 정보를 노동하면서 배워 둔다(docs/LABOR-ISSUES.md 7·3·4번).
// - 가공 재료: 가공 목록의 '모자란 재료'(그때 모자란 것만 나옴)와, 넣기 전후 가방 차이(전부 → '확인').
// - 가공 → 시설, 가공 시간: 가공 현황(get_altering_works). '대기'(NotStarted) 건의 남은 시간 = 가공 시간 전체.
// - 시설 칸 수: 가득 참(queue_full)일 때 그 시설의 작업 수(끝났는데 안 받은 것도 칸을 차지함). 더 많이 보이면 늘림.
// 실행기 상태(state.json)에 두고, 바뀐 줄은 시트 '공방표' 탭에도 적는다(보기용·복구용).

/** 이름 비교용: 띄어쓰기 무시 */
export function nameKey(n) {
  return String(n).replace(/\s+/g, '');
}
/** '철괴(철 광석)' → '철괴' (끝의 괄호 하나만 뗌) */
export function baseName(n) {
  return String(n).replace(/\s*\([^()]*\)\s*$/, '');
}

/** 시설 칸 수를 모를 때 */
export const DEFAULT_SLOTS = 7;
/** 가방 차이로 확인을 못 했으면(줄어든 게 없음) 이만큼 뒤에 다시 */
export const VERIFY_RETRY_MS = 60 * 60_000;

/**
 * 가공 재료 기본값(12-16 가공 목록의 '모자란 재료'로 앎). 그때 모자란 재료만 보고 적은 값이라
 * 다른 재료가 더 들 수 있어서, 처음 넣을 때 가방 차이로 확인해서 고친다.
 */
export const DEFAULT_ALTER = {
  '철괴(철 광석)': { inputs: [{ name: '철 광석', qty: 10 }], makes: 3 },
  '철괴(광석)': { inputs: [{ name: '광석', qty: 20 }], makes: 3 },
  강철괴: { inputs: [{ name: '철괴', qty: 3 }], makes: 3 },
};

export const SHOP_KINDS = ['가공 재료', '가공 시설', '가공 시간', '시설 칸'];

export function emptyShop() {
  return { alter: {}, fac: {} };
}

/** shop 모양 맞추기(파일에서 읽은 값이 이상해도 쓸 수 있게) */
export function cleanShop(v) {
  const s = emptyShop();
  if (!v || typeof v !== 'object') return s;
  if (v.alter && typeof v.alter === 'object') for (const [k, e] of Object.entries(v.alter)) if (e && typeof e === 'object') s.alter[k] = e;
  if (v.fac && typeof v.fac === 'object') for (const [k, e] of Object.entries(v.fac)) if (e && typeof e === 'object') s.fac[k] = e;
  return s;
}

const hasOwn = (o, k) => Object.prototype.hasOwnProperty.call(o, k);

function entryOf(shop, name) {
  const m = (shop && shop.alter) || {};
  if (hasOwn(m, name)) return m[name];
  const k = nameKey(name);
  for (const [n, e] of Object.entries(m)) if (nameKey(n) === k) return e;
  return null;
}

/**
 * 가공 하나에 대해 아는 것 → { inputs: [{ name, qty }], makes, src, tried, fac, sec }
 * src: '확인'(가방 차이) · '모자란 재료'(일부만 앎) · '기본값' · ''(모름)
 */
export function alterKnown(shop, name) {
  const e = entryOf(shop, name) || {};
  const d = hasOwn(DEFAULT_ALTER, name) ? DEFAULT_ALTER[name] : null;
  const base = { tried: e.tried || 0, fac: e.fac || '', sec: e.sec || 0 };
  if (Array.isArray(e.inputs) && e.inputs.length) return { ...base, inputs: e.inputs, makes: e.makes || (d && d.makes) || 0, src: e.src || '모자란 재료' };
  if (d) return { ...base, inputs: d.inputs, makes: d.makes, src: '기본값' };
  return { ...base, inputs: [], makes: e.makes || 0, src: '' };
}

/** 재료 목록 합치기: 같은 이름(띄어쓰기 무시)은 b의 개수로, 없던 건 더함 */
export function mergeInputs(a = [], b = []) {
  const out = a.map((i) => ({ name: i.name, qty: i.qty }));
  for (const x of b) {
    const j = out.findIndex((i) => nameKey(i.name) === nameKey(x.name));
    if (j >= 0) out[j] = { name: out[j].name, qty: x.qty };
    else out.push({ name: x.name, qty: x.qty });
  }
  return out;
}

const sameInputs = (a, b) => a.length === b.length && a.every((i) => b.some((x) => nameKey(x.name) === nameKey(i.name) && x.qty === i.qty));

function ensure(shop) {
  if (!shop.alter || typeof shop.alter !== 'object') shop.alter = {};
  if (!shop.fac || typeof shop.fac !== 'object') shop.fac = {};
}

/** 바뀐 줄 목록(같은 줄은 한 번) */
function changes() {
  const list = [];
  const seen = new Set();
  return {
    list,
    add(kind, name) {
      const k = kind + '|' + name;
      if (seen.has(k)) return;
      seen.add(k);
      list.push({ kind, name });
    },
  };
}

/**
 * 읽은 게임 상태로 배우기(shop을 고침): 가공 목록의 모자란 재료(같은 이름은 첫 번째만: 커넥터가 그걸 실행),
 * 가공 현황의 시설·가공 시간, 시설 작업 수가 알던 칸 수보다 많으면 칸 수를 늘림. 바뀐 줄 [{ kind, name }]을 돌려준다.
 */
export function learnRead(shop, read, now = Date.now()) {
  ensure(shop);
  const ch = changes();
  const seen = new Set();
  for (const a of (read && read.alter) || []) {
    if (!a || seen.has(a.name)) continue;
    seen.add(a.name);
    if (a.ok || a.reason !== 'not_enough_ingredient') continue;
    const miss = (a.missing || []).filter((m) => m && m.req > 0).map((m) => ({ name: m.name, qty: m.req }));
    if (!miss.length) continue;
    const k = alterKnown(shop, a.name);
    // 확인된 재료와 맞으면 그대로(모자란 것만 나오므로 일부만 맞아도 됨). 안 맞으면 합쳐서 다시 확인 대상으로
    if (k.src === '확인' && miss.every((m) => k.inputs.some((i) => nameKey(i.name) === nameKey(m.name) && i.qty === m.qty))) continue;
    const next = mergeInputs(k.inputs, miss);
    const makes = a.makes || k.makes || 1;
    if (k.src === '모자란 재료' && sameInputs(next, k.inputs) && k.makes === makes) continue;
    const cur = shop.alter[a.name] || (shop.alter[a.name] = {});
    cur.inputs = next;
    cur.makes = makes;
    cur.src = '모자란 재료';
    cur.at = now;
    ch.add('가공 재료', a.name);
  }
  const count = {};
  for (const w of (read && read.works) || []) {
    if (!w || !w.name) continue;
    if (w.facility) count[w.facility] = (count[w.facility] || 0) + 1;
    const cur = shop.alter[w.name] || (shop.alter[w.name] = {});
    if (w.facility && cur.fac !== w.facility) {
      cur.fac = w.facility;
      cur.at = now;
      ch.add('가공 시설', w.name);
    }
    if (w.state === 'NotStarted' && w.left > 0 && cur.sec !== w.left) {
      cur.sec = w.left;
      cur.at = now;
      ch.add('가공 시간', w.name);
    }
  }
  for (const [f, n] of Object.entries(count)) {
    const cur = shop.fac[f] || {};
    if (n > (cur.slots || DEFAULT_SLOTS)) {
      shop.fac[f] = { slots: n, src: '본 것', at: now };
      ch.add('시설 칸', f);
    }
  }
  return ch.list;
}

/** 가방 차이에서 빼는 것: 요리·소모품(자동으로 먹을 수 있음), 정령의 날개 */
const skipDiff = (n, cats) => (cats && (cats[n] === 'Food' || cats[n] === 'QuickSlot')) || /정령의 날개/.test(n);

/**
 * 가공 하나만 넣은 전후 가방(이름 → 개수)으로 재료 확인. 줄어든 게 없으면 tried만 남기고 null,
 * 있으면 그게 1번 재료 전부('확인') → 바뀐 줄 { kind, name }
 */
export function learnDiff(shop, name, before, after, { cats = {}, makes = 0, now = Date.now() } = {}) {
  ensure(shop);
  const used = [];
  for (const [n, b] of Object.entries(before || {})) {
    const a = (after && after[n]) || 0;
    if (b > a && !skipDiff(n, cats)) used.push({ name: n, qty: b - a });
  }
  const cur = shop.alter[name] || (shop.alter[name] = {});
  if (!used.length) {
    cur.tried = now;
    return null;
  }
  used.sort((x, y) => (x.name < y.name ? -1 : x.name > y.name ? 1 : 0));
  cur.inputs = used;
  cur.makes = makes || cur.makes || 1;
  cur.src = '확인';
  cur.at = now;
  delete cur.tried;
  return { kind: '가공 재료', name };
}

/** 가득 참(queue_full): 그 시설의 작업 수 = 칸 수 → 바뀐 줄 또는 null */
export function learnFull(shop, facility, count, now = Date.now()) {
  ensure(shop);
  if (!facility || !(count > 0)) return null;
  const cur = shop.fac[facility] || {};
  if (cur.slots === count && cur.src === '가득') return null;
  shop.fac[facility] = { slots: count, src: '가득', at: now };
  return { kind: '시설 칸', name: facility };
}

/** 9000 → '2시간 30분', 360 → '6분', 90 → '1분 30초' */
export function durText(sec) {
  const s = Math.max(0, Math.round(sec));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const r = s % 60;
  return [h ? h + '시간' : '', m ? m + '분' : '', !h && r ? r + '초' : ''].filter(Boolean).join(' ') || '0초';
}

const SRC_TEXT = { 확인: '가방 차이로 확인', '모자란 재료': '모자란 재료만(확인 전)', 기본값: '기본값(확인 전)' };

/** 공방표 탭에 적을 줄: keys [{ kind, name }] → [{ kind, name, value }] (값은 사람이 읽는 글) */
export function shopRows(shop, keys) {
  const out = [];
  for (const { kind, name } of keys || []) {
    if (kind === '시설 칸') {
      const f = shop.fac && shop.fac[name];
      if (f && f.slots) out.push({ kind, name, value: `${f.slots}칸` });
      continue;
    }
    const e = shop.alter && shop.alter[name];
    if (!e) continue;
    if (kind === '가공 재료' && Array.isArray(e.inputs) && e.inputs.length) {
      out.push({ kind, name, value: `${e.inputs.map((i) => `${i.name} ${i.qty}`).join(' + ')} → ${e.makes || 1}개 · ${SRC_TEXT[e.src] || SRC_TEXT['모자란 재료']}` });
    } else if (kind === '가공 시설' && e.fac) {
      out.push({ kind, name, value: e.fac });
    } else if (kind === '가공 시간' && e.sec) {
      out.push({ kind, name, value: `${e.sec}초${e.sec >= 60 ? ` (${durText(e.sec)})` : ''}` });
    }
  }
  return out;
}

/** 시트의 공방표 줄들 → shop(읽을 수 없는 줄은 건너뜀) */
export function shopFromRows(rows) {
  const shop = emptyShop();
  for (const r of Array.isArray(rows) ? rows : []) {
    if (!r || typeof r.name !== 'string' || !r.name || typeof r.value !== 'string') continue;
    const v = r.value.trim();
    if (r.kind === '시설 칸') {
      const m = /^(\d+)/.exec(v);
      if (m && Number(m[1]) > 0) shop.fac[r.name] = { slots: Number(m[1]), src: '표' };
      continue;
    }
    const e = shop.alter[r.name] || {};
    if (r.kind === '가공 재료') {
      const m = /^(.*?)\s*→\s*(\d+)개(?:\s*·\s*(.*))?$/.exec(v);
      if (!m) continue;
      const inputs = m[1].split(' + ').map((s) => /^(.+?)\s+(\d+)$/.exec(s.trim())).filter(Boolean).map((x) => ({ name: x[1], qty: Number(x[2]) }));
      if (!inputs.length) continue;
      const how = m[3] || '';
      e.inputs = inputs;
      e.makes = Number(m[2]) || 1;
      e.src = /확인 전/.test(how) ? (/기본값/.test(how) ? '기본값' : '모자란 재료') : /확인/.test(how) ? '확인' : '모자란 재료';
    } else if (r.kind === '가공 시설') {
      e.fac = v;
    } else if (r.kind === '가공 시간') {
      const m = /^(\d+)/.exec(v);
      if (!m) continue;
      e.sec = Number(m[1]);
    } else continue;
    shop.alter[r.name] = e;
  }
  return shop;
}

/** 시트에서 읽은 공방표로 비어 있는 것만 채운다(실행기가 배운 게 우선). 채운 게 있으면 true */
export function fillShop(shop, from) {
  ensure(shop);
  let any = false;
  for (const [n, e] of Object.entries((from && from.alter) || {})) {
    const cur = shop.alter[n] || (shop.alter[n] = {});
    if (!(Array.isArray(cur.inputs) && cur.inputs.length) && Array.isArray(e.inputs) && e.inputs.length) {
      cur.inputs = e.inputs;
      cur.makes = e.makes;
      cur.src = e.src;
      any = true;
    }
    if (!cur.fac && e.fac) {
      cur.fac = e.fac;
      any = true;
    }
    if (!cur.sec && e.sec) {
      cur.sec = e.sec;
      any = true;
    }
  }
  for (const [f, e] of Object.entries((from && from.fac) || {})) {
    if (!shop.fac[f] && e.slots) {
      shop.fac[f] = e;
      any = true;
    }
  }
  return any;
}
