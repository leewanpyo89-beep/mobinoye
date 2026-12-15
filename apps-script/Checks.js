// 체크(기간별 완료 표시)
// - 화면은 직접(manual) 칸만 쓴다. 자동(auto) 칸은 실행기(2단계)만 쓴다.
// - 보이는 상태 = 직접 > 자동 > '안 함'

var CHECK_STATUSES_ = ['완료', '검수 필요', '안 함'];
var CHECK_OPS_ = ['done', 'undo', 'approve', 'reject'];

/** 시트 줄 → CheckState ({ auto?, manual? }) */
function checkStateFromRow_(t, r) {
  var s = {};
  var autoStatus = get_(t, r, '자동상태').trim();
  if (CHECK_STATUSES_.indexOf(autoStatus) >= 0) {
    s.auto = {
      status: autoStatus,
      progress: get_(t, r, '자동진행도'),
      memo: get_(t, r, '자동메모'),
      at: parseKst_(get_(t, r, '자동시각')) || 0
    };
  }
  var manualStatus = get_(t, r, '직접상태').trim();
  if (CHECK_STATUSES_.indexOf(manualStatus) >= 0) {
    s.manual = { status: manualStatus, at: parseKst_(get_(t, r, '직접시각')) || 0 };
  }
  return s;
}

/** (항목id, 기간키)의 첫 줄. 같은 짝이 여러 줄이면 첫 줄만 쓴다. */
function findCheckRow_(t, itemId, periodKey) {
  for (var i = 0; i < t.rows.length; i++) {
    var r = t.rows[i];
    if (get_(t, r, '항목id').trim() === itemId && get_(t, r, '기간키').trim() === periodKey) return r;
  }
  return null;
}

/** 화면용: 각 항목의 '현재 기간' 체크만 { 항목id: CheckState } */
function currentChecks_(items, now) {
  var want = {};
  items.forEach(function (it) { want[it.id] = periodKey_(it.cycle, now); });
  var t = openTable_(TAB_CHECKS_, false);
  var out = {};
  var seen = {};
  for (var i = 0; i < t.rows.length; i++) {
    var r = t.rows[i];
    var id = get_(t, r, '항목id').trim();
    if (!hasOwn_(want, id) || hasOwn_(seen, id)) continue;
    if (get_(t, r, '기간키').trim() !== want[id]) continue;
    seen[id] = true;
    var s = checkStateFromRow_(t, r);
    if (s.auto || s.manual) out[id] = s;
  }
  return out;
}

/** check: done / undo / approve / reject (docs/API.md 4장 표) */
function checkAction_(b) {
  var itemId = idArg_(b.itemId, 'itemId');
  if (typeof b.periodKey !== 'string' || !/^[DW]\d{4}-\d{2}-\d{2}$/.test(b.periodKey)) {
    throw badRequest_('periodKey 형식이 잘못됐어요.');
  }
  var periodKey = b.periodKey;
  var op = oneOfArg_(b.op, CHECK_OPS_, 'op');

  var items = openTable_(TAB_ITEMS_, false);
  var itemRow = items.sheet ? findItemRow_(items, itemId) : null;
  if (!itemRow || isDeletedRow_(items, itemRow)) throw notFound_('항목을 찾을 수 없어요. 새로고침해 주세요.');
  var item = itemFromRow_(items, itemRow);

  var now = now_();
  if (!isAcceptablePeriodKey_(item.cycle, periodKey, now)) {
    throw apiError_('stale_period', '지난 기간이라 체크할 수 없어요. 새로고침해 주세요.');
  }

  var t = openTable_(TAB_CHECKS_, true);
  var r = findCheckRow_(t, itemId, periodKey);
  var state = r ? checkStateFromRow_(t, r) : {};

  var manual; // 새 직접 상태. null이면 직접 칸을 지운다(자동 결과로 돌아감).
  if (op === 'done' || op === 'approve') {
    manual = '완료'; // approve도 자동 메모는 그대로 둔다(자동 칸은 안 건드림)
  } else if (op === 'reject') {
    manual = '안 함';
  } else {
    manual = state.auto && state.auto.status === '완료' ? '안 함' : null;
  }
  var fields = manual
    ? { '직접상태': manual, '직접시각': kstText_(now) }
    : { '직접상태': '', '직접시각': '' };

  if (r) {
    set_(t, r, fields);
    writeRow_(t, r);
  } else if (manual) {
    var row = { '항목id': itemId, '기간키': periodKey };
    for (var k in fields) if (hasOwn_(fields, k)) row[k] = fields[k];
    r = appendRows_(t, [row])[0];
  }
  return { check: r ? checkStateFromRow_(t, r) : {} };
}
