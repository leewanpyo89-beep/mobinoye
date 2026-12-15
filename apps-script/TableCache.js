// 표 캐시(요청 사이): 화면 새로고침·접수 확인이 자주 읽는 탭을 CacheService에 둔다.
// 시트에서 탭 하나를 읽는 데 0.2초쯤 걸리지만, 캐시는 여러 탭을 한 번(0.03초쯤)에 꺼낸다.
// - 잠금 밖에서 읽기만 할 때(openTable_(이름, false))만 캐시에서 꺼낸다. 잠금 안(쓰기 요청)은 늘 시트에서 읽고,
//   캐시에서 꺼낸 표에 쓰려 하면 오류를 낸다(옛 값·옛 줄 번호로 쓰지 않게).
// - 탭마다 버전(mbny.tv.<탭>)이 있고 캐시 값에는 버전이 붙어 있다. 지금 버전과 같은 값만 쓴다.
//   · 읽는 쪽: 버전을 먼저 보고(없으면 새로 정하고) 시트를 읽은 뒤, 요청 끝에 그 버전을 붙여 넣는다.
//   · 쓰는 쪽: 잠금 안에서 저장(flush)한 뒤 쓴 탭의 버전을 새로 정하고 새 값을 넣는다.
//   그래서 누가 읽는 사이에 써도 그 읽은 값은 옛 버전이 붙어 쓰이지 않는다. 앱·실행기로 바뀐 건 바로 보인다.
// - 시트를 손으로 고치면 onEdit이 그 탭 버전을 바꾼다. 줄 삽입·삭제나 다른 프로그램으로 고친 것은 onEdit이
//   안 오므로 늦어도 5분(값을 두는 시간) 뒤에 보인다.
// - 값이 크면 25000자씩 나눠 넣는다(8조각까지, 넘으면 그 탭은 캐시하지 않고 시트에서 읽는다).
// - 재료 탭은 계속 길어지므로 통째로 두지 않고 '마지막 재료' 값 하나만 같은 방식(버전 확인)으로 둔다.
//   이 값은 읽기 전용이라 잠금 안(접수 준비물)에서도 꺼낸다.

var TCACHE_TABS_ = ['항목', '설정', '체크', 'PC상태', '명령']; // 통째로 두는 탭
var TCACHE_VALUE_TABS_ = ['재료']; // 계산한 값 하나만 버전을 붙여 두는 탭
var TCACHE_TTL_SEC_ = 300;
var TCACHE_VALUE_MAX_ = 30000; // 값 하나의 최대 글자 수(넘으면 안 넣음)
var TCACHE_CHUNK_ = 25000;
var TCACHE_MAX_CHUNKS_ = 8;
var TCACHE_SHEET_ = { cached: true }; // 캐시에서 꺼낸 표의 sheet 자리(탭이 있다는 뜻만)

var TCACHE_VER_ = {}; // 이 요청에서 본(또는 정한) 탭 버전 { 탭: 버전 | null(캐시를 못 씀) }
var TCACHE_SEEN_ = {}; // 캐시에서 꺼낸 표 값 { 탭: values | null }
var TCACHE_VAL_ = {}; // 캐시에서 꺼낸 값 { 키: { hit, value } }
var TCACHE_PENDING_ = {}; // 요청 끝에 넣을 표 { 탭: { ver, values } }
var TCACHE_PENDING_VAL_ = {}; // 요청 끝에 넣을 값 { 키: { tab, json } }
var TCACHE_ON_COMMIT_ = {}; // 쓰기 요청이 저장 뒤 새 버전과 함께 넣을 값 { 탭: { 키: 값 } }
var DIRTY_ = {}; // 이 요청에서 쓴 탭: 'memo'(기억해 둔 표로만 씀) 또는 'other'
var IN_LOCK_ = false; // 잠금 안이면 캐시를 안 쓴다

function tcacheReset_() {
  TCACHE_VER_ = {};
  TCACHE_SEEN_ = {};
  TCACHE_VAL_ = {};
  TCACHE_PENDING_ = {};
  TCACHE_PENDING_VAL_ = {};
  TCACHE_ON_COMMIT_ = {};
  DIRTY_ = {};
}

function tcacheable_(name) {
  return TCACHE_TABS_.indexOf(name) >= 0;
}

/** 버전이 있는 탭(쓰면 버전을 바꿈) */
function tcacheVersioned_(name) {
  return tcacheable_(name) || TCACHE_VALUE_TABS_.indexOf(name) >= 0;
}

function tcacheKeys_(name) {
  var keys = ['mbny.tv.' + name, 'mbny.tc.' + name];
  for (var i = 0; i < TCACHE_MAX_CHUNKS_; i++) keys.push('mbny.tc.' + name + '.' + i);
  return keys;
}

function tcacheNewVer_() {
  return Date.now().toString(36) + Math.random().toString(36).slice(2, 10);
}

/**
 * 캐시 호출 한 번으로 표(tabs)와 버전 붙은 값(values: [[탭, 키], ...])을 본다.
 * 버전이 없는 탭은 시트를 읽기 전에 새 버전을 정한다. 이미 본 것은 건너뛴다.
 * 표는 잠금 밖에서만 꺼낸다(쓰기 요청은 늘 시트에서). 값은 읽기 전용이라 잠금 안에서도 꺼낸다.
 */
function tcachePrefetch_(tabs, values) {
  var wantTabs = IN_LOCK_ ? [] : tabs.filter(function (n) {
    return tcacheable_(n) && !hasOwn_(TCACHE_SEEN_, n) && !hasOwn_(TABLE_MEMO_, n) && !hasOwn_(DIRTY_, n);
  });
  var wantVals = (values || []).filter(function (p) {
    return tcacheVersioned_(p[0]) && !hasOwn_(TCACHE_VAL_, p[1]) && !hasOwn_(DIRTY_, p[0]);
  });
  if (!wantTabs.length && !wantVals.length) return;
  var keys = [];
  var verTabs = [];
  wantTabs.forEach(function (n) {
    keys = keys.concat(tcacheKeys_(n));
    verTabs.push(n);
  });
  wantVals.forEach(function (p) {
    keys.push(p[1]);
    if (verTabs.indexOf(p[0]) < 0) {
      keys.push('mbny.tv.' + p[0]);
      verTabs.push(p[0]);
    }
  });
  var got;
  try {
    got = timed_('캐시 읽기', function () { return CacheService.getScriptCache().getAll(keys); }) || {};
  } catch (e) {
    verTabs.forEach(function (n) { TCACHE_VER_[n] = null; });
    wantTabs.forEach(function (n) { TCACHE_SEEN_[n] = null; });
    wantVals.forEach(function (p) { TCACHE_VAL_[p[1]] = { hit: false, value: null }; });
    return;
  }
  var fresh = {};
  verTabs.forEach(function (n) {
    var ver = typeof got['mbny.tv.' + n] === 'string' ? got['mbny.tv.' + n] : null;
    if (!ver) {
      ver = tcacheNewVer_();
      fresh['mbny.tv.' + n] = ver; // 새 버전에는 맞는 값이 없다
    }
    TCACHE_VER_[n] = ver;
  });
  wantTabs.forEach(function (n) {
    TCACHE_SEEN_[n] = hasOwn_(fresh, 'mbny.tv.' + n) ? null : tcacheParse_(n, TCACHE_VER_[n], got);
  });
  wantVals.forEach(function (p) {
    TCACHE_VAL_[p[1]] = hasOwn_(fresh, 'mbny.tv.' + p[0]) ? { hit: false, value: null } : tcacheParseValue_(TCACHE_VER_[p[0]], got[p[1]]);
  });
  if (!Object.keys(fresh).length) return;
  try {
    timed_('캐시 쓰기', function () { CacheService.getScriptCache().putAll(fresh, TCACHE_TTL_SEC_); });
  } catch (e) {
    // 버전을 못 정한 탭은 값을 넣지 않는다
    Object.keys(fresh).forEach(function (k) { TCACHE_VER_[k.slice('mbny.tv.'.length)] = null; });
  }
}

/** 캐시에서 꺼낸 표 조각들 → 머리글 줄을 포함한 글자 2차원 배열(버전이 다르거나 깨졌으면 null) */
function tcacheParse_(name, ver, got) {
  var meta = got['mbny.tc.' + name];
  if (!ver || typeof meta !== 'string') return null;
  try {
    var m = JSON.parse(meta);
    if (!m || m.v !== ver || typeof m.p !== 'string' || !(m.n >= 1 && m.n <= TCACHE_MAX_CHUNKS_)) return null;
    var parts = [];
    for (var i = 0; i < m.n; i++) {
      var p = got['mbny.tc.' + name + '.' + i];
      if (typeof p !== 'string' || p.slice(0, m.p.length + 1) !== m.p + '|') return null; // 다른 때 넣은 조각
      parts.push(p.slice(m.p.length + 1));
    }
    var values = JSON.parse(parts.join(''));
    return tcacheValuesOk_(values) ? values : null;
  } catch (e) {
    return null; // 깨진 값은 없는 것으로
  }
}

/** 캐시에서 꺼낸 값 글자 → { hit: 지금 버전의 값임, value } */
function tcacheParseValue_(ver, raw) {
  if (!ver || typeof raw !== 'string') return { hit: false, value: null };
  try {
    var o = JSON.parse(raw);
    if (o && o.v === ver && hasOwn_(o, 'x')) return { hit: true, value: o.x };
  } catch (e) {
    // 깨진 값은 없는 것으로
  }
  return { hit: false, value: null };
}

function tcacheValueJson_(ver, value) {
  var json = JSON.stringify({ v: ver, x: value });
  return json.length <= TCACHE_VALUE_MAX_ ? json : null;
}

function tcacheValuesOk_(values) {
  if (!Array.isArray(values) || !values.length) return false;
  for (var i = 0; i < values.length; i++) {
    if (!Array.isArray(values[i])) return false;
    for (var j = 0; j < values[i].length; j++) if (typeof values[i][j] !== 'string') return false;
  }
  return true;
}

/** 탭 값을 버전 ver로 넣을 키·값을 out에 더한다. 너무 크면 안 넣고 false */
function tcacheEntries_(name, ver, values, out) {
  var json = JSON.stringify(values);
  var parts = [];
  var i = 0;
  while (i < json.length) {
    var end = Math.min(i + TCACHE_CHUNK_, json.length);
    var c = json.charCodeAt(end - 1);
    if (end < json.length && c >= 0xd800 && c <= 0xdbff) end--; // 이모지처럼 두 칸인 글자를 가르지 않게
    parts.push(json.slice(i, end));
    i = end;
  }
  if (!parts.length || parts.length > TCACHE_MAX_CHUNKS_) return false;
  var tag = ver + '.' + Math.random().toString(36).slice(2, 8); // 이번에 넣은 조각끼리만 이어 붙게
  out['mbny.tc.' + name] = JSON.stringify({ v: ver, p: tag, n: parts.length });
  for (var k = 0; k < parts.length; k++) out['mbny.tc.' + name + '.' + k] = tag + '|' + parts[k];
  return true;
}

/** 표 → 캐시에 넣을 값(머리글 줄 + 줄들, 글자) */
function tableValues_(t) {
  var out = [t.head.slice(0, t.width)];
  for (var i = 0; i < t.rows.length; i++) out.push(t.rows[i].v.slice(0, t.width));
  return out;
}

/** 캐시 값 → 읽기 전용 표 */
function tableFromValues_(name, values) {
  var t = { name: name, sheet: TCACHE_SHEET_, col: {}, width: 0, rows: [], lastRow: values.length, full: true, fromCache: true };
  headTable_(t, values[0]);
  for (var r = 1; r < values.length; r++) t.rows.push({ row: r + 1, v: values[r] });
  return t;
}

/** 잠금 밖 읽기: 캐시에 지금 버전의 값이 있으면 표로 돌려준다(없으면 null → 시트에서 읽음) */
function tcacheTable_(name) {
  if (IN_LOCK_ || !tcacheable_(name) || hasOwn_(DIRTY_, name)) return null;
  if (!hasOwn_(TCACHE_SEEN_, name)) tcachePrefetch_([name]);
  var values = hasOwn_(TCACHE_SEEN_, name) ? TCACHE_SEEN_[name] : null;
  return values ? tableFromValues_(name, values) : null;
}

/** 잠금 밖에서 시트를 읽은 표: 읽기 전에 본 버전을 붙여 요청 끝에 넣는다 */
function tcacheRemember_(name, t) {
  if (IN_LOCK_ || !tcacheable_(name) || hasOwn_(DIRTY_, name)) return;
  var ver = hasOwn_(TCACHE_VER_, name) ? TCACHE_VER_[name] : null;
  if (!ver || !t.sheet || !t.full || !t.width) return;
  TCACHE_PENDING_[name] = { ver: ver, values: tableValues_(t) };
}

/** 버전 붙은 값 하나 꺼내기 → { hit: 지금 버전의 값이 있음, value } (이 요청에서 그 탭에 썼으면 늘 없음) */
function tcacheValueGet_(tab, key) {
  if (!tcacheVersioned_(tab) || hasOwn_(DIRTY_, tab)) return { hit: false, value: null };
  if (!hasOwn_(TCACHE_VAL_, key)) tcachePrefetch_([], [[tab, key]]);
  return hasOwn_(TCACHE_VAL_, key) ? TCACHE_VAL_[key] : { hit: false, value: null };
}

/** 시트에서 계산한 값: 계산하기 전에 본 버전을 붙여 요청 끝에 넣는다 */
function tcacheValueRemember_(tab, key, value) {
  if (!tcacheVersioned_(tab) || hasOwn_(DIRTY_, tab)) return;
  var ver = hasOwn_(TCACHE_VER_, tab) ? TCACHE_VER_[tab] : null;
  var json = ver ? tcacheValueJson_(ver, value) : null;
  if (json) TCACHE_PENDING_VAL_[key] = { tab: tab, json: json };
}

/** 쓰기 요청: 저장한 뒤 그 탭의 새 버전과 함께 넣을 값(예: 점호로 붙인 마지막 재료) */
function tcacheValueOnCommit_(tab, key, value) {
  if (!hasOwn_(TCACHE_ON_COMMIT_, tab)) TCACHE_ON_COMMIT_[tab] = {};
  TCACHE_ON_COMMIT_[tab][key] = value;
  if (!hasOwn_(DIRTY_, tab)) DIRTY_[tab] = 'other';
}

/** 요청 끝(doPost): 시트에서 읽은 표·계산한 값을 캐시에 넣는다(한 번에). 실패해도 다음에 시트를 읽을 뿐 */
function tcacheFlushPending_() {
  var tabs = TCACHE_PENDING_;
  var vals = TCACHE_PENDING_VAL_;
  TCACHE_PENDING_ = {};
  TCACHE_PENDING_VAL_ = {};
  var put = {};
  var any = false;
  Object.keys(tabs).forEach(function (n) {
    if (tcacheEntries_(n, tabs[n].ver, tabs[n].values, put)) any = true;
  });
  Object.keys(vals).forEach(function (k) {
    put[k] = vals[k].json;
    any = true;
  });
  if (!any) return;
  try {
    timed_('캐시 쓰기', function () { CacheService.getScriptCache().putAll(put, TCACHE_TTL_SEC_); });
  } catch (e) {
    // 못 넣으면 다음에도 시트를 읽는다
  }
}

/** 쓰기 도우미가 부른다: 캐시에서 꺼낸 표에는 못 쓰게 막고, 쓴 탭을 표시한다(r: 고친 줄, 없으면 줄 붙이기·열 쓰기) */
function markWrite_(t, r) {
  if (t.fromCache) throw new Error('캐시에서 꺼낸 표에는 쓸 수 없어요: ' + t.name);
  var viaMemo = t.full && hasOwn_(TABLE_MEMO_, t.name) && TABLE_MEMO_[t.name] === t && (!r || t.rows[r.row - 2] === r);
  DIRTY_[t.name] = viaMemo && DIRTY_[t.name] !== 'other' ? 'memo' : 'other';
}

/**
 * 잠금 안, 저장(flush)한 뒤: 이 요청에서 쓴 탭의 버전을 새로 정하고(옛 값을 못 쓰게),
 * 기억해 둔 표로만 썼으면 새 표를, 넣을 값(tcacheValueOnCommit_)이 있으면 그 값도 넣는다(캐시 호출 한 번).
 * invalidateOnly면 버전만 바꾼다(실패한 요청).
 */
function tcacheCommit_(invalidateOnly) {
  var dirty = DIRTY_;
  var onCommit = TCACHE_ON_COMMIT_;
  DIRTY_ = {};
  TCACHE_ON_COMMIT_ = {};
  var names = Object.keys(dirty).filter(tcacheVersioned_);
  if (!names.length) return;
  // 이 요청이 쓰기 전에 읽어 둔 것은 옛 값이 됐으니 넣지 않는다
  names.forEach(function (n) { delete TCACHE_PENDING_[n]; });
  Object.keys(TCACHE_PENDING_VAL_).forEach(function (k) {
    if (names.indexOf(TCACHE_PENDING_VAL_[k].tab) >= 0) delete TCACHE_PENDING_VAL_[k];
  });
  var put = {};
  try {
    names.forEach(function (n) {
      var ver = tcacheNewVer_();
      put['mbny.tv.' + n] = ver;
      if (invalidateOnly) return;
      var t = hasOwn_(TABLE_MEMO_, n) ? TABLE_MEMO_[n] : null;
      if (tcacheable_(n) && dirty[n] === 'memo' && t && t.full && t.sheet && !t.fromCache && t.width) {
        tcacheEntries_(n, ver, tableValues_(t), put);
      }
      var vals = hasOwn_(onCommit, n) ? onCommit[n] : {};
      Object.keys(vals).forEach(function (k) {
        var json = tcacheValueJson_(ver, vals[k]);
        if (json) put[k] = json;
      });
    });
    timed_('캐시 쓰기', function () { CacheService.getScriptCache().putAll(put, TCACHE_TTL_SEC_); });
  } catch (e) {
    tcacheDrop_(names);
  }
}

/** 탭들의 캐시를 버린다(버전만 새로). setup 뒤·시트를 손으로 고쳤을 때 */
function tcacheInvalidate_(names) {
  var list = names.filter(tcacheVersioned_);
  if (!list.length) return;
  var put = {};
  list.forEach(function (n) { put['mbny.tv.' + n] = tcacheNewVer_(); });
  try {
    CacheService.getScriptCache().putAll(put, TCACHE_TTL_SEC_);
  } catch (e) {
    tcacheDrop_(list);
  }
}

/**
 * 버전을 못 바꿨을 때: 버전과 표 머리를 지운다. 버전까지 지워야 그 전에 시트를 읽던 요청이
 * 옛 버전을 붙여 늦게 넣은 값도 쓰이지 않는다(다음에 읽는 쪽이 새 버전을 정함).
 */
function tcacheDrop_(names) {
  var keys = [];
  names.forEach(function (n) { keys.push('mbny.tv.' + n, 'mbny.tc.' + n); });
  try {
    CacheService.getScriptCache().removeAll(keys);
  } catch (e) {
    Logger.log('표 캐시 지우기 실패: ' + safeErrText_(e));
  }
}
