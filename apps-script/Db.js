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

/** 탭 이름 → 머리글 (docs/API.md 6장) */
var TAB_HEADERS_ = {
  '항목': ['id', '제목', '설명', '주기', '구분', '자동키', '순서', '삭제됨', '마을', '교환', '장소'],
  '체크': ['항목id', '기간키', '자동상태', '자동진행도', '자동메모', '자동시각', '직접상태', '직접시각'],
  'PC상태': ['키', '값'],
  '명령': ['id', '내용', '종류', '출처', '상태', '결과', '진행도', '만든시각', '시작시각', '끝난시각'],
  '재료': ['시각', '게임일', '통나무', '생가죽', '상급 생가죽', '상급 생가죽+', '골드', '가방무게', '가방최대', '가공완료', '명령id', '읽은시각', '가방목록'],
  '기준값': ['기준종류', '기간키', '종류', '시각', '통나무', '생가죽', '상급 생가죽', '상급 생가죽+', '골드', '명령id', '시작시각', '끝시각'],
  '설정': ['키', '값', '설명'],
  '메모': ['시각', '명령id', '내용', '사용']
};

/** 탭을 만드는 순서(시트 아래 탭 줄 순서) */
var TAB_ORDER_ = ['항목', '체크', 'PC상태', '명령', '재료', '기준값', '설정', '메모'];

var TEXT_FORMAT_ = '@';

function ss_() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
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

/** 탭과 머리글을 보장한다. 없으면 만들고, 빠진 머리글은 오른쪽 끝에 붙인다. */
function ensureSheet_(name) {
  var headers = TAB_HEADERS_[name];
  if (!headers) throw new Error('모르는 탭: ' + name);
  var ss = ss_();
  var sh = ss.getSheetByName(name);
  if (!sh) {
    sh = ss.insertSheet(name);
    textFormatAll_(sh);
    sh.setFrozenRows(1);
  }
  ensureHeaders_(sh, headers);
  return sh;
}

function ensureHeaders_(sh, headers) {
  var lastCol = sh.getLastColumn();
  var current = [];
  if (lastCol > 0) {
    current = sh.getRange(1, 1, 1, lastCol).getValues()[0].map(function (v) { return cellText_(v).trim(); });
  }
  var missing = headers.filter(function (h) { return current.indexOf(h) < 0; });
  if (!missing.length) return;
  var lastFilled = 0;
  for (var i = 0; i < current.length; i++) if (current[i]) lastFilled = i + 1;
  var start = lastFilled + 1;
  ensureCols_(sh, start + missing.length - 1);
  var range = sh.getRange(1, start, 1, missing.length);
  range.setNumberFormat(TEXT_FORMAT_);
  range.setValues([missing]);
}

/**
 * 표 읽기. create=true면 탭·머리글을 먼저 보장한다(쓰기 전용).
 * 결과: { name, sheet, col: {머리글: 0부터 열 번호}, width, rows: [{ row: 시트 줄 번호, v: [글자...] }] }
 * rows는 2번 줄부터 마지막 줄까지 빠짐없이(빈 줄 포함) 들어 있다.
 */
function openTable_(name, create) {
  var sh = create ? ensureSheet_(name) : ss_().getSheetByName(name);
  var t = { name: name, sheet: sh, col: {}, width: 0, rows: [] };
  if (!sh) return t;
  var lastRow = sh.getLastRow();
  var lastCol = sh.getLastColumn();
  if (lastRow < 1 || lastCol < 1) return t;
  var values = sh.getRange(1, 1, lastRow, lastCol).getValues();
  var head = values[0];
  for (var c = 0; c < head.length; c++) {
    var h = cellText_(head[c]).trim();
    if (h && !hasOwn_(t.col, h)) t.col[h] = c;
  }
  t.width = lastCol;
  for (var r = 1; r < values.length; r++) {
    t.rows.push({ row: r + 1, v: values[r].map(cellText_) });
  }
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
  padRow_(t, r.v);
  var range = t.sheet.getRange(r.row, 1, 1, t.width);
  range.setNumberFormat(TEXT_FORMAT_);
  range.setValues([r.v.slice(0, t.width).map(toCell_)]);
}

/** 새 줄들을 표 끝에 붙인다. fields 목록 → 추가된 줄 목록 */
function appendRows_(t, list) {
  if (!list.length) return [];
  var sh = t.sheet;
  var start = Math.max(sh.getLastRow(), 1) + 1;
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
  return added;
}

/** 머리글 h 열 전체(2번 줄~끝)를 메모리 값대로 한 번에 쓴다. */
function writeColumn_(t, h) {
  if (!t.rows.length) return;
  var c = t.col[h];
  var values = t.rows.map(function (r) { return [toCell_(r.v[c])]; });
  var range = t.sheet.getRange(2, c + 1, t.rows.length, 1);
  range.setNumberFormat(TEXT_FORMAT_);
  range.setValues(values);
}

/** 줄들을 지운다(아래부터, 붙은 줄은 한 번에). 지운 뒤 t는 다시 읽어야 한다. */
function deleteRows_(t, rowNumbers) {
  if (!rowNumbers.length) return;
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
