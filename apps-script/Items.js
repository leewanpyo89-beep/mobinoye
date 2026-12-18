// 항목(할 일) 읽기·추가·수정·삭제·되돌리기·순서 바꾸기

var CYCLES_ = ['매일', '매주'];
var KINDS_ = ['자동', '직접'];
/** 자동키 목록 (docs/API.md 3장, web/src/lib/types.ts AUTO_KEYS와 같아야 한다) */
var AUTO_KEYS_ = ['', 'mission:daily', 'mission:weekly', 'barter:tracy_hide', 'barter:tracy_fine',
  'shop:malcolm_hide', 'shop:connor_fineplus', 'growth:abyss', 'growth:raid'];
var ITEM_TITLE_MAX_ = 100;
var ITEM_DESC_MAX_ = 200;
var ITEM_TOWN_MAX_ = 20;
var ITEM_PLACE_MAX_ = 20;

/** 여는 날 글('2026-12-21') → 그대로, 아니면 ''(시트에서 잘못 고쳤으면 열린 것으로 봄) */
function opensOnText_(v) {
  var s = String(v === undefined || v === null ? '' : v).trim();
  return /^\d{4}-\d{2}-\d{2}$/.test(s) && isRealDate_(s) ? s : '';
}

function isRealDate_(s) {
  var p = s.split('-').map(Number);
  var d = new Date(Date.UTC(p[0], p[1] - 1, p[2]));
  return d.getUTCFullYear() === p[0] && d.getUTCMonth() === p[1] - 1 && d.getUTCDate() === p[2];
}

/** itemSave의 opensOn: '' 또는 'YYYY-MM-DD'(있는 날짜) */
function opensOnArg_(v) {
  if (v === null || v === '') return '';
  if (typeof v !== 'string') throw badRequest_('여는 날은 2026-12-21처럼 써 주세요.');
  var s = opensOnText_(v);
  if (!s && v.trim() !== '') throw badRequest_('여는 날은 2026-12-21처럼 써 주세요.');
  return s;
}

/** 시트 줄 → Item */
function itemFromRow_(t, r) {
  var orderText = get_(t, r, '순서');
  return {
    id: get_(t, r, 'id'),
    title: get_(t, r, '제목'),
    desc: get_(t, r, '설명'),
    cycle: get_(t, r, '주기').trim() === '매주' ? '매주' : '매일',
    kind: get_(t, r, '구분').trim() === '자동' ? '자동' : '직접',
    autoKey: get_(t, r, '자동키').trim(),
    // 순서가 비었거나 숫자가 아니면 맨 뒤(줄 순서대로)
    order: numOr_(orderText, 1000000 + r.row),
    town: get_(t, r, '마을').trim(),
    place: get_(t, r, '장소').trim(),
    trades: tradesFromText_(get_(t, r, '교환')),
    // 이 게임일(06:00 초기화 기준)부터 함. 그 전엔 화면에서 흐리게 + 날짜, 세기에서 뺌. 빈칸이면 지금 열려 있음
    opensOn: opensOnText_(get_(t, r, '여는 날'))
  };
}

function isDeletedRow_(t, r) {
  return get_(t, r, '삭제됨').trim() !== '';
}

function cycleRank_(cycle) {
  return cycle === '매주' ? 1 : 0;
}

/** 표의 항목 줄 목록: [{ item, deleted, r }] (id 빈 줄은 뺌) */
function itemRows_(t) {
  var out = [];
  for (var i = 0; i < t.rows.length; i++) {
    var r = t.rows[i];
    if (!get_(t, r, 'id').trim()) continue;
    out.push({ item: itemFromRow_(t, r), deleted: isDeletedRow_(t, r), r: r });
  }
  return out;
}

function sortItemRows_(list) {
  return list.sort(function (a, b) {
    return cycleRank_(a.item.cycle) - cycleRank_(b.item.cycle) ||
      a.item.order - b.item.order ||
      a.r.row - b.r.row;
  });
}

/** 화면용 항목 목록: 삭제 안 된 것, 주기별(매일→매주) 순서 오름차순 */
function listItems_() {
  var t = openTable_(TAB_ITEMS_, false);
  return sortItemRows_(itemRows_(t).filter(function (x) { return !x.deleted; }))
    .map(function (x) { return x.item; });
}

function findItemRow_(t, id) {
  for (var i = 0; i < t.rows.length; i++) {
    if (get_(t, t.rows[i], 'id').trim() === id) return t.rows[i];
  }
  return null;
}

/** 그 주기의 맨 끝 순서(삭제된 항목도 셈: 되돌렸을 때 자리가 겹치지 않게) */
function nextOrder_(t, cycle, exceptId) {
  var max = -1;
  itemRows_(t).forEach(function (x) {
    if (x.item.cycle === cycle && x.item.id !== exceptId && x.item.order < 1000000) {
      max = Math.max(max, x.item.order);
    }
  });
  return Math.floor(max) + 1;
}

/** itemSave: id 없으면 새로(그 주기 맨 끝), 있으면 고침(주기 같으면 순서 유지, 바뀌면 새 주기 맨 끝) */
function itemSave_(b) {
  var input = b.item;
  if (!isPlainObject_(input)) throw badRequest_('item이 없어요.');
  var title = textArg_(input.title, '제목', ITEM_TITLE_MAX_, { required: true });
  var desc = textArg_(input.desc, '설명', ITEM_DESC_MAX_);
  var cycle = oneOfArg_(input.cycle, CYCLES_, '주기');
  var kind = oneOfArg_(input.kind, KINDS_, '구분');
  var autoKey = input.autoKey === undefined || input.autoKey === null ? '' : input.autoKey;
  oneOfArg_(autoKey, AUTO_KEYS_, '자동 확인');
  if (kind === '직접') autoKey = '';
  // 마을·장소·교환을 안 보내면(예전 화면) 고칠 때 원래 값을 그대로 둔다
  var keepTown = input.town === undefined;
  var keepPlace = input.place === undefined;
  var keepTrades = input.trades === undefined;
  var keepOpens = input.opensOn === undefined;
  var opensOn = keepOpens ? '' : opensOnArg_(input.opensOn);
  var town = keepTown ? '' : textArg_(input.town, '마을', ITEM_TOWN_MAX_);
  var place = keepPlace ? '' : textArg_(input.place, '장소', ITEM_PLACE_MAX_);
  // 트레이시·말콤·코너는 설정의 물물교환 값을 쓰므로 교환 칸을 비운다
  var trades = /^(barter|shop):/.test(autoKey) ? [] : cleanTrades_(input.trades);
  var tradesText = trades.length ? JSON.stringify(trades) : '';
  if (/^(barter|shop):/.test(autoKey)) keepTrades = false;
  var isNew = input.id === undefined || input.id === null || input.id === '';

  var t = openTable_(TAB_ITEMS_, true);
  var r;
  if (isNew) {
    r = appendRows_(t, [{
      'id': Utilities.getUuid(), '제목': title, '설명': desc, '주기': cycle, '구분': kind,
      '자동키': autoKey, '순서': nextOrder_(t, cycle, ''), '삭제됨': '', '마을': town, '교환': tradesText, '장소': place,
      '여는 날': opensOn
    }])[0];
  } else {
    var id = idArg_(input.id, 'id');
    r = findItemRow_(t, id);
    if (!r || isDeletedRow_(t, r)) throw notFound_('항목을 찾을 수 없어요. 새로고침해 주세요.');
    var old = itemFromRow_(t, r);
    var order = old.cycle === cycle ? old.order : nextOrder_(t, cycle, id);
    var fields = { '제목': title, '설명': desc, '주기': cycle, '구분': kind, '자동키': autoKey, '순서': order };
    if (!keepTown) fields['마을'] = town;
    if (!keepPlace) fields['장소'] = place;
    if (!keepTrades) fields['교환'] = tradesText;
    if (!keepOpens) fields['여는 날'] = opensOn;
    set_(t, r, fields);
    writeRow_(t, r);
  }
  return { item: itemFromRow_(t, r) };
}

/** itemDelete: 삭제됨 칸에 시각 기록(되돌리기 가능) */
function itemDelete_(b) {
  var id = idArg_(b.id, 'id');
  var t = openTable_(TAB_ITEMS_, true);
  var r = findItemRow_(t, id);
  if (!r) throw notFound_('항목을 찾을 수 없어요. 새로고침해 주세요.');
  if (!isDeletedRow_(t, r)) {
    set_(t, r, { '삭제됨': kstText_(now_()) });
    writeRow_(t, r);
  }
  return {};
}

/** itemRestore: 삭제됨 칸을 비운다. 순서는 그대로라 원래 자리로 돌아온다. */
function itemRestore_(b) {
  var id = idArg_(b.id, 'id');
  var t = openTable_(TAB_ITEMS_, true);
  var r = findItemRow_(t, id);
  if (!r) throw notFound_('항목을 찾을 수 없어요. 새로고침해 주세요.');
  if (isDeletedRow_(t, r)) {
    set_(t, r, { '삭제됨': '' });
    writeRow_(t, r);
  }
  return { item: itemFromRow_(t, r) };
}

/** itemReorder: ids 순서대로 0,1,2… 다시 매김. 목록에 없는 그 주기 항목은 원래 순서대로 뒤로 */
function itemReorder_(b) {
  var cycle = oneOfArg_(b.cycle, CYCLES_, '주기');
  if (!Array.isArray(b.ids) || b.ids.length > 500) throw badRequest_('ids 형식이 잘못됐어요.');
  var ids = b.ids.map(function (v) { return idArg_(v, 'ids'); });

  var t = openTable_(TAB_ITEMS_, true);
  var mine = sortItemRows_(itemRows_(t).filter(function (x) { return x.item.cycle === cycle; }));
  var byId = {};
  mine.forEach(function (x) { if (!hasOwn_(byId, x.item.id)) byId[x.item.id] = x; });

  var ordered = [];
  var used = {};
  ids.forEach(function (id) {
    if (hasOwn_(byId, id) && !hasOwn_(used, id)) {
      ordered.push(byId[id]);
      used[id] = true;
    }
  });
  mine.forEach(function (x) {
    if (!hasOwn_(used, x.item.id)) {
      ordered.push(x);
      used[x.item.id] = true;
    }
  });
  ordered.forEach(function (x, i) { set_(t, x.r, { '순서': i }); });
  writeColumn_(t, '순서');
  return {};
}
