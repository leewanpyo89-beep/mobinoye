// 집 PC 실행기(runner/)가 쓰는 요청: runnerSync, runnerProgress, runnerResult, runnerEnqueueAuto
// - 실행기는 30초마다 runnerSync로 상태를 보고하고, 놀고 있으면 다음 지시를 하나 가져간다.
// - 지시 순서: 퇴근 > 점호 > 수거·채집·자유 > 노동, 같은 순위면 먼저 들어온 것.
// - 점호 결과(rollCall)는 Judge.js가 체크·재료·기준값으로 바꾼다.

var RUNNER_KIND_RANK_ = { '퇴근': 0, '점호': 1, '수거': 2, '채집': 2, '자유': 2, '노동': 3 };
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
  return {
    '마지막보고': kstText_(now),
    '게임실행': game,
    '커넥터상태': connector,
    '진행도': textArg_(typeof st.progress === 'string' ? st.progress.slice(0, RUNNER_PROGRESS_MAX_) : '', '진행도', RUNNER_PROGRESS_MAX_),
    '감독관확인까지분': popup,
    '실행기시작': started,
    '실행기id': idArg_(b.runnerId, 'runnerId'),
    '마지막오류': textArg_(typeof st.lastError === 'string' ? st.lastError.slice(0, RUNNER_ERROR_MAX_) : '', '마지막오류', RUNNER_ERROR_MAX_)
  };
}

/** PC상태 탭의 키 여러 개를 한 번에 쓴다(없는 키는 줄을 붙인다). */
function writePcFields_(fields) {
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
  if (changed) writeColumn_(t, '값');
  appendRows_(t, add);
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
  var fields = runnerStatusFields_(b, now);
  var claim = b.claim === true;
  var command = null;

  if (claim) {
    var t = openTable_(TAB_COMMANDS_, true);
    for (var i = 0; i < t.rows.length; i++) {
      var r = t.rows[i];
      if (get_(t, r, 'id').trim() && get_(t, r, '상태').trim() === '진행') {
        set_(t, r, { '상태': '실패', '결과': '실패: 실행기가 결과를 보내지 못했어요. 다시 지시해 주세요.', '끝난시각': kstText_(now) });
        writeRow_(t, r);
      }
    }
    var next = nextWaitingRow_(t);
    if (next) {
      set_(t, next, { '상태': '진행', '시작시각': kstText_(now), '진행도': '', '결과': '' });
      writeRow_(t, next);
      command = commandFromRow_(t, next);
      fields['현재작업id'] = command.id;
      fields['진행도'] = '';
    } else {
      fields['현재작업id'] = '';
    }
  } else {
    var cur = typeof b.status === 'object' && b.status && typeof b.status.currentCmdId === 'string' ? b.status.currentCmdId : '';
    fields['현재작업id'] = /^[A-Za-z0-9_-]{0,64}$/.test(cur) ? cur : '';
  }
  writePcFields_(fields);
  return { command: command, settings: readSettings_(), serverNow: now };
}

/** runnerProgress: 진행 중인 지시의 진행도 (예 '경갑 12/30') */
function runnerProgress_(b) {
  var id = idArg_(b.id, 'id');
  var progress = textArg_(typeof b.progress === 'string' ? b.progress.slice(0, RUNNER_PROGRESS_MAX_) : b.progress, '진행도', RUNNER_PROGRESS_MAX_);
  var t = openTable_(TAB_COMMANDS_, false);
  var r = t.sheet ? findCommandRow_(t, id) : null;
  if (r && get_(t, r, '상태').trim() === '진행') {
    set_(t, r, { '진행도': progress });
    writeRow_(t, r);
  }
  writePcFields_({ '진행도': progress, '마지막보고': kstText_(now_()) });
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

  var applied = null;
  if (b.rollCall !== undefined && b.rollCall !== null) {
    applied = applyRollCall_(b.rollCall, id, now);
  }

  var t = openTable_(TAB_COMMANDS_, false);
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
