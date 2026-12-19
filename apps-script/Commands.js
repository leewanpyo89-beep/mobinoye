// 명령(집 PC에 맡기는 지시) 대기열
// - 화면은 '대기'로 넣고, 대기일 때만 취소할 수 있다. 실행·결과는 실행기(2단계)가 쓴다.
// - 끝난시각(없으면 만든시각)이 7일 지난 줄은 하루 한 번 지운다(command 처리 때 확인).
// - 퇴근·야근을 넣으면 대기 중인 노동·채집·교환 준비는 취소된다.
// - 노동이 이미 켜져 있고 실행기가 응답 중이면 [노동]·[교환]은 대기열에 넣지 않고 바로 '이미 노동 중'으로 끝낸다
//   (노동 묶음이 도는 몇 분 동안 '대기 중'으로 남지 않게). 쉬거나 팝업 대기 중이면 실행기를 깨운다(runnerPoll의 wake).

var CMD_KINDS_ = ['점호', '노동', '퇴근', '수거', '채집', '자유', '준비', '팝업확인', '야근'];
var CMD_SOURCES_ = ['버튼', '명령창', '자동'];
var CMD_STATUSES_ = ['대기', '진행', '완료', '실패', '취소'];
var CMD_DEDUPE_KINDS_ = ['점호', '수거', '팝업확인'];
var CMD_TEXT_MAX_ = 500;
var CMD_RECENT_ = 30;
var CMD_KEEP_MS_ = 7 * 86400000;
var PROP_CMD_CLEANUP_DAY_ = 'CMD_CLEANUP_DAY';
var CMD_LABOR_KINDS_ = ['노동', '준비', '야근'];
var RUNNER_ALIVE_MS_ = 3 * 60000; // 화면의 '결근' 기준과 같음

/** 시트 줄 → Command */
function commandFromRow_(t, r) {
  var kind = get_(t, r, '종류').trim();
  var source = get_(t, r, '출처').trim();
  var status = get_(t, r, '상태').trim();
  return {
    id: get_(t, r, 'id').trim(),
    text: get_(t, r, '내용'),
    kind: CMD_KINDS_.indexOf(kind) >= 0 ? kind : '자유',
    source: CMD_SOURCES_.indexOf(source) >= 0 ? source : '버튼',
    status: CMD_STATUSES_.indexOf(status) >= 0 ? status : '대기',
    result: get_(t, r, '결과'),
    progress: get_(t, r, '진행도'),
    createdAt: parseKst_(get_(t, r, '만든시각')) || 0,
    startedAt: parseKst_(get_(t, r, '시작시각')),
    endedAt: parseKst_(get_(t, r, '끝난시각'))
  };
}

function findCommandRow_(t, id) {
  for (var i = 0; i < t.rows.length; i++) {
    if (get_(t, t.rows[i], 'id').trim() === id) return t.rows[i];
  }
  return null;
}

/** 화면용: 최근 30개, 만든시각 오름차순 */
function recentCommands_() {
  var t = openTable_(TAB_COMMANDS_, false);
  var list = [];
  for (var i = 0; i < t.rows.length; i++) {
    if (!get_(t, t.rows[i], 'id').trim()) continue;
    list.push({ c: commandFromRow_(t, t.rows[i]), row: t.rows[i].row });
  }
  list.sort(function (a, b) { return a.c.createdAt - b.c.createdAt || a.row - b.row; });
  return list.slice(Math.max(0, list.length - CMD_RECENT_)).map(function (x) { return x.c; });
}

/** command: 대기열에 추가. 같은 id·대기 중인 점호/수거는 새로 만들지 않고 돌려준다. */
function commandAction_(b) {
  var id = idArg_(b.id, 'id');
  if (id.length < 8) throw badRequest_('id 형식이 잘못됐어요.');
  var kind = oneOfArg_(b.kind, CMD_KINDS_, '종류');
  var source = oneOfArg_(b.source, CMD_SOURCES_, '출처');
  var text = textArg_(b.text, '내용', CMD_TEXT_MAX_, { multiline: true });
  if (!text) {
    if (kind === '자유') throw badRequest_('내용 칸이 비어 있어요.');
    text = kind;
  }

  var now = now_();
  cleanupCommandsOnceADay_(now);

  var t = openTable_(TAB_COMMANDS_, true);
  var same = findCommandRow_(t, id);
  if (same) return { command: commandFromRow_(t, same) };

  if (CMD_DEDUPE_KINDS_.indexOf(kind) >= 0) {
    for (var i = 0; i < t.rows.length; i++) {
      var r = t.rows[i];
      if (get_(t, r, '종류').trim() === kind && get_(t, r, '상태').trim() === '대기' && get_(t, r, 'id').trim()) {
        return { command: commandFromRow_(t, r) };
      }
    }
  }

  // 노동이 이미 켜져 있으면 바로 끝냄(대기열에 안 넣음)
  var already = laborAlready_(t, kind, now);
  if (already) {
    var done = appendRows_(t, [{
      'id': id, '내용': text, '종류': kind, '출처': source, '상태': '완료',
      '결과': already.text, '진행도': '', '만든시각': kstText_(now), '시작시각': kstText_(now), '끝난시각': kstText_(now)
    }])[0];
    if (already.wake) runnerWakePut_();
    appSeenPut_();
    return { command: commandFromRow_(t, done) };
  }

  // 퇴근·야근: 아직 시작 안 한 노동·채집 지시는 취소한다(점호·수거·명령창은 그대로).
  if (kind === '퇴근' || kind === '야근') {
    for (var j = 0; j < t.rows.length; j++) {
      var w = t.rows[j];
      var wk = get_(t, w, '종류').trim();
      if ((wk === '노동' || wk === '채집' || wk === '준비') && get_(t, w, '상태').trim() === '대기' && get_(t, w, 'id').trim()) {
        set_(t, w, { '상태': '취소', '결과': kind + '으로 취소됐어요.', '끝난시각': kstText_(now) });
        writeRow_(t, w);
      }
    }
  }

  var added = appendRows_(t, [{
    'id': id, '내용': text, '종류': kind, '출처': source, '상태': '대기',
    '결과': '', '진행도': '', '만든시각': kstText_(now), '시작시각': '', '끝난시각': ''
  }])[0];
  runnerFlagRaise_(kind === '퇴근' || kind === '야근');
  appSeenPut_();
  return { command: commandFromRow_(t, added) };
}

/**
 * [노동]·[교환]인데 노동(노동·교환 준비·야근)이 이미 진행 중이고 실행기가 3분 안에 응답했으면 { text, wake }, 아니면 null.
 * 교환 준비 중에 [노동]은 실행기가 노동으로 바꿔야 해서 그대로 대기열에 넣는다. 실행기가 꺼져 있으면 대기열에(다시 켜지면 새로 시작).
 */
function laborAlready_(t, kind, now) {
  if (kind !== '노동' && kind !== '준비') return null;
  var on = '';
  for (var i = 0; i < t.rows.length && !on; i++) {
    var r = t.rows[i];
    var k = get_(t, r, '종류').trim();
    if (CMD_LABOR_KINDS_.indexOf(k) >= 0 && get_(t, r, '상태').trim() === '진행' && get_(t, r, 'id').trim()) on = k;
  }
  if (!on || (kind === '노동' && on === '준비')) return null;
  var last = parseKst_(pcText_(readPcMap_(), '마지막보고').trim());
  if (last === null || now - last > RUNNER_ALIVE_MS_) return null;
  if (on === '야근') return { text: '야근을 거는 중이에요. 끝난 뒤에 다시 눌러 주세요.', wake: false };
  if (on === '준비') return { text: '이미 교환 준비 중이에요. 쉬는 중이면 지금 바로 다시 봐요.', wake: true };
  var all = readSettings_().laborPlan === '전체'; // 아랫단계 노동은 교환 준비를 안 함
  return { text: '이미 노동 중이에요. ' + (all ? '노동이 교환 준비도 같이 해요. ' : '') + '쉬는 중이면 지금 바로 다시 봐요.', wake: true };
}

/** commandCancel: 대기일 때만 취소. 아니면 그대로 돌려준다. */
function commandCancel_(b) {
  var id = idArg_(b.id, 'id');
  var t = openTable_(TAB_COMMANDS_, false);
  var r = t.sheet ? findCommandRow_(t, id) : null;
  if (!r) throw notFound_('명령을 찾을 수 없어요. 새로고침해 주세요.');
  if (get_(t, r, '상태').trim() === '대기') {
    set_(t, r, { '상태': '취소', '끝난시각': kstText_(now_()) });
    writeRow_(t, r);
  }
  return { command: commandFromRow_(t, r) };
}

/** 하루(게임일) 한 번: 끝난시각(없으면 만든시각)이 7일 지난 명령 줄 지우기. 지운 줄 수를 돌려준다. */
function cleanupCommandsOnceADay_(now) {
  var props = PropertiesService.getScriptProperties();
  var today = dayKey_(now);
  if (props.getProperty(PROP_CMD_CLEANUP_DAY_) === today) return 0;
  var t = openTable_(TAB_COMMANDS_, false);
  var del = [];
  if (t.sheet) {
    var cutoff = now - CMD_KEEP_MS_;
    for (var i = 0; i < t.rows.length; i++) {
      var r = t.rows[i];
      var ended = parseKst_(get_(t, r, '끝난시각'));
      var base = ended !== null ? ended : parseKst_(get_(t, r, '만든시각'));
      if (base !== null && base < cutoff) del.push(r.row);
    }
    deleteRows_(t, del);
  }
  props.setProperty(PROP_CMD_CLEANUP_DAY_, today);
  return del.length;
}
