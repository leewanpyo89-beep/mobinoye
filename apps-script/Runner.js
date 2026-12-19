// 집 PC 실행기(runner/)가 쓰는 요청: runnerSync, runnerProgress, runnerResult, runnerEnqueueAuto
// - 실행기는 30초마다 runnerSync로 상태를 보고하고, 놀고 있으면 다음 지시를 하나 가져간다.
// - 지시 순서: 퇴근 > 점호 > 수거·채집·자유 > 노동, 같은 순위면 먼저 들어온 것.
// - 점호 결과(rollCall)는 Judge.js가 체크·재료·기준값으로 바꾼다.

var RUNNER_KIND_RANK_ = { '퇴근': 0, '야근': 0, '팝업확인': 0, '점호': 1, '수거': 2, '채집': 2, '자유': 2, '노동': 3, '준비': 3 };
var RUNNER_RESULT_MAX_ = 500;
var RUNNER_PROGRESS_MAX_ = 60;
var RUNNER_ERROR_MAX_ = 200;

/** 실행기가 보낸 상태 → PC상태 탭 값 (모르는 값은 빈칸/알 수 없음) */
function runnerStatusFields_(b, now) {
  var st = isPlainObject_(b.status) ? b.status : {};
  var game = st.gameRunning === true ? 'true' : (st.gameRunning === false ? 'false' : '');
  var connector = CONNECTORS_.indexOf(st.connector) >= 0 ? st.connector : '알 수 없음';
  var popup = typeof st.popupMinutes === 'number' && isFinite(st.popupMinutes)
    ? String(Math.max(0, Math.min(10000, Math.round(st.popupMinutes)))) : '';
  var started = typeof b.startedAt === 'number' && isFinite(b.startedAt) ? kstText_(b.startedAt) : '';
  var out = {
    '마지막보고': kstText_(now),
    '게임실행': game,
    '커넥터상태': connector,
    '진행도': textArg_(typeof st.progress === 'string' ? st.progress.slice(0, RUNNER_PROGRESS_MAX_) : '', '진행도', RUNNER_PROGRESS_MAX_),
    '감독관확인까지분': popup,
    '실행기시작': started,
    '실행기id': idArg_(b.runnerId, 'runnerId'),
    '마지막오류': textArg_(typeof st.lastError === 'string' ? st.lastError.slice(0, RUNNER_ERROR_MAX_) : '', '마지막오류', RUNNER_ERROR_MAX_)
  };
  // 커넥터로 못 만드는 요리(노동 중 Claude가 알려 줌). 보낸 때만 바꾼다.
  if (Array.isArray(st.manualCook)) {
    out['직접요리'] = st.manualCook.filter(function (x) { return typeof x === 'string'; })
      .map(function (x) { return x.replace(/[,\u0000-\u001F\u007F]/g, ' ').trim().slice(0, 30); })
      .filter(Boolean).slice(0, 10).join(', ');
  }
  // 노동 할 일: 지금 하는 일 → 다음 할 일, 막힌 일(이유). 보낸 때만 바꾼다.
  if (typeof st.planNow === 'string') out['지금할일'] = runnerLine_(st.planNow, 60);
  if (typeof st.planNext === 'string') out['다음할일'] = runnerLine_(st.planNext, 60);
  if (Array.isArray(st.blocked)) {
    out['막힌일'] = st.blocked.filter(function (x) { return typeof x === 'string'; })
      .map(function (x) { return runnerLine_(x, 60); }).filter(Boolean).slice(0, 5).join('\n');
  }
  // 사다 주세요(채집·가공·제작으로 못 구하는 교환 재료, 이번 주 필요 수와 가방). 보낸 때만 바꾼다.
  if (Array.isArray(st.buy)) out['사다주세요'] = JSON.stringify(cleanBuyRows_(st.buy));
  // 가공 시설(공방) 줄: 노동이 계산한 시설별 상태. 보낸 때만 바꾼다.
  var ws = workshopFields_(st);
  for (var wk in ws) if (hasOwn_(ws, wk)) out[wk] = ws[wk];
  // 가공템 개수·오늘 늘어난 수·가방 %(앱 첫 화면). 보낸 때만 바꾼다.
  if (hasOwn_(st, 'stock')) {
    var stock = cleanStock_(st.stock);
    if (stock) out['가공템'] = JSON.stringify(stock);
  }
  // 사람이 게임에서 넣을 큰 묶음(목재 50개짜리, 없으면 빈 목록). 보낸 때만 바꾼다.
  if (Array.isArray(st.handPut)) out['직접넣기'] = JSON.stringify(cleanHandPut_(st.handPut));
  // 노동 상태(실행·쉼·팝업, 노동이 꺼져 있으면 null). 보낸 때만 바꾼다.
  if (hasOwn_(st, 'labor')) out['노동상태'] = laborStateText_(st.labor);
  return out;
}

/** 실행기가 보낸 노동 상태 → PC상태 '노동상태' 글자(JSON, 꺼짐·틀리면 빈칸) */
function laborStateText_(v) {
  var ls = cleanLaborState_(v);
  return ls ? JSON.stringify(ls) : '';
}

/** 한 줄 글: 제어 문자는 띄어쓰기로, 길이 제한 */
function runnerLine_(s, max) {
  return s.replace(/[\u0000-\u001F\u007F]/g, ' ').trim().slice(0, max);
}

/**
 * PC상태 탭의 키 여러 개: 메모리(이 요청에서 읽은 표)에 먼저 반영하고, 시트 쓰기는 돌려준 함수로 한다.
 * 다른 표를 다 읽은 뒤에 쓰면 빠르다. 없는 키는 줄을 붙인다.
 */
function stagePcFields_(fields) {
  var t = openTable_(TAB_PC_, true);
  var rows = keyRows_(t);
  var add = [];
  var changed = false;
  for (var k in fields) {
    if (!hasOwn_(fields, k)) continue;
    if (hasOwn_(rows, k)) {
      set_(t, rows[k], { '값': fields[k] });
      changed = true;
    } else {
      add.push({ '키': k, '값': fields[k] });
    }
  }
  return function () {
    if (changed) writeColumn_(t, '값');
    appendRows_(t, add);
  };
}

/** PC상태 탭의 키 여러 개를 바로 쓴다. */
function writePcFields_(fields) {
  stagePcFields_(fields)();
}

/** 대기 중인 지시 가운데 다음에 할 것 (없으면 null) */
function nextWaitingRow_(t) {
  var best = null;
  var bestKey = null;
  for (var i = 0; i < t.rows.length; i++) {
    var r = t.rows[i];
    if (!get_(t, r, 'id').trim() || get_(t, r, '상태').trim() !== '대기') continue;
    var kind = get_(t, r, '종류').trim();
    var rank = hasOwn_(RUNNER_KIND_RANK_, kind) ? RUNNER_KIND_RANK_[kind] : 2;
    var key = [rank, parseKst_(get_(t, r, '만든시각')) || 0, r.row];
    if (!best || key[0] < bestKey[0] || (key[0] === bestKey[0] && (key[1] < bestKey[1] ||
        (key[1] === bestKey[1] && key[2] < bestKey[2])))) {
      best = r;
      bestKey = key;
    }
  }
  return best;
}

/**
 * runnerSync: 상태 보고(+ claim이면 다음 지시 가져가기)
 * claim=true는 실행기가 놀고 있다는 뜻이라, 아직 '진행'인 지시는 결과를 못 받은 것으로 보고 실패 처리한다.
 */
function runnerSync_(b) {
  var now = now_();
  // holding: 실행기가 아직 붙잡고 있는 지시 id(노동은 묶음 사이에 다른 지시를 먼저 하므로 claim=true여도 실패로 닫지 않음)
  var fields = runnerStatusFields_(b, now);
  var claim = b.claim === true;
  var command = null;

  var holding = Array.isArray(b.holding) ? b.holding.filter(function (x) { return typeof x === 'string'; }).slice(0, 5) : [];
  var memos = null;
  // 읽기를 먼저 다 하고(명령·설정·PC상태, 필요하면 준비물·메모) 쓰기는 끝에 몰아서 한다.
  var t = openTable_(TAB_COMMANDS_, true);
  var settings = readSettings_();
  var dirty = [];

  if (claim) {
    for (var i = 0; i < t.rows.length; i++) {
      var r = t.rows[i];
      if (holding.indexOf(get_(t, r, 'id').trim()) >= 0) continue; // 실행기가 이어서 하는 중(노동)
      if (get_(t, r, 'id').trim() && get_(t, r, '상태').trim() === '진행') {
        set_(t, r, { '상태': '실패', '결과': '실패: 실행기가 결과를 보내지 못했어요. 다시 지시해 주세요.', '끝난시각': kstText_(now) });
        dirty.push(r);
      }
    }
    var next = nextWaitingRow_(t);
    if (next) {
      set_(t, next, { '상태': '진행', '시작시각': kstText_(now), '진행도': '', '결과': '' });
      dirty.push(next);
      command = commandFromRow_(t, next);
      fields['현재작업id'] = command.id;
      fields['진행도'] = '';
      if (command.kind === '노동' || command.kind === '준비' || command.kind === '자유') memos = recentMemos_(40);
    } else {
      fields['현재작업id'] = holding.length ? holding[0] : '';
    }
  } else {
    var cur = typeof b.status === 'object' && b.status && typeof b.status.currentCmdId === 'string' ? b.status.currentCmdId : '';
    fields['현재작업id'] = /^[A-Za-z0-9_-]{0,64}$/.test(cur) ? cur : '';
  }
  var commitPc = stagePcFields_(fields);
  var flag = waitingFlag_(t);
  var stopWaiting = flag === 'stop';
  // 점호·노동·교환 준비·야근·명령창에는 교환 준비물(이름·필요 수)을 같이 준다
  // (점호는 가방 개수를 읽을 이름, 노동·야근은 준비 목표, 명령창은 '노동 계획' 미리보기)
  var prep = null;
  if ((command && (command.kind === '점호' || command.kind === '노동' || command.kind === '준비' || command.kind === '야근' || command.kind === '자유')) || holding.length) {
    var p = currentPrep_(null, now);
    // need의 weekly: 그중 매주 항목 몫(실행기는 주간 마감 24시간 전부터만 이 몫을 구함)
    prep = { names: p.names, need: p.rows.map(function (r) { var w = p.weekly && p.weekly[r.name]; return w ? { name: r.name, need: r.need, weekly: w } : { name: r.name, need: r.need }; }), week: p.week };
  }
  // 쓰기는 여기서 한 번에
  dirty.forEach(function (row) { writeRow_(t, row); });
  commitPc();
  runnerFlagPut_(flag);
  return { command: command, settings: settings, serverNow: now, stopWaiting: stopWaiting, memos: memos, prep: prep };
}

/**
 * runnerProgress: 진행 중인 지시의 진행도 (예 '경갑 12/30').
 * 노동은 상태가 바뀔 때(묶음 시작·줄마다·쉼·팝업 대기) labor·planNow·planNext도 같이 보낸다(보낸 것만 바꿈).
 * workshop·workshopAt: 가공을 넣거나 받은 바로 뒤의 시설 상태(묶음이 끝나기를 안 기다림).
 */
function runnerProgress_(b) {
  var id = idArg_(b.id, 'id');
  var progress = textArg_(typeof b.progress === 'string' ? b.progress.slice(0, RUNNER_PROGRESS_MAX_) : b.progress, '진행도', RUNNER_PROGRESS_MAX_);
  var t = openTable_(TAB_COMMANDS_, false);
  var fields = { '진행도': progress, '마지막보고': kstText_(now_()) };
  if (hasOwn_(b, 'labor')) fields['노동상태'] = laborStateText_(b.labor);
  if (typeof b.planNow === 'string') fields['지금할일'] = runnerLine_(b.planNow, 60);
  if (typeof b.planNext === 'string') fields['다음할일'] = runnerLine_(b.planNext, 60);
  var ws = workshopFields_(b);
  for (var wk in ws) if (hasOwn_(ws, wk)) fields[wk] = ws[wk];
  var commitPc = stagePcFields_(fields); // 읽기 먼저
  var r = t.sheet ? findCommandRow_(t, id) : null;
  if (r && get_(t, r, '상태').trim() === '진행') {
    set_(t, r, { '진행도': progress });
    writeRow_(t, r);
  }
  commitPc();
  return { command: r ? commandFromRow_(t, r) : null };
}

/**
 * runnerResult: 지시 하나의 끝(완료/실패) + 점호 자료
 * 지시 줄이 없거나 이미 끝났어도 점호 자료는 반영한다(읽은 값 자체는 맞으므로).
 */
function runnerResult_(b) {
  var id = idArg_(b.id, 'id');
  var status = oneOfArg_(b.status, ['완료', '실패'], '상태');
  var result = textArg_(typeof b.result === 'string' ? b.result.slice(0, RUNNER_RESULT_MAX_) : '', '결과', RUNNER_RESULT_MAX_, { multiline: true });
  var now = now_();

  // 쓰기 전에 쓸 표를 먼저 읽어 둔다(점호 자료가 있으면 판정에 쓰는 표까지)
  var t = openTable_(TAB_COMMANDS_, false);
  openTable_(TAB_PC_, true);
  var applied = null;
  if (b.rollCall !== undefined && b.rollCall !== null) {
    [TAB_SETTINGS_, TAB_ITEMS_, TAB_CHECKS_, TAB_BASELINES_].forEach(function (name) { openTable_(name, false); });
    applied = applyRollCall_(b.rollCall, id, now);
  }

  var r = t.sheet ? findCommandRow_(t, id) : null;
  var kind = '';
  if (r) {
    kind = get_(t, r, '종류').trim();
    if (get_(t, r, '상태').trim() === '진행') {
      set_(t, r, { '상태': status, '결과': result, '끝난시각': kstText_(now) });
      writeRow_(t, r);
    }
  }

  var pc = { '현재작업id': '', '진행도': '', '마지막보고': kstText_(now) };
  if (kind === '점호' || applied) pc['마지막점호'] = kstText_(now);
  if (applied && applied.ok) pc['마지막점호성공'] = kstText_(applied.at);
  writePcFields_(pc);
  return { command: r ? commandFromRow_(t, r) : null, applied: applied };
}

/** runnerEnqueueAuto: 자동 점호 넣기(3단계에서 실행기가 1시간마다·05:40에 부른다). 대기·진행 중인 점호가 있으면 넣지 않는다. */
function runnerEnqueueAuto_(b) {
  var id = idArg_(b.id, 'id');
  if (id.length < 8) throw badRequest_('id 형식이 잘못됐어요.');
  var t = openTable_(TAB_COMMANDS_, true);
  var same = findCommandRow_(t, id);
  if (same) return { command: commandFromRow_(t, same), added: false };
  for (var i = 0; i < t.rows.length; i++) {
    var r = t.rows[i];
    var st = get_(t, r, '상태').trim();
    if (get_(t, r, '종류').trim() === '점호' && (st === '대기' || st === '진행') && get_(t, r, 'id').trim()) {
      return { command: commandFromRow_(t, r), added: false };
    }
  }
  var now = now_();
  var added = appendRows_(t, [{
    'id': id, '내용': '점호', '종류': '점호', '출처': '자동', '상태': '대기',
    '결과': '', '진행도': '', '만든시각': kstText_(now), '시작시각': '', '끝난시각': ''
  }])[0];
  return { command: commandFromRow_(t, added), added: true };
}

/** 시각 인자: 숫자가 아니거나 서버 시각과 하루 넘게 다르면 서버 시각 */
function runnerTime_(v, now) {
  return typeof v === 'number' && isFinite(v) && Math.abs(v - now) < 86400000 ? v : now;
}

/**
 * runnerWork: 실행기가 한 채집·가공·제작으로 생긴 재료 변화를 기준값 탭('작업')에 남긴다.
 * 인자: id(지시), kind, startedAt, endedAt, 그리고
 *  - change: { items: {이름: 변화}, gold } 실행기 명령이 바꾼 양(노동: 쉬는 시간·팝업 대기에 직접 한 교환이 섞이지 않게), 또는
 *  - before/after: { items: {이름: 개수}, gold } 작업 전후 차이(명령창 채집·수거)
 *  - cur?: { items, gold } 묶음 끝에 읽은 재료, missions?: { daily, weekly, growth } 노동이 읽은 미션 → 바로 판정(Judge.js judgeLive_)
 * 물물교환 판정에서 이 변화를 빼고 계산한다(Judge.js workDelta_).
 */
function runnerWork_(b) {
  var id = idArg_(b.id, 'id');
  var kind = textArg_(typeof b.kind === 'string' ? b.kind.slice(0, 20) : '', '종류', 20);
  var now = now_();
  var start = runnerTime_(b.startedAt, now);
  var end = runnerTime_(b.endedAt, now);
  var s = readSettings_();
  var delta = null;
  if (isPlainObject_(b.change)) {
    // 실행기 명령이 바꾼 양(이름별 변화 + 골드): 가공 넣기 재료, 받기·제작 결과, 제작 재료, 채집 개수
    var ch = rcItems_(b.change.items) || {};
    var g = rcNum_(b.change.gold);
    delta = pickMaterials_({ items: ch, gold: g === null ? 0 : g }, s);
  } else {
    var snap = function (x) {
      if (!isPlainObject_(x)) return null;
      var m = pickMaterials_({ items: rcItems_(x.items), gold: rcNum_(x.gold) }, s);
      return MAT_FIELDS_.every(function (f) { return m[f.k] !== null; }) ? m : null;
    };
    var before = snap(b.before);
    var after = snap(b.after);
    if (before && after) {
      delta = {};
      MAT_FIELDS_.forEach(function (f) { delta[f.k] = after[f.k] - before[f.k]; });
    }
  }
  var recorded = false;
  if (delta && MAT_FIELDS_.some(function (f) { return delta[f.k] !== 0; })) {
    var row = { '기준종류': BASELINE_WORK_, '기간키': dayKey_(end), '종류': kind, '시각': kstText_(end), '명령id': id, '시작시각': kstText_(start), '끝시각': kstText_(end) };
    MAT_FIELDS_.forEach(function (f) { row[f.h] = delta[f.k]; });
    appendRows_(openAppend_(TAB_BASELINES_), [row]); // 기준값 탭은 작업분으로 계속 길어지므로 머리글만 읽고 붙인다
    recorded = true;
  }
  // 묶음 끝에 읽은 재료(cur)·미션(missions)이 있으면 점호를 기다리지 않고 바로 판정(작업분을 남긴 뒤라 이번 묶음 몫도 빠짐)
  var judged = judgeLive_(b, s, end);
  return { recorded: recorded, delta: delta, judged: judged };
}

/** runnerMemo: 노동 중 Claude가 남긴 메모(실측값 등)를 메모 탭에 쌓는다. 같은 내용은 한 번만. */
function runnerMemo_(b) {
  var id = idArg_(b.id, 'id');
  var list = Array.isArray(b.memos) ? b.memos.slice(0, 10) : [];
  var t = openTable_(TAB_MEMOS_, true);
  var have = {};
  for (var i = Math.max(0, t.rows.length - 300); i < t.rows.length; i++) have[get_(t, t.rows[i], '내용').trim()] = true;
  var now = kstText_(now_());
  var add = [];
  list.forEach(function (m) {
    if (typeof m !== 'string') return;
    var text = m.replace(/[\u0000-\u001F\u007F]/g, ' ').trim().slice(0, 200);
    if (!text || hasOwn_(have, text)) return;
    have[text] = true;
    add.push({ '시각': now, '명령id': id, '내용': text, '사용': '' });
  });
  appendRows_(t, add);
  return { added: add.length };
}

/** 아직 CLAUDE.md에 합치지 않은(사용 칸이 빈) 최근 메모 n개, 오래된 것부터 */
function recentMemos_(n) {
  var t = openTable_(TAB_MEMOS_, false);
  var out = [];
  for (var i = t.rows.length - 1; i >= 0 && out.length < n; i--) {
    var r = t.rows[i];
    var text = get_(t, r, '내용').trim();
    if (text && !get_(t, r, '사용').trim()) out.push(text);
  }
  return out.reverse();
}

// ---------- 가벼운 확인(runnerPoll) ----------
// 실행기는 5초마다(앱이 열려 있으면 1.5초마다) runnerPoll로 '대기 지시가 생겼는지'만 본다(시트를 안 읽고 CacheService만).
// 표시: 'stop'(퇴근 대기) > 'wait'(다른 대기) > 'none'. 지시를 넣을 때 올리고, runnerSync가 시트로 다시 맞춘다.
var RUNNER_FLAG_KEY_ = 'mbny.runner.flag';
var RUNNER_FLAG_TTL_SEC_ = 21600;

function waitingFlag_(t) {
  var flag = 'none';
  for (var i = 0; i < t.rows.length; i++) {
    var r = t.rows[i];
    if (get_(t, r, '상태').trim() !== '대기' || !get_(t, r, 'id').trim()) continue;
    var k = get_(t, r, '종류').trim();
    if (k === '퇴근' || k === '야근') return 'stop'; // 야근도 하던 노동을 멈추고 시작
    flag = 'wait';
  }
  return flag;
}

function runnerFlagPut_(flag) {
  try {
    CacheService.getScriptCache().put(RUNNER_FLAG_KEY_, flag, RUNNER_FLAG_TTL_SEC_);
  } catch (e) {
    // 캐시가 안 되면 실행기는 30초마다 하는 전체 확인으로 받는다
  }
}

function runnerFlagRaise_(isStop) {
  try {
    var c = CacheService.getScriptCache();
    if (isStop || c.get(RUNNER_FLAG_KEY_) !== 'stop') c.put(RUNNER_FLAG_KEY_, isStop ? 'stop' : 'wait', RUNNER_FLAG_TTL_SEC_);
  } catch (e) {
    // 위와 같음
  }
}

// 앱이 열려 있는지: 대시보드를 읽거나 지시를 넣으면 2분 동안 '열림'. 실행기는 이때 더 자주(1.5초) 확인한다.
var APP_SEEN_KEY_ = 'mbny.app.seen';
var APP_SEEN_TTL_SEC_ = 120;

// 노동 중에 [노동]을 또 누름(서버가 바로 '이미 노동 중'으로 끝냄): 실행기가 쉬거나 팝업 대기 중이면 바로 다시 해 보라는 표시.
// runnerPoll이 한 번 돌려주고 지운다.
var RUNNER_WAKE_KEY_ = 'mbny.runner.wake';
var RUNNER_WAKE_TTL_SEC_ = 600;

function runnerWakePut_() {
  try {
    CacheService.getScriptCache().put(RUNNER_WAKE_KEY_, '1', RUNNER_WAKE_TTL_SEC_);
  } catch (e) {
    // 캐시가 안 되면 깨우지 않음(쉬는 시간이 끝나면 어차피 다시 봄)
  }
}

function runnerWakeTake_() {
  try {
    var c = CacheService.getScriptCache();
    if (c.get(RUNNER_WAKE_KEY_) !== '1') return false;
    c.remove(RUNNER_WAKE_KEY_);
    return true;
  } catch (e) {
    return false;
  }
}

function appSeenPut_() {
  try {
    CacheService.getScriptCache().put(APP_SEEN_KEY_, '1', APP_SEEN_TTL_SEC_);
  } catch (e) {
    // 캐시가 안 되면 실행기는 보통 간격(5초)으로 확인
  }
}

function appSeen_() {
  try {
    return CacheService.getScriptCache().get(APP_SEEN_KEY_) === '1';
  } catch (e) {
    return false;
  }
}

/**
 * runnerPoll: { waiting, stopWaiting, appActive, wake, sync? } (캐시에 없으면 시트를 읽어 셈, 이때는 캐시에 안 씀)
 * wake: 노동 중에 [노동]을 또 눌렀음(한 번만 true)
 * 실행기가 runnerSync 인자와 claim=true를 같이 보내면, 대기 지시가 있을 때 여기서 바로 접수까지 한다
 * (sync = runnerSync 결과). 대기 지시가 없으면 잠금 없이 캐시만 보고 끝난다. 요청 왕복이 한 번 줄어든다.
 */
function runnerPoll_(b) {
  var flag = null;
  try {
    flag = CacheService.getScriptCache().get(RUNNER_FLAG_KEY_);
  } catch (e) {
    flag = null;
  }
  if (flag !== 'none' && flag !== 'wait' && flag !== 'stop') flag = waitingFlag_(openTable_(TAB_COMMANDS_, false));
  var out = { waiting: flag !== 'none', stopWaiting: flag === 'stop', appActive: appSeen_(), wake: runnerWakeTake_() };
  if (out.waiting && b && b.claim === true) out.sync = withLock_(function () { return runnerSync_(b); });
  return out;
}
