// 공방표 탭: 실행기가 노동하면서 배운 가공 정보(가공 재료·가공 시설·가공 시간·시설 칸 수)를 적어 두는 곳.
// 실행기 기억(state.json)이 먼저이고, 이 탭은 보기용·복구용(실행기를 새로 깔면 여기서 다시 채움). docs/API.md 'runnerWorkshop'.

var WORKSHOP_KINDS_ = ['가공 재료', '가공 시설', '가공 시간', '시설 칸'];
var WORKSHOP_PUT_MAX_ = 60; // 한 번에 받는 줄
var WORKSHOP_ROWS_MAX_ = 400; // 탭 전체 줄(넘으면 새 줄은 안 붙임)

/** 공방표 줄 하나 다듬기: 모르는 종류·빈 이름이면 null */
function cleanWorkshopRow_(r) {
  if (!isPlainObject_(r)) return null;
  var kind = typeof r.kind === 'string' ? r.kind.trim() : '';
  if (WORKSHOP_KINDS_.indexOf(kind) < 0) return null;
  var clean = function (v, max) {
    return typeof v === 'string' ? v.replace(/[\u0000-\u001F\u007F]/g, ' ').trim().slice(0, max) : '';
  };
  var name = clean(r.name, 60);
  if (!name) return null;
  return { kind: kind, name: name, value: clean(r.value, 200) };
}

/**
 * runnerWorkshop: rows [{ kind, name, value }]를 적고(같은 종류·이름이면 값을 고침, 같으면 그대로),
 * want=true면 표 전체를 돌려준다 → { saved, rows: [{ kind, name, value, at }] | null }
 */
function runnerWorkshop_(b) {
  var list = Array.isArray(b.rows) ? b.rows.slice(0, WORKSHOP_PUT_MAX_) : [];
  var want = b.want === true;
  // 같은 종류·이름이 여러 번 오면 마지막 값
  var byKey = {};
  var put = [];
  list.forEach(function (r) {
    var c = cleanWorkshopRow_(r);
    if (!c) return;
    var k = c.kind + '|' + c.name;
    if (hasOwn_(byKey, k)) put[byKey[k]] = c;
    else {
      byKey[k] = put.length;
      put.push(c);
    }
  });
  var t = openTable_(TAB_WORKSHOP_, put.length > 0);
  var at = {};
  t.rows.forEach(function (r) {
    var k = get_(t, r, '종류').trim() + '|' + get_(t, r, '이름').trim();
    if (get_(t, r, '이름').trim() && !hasOwn_(at, k)) at[k] = r;
  });
  var now = kstText_(now_());
  var add = [];
  var saved = 0;
  put.forEach(function (c) {
    var k = c.kind + '|' + c.name;
    if (hasOwn_(at, k)) {
      var r = at[k];
      if (get_(t, r, '값') === c.value) return;
      set_(t, r, { '값': c.value, '시각': now });
      writeRow_(t, r);
      saved++;
      return;
    }
    if (t.rows.length + add.length >= WORKSHOP_ROWS_MAX_) return;
    var row = { '종류': c.kind, '이름': c.name, '값': c.value, '시각': now };
    add.push(row);
    saved++;
  });
  appendRows_(t, add);
  var rows = null;
  if (want) {
    rows = [];
    t.rows.forEach(function (r) {
      var c = cleanWorkshopRow_({ kind: get_(t, r, '종류'), name: get_(t, r, '이름'), value: get_(t, r, '값') });
      if (c) rows.push({ kind: c.kind, name: c.name, value: c.value, at: get_(t, r, '시각') });
    });
  }
  return { saved: saved, rows: rows };
}
