// 점호 자료 → 재료 기록·체크(자동 칸)·기준값
// - Claude는 숫자만 읽고(실행기가 커넥터 결과를 그대로 넘김), 완료 판정은 여기서 계산한다.
// - 자동 칸만 쓴다. 직접 칸은 건드리지 않고, 같은 기간에 자동이 이미 '완료'면 내리지 않는다.
// - 물물교환·상점: 오늘 기준값(05:40 기록 → 없으면 어제 마지막 확인)과 지금 재료의 차이로 계산한다.
//   딱 맞으면 완료/안 함(진행도), 설명이 안 되는 차이는 '검수 필요' + 이유 한 줄.

var GROWTH_TARGETS_ = { 'growth:abyss': '어비스', 'growth:raid': '레이드' };
var BASELINE_DAY_ = '하루';
var BASELINE_WORK_ = '작업';
var BASELINE_0540_WINDOW_MS_ = 30 * 60000;
var MAT_FIELDS_ = [
  { k: 'logs', h: '통나무' }, { k: 'hide', h: '생가죽' }, { k: 'fine', h: '상급 생가죽' },
  { k: 'plus', h: '상급 생가죽+' }, { k: 'gold', h: '골드' }
];

// ---------- 들어온 자료 정리 ----------

function rcNum_(v) {
  return typeof v === 'number' && isFinite(v) ? v : null;
}

function rcText_(v, max) {
  return typeof v === 'string' ? v.replace(/[\u0000-\u001F\u007F]/g, ' ').trim().slice(0, max) : '';
}

function rcMissions_(v) {
  if (!Array.isArray(v)) return null;
  return v.slice(0, 60).filter(isPlainObject_).map(function (m) {
    return { title: rcText_(m.title, 60), cur: rcNum_(m.cur), goal: rcNum_(m.goal), done: m.done === true };
  });
}

function rcGrowth_(v) {
  if (!Array.isArray(v)) return null;
  return v.slice(0, 40).filter(isPlainObject_).map(function (g) {
    return {
      target: rcText_(g.target, 40),
      dayType: g.dayType === 'Weekly' ? 'Weekly' : 'Daily',
      unlocked: g.unlocked !== false,
      done: g.done === true ? true : (g.done === false ? false : null),
      remaining: rcNum_(g.remaining)
    };
  });
}

/** { 이름: 개수 } (가방+창고 합계). 없거나 형식이 틀리면 null */
function rcItems_(v) {
  if (!isPlainObject_(v)) return null;
  var out = {};
  var n = 0;
  for (var k in v) {
    if (!hasOwn_(v, k) || n >= 300) continue;
    var c = rcNum_(v[k]);
    var name = rcText_(k, 60);
    if (c === null || !name) continue;
    out[name] = c;
    n++;
  }
  return out;
}

/** 점호 자료 검사·정리 */
function cleanRollCall_(rc, now) {
  if (!isPlainObject_(rc)) throw badRequest_('점호 자료 형식이 잘못됐어요.');
  var at = rcNum_(rc.at);
  // PC 시계가 크게 틀렸으면 서버 시각을 쓴다(기간키가 엉뚱하게 잡히지 않게).
  if (at === null || at < now - 30 * 60000 || at > now + 5 * 60000) at = now;
  var bag = isPlainObject_(rc.bag) ? rc.bag : null;
  return {
    at: at,
    daily: rcMissions_(rc.daily),
    weekly: rcMissions_(rc.weekly),
    growth: rcGrowth_(rc.growth),
    items: rcItems_(rc.items),
    bagItems: rcItems_(rc.bagItems),
    gold: rcNum_(rc.gold),
    bagCur: bag ? rcNum_(bag.cur) : null,
    bagMax: bag ? rcNum_(bag.max) : null,
    alteringDone: rcNum_(rc.alteringDone)
  };
}

/** 설정의 게임 표시 이름으로 재료 개수 고르기 (가진 게 없으면 0, 아이템을 못 읽었으면 null) */
function pickMaterials_(rc, s) {
  var pick = function (name) {
    if (!rc.items) return null;
    return hasOwn_(rc.items, name) ? rc.items[name] : 0;
  };
  return { logs: pick(s.nameLogs), hide: pick(s.nameHide), fine: pick(s.nameFineHide), plus: pick(s.nameFineHidePlus), gold: rc.gold };
}

// ---------- 반영 ----------

/** runnerResult의 rollCall 처리. 결과: { ok, at, updated, baseline } */
function applyRollCall_(raw, cmdId, now) {
  var rc = cleanRollCall_(raw, now);
  var s = readSettings_();
  var mat = pickMaterials_(rc, s);
  var dayKey = dayKey_(rc.at);
  var matKnown = MAT_FIELDS_.every(function (f) { return mat[f.k] !== null; });

  // 오늘 기준값을 먼저 정한다(오늘 재료 줄을 붙이기 전 상태로).
  var baseline = matKnown ? dayBaseline_(dayKey, rc.at) : null;

  if (rc.items || rc.gold !== null || rc.bagCur !== null || rc.alteringDone !== null) {
    var mt = openAppend_(TAB_MATERIALS_); // 재료 탭은 크므로 머리글만 읽고 붙인다
    var row = { '시각': kstText_(rc.at), '게임일': dayKey, '가방무게': rc.bagCur, '가방최대': rc.bagMax, '가공완료': rc.alteringDone, '명령id': cmdId, '읽은시각': kstText_(now),
      '가방목록': rc.bagItems ? JSON.stringify(rc.bagItems) : '' };
    MAT_FIELDS_.forEach(function (f) { row[f.h] = mat[f.k]; });
    appendRows_(mt, [row]);
    // 저장 뒤 새 마지막 재료를 캐시에(화면·접수가 재료 탭을 안 읽게). 탭 끝을 읽어 둔 때만 정확히 안다(아니면 캐시만 버림).
    if (mt.full || mt.tail >= MAT_TAIL_ROWS_) tcacheValueOnCommit_(TAB_MATERIALS_, MAT_CACHE_KEY_, latestFromRows_(mt));
  }

  var barter = null;
  if (matKnown) {
    barter = baseline
      ? judgeBarter_(mat, baseline, workDelta_(dayKey), s)
      : allNeed_('비교할 어제 재료 기록이 없어요. 오늘은 직접 확인해 주세요.');
  }

  var results = {};
  var it = openTable_(TAB_ITEMS_, false);
  itemRows_(it).forEach(function (x) {
    if (x.deleted || !x.item.autoKey) return;
    var key = x.item.autoKey;
    var r = null;
    if (key === 'mission:daily') r = missionResult_(rc.daily);
    else if (key === 'mission:weekly') r = missionResult_(rc.weekly);
    else if (hasOwn_(GROWTH_TARGETS_, key)) r = growthResult_(rc.growth, GROWTH_TARGETS_[key], x.item.cycle);
    else if (barter && hasOwn_(barter, key)) r = barter[key];
    if (r) results[x.item.id] = { item: x.item, r: r };
  });

  var updated = writeAutoChecks_(results, rc.at);
  var ok = rc.daily !== null || rc.weekly !== null || rc.growth !== null || rc.items !== null;
  return { ok: ok, at: rc.at, updated: updated, baseline: baseline ? baseline.type : null };
}

/** 자동 칸 쓰기. 같은 기간에 자동이 이미 '완료'면 그대로 둔다. 바꾼 줄 수를 돌려준다. */
function writeAutoChecks_(results, at) {
  var ids = Object.keys(results);
  if (!ids.length) return 0;
  var t = openTable_(TAB_CHECKS_, true);
  var add = [];
  var n = 0;
  ids.forEach(function (id) {
    var x = results[id];
    var key = periodKey_(x.item.cycle, at);
    var fields = { '자동상태': x.r.status, '자동진행도': x.r.progress || '', '자동메모': x.r.memo || '', '자동시각': kstText_(at) };
    var row = findCheckRow_(t, id, key);
    if (row) {
      if (get_(t, row, '자동상태').trim() === '완료') return;
      set_(t, row, fields);
      writeRow_(t, row);
    } else {
      fields['항목id'] = id;
      fields['기간키'] = key;
      add.push(fields);
    }
    n++;
  });
  appendRows_(t, add);
  return n;
}

// ---------- 미션·성장 가이드 ----------

function missionResult_(list) {
  if (!list || !list.length) return null;
  var done = list.filter(function (m) { return m.done; }).length;
  var left = list.filter(function (m) { return !m.done; });
  var memo = '';
  if (left.length) {
    memo = '남은 미션: ' + left.slice(0, 4).map(function (m) {
      return m.title + (m.cur !== null && m.goal !== null ? ' ' + m.cur + '/' + m.goal : '');
    }).join(', ') + (left.length > 4 ? ' 외 ' + (left.length - 4) + '개' : '');
  }
  return { status: done === list.length ? '완료' : '안 함', progress: done + '/' + list.length, memo: memo.slice(0, 200) };
}

function growthResult_(list, target, cycle) {
  if (!list) return null;
  var want = cycle === '매주' ? 'Weekly' : 'Daily';
  var g = null;
  for (var i = 0; i < list.length; i++) {
    if (list[i].target !== target) continue;
    if (!g || list[i].dayType === want) g = list[i];
  }
  if (!g || !g.unlocked || g.done === null) return null;
  return { status: g.done ? '완료' : '안 함', progress: g.remaining !== null && !g.done ? '남은 ' + g.remaining + '회' : '', memo: '' };
}

// ---------- 기준값 ----------

function matFromRow_(t, r) {
  var out = {};
  for (var i = 0; i < MAT_FIELDS_.length; i++) {
    var v = numOr_(get_(t, r, MAT_FIELDS_[i].h), null);
    if (v === null) return null;
    out[MAT_FIELDS_[i].k] = v;
  }
  return out;
}

/**
 * 게임일 dayKey의 기준값. 기준값 탭에 이미 정해 둔 게 있으면 그것,
 * 없으면 어제(직전 게임일) 마지막 재료 기록으로 정해서 기준값 탭에 남긴다.
 * 그 기록이 초기화 30분 전 안쪽이면 '05:40 기록', 아니면 '어제 마지막 확인'. 없으면 null.
 */
function dayBaseline_(dayKey, at) {
  var bt = openTable_(TAB_BASELINES_, true);
  for (var i = 0; i < bt.rows.length; i++) {
    var r = bt.rows[i];
    if (get_(bt, r, '기준종류').trim() === BASELINE_DAY_ && get_(bt, r, '기간키').trim() === dayKey) {
      var v = matFromRow_(bt, r);
      if (v) {
        v.type = get_(bt, r, '종류').trim();
        v.at = parseKst_(get_(bt, r, '시각').trim());
        return v;
      }
    }
  }
  var resetAt = dailyResetAt_(at);
  var prevKey = dayKey_(resetAt - 1);
  // 재료 줄은 시각 순으로 붙으므로 끝 200줄에 어제 마지막 기록이 들어 있다(오늘 줄이 200개를 넘지 않는 한)
  var mt = openTableTail_(TAB_MATERIALS_, 200);
  var best = null;
  var bestAt = -1;
  var bestVals = null;
  for (var j = 0; j < mt.rows.length; j++) {
    var m = mt.rows[j];
    if (get_(mt, m, '게임일').trim() !== prevKey) continue;
    var mAt = parseKst_(get_(mt, m, '시각').trim());
    var vals = matFromRow_(mt, m);
    if (mAt === null || !vals || mAt >= resetAt || mAt < bestAt) continue;
    best = m;
    bestAt = mAt;
    bestVals = vals;
  }
  if (!best) return null;
  var type = bestAt >= resetAt - BASELINE_0540_WINDOW_MS_ ? '05:40 기록' : '어제 마지막 확인';
  var row = { '기준종류': BASELINE_DAY_, '기간키': dayKey, '종류': type, '시각': kstText_(bestAt), '명령id': get_(mt, best, '명령id') };
  MAT_FIELDS_.forEach(function (f) { row[f.h] = bestVals[f.k]; });
  appendRows_(bt, [row]);
  bestVals.type = type;
  bestVals.at = bestAt;
  return bestVals;
}

/** 오늘 실행기가 한 채집·가공으로 생긴 재료 차이 합(기준값 탭 '작업' 줄, 3단계에서 쓴다) */
function workDelta_(dayKey) {
  var out = { logs: 0, hide: 0, fine: 0, plus: 0, gold: 0 };
  var bt = openTable_(TAB_BASELINES_, false);
  for (var i = 0; i < bt.rows.length; i++) {
    var r = bt.rows[i];
    if (get_(bt, r, '기준종류').trim() !== BASELINE_WORK_ || get_(bt, r, '기간키').trim() !== dayKey) continue;
    MAT_FIELDS_.forEach(function (f) { out[f.k] += numOr_(get_(bt, r, f.h), 0); });
  }
  return out;
}

// ---------- 물물교환·상점 판정 ----------

function need_(memo) {
  return { status: '검수 필요', progress: '', memo: memo };
}

function allNeed_(memo) {
  return {
    'barter:tracy_hide': need_(memo), 'barter:tracy_fine': need_(memo),
    'shop:malcolm_hide': need_(memo), 'shop:connor_fineplus': need_(memo)
  };
}

function signed_(n) {
  return (n > 0 ? '+' : (n < 0 ? '−' : '±')) + fmtNum_(Math.abs(n));
}

function fmtNum_(n) {
  return String(Math.round(n)).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
}

function countResult_(n, limit, memo) {
  return { status: n >= limit ? '완료' : '안 함', progress: n + '/' + limit, memo: memo };
}

/**
 * cur(지금) − base(기준값) − work(실행기 작업분) = 오늘 교환·구매로 생긴 차이로 보고 계산한다.
 *  트레이시 상급: 상급 생가죽 +b, 통나무 −b×tracyFineLogs
 *  트레이시 생가죽: 생가죽 +a, 통나무 −a×tracyHideLogs
 *  말콤: 생가죽 +malcolmQty, 골드 −malcolmGold
 *  코너: 상급 생가죽+ +connorQty, 골드 −connorGold
 */
function judgeBarter_(cur, base, work, s) {
  var d = {};
  MAT_FIELDS_.forEach(function (f) { d[f.k] = cur[f.k] - base[f.k] - work[f.k]; });
  var since = ' (기준: ' + base.type + (base.at ? ' ' + kstText_(base.at).slice(11, 16) : '') + ')';
  var out = {};

  // 트레이시 상급 생가죽
  var b = d.fine;
  var fineOk = b >= 0 && b <= s.tracyFineLimit;
  if (b < 0) out['barter:tracy_fine'] = need_('상급 생가죽이 ' + signed_(b) + '개예요. 다른 데 썼는지 확인해 주세요.' + since);
  else if (b > s.tracyFineLimit) out['barter:tracy_fine'] = need_('상급 생가죽이 하루 한도(' + s.tracyFineLimit + '회)보다 많이 늘었어요(' + signed_(b) + ').' + since);
  else out['barter:tracy_fine'] = countResult_(b, s.tracyFineLimit, '상급 생가죽 ' + signed_(b) + since);

  // 트레이시 생가죽 (통나무로 센다)
  var used = -d.logs;
  var restLogs = used - (fineOk ? b * s.tracyFineLogs : 0);
  var a = s.tracyHideLogs > 0 ? restLogs / s.tracyHideLogs : NaN;
  var hideOk = false;
  if (!fineOk) out['barter:tracy_hide'] = need_('상급 생가죽 계산이 안 맞아서 통나무로 셀 수 없어요.' + since);
  else if (d.logs > 0) out['barter:tracy_hide'] = need_('통나무가 ' + signed_(d.logs) + '개 늘었어요(채집 등). 직접 확인해 주세요.' + since);
  else if (restLogs < 0) out['barter:tracy_hide'] = need_('통나무 ' + signed_(d.logs) + '개가 상급 생가죽 교환(' + b + '회)에 쓴 양보다 적어요.' + since);
  else if (!(a >= 0 && Math.floor(a) === a)) out['barter:tracy_hide'] = need_('통나무 차이(' + signed_(d.logs) + ')가 교환 단위와 맞지 않아요.' + since);
  else if (a > s.tracyHideLimit) out['barter:tracy_hide'] = need_('통나무가 하루 한도보다 많이 줄었어요(' + signed_(d.logs) + ').' + since);
  else {
    hideOk = true;
    out['barter:tracy_hide'] = countResult_(a, s.tracyHideLimit, '통나무 ' + signed_(d.logs) + since);
  }

  // 말콤 생가죽 (트레이시 생가죽 몫을 뺀 나머지)
  var shopHide = hideOk ? d.hide - a : NaN;
  var malcolm = 0;
  if (!hideOk) out['shop:malcolm_hide'] = need_('트레이시 생가죽 계산이 안 맞아서 말콤 구매를 셀 수 없어요.' + since);
  else if (shopHide === 0) out['shop:malcolm_hide'] = { status: '안 함', progress: '0/' + s.malcolmQty, memo: '생가죽 ' + signed_(d.hide) + since };
  else if (shopHide === s.malcolmQty) malcolm = 1;
  else out['shop:malcolm_hide'] = need_('생가죽 차이(' + signed_(shopHide) + ')가 말콤 구매(' + s.malcolmQty + '개)와 맞지 않아요.' + since);

  // 코너 상급 생가죽+
  var connor = 0;
  if (d.plus === 0) out['shop:connor_fineplus'] = { status: '안 함', progress: '0/' + s.connorQty, memo: '상급 생가죽+ ±0' + since };
  else if (d.plus === s.connorQty) connor = 1;
  else out['shop:connor_fineplus'] = need_('상급 생가죽+ 차이(' + signed_(d.plus) + ')가 코너 구매(' + s.connorQty + '개)와 맞지 않아요.' + since);

  // 골드 검산 (산 것으로 보이는 것만)
  if (malcolm || connor) {
    var expected = -(malcolm * s.malcolmGold + connor * s.connorGold);
    var gap = Math.abs(d.gold - expected);
    var goldOk = gap <= s.goldTolerance;
    var goldMemo = '골드 ' + signed_(d.gold) + ' (예상 ' + signed_(expected) + ')';
    if (malcolm) {
      out['shop:malcolm_hide'] = goldOk
        ? { status: '완료', progress: s.malcolmQty + '/' + s.malcolmQty, memo: '생가죽 +' + s.malcolmQty + ', ' + goldMemo + since }
        : need_('생가죽은 ' + s.malcolmQty + '개 늘었는데 ' + goldMemo + '가 ' + fmtNum_(gap) + ' 달라요.' + since);
    }
    if (connor) {
      out['shop:connor_fineplus'] = goldOk
        ? { status: '완료', progress: s.connorQty + '/' + s.connorQty, memo: '상급 생가죽+ +' + s.connorQty + ', ' + goldMemo + since }
        : need_('상급 생가죽+는 ' + s.connorQty + '개 늘었는데 ' + goldMemo + '가 ' + fmtNum_(gap) + ' 달라요.' + since);
    }
  }
  return out;
}
