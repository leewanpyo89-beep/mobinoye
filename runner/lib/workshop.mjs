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
/** '노동 한 단위' 기본(분, 설정 laborUnitMin): 큐가 이 안에 다 끝나면 짧은 가공 */
export const UNIT_MIN = 20;
/** 방문 시각이 이만큼 안으로 비슷한 시설은 한 번에 묶어서 들른다(늦은 쪽 시각에) */
export const GROUP_MS = 5 * 60_000;
/** 방문 시각이 이만큼 안으로 남았으면 지금 들른다 */
export const DUE_SLACK_MS = 15_000;
/** 레벨업 재료를 가공한 시설로 기억하는 시간(낮에 긴 후반 재료를 그 시설에 넣지 않음) */
export const LEVEL_FAC_MS = 24 * 3600_000;

/** KST 'HH:MM' */
export const hm = (ms) => new Date(ms + 9 * 3600_000).toISOString().slice(11, 16);
/** 가방 차이로 확인을 못 했으면(줄어든 게 없음) 이만큼 뒤에 다시 */
export const VERIFY_RETRY_MS = 60 * 60_000;
/** '가득 참'으로 확인한 칸 수를 믿는 시간: 지나면 1칸 더 넣어 봐서 다시 확인(시설 레벨을 올리면 칸이 늘어남, 12-19) */
export const SLOT_SURE_MS = 24 * 3_600_000;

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
  const base = { tried: e.tried || 0, fac: e.fac || '', sec: e.sec || 0, ...(e.same ? { same: e.same } : {}) };
  if (Array.isArray(e.inputs) && e.inputs.length) return { ...base, inputs: e.inputs, makes: e.makes || (d && d.makes) || 0, src: e.src || '모자란 재료' };
  if (d) return { ...base, inputs: d.inputs, makes: d.makes, src: '기본값' };
  return { ...base, inputs: [], makes: e.makes || 0, src: '' };
}

/** 가공 시간을 모를 때 쓸 값(조사로 안 것, 12-16 가공 조사). 처음 넣을 때 실제 시간을 배우면 그걸 씀 */
export const DEFAULT_ALTER_SEC = { '상급 실크': 2880 };
const GRADE_RE = /^(최상급|상급|특급|고급|하급)\s*/;
/** 가공품 등급: 앞말(상급 등)과 끝의 '+'. 예: '상급 옷감+' → '상급|+', '실크' → '|'(기본 등급) */
export function gradeOf(name) {
  const n = baseName(String(name || '')).trim();
  const m = n.match(GRADE_RE);
  return `${m ? m[1] : ''}|${n.endsWith('+') ? '+' : ''}`;
}
/**
 * 모르는 가공 시간 어림(초, 모르면 0): 정해 둔 값 → 같은 등급의 확인된 시간 중 가운데 값(짝수면 짧은 쪽).
 * 예: 실크(기본 등급) ← 철괴 30초·강철괴 5분·합금강괴 50분 → 5분(짧은 가공).
 */
export function estimateSec(shop, name) {
  if (hasOwn(DEFAULT_ALTER_SEC, name)) return DEFAULT_ALTER_SEC[name];
  const g = gradeOf(name);
  const all = Object.entries((shop && shop.alter) || {}).filter(([n, e]) => e && e.sec > 0 && gradeOf(n) === g);
  // 시설을 알면 같은 시설의 같은 등급만(23번: 은합금괴를 요리·채집 재료까지 섞은 가운데 값 10분으로 어림해 낮에 금속 시설에
  // 넣었는데 실제 3시간 10분. 같은 시설이면 철괴 30초·강철괴 5분·합금강괴 50분·특수강괴 2시간 30분·운철괴 4시간 → 50분)
  const own = alterKnown(shop, name);
  if (own.sec > 0) return own.sec; // 배운 값이 있으면 그대로
  const fac = own.fac;
  const same = fac ? all.filter(([, e]) => e.fac === fac) : [];
  // 가운데 값(짝수면 긴 쪽): 짧게 어림해서 레벨업 재료 시설을 몇 시간 묶는 것보다 길게 어림해 야근으로 미루는 편이 낫다
  const secs = (same.length ? same : all).map(([, e]) => e.sec).sort((a, b) => a - b);
  return secs.length ? secs[Math.floor(secs.length / 2)] : 0;
}

// ---------- 같은 이름 가공 (docs/LABOR-ISSUES.md 22번) ----------
// 12-17 게임 업데이트로 가공 목록에 같은 이름이 여럿 생겼다(목재 ×3 / 목재 ×50 시설 레벨 부족 등).
// 이름이 딱 '철괴'인 대량 레시피(×50, 시설 레벨 부족)도 생겨서 '철괴(철 광석)'보다 먼저 골라 막혔다.
// execute_altering은 이름만 받고(레시피를 고르는 값 없음, 12-17 확인), 같은 이름이면 어느 레시피가 들어가는지 모른다.

/** 고르는 순서: 0 지금 넣을 수 있음 · 1 재료 부족·자리 없음(나중에 됨) · 2 그 밖(시설·스킬 레벨 부족 등) */
export function alterRank(a) {
  if (!a) return 3;
  if (a.ok) return 0;
  return a.reason === 'not_enough_ingredient' || a.reason === 'queue_full' ? 1 : 2;
}
/** 모자란 재료 수(목록의 Required − Owned 합) */
const shortOf = (a) => (a.missing || []).reduce((t, m) => t + Math.max(0, (m.req || 0) - (m.own || 0)), 0);
/**
 * 같은 이름(또는 같은 가공품) 가공 여럿 중 하나 고르기: 넣을 수 있는 것 → 재료 부족·자리 없음 → 그 밖.
 * 같은 순서면 가방 차이로 재료를 확인한 것 → 모자란 재료가 적은 것 → 목록 순서. 하나라도 되면 막지 않는다.
 */
export function pickAlter(entries, shop = null) {
  const list = (entries || []).filter(Boolean);
  if (!list.length) return null;
  const known = (a) => (shop && alterKnown(shop, a.name).src === '확인' ? 0 : 1);
  return list
    .map((a, i) => ({ a, i }))
    .sort((x, y) => alterRank(x.a) - alterRank(y.a) || known(x.a) - known(y.a) || shortOf(x.a) - shortOf(y.a) || x.i - y.i)[0].a;
}
/**
 * 같은 이름 가공 여럿 중 '이름으로 넣으면 들어가는 것' = 목록 첫 번째(33번, 12-18). 가방 차이로 확인한 재료가 모두
 * 첫 번째와 같았다(강철괴·실크·은합금괴·최상급 목재·운철괴). 최상급 가죽은 두 번째가 되는데 첫 번째가 들어가 7번 재료 부족.
 */
export function nameAlter(entries) {
  return (entries || []).find(Boolean) || null;
}
/** 같은 이름 가공들의 모양(만드는 수만: 넣을 수 있는지는 가방에 따라 바뀜). 1개면 '' */
export function sameSig(entries) {
  const l = (entries || []).filter(Boolean);
  return l.length > 1 ? l.map((a) => a.makes || 1).join(',') : '';
}
const REASON_SHORT = { not_enough_ingredient: '재료 부족', queue_full: '자리 없음', insufficient_facility_level: '시설 레벨 부족', insufficient_skill_level: '스킬 레벨 부족' };
/** 같은 이름 가공들을 글로: '됨 ×3 / 시설 레벨 부족 ×50 / 재료 부족(특수강괴 5) ×3' */
export function sameText(entries) {
  return (entries || [])
    .filter(Boolean)
    .map((a) => {
      const why = a.ok ? '됨' : REASON_SHORT[a.reason] || a.reason || '안 됨';
      const miss = (a.missing || []).filter((m) => m.req > (m.own || 0)).map((m) => `${m.name} ${m.req}`).join(', ');
      return `${why}${miss ? `(${miss})` : ''} ×${a.makes || 1}`;
    })
    .join(' / ');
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
 * 읽은 게임 상태로 배우기(shop을 고침): 가공 목록의 모자란 재료(같은 이름이 여럿이면 이름으로 넣으면 들어가는 첫 번째, nameAlter),
 * 같은 이름 가공의 모양(shop.alter[이름].same: { sig, n, list, at, went? }, 모양이 바뀔 때만),
 * 가공 현황의 시설·가공 시간, 시설 작업 수가 알던 칸 수보다 많으면 칸 수를 늘림. 바뀐 줄 [{ kind, name }]을 돌려준다.
 */
export function learnRead(shop, read, now = Date.now()) {
  ensure(shop);
  const ch = changes();
  const groups = new Map();
  for (const a of (read && read.alter) || []) if (a && a.name) groups.set(a.name, [...(groups.get(a.name) || []), a]);
  for (const [name, group] of groups) {
    const sig = sameSig(group);
    const cur0 = shop.alter[name];
    const locks = (s) => String(s || '').split(REASON_SHORT.insufficient_facility_level).length;
    if (sig && cur0 && cur0.same && cur0.same.sig === sig) {
      // 시설 레벨이 올라 열렸거나 잠겼으면 글만 새로(12-19: 열린 목재 ×50이 기록에 옛 '시설 레벨 부족'으로 남아 있었음)
      const text = sameText(group).slice(0, 120);
      if (locks(cur0.same.list) !== locks(text)) {
        cur0.same.list = text;
        cur0.same.at = now;
        ch.add('같은 이름', name);
      }
    } else if (sig) {
      const cur = cur0 || (shop.alter[name] = {});
      cur.same = { sig, n: group.length, list: sameText(group).slice(0, 120), at: now };
      ch.add('같은 이름', name);
    } else if (!sig && cur0 && cur0.same) {
      delete cur0.same; // 같은 이름이 하나로 돌아옴
      ch.add('가공 재료', name);
    }
    const a = nameAlter(group); // 이름으로 넣으면 들어가는 것(33번)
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
      shop.fac[f] = { ...cur, slots: n, src: '본 것', at: now };
      ch.add('시설 칸', f);
    }
  }
  // 칸 수는 가공 목록에서 바로 읽음(12-19): '자리 없음(queue_full)'인 가공이 있는 시설은 지금 작업 수 = 칸 수,
  // 넣을 수 있다고 나오는 시설은 적어도 작업 수 + 1칸(안 받은 것도 칸을 차지함)
  const full = new Set();
  const open = new Set();
  for (const a of (read && read.alter) || []) {
    const f = a && shop.alter[a.name] && shop.alter[a.name].fac;
    if (!f || !count[f]) continue;
    if (a.reason === 'queue_full') full.add(f);
    else if (a.ok) open.add(f);
  }
  for (const f of full) if (!open.has(f) && learnFull(shop, f, count[f], now)) ch.add('시설 칸', f);
  for (const f of open) {
    const cur = shop.fac[f] || {};
    if (full.has(f) || count[f] + 1 <= (cur.slots || DEFAULT_SLOTS)) continue;
    shop.fac[f] = { ...cur, slots: count[f] + 1, src: '본 것', at: now };
    ch.add('시설 칸', f);
  }
  return ch.list;
}

/** 가방 차이에서 빼는 것: 요리·소모품(자동으로 먹을 수 있음), 정령의 날개 */
const skipDiff = (n, cats) => (cats && (cats[n] === 'Food' || cats[n] === 'QuickSlot')) || /정령의 날개/.test(n);

/**
 * 가공 하나만 넣은 전후 가방(이름 → 개수)으로 재료 확인. 줄어든 게 없으면 tried만 남기고 null,
 * 있으면 그게 1번 재료 전부('확인') → 바뀐 줄 { kind, name }
 */
export function learnDiff(shop, name, before, after, { cats = {}, makes = 0, same = '', now = Date.now() } = {}) {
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
  // 같은 이름 가공(22번 나): 이름으로 넣었을 때 실제로 들어간 레시피 = 이 가방 차이
  const sig = same || (cur.same && cur.same.sig) || '';
  if (sig) {
    const { fail: _f, ...prev } = cur.same && cur.same.sig === sig ? cur.same : { sig };
    cur.same = { ...prev, went: used.map((i) => `${i.name} −${i.qty}`).join(', '), tried: sig, wentAt: now };
  }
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
  if (cur.slots === count && cur.src === '가득') {
    cur.at = now; // 다시 확인한 때(SLOT_SURE_MS 동안 믿음)
    return null;
  }
  shop.fac[facility] = { ...cur, slots: count, src: '가득', at: now };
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

/** 같은 이름 가공 덧붙임: ' · 같은 이름 2개(됨 ×3 / 시설 레벨 부족 ×50) · 이름으로 넣으니 통나무 −10' */
function sameNote(e) {
  const s = e && e.same;
  if (!s || !s.sig) return '';
  const went = s.tried === s.sig && s.went ? ` · 이름으로 넣으니 ${s.went}` : s.fail ? ` · ${s.fail}` : ' · 이름으로 넣으면 어느 것이 들어갈지 아직 모름';
  return ` · 같은 이름${s.n ? ` ${s.n}개` : ''}${s.list ? `(${s.list})` : ''}${went}`;
}

/** 공방표 탭에 적을 줄: keys [{ kind, name }] → [{ kind, name, value }] (값은 사람이 읽는 글) */
export function shopRows(shop, keys) {
  const out = [];
  for (let { kind, name } of keys || []) {
    if (kind === '시설 칸') {
      const f = shop.fac && shop.fac[name];
      if (f && f.slots) out.push({ kind, name, value: `${f.slots}칸` });
      continue;
    }
    const e = shop.alter && shop.alter[name];
    if (!e) continue;
    if ((kind === '가공 재료' || kind === '같은 이름') && Array.isArray(e.inputs) && e.inputs.length) {
      kind = '가공 재료';
      out.push({ kind, name, value: (`${e.inputs.map((i) => `${i.name} ${i.qty}`).join(' + ')} → ${e.makes || 1}개 · ${SRC_TEXT[e.src] || SRC_TEXT['모자란 재료']}` + sameNote(e)).slice(0, 200) });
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

// ---------- 시설 방문 규칙 (docs/LABOR-ISSUES.md 부록 '가공 시설 방문 규칙') ----------

/** 공방표로 아는 시설 이름들(작업이 없어도 칸 수·가공 → 시설로 앎) */
function knownFacilities(shop) {
  const out = new Set(Object.keys((shop && shop.fac) || {}));
  for (const e of Object.values((shop && shop.alter) || {})) if (e && e.fac) out.add(e.fac);
  return out;
}

/**
 * 시설마다 지금 상태와 방문 시각. works: 읽은 가공 현황(read.works), base: 그걸 읽은 시각.
 * 시설은 한 번에 1건씩 차례로 가공하고, '대기' 건의 남은 시간 = 가공 시간 전체(12-16 조회).
 * → Map(시설 → { fac, slots, sure, total, done, pending, free, busy, end, lastStart, long, visitAt, latest })
 *   total: 작업 수(끝났는데 안 받은 것 포함: 받기 전까지 칸을 차지함), free = slots − total
 *   end: 큐가 다 끝나는 때, lastStart: 마지막 작업이 시작하는 때(이미 가공 중이면 base)
 *   visitAt: 들를 때 — 작업이 없으면 null(넣을 게 있을 때만 감), 다 끝났으면 base,
 *     짧은 가공(큐가 unit 안에 끝남)은 다 끝난 뒤(end), 긴 가공은 마지막 작업이 시작할 때(lastStart: 받은 만큼 다시 채움),
 *     긴 가공인데 가공 중 1건뿐이고 끝난 게 없으면 그 1건이 끝난 뒤(end).
 *   latest: 묶어서 들를 때 늦어도 되는 때 — 긴 가공은 마지막 작업이 끝나기 전, 그 밖은 방문 시각(지났으면 지금)부터 GROUP_MS
 */
export function facilityTimes(works, shop, { base = Date.now(), now = base, unitMs = UNIT_MIN * 60_000 } = {}) {
  const by = new Map();
  for (const f of knownFacilities(shop)) by.set(f, []);
  for (const w of works || []) {
    if (!w || !w.facility) continue;
    if (!by.has(w.facility)) by.set(w.facility, []);
    by.get(w.facility).push(w);
  }
  const out = new Map();
  for (const [fac, ws] of by) {
    const known = (shop && shop.fac && shop.fac[fac]) || {};
    const slots = known.slots || DEFAULT_SLOTS;
    const done = ws.filter((w) => w.done).length;
    const prog = ws.filter((w) => !w.done && w.state === 'InProgress');
    const wait = ws.filter((w) => !w.done && w.state !== 'InProgress');
    let t = base + (prog.length ? Math.max(...prog.map((w) => Math.max(0, w.left || 0))) : 0) * 1000;
    let lastStart = base;
    // 가공 순서대로 끝나는 시각(앱 '지금 가공 중'이 지금 만드는 것·남은 시간·대기 개수를 셈)
    // sec: 그 1건의 가공 시간(초, 앱 진행 막대). 가공 중인 것은 배운 시간으로, 모르면 뺌. left가 null이면(시간 모르는 것을 방금 넣음) 줄에서 뺌
    const queue = [];
    const inLine = (w, end, sec) => {
      if (w.left !== null) queue.push({ name: w.name, end, ...(sec > 0 ? { sec: Math.round(sec) } : {}) });
    };
    for (const w of prog) {
      const left = Math.max(0, w.left || 0);
      const whole = w.sec || ((shop && shop.alter && shop.alter[w.name]) || {}).sec || 0;
      inLine(w, base + left * 1000, whole ? Math.max(whole, left) : 0);
    }
    for (const w of wait) {
      lastStart = t;
      t += Math.max(0, w.left || 0) * 1000;
      inLine(w, t, w.left || 0);
    }
    const pending = prog.length + wait.length;
    const long = t - base > unitMs;
    let visitAt = null;
    if (!pending) visitAt = done ? base : null;
    else if (!long) visitAt = t;
    else visitAt = done > 0 || pending >= 2 ? lastStart : t;
    const window = long && visitAt === lastStart;
    out.set(fac, {
      fac, slots, sure: known.src === '가득' && !(known.at > 0 && now - known.at > SLOT_SURE_MS), total: ws.length, done, pending, free: Math.max(0, slots - ws.length),
      busy: (prog[0] || wait[0] || {}).name || '', end: t, lastStart, long, visitAt, queue,
      latest: visitAt == null ? null : window ? t - 60_000 : Math.max(visitAt, now) + GROUP_MS,
    });
  }
  return out;
}

/** 가공 현황을 ms만큼 뒤의 모습으로: 시설마다 차례로 1건씩 끝남(남은 시간을 모르는 것에서는 멈춤) */
export function worksLater(works, ms) {
  const time = new Map(); // 시설 → 아직 안 쓴 시간(초)
  const order = [...(works || [])].sort((a, b) => (a.state === 'InProgress' ? 0 : 1) - (b.state === 'InProgress' ? 0 : 1));
  const next = new Map();
  for (const w of order) {
    if (w.done) continue;
    const t = time.has(w.facility) ? time.get(w.facility) : Math.max(0, ms) / 1000;
    if (t < 0) continue; // 앞의 것이 아직 안 끝남
    if (w.left !== null && w.left <= t) {
      next.set(w, { ...w, done: true, state: 'Completed', left: 0 });
      time.set(w.facility, t - w.left);
    } else {
      next.set(w, { ...w, state: 'InProgress', left: w.left === null ? null : w.left - t });
      time.set(w.facility, -1);
    }
  }
  return (works || []).map((w) => next.get(w) || w);
}

/**
 * 가공을 받거나 넣은 바로 뒤의 가공 현황(게임을 다시 안 읽고 앱에 바로 보여 주려고 셈).
 * cur: { at: 읽은 시각, works }, line: { kind: 'collect'|'alter', name, fac?, sec? }(collect는 name이 시설), at: 그 명령이 끝난 시각
 * → { at, works }. 시설을 모르면 cur 그대로
 */
export function worksAfter(cur, line, shop, at) {
  if (!cur || !line || !Number.isFinite(at)) return cur;
  const works = worksLater(cur.works, at - cur.at);
  if (line.kind === 'collect') return { at, works: works.filter((w) => !(w.done && w.facility === line.name)) };
  if (line.kind !== 'alter') return cur;
  const known = (shop && shop.alter && shop.alter[line.name]) || {};
  const facility = line.fac || known.fac || (works.find((w) => w.name === line.name) || {}).facility;
  if (!facility) return cur;
  const sec = line.sec || known.sec || null;
  const busy = works.some((w) => w.facility === facility && !w.done);
  return { at, works: [...works, { name: line.name, facility, done: false, state: busy ? 'NotStarted' : 'InProgress', left: sec, ...(sec ? { sec } : {}) }] };
}

/** 계산으로 센 시설 상태와 게임에서 읽은 상태가 얼마나 다른지: { count: 남은·끝난 개수가 다른 시설 수, sec: 다 끝나는 시각 차이(초, 가장 큰 것) } */
export function worksGap(calc, read, shop) {
  const a = facilityTimes(worksLater(calc.works, read.at - calc.at), shop, { base: read.at });
  const b = facilityTimes(read.works, shop, { base: read.at });
  const out = { count: 0, sec: 0 };
  for (const [fac, y] of b) {
    const x = a.get(fac);
    if (!x || x.total !== y.total) out.count++;
    else out.sec = Math.max(out.sec, Math.round(Math.abs(x.end - y.end) / 1000));
  }
  return out;
}

/**
 * 시설이 비어 있던 시간 더하기(실행기 기록 '빈 시간'). prev: 지난번 확인({ at, works }), at: 이번 확인 시각
 * sum: { from, at, ms: { 시설: 빈 시간 } } | null(처음이면 여기서부터 셈). 지난 확인 뒤 다 끝나고부터 이번 확인까지가 빈 시간
 */
export function idleAdd(sum, prev, at, shop, facs) {
  if (!sum || !prev) return { from: at, at, ms: Object.fromEntries(facs.map((f) => [f, 0])) };
  if (!(at > sum.at)) return sum;
  const t = facilityTimes(prev.works, shop, { base: prev.at });
  const ms = { ...sum.ms };
  for (const f of facs) {
    const x = t.get(f);
    ms[f] = (ms[f] || 0) + Math.max(0, at - Math.max(sum.at, x && x.pending ? x.end : 0));
  }
  return { ...sum, at, ms };
}

/**
 * 시설이 다 비기 시작한 시각 기억하기. old: { 시설: ms }, prev: 지난번 확인({ at, works }), cur: 이번 확인, facs: 볼 시설
 * 하나라도 돌고 있으면 지우고, 비어 있으면 처음 빈 때(지난번 가공이 끝난 시각, 모르면 이번 확인)를 그대로 둔다
 */
export function emptySince(old, prev, cur, shop, facs) {
  const now = facilityTimes(cur.works, shop, { base: cur.at });
  const was = prev ? facilityTimes(prev.works, shop, { base: prev.at }) : new Map();
  const out = {};
  for (const f of facs) {
    const x = now.get(f);
    if (x && x.pending) continue;
    const p = was.get(f);
    out[f] = p && p.pending ? Math.min(p.end, cur.at) : old && old[f] > 0 ? Math.min(old[f], cur.at) : cur.at;
  }
  return out;
}

/** 캐는 동안 시설 상태를 다시 읽을 때인지: 앱이 열려 있고, 캐기 시작한 지 좀 됐고, 마지막 확인·시도가 PEEK_MS 전 */
export const PEEK_MS = 3 * 60_000;
const PEEK_AFTER_MS = 20_000;
export function peekDue({ now, appActive, gatherAt, readAt, triedAt = 0 }) {
  if (!appActive || !Number.isFinite(gatherAt) || now - gatherAt < PEEK_AFTER_MS) return false;
  return now - Math.max(readAt || 0, triedAt || 0) >= PEEK_MS;
}

/**
 * 들를 시설 묶음: 방문 시각이 가장 이른 시설부터 GROUP_MS 안(이미 지난 건 지금부터)에 드는 시설을 늦은 쪽 시각에 같이 들른다.
 * 묶음 안의 시설은 모두 그 시각이 늦어도 되는 때(latest) 안이어야 한다(긴 가공은 마지막 작업이 끝나 놀지 않게).
 * → { group: [시설 이름], at: 묶음 방문 시각|null, due: 지금 들름, next: 지금 들르지 않는 시설 중 가장 이른 방문 시각|null }
 */
export function visitPlan(facs, now = Date.now(), groupMs = GROUP_MS) {
  const pick = (list) => {
    const c = list.filter((f) => f.visitAt != null).sort((a, b) => a.visitAt - b.visitAt);
    if (!c.length) return { group: [], at: null };
    const until = Math.max(now, c[0].visitAt) + groupMs;
    const group = [];
    let at = Math.max(now, c[0].visitAt);
    for (const f of c) {
      if (f.visitAt > until) break;
      const t = Math.max(at, f.visitAt);
      if (group.length && [...group, f].some((g) => g.latest != null && t > g.latest)) continue;
      group.push(f);
      at = t;
    }
    return { group, at };
  };
  const list = [...(facs ? facs.values() : [])];
  const first = pick(list);
  if (!first.group.length) return { group: [], at: null, due: false, next: null };
  const names = first.group.map((f) => f.fac);
  if (first.at > now + DUE_SLACK_MS) return { group: names, at: first.at, due: false, next: first.at };
  const rest = pick(list.filter((f) => !first.group.includes(f)));
  return { group: names, at: first.at, due: true, next: rest.at };
}

/** 레벨업 재료를 가공하는 시설로 표시(낮엔 긴 후반 재료를 안 넣음). 바뀐 게 있으면 true */
export function markLevelFacs(shop, facs, now = Date.now()) {
  ensure(shop);
  let any = false;
  for (const f of facs || []) {
    if (!f) continue;
    const cur = shop.fac[f] || {};
    if (cur.lv && now - cur.lv < 3600_000) continue; // 1시간 안에 표시한 건 그대로(저장 줄이기)
    shop.fac[f] = { ...cur, lv: now };
    any = true;
  }
  return any;
}

/** 레벨업 재료를 가공하는 시설(최근 LEVEL_FAC_MS 안에 표시) */
export function levelFacsOf(shop, now = Date.now()) {
  return Object.entries((shop && shop.fac) || {}).filter(([, e]) => e && e.lv && now - e.lv < LEVEL_FAC_MS).map(([f]) => f);
}

/**
 * 앱 공방 줄: 시설마다 '5/8칸 · 철괴 가공 중 · 다 끝남 18:40 · 다음 방문 18:34'의 재료
 * → [{ fac, slots, total, done, busy, end, visitAt, queue: [{ name, end }] }] (작업이 없는 시설도 칸 수를 알면 '비어 있음'으로)
 */
export function workshopRows(facs, visit) {
  const out = [];
  for (const f of facs ? facs.values() : []) {
    const inGroup = visit && visit.group.includes(f.fac);
    out.push({
      fac: f.fac, slots: f.slots, total: f.total, done: f.done, busy: f.pending ? f.busy : '',
      end: f.pending ? f.end : null, visitAt: f.visitAt == null ? null : inGroup ? visit.at : f.visitAt, queue: f.queue || [],
    });
  }
  return out.sort((a, b) => (a.fac < b.fac ? -1 : a.fac > b.fac ? 1 : 0));
}
