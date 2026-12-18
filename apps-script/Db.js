// 시트 읽기·쓰기 도우미
// - 열은 머리글 이름으로 찾는다(사용자가 열 순서를 바꿔도 동작).
// - 쓰는 줄은 항상 setNumberFormat('@')(글자 형식)을 먼저 하고 setValues 한다.
//   그래야 '3/5' 같은 진행도나 날짜 글자가 날짜·숫자로 바뀌지 않는다.
// - 읽기는 getValues 한 번으로 표 전체를 읽는다.

var TAB_ITEMS_ = '항목';
var TAB_CHECKS_ = '체크';
var TAB_PC_ = 'PC상태';
var TAB_COMMANDS_ = '명령';
var TAB_MATERIALS_ = '재료';
var TAB_BASELINES_ = '기준값';
var TAB_SETTINGS_ = '설정';
var TAB_MEMOS_ = '메모';
var TAB_WORKSHOP_ = '공방표';

/** 탭 이름 → 머리글 (docs/API.md 6장) */
var TAB_HEADERS_ = {
  '항목': ['id', '제목', '설명', '주기', '구분', '자동키', '순서', '삭제됨', '마을', '교환', '장소', '여는 날'],
  '체크': ['항목id', '기간키', '자동상태', '자동진행도', '자동메모', '자동시각', '직접상태', '직접시각'],
  'PC상태': ['키', '값'],
  '명령': ['id', '내용', '종류', '출처', '상태', '결과', '진행도', '만든시각', '시작시각', '끝난시각'],
  '재료': ['시각', '게임일', '통나무', '생가죽', '상급 생가죽', '상급 생가죽+', '골드', '가방무게', '가방최대', '가공완료', '명령id', '읽은시각', '가방목록'],
  '기준값': ['기준종류', '기간키', '종류', '시각', '통나무', '생가죽', '상급 생가죽', '상급 생가죽+', '골드', '명령id', '시작시각', '끝시각'],
  '설정': ['키', '값', '설명'],
  '메모': ['시각', '명령id', '내용', '사용'],
  '공방표': ['종류', '이름', '값', '시각']
};

/** 탭을 만드는 순서(시트 아래 탭 줄 순서) */
var TAB_ORDER_ = ['항목', '체크', 'PC상태', '명령', '재료', '기준값', '설정', '메모', '공방표'];

var TEXT_FORMAT_ = '@';

// 빠르게: 시트 호출은 한 번에 0.1~0.2초라 횟수를 줄인다(탭 하나 읽기 = 탭 찾기 + 값 읽기).
// 1) 한 요청 안: 같은 탭은 한 번만 읽고 기억해 둔다(요청 시작과 잠금을 잡은 직후에 비움).
//    표를 바꾸는 도우미(set_·writeRow_·appendRows_·writeColumn_)는 기억해 둔 표도 같이 바꾸므로 그대로 맞다.
//    줄을 지우면(deleteRows_) 줄 번호가 바뀌므로 그 탭은 잊는다.
// 2) 요청 사이: 자주 읽는 탭은 잠금 밖에서 읽기만 할 때 캐시에서 꺼낸다(TableCache.js).
// 3) 쓰기 요청은 필요한 표를 먼저 다 읽고 쓰기는 끝에 몰아서 한다(쓰기 사이에 읽으면 그때마다 저장을 기다림).
var TABLE_MEMO_ = {};
var TAIL_MEMO_ = {}; // 끝부분만 읽은 표(재료 탭)

function resetRequest_() {
  TABLE_MEMO_ = {};
  TAIL_MEMO_ = {};
  tcacheReset_();
}

// 시간 재기: 요청에 timing: true를 보내면 응답 timing에 단계별 ms를 준다(느린 곳 찾기용). doPost가 요청마다 비운다.
var TIMING_ = {};
var WANT_TIMING_ = false;

function timed_(label, fn) {
  var t = Date.now();
  try {
    return fn();
  } finally {
    TIMING_[label] = (TIMING_[label] || 0) + (Date.now() - t);
  }
}

function ss_() {
  var ss = timed_('시트 열기', function () { return SpreadsheetApp.getActiveSpreadsheet(); });
  if (!ss) throw new Error('스프레드시트에 붙은 스크립트가 아니에요.');
  return ss;
}

/** 탭 전체를 글자 형식으로 (새로 만든 탭에만 쓴다) */
function textFormatAll_(sh) {
  sh.getRange(1, 1, sh.getMaxRows(), sh.getMaxColumns()).setNumberFormat(TEXT_FORMAT_);
}

/** 쓸 줄 번호까지 시트 줄 수를 늘린다(범위 밖 getRange는 오류가 나므로). */
function ensureRows_(sh, lastRowNeeded) {
  var max = sh.getMaxRows();
  if (lastRowNeeded > max) sh.insertRowsAfter(max, Math.max(lastRowNeeded - max, 50));
}

function ensureCols_(sh, lastColNeeded) {
  var max = sh.getMaxColumns();
  if (lastColNeeded > max) sh.insertColumnsAfter(max, lastColNeeded - max);
}

/** 새 탭(전체 글자 형식, 머리글 줄 고정). 머리글은 ensureHeaders_가 넣는다. */
function newSheet_(name) {
  var sh = ss_().insertSheet(name);
  textFormatAll_(sh);
  sh.setFrozenRows(1);
  DIRTY_[name] = 'other';
  return sh;
}

function sheetByName_(name) {
  var ss = ss_();
  return timed_('탭 찾기', function () { return ss.getSheetByName(name); });
}

/** 탭과 머리글을 보장한다. 없으면 만들고, 빠진 머리글은 오른쪽 끝에 붙인다. */
function ensureSheet_(name) {
  var headers = TAB_HEADERS_[name];
  if (!headers) throw new Error('모르는 탭: ' + name);
  var sh = sheetByName_(name) || newSheet_(name);
  ensureHeaders_(sh, headers, name);
  return sh;
}

/** 빠진 머리글을 오른쪽 끝에 붙인다. 붙인 뒤의 머리글 줄(글자 목록)을 돌려준다. */
function ensureHeaders_(sh, headers, name) {
  var lastCol = sh.getLastColumn();
  var current = [];
  if (lastCol > 0) {
    current = sh.getRange(1, 1, 1, lastCol).getValues()[0].map(function (v) { return cellText_(v).trim(); });
  }
  var missing = headers.filter(function (h) { return current.indexOf(h) < 0; });
  if (!missing.length) return current;
  if (name) DIRTY_[name] = 'other';
  var lastFilled = 0;
  for (var i = 0; i < current.length; i++) if (current[i]) lastFilled = i + 1;
  var start = lastFilled + 1;
  ensureCols_(sh, start + missing.length - 1);
  var range = sh.getRange(1, start, 1, missing.length);
  range.setNumberFormat(TEXT_FORMAT_);
  range.setValues([missing]);
  var head = current.slice();
  for (var j = 0; j < missing.length; j++) head[lastFilled + j] = missing[j];
  return head;
}

/**
 * 표 읽기. create=true면 탭·머리글을 보장한다(쓰기 전용). 한 요청에서 두 번째부터는 기억해 둔 표.
 * 결과: { name, sheet, col: {머리글: 0부터 열 번호}, width, rows: [{ row: 시트 줄 번호, v: [글자...] }], lastRow, full }
 * rows는 2번 줄부터 마지막 줄까지 빠짐없이(빈 줄 포함) 들어 있다.
 */
function openTable_(name, create) {
  if (create && !TAB_HEADERS_[name]) throw new Error('모르는 탭: ' + name);
  var memo = hasOwn_(TABLE_MEMO_, name) ? TABLE_MEMO_[name] : null;
  if (memo && memo.fromCache && create) memo = null; // 쓸 표는 시트에서 새로 읽는다
  if (memo && !create) return memo;
  if (memo && memo.sheet && !missingHeaders_(memo).length) return memo;
  if (!create) {
    var cached = tcacheTable_(name); // 잠금 밖 읽기만: 캐시에 지금 값이 있으면 시트를 안 읽는다
    if (cached) {
      TABLE_MEMO_[name] = cached;
      return cached;
    }
  }
  var sh = memo && memo.sheet ? memo.sheet : sheetByName_(name);
  if (!sh && create) sh = newSheet_(name);
  var t = readTable_(name, sh);
  if (create && missingHeaders_(t).length) {
    ensureHeaders_(sh, TAB_HEADERS_[name], name);
    t = readTable_(name, sh);
  }
  if (!create) tcacheRemember_(name, t);
  TABLE_MEMO_[name] = t;
  return t;
}

/** 탭 전체를 시트 호출 한 번으로 읽는다(데이터가 있는 범위). */
function readTable_(name, sh) {
  var t = { name: name, sheet: sh, col: {}, width: 0, rows: [], lastRow: 0, full: true };
  if (!sh) return t;
  var values = timed_('읽기 ' + name, function () { return sheetValues_(sh); });
  if (WANT_TIMING_) TIMING_['줄 ' + name] = values.length;
  if (values.length === 1 && values[0].length === 1 && cellText_(values[0][0]) === '') return t; // 빈 탭
  headTable_(t, values[0]);
  t.lastRow = values.length;
  for (var r = 1; r < values.length; r++) {
    t.rows.push({ row: r + 1, v: values[r].map(cellText_) });
  }
  return t;
}

/** 탭의 데이터 범위(A1부터 마지막 줄·칸) 값을 시트 호출 한 번으로. 빈 탭이면 [['']] */
function sheetValues_(sh) {
  try {
    var v = sh.getSheetValues(1, 1, -1, -1);
    if (v && v.length) return v;
  } catch (e) {
    // 빈 탭이면 범위가 없어 오류가 날 수 있다
  }
  return sh.getDataRange().getValues();
}

/** 머리글 줄 → t.head(글자), t.col(머리글: 열 번호), t.width */
function headTable_(t, head) {
  t.head = [];
  for (var c = 0; c < head.length; c++) {
    t.head.push(cellText_(head[c]));
    var h = t.head[c].trim();
    if (h && !hasOwn_(t.col, h)) t.col[h] = c;
  }
  t.width = head.length;
}

function missingHeaders_(t) {
  return (TAB_HEADERS_[t.name] || []).filter(function (h) { return !hasOwn_(t.col, h); });
}

/**
 * 줄을 붙이기만 할 표: 머리글 줄만 읽는다(작업분·재료처럼 계속 길어지는 탭을 통째로 읽지 않게).
 * 이 요청에서 이미 읽은 표가 있으면 그것을 쓴다(붙인 줄 번호가 서로 맞게). 기억해 두지는 않는다.
 */
function openAppend_(name) {
  var memo = hasOwn_(TABLE_MEMO_, name) ? TABLE_MEMO_[name] : (hasOwn_(TAIL_MEMO_, name) ? TAIL_MEMO_[name] : null);
  if (memo && memo.sheet && !memo.fromCache && !missingHeaders_(memo).length) return memo;
  var headers = TAB_HEADERS_[name];
  if (!headers) throw new Error('모르는 탭: ' + name);
  var sh = sheetByName_(name) || newSheet_(name);
  var t = { name: name, sheet: sh, col: {}, width: 0, rows: [], lastRow: null, full: false };
  headTable_(t, ensureHeaders_(sh, headers, name));
  return t;
}

/** 끝에서 n줄만 읽은 표(읽기 전용, 기억하지 않음). 줄이 적으면 통째로 읽는다. */
function openTableTail_(name, n) {
  if (hasOwn_(TABLE_MEMO_, name)) return TABLE_MEMO_[name];
  if (hasOwn_(TAIL_MEMO_, name) && TAIL_MEMO_[name].tail >= n) return TAIL_MEMO_[name];
  var sh = sheetByName_(name);
  var lastRow = sh ? timed_('끝 줄 ' + name, function () { return sh.getLastRow(); }) : 0;
  if (!sh || lastRow <= n + 1) {
    TABLE_MEMO_[name] = readTable_(name, sh);
    return TABLE_MEMO_[name];
  }
  var lastCol = timed_('끝 칸 ' + name, function () { return sh.getLastColumn(); });
  var t = { name: name, sheet: sh, col: {}, width: 0, rows: [], lastRow: lastRow, full: false, tail: n };
  headTable_(t, timed_('머리글 ' + name, function () { return sh.getRange(1, 1, 1, lastCol).getValues()[0]; }));
  var start = lastRow - n + 1;
  var values = timed_('끝 읽기 ' + name, function () { return sh.getRange(start, 1, n, lastCol).getValues(); });
  for (var r = 0; r < values.length; r++) t.rows.push({ row: start + r, v: values[r].map(cellText_) });
  TAIL_MEMO_[name] = t; // 같은 요청에서 줄을 붙일 때 머리글을 다시 안 읽게
  return t;
}

/** 줄 r에서 머리글 h 칸의 글자 (없으면 '') */
function get_(t, r, h) {
  if (!hasOwn_(t.col, h)) return '';
  var v = r.v[t.col[h]];
  return v === undefined || v === null ? '' : v;
}

/** 줄 r의 메모리 값만 바꾼다(시트에 쓰려면 writeRow_). 메모리에는 원래 글자를 둔다. */
function set_(t, r, fields) {
  for (var h in fields) {
    if (!hasOwn_(fields, h)) continue;
    if (!hasOwn_(t.col, h)) throw new Error('머리글이 없어요: ' + t.name + '.' + h);
    r.v[t.col[h]] = toText_(fields[h]);
  }
  return r;
}

function padRow_(t, v) {
  while (v.length < t.width) v.push('');
  return v;
}

/** 줄 하나를 시트에 쓴다(글자 형식 먼저). */
function writeRow_(t, r) {
  markWrite_(t, r);
  padRow_(t, r.v);
  var range = t.sheet.getRange(r.row, 1, 1, t.width);
  range.setNumberFormat(TEXT_FORMAT_);
  range.setValues([r.v.slice(0, t.width).map(toCell_)]);
}

/** 새 줄들을 표 끝에 붙인다. fields 목록 → 추가된 줄 목록 */
function appendRows_(t, list) {
  if (!list.length) return [];
  markWrite_(t);
  var sh = t.sheet;
  var start = Math.max(t.full ? t.lastRow : sh.getLastRow(), 1) + 1; // 통째로 읽은 표는 마지막 줄을 안다
  var added = [];
  var values = [];
  for (var i = 0; i < list.length; i++) {
    var r = { row: start + i, v: padRow_(t, []) };
    set_(t, r, list[i]);
    added.push(r);
    values.push(r.v.slice(0, t.width).map(toCell_));
  }
  ensureRows_(sh, start + list.length - 1);
  var range = sh.getRange(start, 1, list.length, t.width);
  range.setNumberFormat(TEXT_FORMAT_);
  range.setValues(values);
  for (var j = 0; j < added.length; j++) t.rows.push(added[j]);
  if (t.full) t.lastRow = start + list.length - 1;
  return added;
}

/** 머리글 h 열 전체(2번 줄~끝)를 메모리 값대로 한 번에 쓴다. */
function writeColumn_(t, h) {
  if (!t.rows.length) return;
  markWrite_(t);
  var c = t.col[h];
  var values = t.rows.map(function (r) { return [toCell_(r.v[c])]; });
  var range = t.sheet.getRange(2, c + 1, t.rows.length, 1);
  range.setNumberFormat(TEXT_FORMAT_);
  range.setValues(values);
}

/** 줄들을 지운다(아래부터, 붙은 줄은 한 번에). 지운 뒤 t는 다시 읽어야 한다. */
function deleteRows_(t, rowNumbers) {
  if (!rowNumbers.length) return;
  markWrite_(t);
  DIRTY_[t.name] = 'other'; // 줄 번호가 바뀌므로 캐시에는 새 값을 넣지 않고 버리기만
  var sh = t.sheet;
  // 고정 줄(머리글) 말고 남는 줄이 하나도 없으면 시트가 지우기를 거부하므로 여유 줄을 먼저 만든다.
  if (sh.getMaxRows() - rowNumbers.length <= 1) sh.insertRowsAfter(sh.getMaxRows(), 10);
  var rows = rowNumbers.slice().sort(function (a, b) { return b - a; });
  var i = 0;
  while (i < rows.length) {
    var end = rows[i];
    var start = end;
    while (i + 1 < rows.length && rows[i + 1] === start - 1) {
      i++;
      start = rows[i];
    }
    sh.deleteRows(start, end - start + 1);
    delete TABLE_MEMO_[t.name]; // 줄 번호가 바뀌었으니 다음엔 새로 읽는다
    delete TAIL_MEMO_[t.name];
    i++;
  }
}

/** 시트 값 → 글자. 날짜로 바뀌어 버린 칸은 한국시간 글자로 되돌린다. */
function cellText_(v) {
  if (v === null || v === undefined) return '';
  if (Object.prototype.toString.call(v) === '[object Date]') {
    return isNaN(v.getTime()) ? '' : kstText_(v.getTime());
  }
  if (typeof v === 'boolean') return v ? 'true' : 'false';
  var s = String(v);
  // toCell_이 수식 방지로 붙인 작은따옴표가 남아 있으면 뗀다.
  if (s.charAt(0) === "'" && s.charAt(1) === '=') s = s.slice(1);
  return s;
}

/** 값 → 글자 (메모리용) */
function toText_(v) {
  if (v === null || v === undefined) return '';
  if (typeof v === 'boolean') return v ? 'true' : 'false';
  if (typeof v === 'number') return isFinite(v) ? String(v) : '';
  return String(v);
}

/** 값 → 시트에 쓸 글자. '='로 시작하면 수식이 되지 않게 작은따옴표를 붙인다. */
function toCell_(v) {
  var s = toText_(v);
  if (s.charAt(0) === '=') s = "'" + s;
  return s;
}

/** 키·값 탭(PC상태, 설정)을 { 키: 줄 } 으로 */
function keyRows_(t) {
  var map = {};
  for (var i = 0; i < t.rows.length; i++) {
    var k = get_(t, t.rows[i], '키').trim();
    if (k && !hasOwn_(map, k)) map[k] = t.rows[i];
  }
  return map;
}

/** 글자 → 숫자 (빈 칸·숫자 아님은 fallback) */
function numOr_(s, fallback) {
  if (s === null || s === undefined) return fallback;
  var t = String(s).replace(/,/g, '').trim();
  if (!t) return fallback;
  var n = Number(t);
  return isFinite(n) ? n : fallback;
}
