// 교환·구매 준비물 계산 (곳간·공방 화면, 노동의 교환 준비)
// - 항목의 교환 정보(trades): [{ options: [[{ name, qty }]], gold, times }]
//   options = 대신 낼 수 있는 재료 묶음들('또는'), gold = 1회 골드(0 없음, null 가격 모름), times = 기간당 횟수
// - 트레이시·말콤·코너(자동키 barter:/shop:)는 설정의 물물교환 값으로 만든다.
// - 필요 수 = 1회 재료 수 × 이번 기간에 남은 횟수. 가방(inventory) 개수만 센다(창고는 없는 셈).
// - 이번 주 필요 수(week, 사다 주세요용) = 1회 재료 수 × (이번 기간에 남은 횟수 + 일일 교환은 주간 초기화까지 남은 날 수 × 하루 횟수).
// - 남은 횟수: 완료면 0, 트레이시는 자동 진행도 'n/한도'에서 n을 뺌, 그 밖에는 전체 횟수.
// - 여러 항목이 같은 재료를 쓰면 화면 순서(매일→매주, 순서)대로 가방 수량을 나눠 준비됨/부족을 정한다.
// - '또는'이 있으면 남은 가방 수량으로 다 되는 첫 번째 묶음, 없으면 첫 번째 묶음.

var TRADES_MAX_ = 10;
var TRADE_OPTIONS_MAX_ = 4;
var TRADE_INPUTS_MAX_ = 6;
var TRADE_NAME_MAX_ = 40;

/** 교환 정보 검사·정리 (형식이 틀리면 badRequest) */
function cleanTrades_(v) {
  if (v === undefined || v === null || v === '') return [];
  if (!Array.isArray(v) || v.length > TRADES_MAX_) throw badRequest_('교환 정보 형식이 잘못됐어요.');
  return v.map(function (tr) {
    if (!isPlainObject_(tr)) throw badRequest_('교환 정보 형식이 잘못됐어요.');
    var opts = tr.options === undefined ? [] : tr.options;
    if (!Array.isArray(opts) || opts.length > TRADE_OPTIONS_MAX_) throw badRequest_('교환 재료 형식이 잘못됐어요.');
    var options = opts.map(function (o) {
      if (!Array.isArray(o) || !o.length || o.length > TRADE_INPUTS_MAX_) throw badRequest_('교환 재료 형식이 잘못됐어요.');
      return o.map(function (inp) {
        if (!isPlainObject_(inp)) throw badRequest_('교환 재료 형식이 잘못됐어요.');
        var name = textArg_(inp.name, '재료 이름', TRADE_NAME_MAX_, { required: true });
        return { name: name, qty: intArg_(inp.qty, '재료 개수', 1, 100000) };
      });
    });
    var gold = tr.gold === null ? null : intArg_(tr.gold === undefined ? 0 : tr.gold, '골드', 0, 1000000000);
    var times = intArg_(tr.times === undefined ? 1 : tr.times, '횟수', 1, 1000);
    if (!options.length && gold === 0) throw badRequest_('교환 줄에 재료나 골드가 있어야 해요.');
    return { options: options, gold: gold, times: times };
  });
}

function intArg_(v, label, min, max) {
  if (typeof v !== 'number' || !isFinite(v) || Math.floor(v) !== v || v < min || v > max) {
    throw badRequest_(label + ' 값이 잘못됐어요(' + min + '~' + max + ').');
  }
  return v;
}

/** 시트 칸 글자 → 교환 정보 (틀린 글자면 빈 목록) */
function tradesFromText_(text) {
  var s = String(text || '').trim();
  if (!s) return [];
  try {
    return cleanTrades_(JSON.parse(s));
  } catch (e) {
    return [];
  }
}

/** 항목의 교환 정보 (트레이시·말콤·코너는 설정 값) */
function tradesOf_(item, s) {
  switch (item.autoKey) {
    case 'barter:tracy_hide': return [{ options: [[{ name: s.nameLogs, qty: s.tracyHideLogs }]], gold: 0, times: s.tracyHideLimit }];
    case 'barter:tracy_fine': return [{ options: [[{ name: s.nameLogs, qty: s.tracyFineLogs }]], gold: 0, times: s.tracyFineLimit }];
    case 'shop:malcolm_hide': return [{ options: [], gold: s.malcolmGold, times: 1 }];
    case 'shop:connor_fineplus': return [{ options: [], gold: s.connorGold, times: 1 }];
  }
  return item.trades || [];
}

function checkStatus_(c) {
  if (c && c.manual) return c.manual.status;
  if (c && c.auto) return c.auto.status;
  return '안 함';
}

/** 이번 기간에 남은 횟수 */
function remainingTimes_(item, trade, check) {
  if (checkStatus_(check) === '완료') return 0;
  if (item.autoKey.indexOf('barter:') === 0 && check && check.auto && !check.manual) {
    var m = /^(\d+)\/(\d+)$/.exec(String(check.auto.progress || '').trim());
    if (m) return Math.max(0, trade.times - Number(m[1]));
  }
  return trade.times;
}

/**
 * 준비물 계산.
 * items: 화면 순서의 항목, checks: 이번 기간 체크, bag: { 이름: 가방 개수 } 또는 null(아직 못 읽음),
 * gold: 가진 골드(모르면 null), manualCook: 커넥터로 못 만드는 요리 이름들,
 * extraDays: 오늘 다음 날부터 주간 초기화까지 남은 날 수(일일 교환의 이번 주 필요 수용, 없으면 0)
 * 돌려줌: { rows: [{ name, need, bag, short, manualCook }], gold: { need, have, unknown },
 *          items: { 항목id: { ready: true|false|null, short: [{ name, qty }], goldShort, goldUnknown } }, names: [...],
 *          week: [{ name, need }], weekly: { 이름: need 중 매주 항목 몫 } }
 */
function computePrep_(items, checks, s, bag, gold, manualCook, extraDays) {
  var days = typeof extraDays === 'number' && extraDays > 0 ? Math.floor(extraDays) : 0;
  var weekNeed = {};
  var weekOrder = [];
  var stock = {};
  var need = {};
  var needWeekly = {};
  var order = [];
  var names = [];
  var seenName = {};
  var goldNeed = 0;
  var goldUnknown = 0;
  var goldLeft = typeof gold === 'number' ? gold : null;
  var perItem = {};
  var cook = {};
  (manualCook || []).forEach(function (n) { cook[n] = true; });

  var avail = function (name) {
    if (hasOwn_(stock, name)) return stock[name];
    return bag && hasOwn_(bag, name) ? bag[name] : 0;
  };

  items.forEach(function (it) {
    var trades = tradesOf_(it, s);
    if (!trades.length) return;
    var check = checks[it.id];
    var shortMap = {};
    var shortOrder = [];
    var goldShort = 0;
    var unknown = false;
    var any = false;
    trades.forEach(function (tr) {
      var n = remainingTimes_(it, tr, check);
      // 이번 주 필요 수: 오늘 남은 횟수 + (일일이면) 남은 날 × 하루 횟수. 고르는 묶음은 첫 번째('또는'은 아래에서 다시 고름)
      var nWeek = n + (it.cycle === '매주' ? 0 : tr.times * days);
      if (nWeek > 0 && tr.options.length) {
        tr.options[0].forEach(function (inp) {
          if (!hasOwn_(weekNeed, inp.name)) { weekNeed[inp.name] = 0; weekOrder.push(inp.name); }
          weekNeed[inp.name] += inp.qty * nWeek;
        });
      }
      if (n <= 0) return;
      any = true;
      tr.options.forEach(function (o) {
        o.forEach(function (inp) {
          if (!hasOwn_(seenName, inp.name)) { seenName[inp.name] = true; names.push(inp.name); }
        });
      });
      if (tr.gold === null) {
        unknown = true;
        goldUnknown++;
      } else if (tr.gold > 0) {
        var g = tr.gold * n;
        goldNeed += g;
        if (goldLeft !== null) {
          var gUse = Math.min(goldLeft, g);
          goldLeft -= gUse;
          goldShort += g - gUse;
        }
      }
      if (!tr.options.length) return;
      var pick = tr.options[0];
      for (var o = 0; o < tr.options.length; o++) {
        var okAll = tr.options[o].every(function (inp) { return avail(inp.name) >= inp.qty * n; });
        if (okAll) { pick = tr.options[o]; break; }
      }
      pick.forEach(function (inp) {
        var q = inp.qty * n;
        if (!hasOwn_(need, inp.name)) { need[inp.name] = 0; order.push(inp.name); }
        need[inp.name] += q;
        if (it.cycle === '매주') needWeekly[inp.name] = (needWeekly[inp.name] || 0) + q;
        var have = avail(inp.name);
        var use = Math.min(have, q);
        stock[inp.name] = have - use;
        if (q > use) {
          if (!hasOwn_(shortMap, inp.name)) { shortMap[inp.name] = 0; shortOrder.push(inp.name); }
          shortMap[inp.name] += q - use;
        }
      });
    });
    if (!any) return;
    var short = shortOrder.map(function (n) { return { name: n, qty: shortMap[n] }; });
    var ready;
    if (bag === null && trades.some(function (tr) { return tr.options.length > 0; })) ready = null;
    else if (short.length || goldShort > 0) ready = false;
    else if (unknown || (goldLeft === null && goldNeed > 0)) ready = null;
    else ready = true;
    perItem[it.id] = { ready: ready, short: bag === null ? [] : short, goldShort: goldShort, goldUnknown: unknown };
  });

  var rows = order.map(function (name) {
    var b = bag ? (hasOwn_(bag, name) ? bag[name] : 0) : null;
    return { name: name, need: need[name], bag: b, short: b === null ? null : Math.max(0, need[name] - b), manualCook: hasOwn_(cook, name) };
  });
  return {
    rows: rows,
    gold: { need: goldNeed, have: typeof gold === 'number' ? gold : null, unknown: goldUnknown },
    items: perItem,
    names: names,
    week: weekOrder.map(function (name) { return { name: name, need: weekNeed[name] }; }),
    weekly: needWeekly
  };
}

/** 지금 기준 준비물 (dashboard·runnerSync 공용) */
function currentPrep_(items, now, materials) {
  items = items || listItems_();
  var mat = materials === undefined ? latestMaterials_() : materials;
  var checks = currentChecks_(items, now);
  var extraDays = Math.max(0, Math.round((nextWeeklyReset_(now) - nextDailyReset_(now)) / DAY_MS));
  return computePrep_(items, checks, readSettings_(), mat ? mat.bagItems : null, mat ? mat.gold : null, readManualCook_(), extraDays);
}

/** PC상태 '직접요리' (커넥터로 못 만드는 요리) */
function readManualCook_() {
  var m = readPcMap_();
  return pcText_(m, '직접요리').split(',').map(function (x) { return x.trim(); }).filter(Boolean);
}
