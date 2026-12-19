// 집 PC 상태(PC상태 탭: 키, 값)와 재료(재료 탭 마지막 기록) 읽기
// 값은 실행기(2단계)가 쓴다. 여기서는 읽어서 화면용 모양으로만 바꾼다.

var PC_KEYS_ = ['마지막보고', '게임실행', '커넥터상태', '현재작업id', '진행도', '마지막점호',
  '마지막점호성공', '감독관확인까지분', '실행기시작', '실행기id', '마지막오류', '직접요리', '지금할일', '다음할일', '막힌일',
  '사다주세요', '샀어요', '공방', '공방시각', '노동상태', '가공템', '직접넣기'];
var BUY_ROWS_MAX_ = 20;
var WORKSHOP_FAC_MAX_ = 12;
var WORKSHOP_QUEUE_MAX_ = 12;
var STOCK_ITEMS_MAX_ = 8;
var HAND_ROWS_MAX_ = 3;
var BOUGHT_MAX_ = 40;
var CONNECTORS_ = ['정상', '팝업', '끊김', '로그아웃', '알 수 없음'];
var LABOR_MODES_ = ['노동', '준비', '야근'];
var LABOR_STATES_ = ['실행', '쉼', '팝업'];

/** PC상태 탭 → { 키: 값 글자 } */
function readPcMap_() {
  var t = openTable_(TAB_PC_, false);
  var rows = keyRows_(t);
  var out = {};
  for (var k in rows) {
    if (hasOwn_(rows, k)) out[k] = get_(t, rows[k], '값');
  }
  return out;
}

function pcText_(m, key) {
  return hasOwn_(m, key) ? String(m[key]) : '';
}

/** 화면용 PcState (now: [샀어요]가 이번 주 것인지 볼 때) */
function readPc_(now) {
  var m = readPcMap_();
  var wk = weekKey_(typeof now === 'number' ? now : now_());
  var game = pcText_(m, '게임실행').trim().toLowerCase();
  var connector = pcText_(m, '커넥터상태').trim();
  var popup = numOr_(pcText_(m, '감독관확인까지분'), null);
  return {
    lastReport: parseKst_(pcText_(m, '마지막보고').trim()),
    gameRunning: game === 'true' ? true : (game === 'false' ? false : null),
    connector: CONNECTORS_.indexOf(connector) >= 0 ? connector : '알 수 없음',
    currentCmdId: pcText_(m, '현재작업id').trim(),
    progress: pcText_(m, '진행도'),
    lastRollCall: parseKst_(pcText_(m, '마지막점호').trim()),
    lastRollCallOk: parseKst_(pcText_(m, '마지막점호성공').trim()),
    popupMinutes: popup,
    runnerStart: parseKst_(pcText_(m, '실행기시작').trim()),
    lastError: pcText_(m, '마지막오류'),
    manualCook: pcText_(m, '직접요리').split(',').map(function (x) { return x.trim(); }).filter(Boolean),
    planNow: pcText_(m, '지금할일'),
    planNext: pcText_(m, '다음할일'),
    blocked: pcText_(m, '막힌일').split('\n').map(function (x) { return x.trim(); }).filter(Boolean),
    buy: cleanBuyRows_(jsonOr_(pcText_(m, '사다주세요'), [])),
    bought: boughtThisWeek_(pcText_(m, '샀어요'), wk),
    workshop: cleanWorkshopRows_(jsonOr_(pcText_(m, '공방'), [])),
    workshopAt: workshopAt_(numOr_(pcText_(m, '공방시각'), null)),
    labor: cleanLaborState_(jsonOr_(pcText_(m, '노동상태'), null)),
    stock: cleanStock_(jsonOr_(pcText_(m, '가공템'), null)),
    handPut: cleanHandPut_(jsonOr_(pcText_(m, '직접넣기'), []))
  };
}

/**
 * 노동 상태 정리(실행기가 보낸 것·시트에서 읽은 것 모두): { mode: 노동|준비|야근, state: 실행|쉼|팝업, until(ms|null), why(60자) }.
 * 노동이 꺼져 있거나 틀리면 null.
 */
function cleanLaborState_(v) {
  if (!isPlainObject_(v) || LABOR_MODES_.indexOf(v.mode) < 0 || LABOR_STATES_.indexOf(v.state) < 0) return null;
  var until = typeof v.until === 'number' && isFinite(v.until) && v.until > 0 && v.until < 1e14 ? Math.round(v.until) : null;
  var why = typeof v.why === 'string' ? v.why.replace(/[\u0000-\u001F\u007F]/g, ' ').trim().slice(0, 60) : '';
  return { mode: v.mode, state: v.state, until: until, why: why };
}

/**
 * 가공템 개수 정리(실행기가 보낸 것·시트에서 읽은 것 모두): { at(ms), bagPct(0~999|null), items: [{ name, qty, today }], notes: [60자] }.
 * today: 오늘(06:00부터) 늘어난 수, notes: 못 캐는 원재료 안내. 시각이나 목록이 없으면 null.
 */
function cleanStock_(v) {
  if (!isPlainObject_(v) || !Array.isArray(v.items) || !(typeof v.at === 'number' && isFinite(v.at) && v.at > 0 && v.at < 1e14)) return null;
  var int = function (x) { return typeof x === 'number' && isFinite(x) ? Math.max(0, Math.min(10000000, Math.round(x))) : 0; };
  var line = function (x, n) { return typeof x === 'string' ? x.replace(/[\u0000-\u001F\u007F]/g, ' ').trim().slice(0, n) : ''; };
  var items = [];
  for (var i = 0; i < v.items.length && items.length < STOCK_ITEMS_MAX_; i++) {
    var r = v.items[i];
    var name = isPlainObject_(r) ? line(r.name, 40) : '';
    if (name) items.push({ name: name, qty: int(r.qty), today: int(r.today) });
  }
  var notes = (Array.isArray(v.notes) ? v.notes : []).map(function (x) { return line(x, 60); }).filter(Boolean).slice(0, 3);
  var pct = typeof v.bagPct === 'number' && isFinite(v.bagPct) ? Math.max(0, Math.min(999, Math.round(v.bagPct))) : null;
  return { at: Math.round(v.at), bagPct: pct, items: items, notes: notes };
}

/**
 * 사람이 게임에서 넣을 큰 묶음 정리(실행기가 보낸 것·시트에서 읽은 것 모두): [{ name, makes, n, raw, have, free, due }].
 * n: 지금 넣을 수 있는 건수(0이면 버림), free: 빈 칸, have: 가방의 원재료, due: 알릴 때. 틀린 줄은 버린다.
 */
function cleanHandPut_(list) {
  if (!Array.isArray(list)) return [];
  var int = function (x, max) { return typeof x === 'number' && isFinite(x) ? Math.max(0, Math.min(max, Math.round(x))) : 0; };
  var line = function (x) { return typeof x === 'string' ? x.replace(/[\u0000-\u001F\u007F]/g, ' ').trim().slice(0, 40) : ''; };
  var out = [];
  for (var i = 0; i < list.length && out.length < HAND_ROWS_MAX_; i++) {
    var r = list[i];
    if (!isPlainObject_(r)) continue;
    var name = line(r.name);
    var raw = line(r.raw);
    var n = int(r.n, 50);
    if (!name || !raw || !n) continue;
    out.push({ name: name, makes: int(r.makes, 1000), n: n, raw: raw, have: int(r.have, 1000000), free: int(r.free, 50), due: r.due === true });
  }
  return out;
}

/**
 * 가공 시설 줄 정리(실행기가 보낸 것·시트에서 읽은 것 모두): 시설마다 칸 수·작업 수·끝난 수·가공 중인 것·다 끝나는 시각·다음 방문.
 * 시각은 ms(없으면 null). queue: 가공 순서대로 [{ name, end, sec? }](앱이 지금 만드는 것·남은 시간·진행 막대·대기 개수를 셈, sec = 1건 가공 시간). 틀린 줄은 버린다.
 */
function cleanWorkshopRows_(list) {
  if (!Array.isArray(list)) return [];
  var cnt = function (v) { return typeof v === 'number' && isFinite(v) ? Math.max(0, Math.min(50, Math.round(v))) : null; };
  var at = function (v) { return typeof v === 'number' && isFinite(v) && v > 0 && v < 1e14 ? Math.round(v) : null; };
  var line = function (v) { return typeof v === 'string' ? v.replace(/[\u0000-\u001F\u007F]/g, ' ').trim().slice(0, 40) : ''; };
  var out = [];
  var seen = {};
  for (var i = 0; i < list.length && out.length < WORKSHOP_FAC_MAX_; i++) {
    var r = list[i];
    if (!isPlainObject_(r)) continue;
    var fac = line(r.fac);
    var slots = cnt(r.slots);
    var total = cnt(r.total);
    var done = cnt(r.done);
    if (!fac || slots === null || total === null || done === null || hasOwn_(seen, fac)) continue;
    seen[fac] = true;
    var queue = [];
    var q = Array.isArray(r.queue) ? r.queue : [];
    for (var j = 0; j < q.length && queue.length < WORKSHOP_QUEUE_MAX_; j++) {
      var qn = isPlainObject_(q[j]) ? line(q[j].name) : '';
      var qe = isPlainObject_(q[j]) ? at(q[j].end) : null;
      if (!qn || qe === null) continue;
      var qs = typeof q[j].sec === 'number' && isFinite(q[j].sec) && q[j].sec > 0 && q[j].sec <= 604800 ? Math.round(q[j].sec) : 0;
      queue.push(qs ? { name: qn, end: qe, sec: qs } : { name: qn, end: qe });
    }
    out.push({ fac: fac, slots: slots, total: total, done: Math.min(done, total), busy: line(r.busy), end: at(r.end), visitAt: at(r.visitAt), queue: queue });
  }
  return out;
}

/** 시설 상태를 게임에서 마지막으로 확인한 시각(ms). 틀리면 null */
function workshopAt_(v) {
  return typeof v === 'number' && isFinite(v) && v > 0 && v < 1e14 ? Math.round(v) : null;
}

var WORKSHOP_OLD_MS_ = 10 * 60 * 1000;

/**
 * 실행기가 보낸 시설 줄(runnerSync의 status, runnerProgress) → PC상태 '공방'·'공방시각'. 보낸 때만.
 * 늦게 도착한 예전 상태는 버린다(저장된 것보다 앞선 시각. 10분 넘게 차이 나면 PC 시계가 바뀐 것으로 보고 받음).
 */
function workshopFields_(st) {
  if (!Array.isArray(st.workshop)) return {};
  var at = workshopAt_(st.workshopAt);
  if (at !== null) {
    var had = workshopAt_(numOr_(pcText_(readPcMap_(), '공방시각'), null));
    if (had !== null && had > at && had - at < WORKSHOP_OLD_MS_) return {};
  }
  return { '공방': JSON.stringify(cleanWorkshopRows_(st.workshop)), '공방시각': at === null ? '' : String(at) };
}

function jsonOr_(text, def) {
  var s = String(text || '').trim();
  if (!s) return def;
  try {
    return JSON.parse(s);
  } catch (e) {
    return def;
  }
}

/** 사다 주세요 줄 정리(실행기가 보낸 것·시트에서 읽은 것 모두). 틀린 줄은 버린다. */
function cleanBuyRows_(list) {
  if (!Array.isArray(list)) return [];
  var int = function (v) { return typeof v === 'number' && isFinite(v) ? Math.max(0, Math.min(1000000, Math.round(v))) : null; };
  var line = function (v) { return typeof v === 'string' ? v.replace(/[\u0000-\u001F\u007F]/g, ' ').trim().slice(0, 40) : ''; };
  var out = [];
  var seen = {};
  for (var i = 0; i < list.length && out.length < BUY_ROWS_MAX_; i++) {
    var r = list[i];
    if (!isPlainObject_(r)) continue;
    var name = line(r.name);
    var need = int(r.need);
    var bag = int(r.bag);
    if (!name || need === null || bag === null || hasOwn_(seen, name)) continue;
    seen[name] = true;
    var uses = Array.isArray(r.for) ? r.for.map(line).filter(Boolean).slice(0, 4) : [];
    out.push({ name: name, need: need, bag: bag, buy: Math.max(0, need - bag), for: uses });
  }
  return out;
}

/** PC상태 '샀어요'({ 이름: 주간키 }) → 이번 주에 [샀어요]를 누른 이름들 */
function boughtThisWeek_(text, wk) {
  var v = jsonOr_(text, {});
  if (!isPlainObject_(v)) return [];
  var out = [];
  for (var k in v) if (hasOwn_(v, k) && v[k] === wk) out.push(k);
  return out;
}

/** buyCheck: 사다 주세요 줄에 [샀어요] 표시(done=true)·취소(done=false). 이번 주에만 유효하다. */
function buyCheck_(b) {
  var name = textArg_(b.name, '이름', 40, { required: true });
  if (typeof b.done !== 'boolean') throw badRequest_('done은 true나 false예요.');
  var wk = weekKey_(now_());
  var names = boughtThisWeek_(pcText_(readPcMap_(), '샀어요'), wk).filter(function (x) { return x !== name; });
  if (b.done) names.push(name);
  names = names.slice(-BOUGHT_MAX_);
  var map = {};
  names.forEach(function (x) { map[x] = wk; });
  writePcFields_({ '샀어요': JSON.stringify(map) });
  return { bought: names };
}

/** setup용: PC상태 탭에 없는 키만 빈 값으로 넣는다. 넣은 개수를 돌려준다. */
function ensurePcKeys_() {
  var t = openTable_(TAB_PC_, true);
  var rows = keyRows_(t);
  var add = [];
  PC_KEYS_.forEach(function (k) {
    if (!hasOwn_(rows, k)) add.push({ '키': k, '값': '' });
  });
  appendRows_(t, add);
  return add.length;
}

// 마지막 재료 기록은 점호 결과를 저장할 때 캐시에도 넣어 둔다(재료 탭은 가방 목록 때문에 커서 통째로 읽으면 느림).
// 캐시는 실행기 쓰기(잠금 안, 저장이 끝난 뒤)만 넣는다. 캐시에 없으면 재료 탭 끝 30줄만 읽는다(줄은 시각 순으로 붙음).
var MAT_CACHE_KEY_ = 'mbny.mat.latest';
var MAT_TAIL_ROWS_ = 30;

/**
 * 마지막 재료(시각이 가장 늦은 줄). 재료 탭은 계속 길어지므로 캐시의 버전 붙은 값을 먼저 쓰고(TableCache.js),
 * 없으면 탭 끝 30줄만 읽는다. 점호 결과를 저장하면 새 값이 들어간다.
 */
function latestMaterials_() {
  var c = tcacheValueGet_(TAB_MATERIALS_, MAT_CACHE_KEY_);
  if (c.hit && (c.value === null || (isPlainObject_(c.value) && typeof c.value.at === 'number'))) return c.value;
  var best = latestFromRows_(openTableTail_(TAB_MATERIALS_, MAT_TAIL_ROWS_));
  tcacheValueRemember_(TAB_MATERIALS_, MAT_CACHE_KEY_, best);
  return best;
}

/** 표 줄들 중 시각이 가장 늦은 재료(같으면 아래 줄) */
function latestFromRows_(t) {
  var best = null;
  for (var i = 0; i < t.rows.length; i++) {
    var m = materialsFromRow_(t, t.rows[i]);
    if (m && (!best || m.at >= best.at)) best = m;
  }
  return best;
}

/** 재료 줄 → 화면용 Materials (시각을 못 읽으면 null) */
function materialsFromRow_(t, r) {
  var at = parseKst_(get_(t, r, '시각').trim());
  if (at === null) return null;
  var n = function (h) { return numOr_(get_(t, r, h), 0); };
  return {
    at: at,
    dayKey: get_(t, r, '게임일').trim(),
    logs: n('통나무'),
    hide: n('생가죽'),
    fineHide: n('상급 생가죽'),
    fineHidePlus: n('상급 생가죽+'),
    gold: n('골드'),
    bagWeight: n('가방무게'),
    bagMax: n('가방최대'),
    alteringDone: n('가공완료'),
    bagItems: bagItemsFromText_(get_(t, r, '가방목록'))
  };
}

/** 재료 탭 '가방목록' 글자({ 이름: 가방 개수 }) → 객체 (비었거나 틀리면 null = 아직 못 읽음) */
function bagItemsFromText_(text) {
  var s = String(text || '').trim();
  if (!s) return null;
  try {
    var v = JSON.parse(s);
    if (!isPlainObject_(v)) return null;
    var out = {};
    for (var k in v) {
      if (hasOwn_(v, k) && typeof v[k] === 'number' && isFinite(v[k])) out[k] = v[k];
    }
    return out;
  } catch (e) {
    return null;
  }
}
