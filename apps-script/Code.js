// 모비노예 서버 입구: doGet(배포 확인), doPost(모든 요청), 공통 응답·오류·잠금·인자 검사
// 공개 함수는 doGet, doPost, setup과 시트 단순 트리거 onEdit뿐이다. 나머지는 이름 끝에 '_'를 붙인 내부 함수.
// 약속(API)은 docs/API.md. 응답과 오류 메시지에 토큰·시트 ID·배포 ID를 넣지 않는다.
// 주의: Apps Script는 모든 .js 파일을 한 전역 공간에 올리므로 맨 위에서는 글자·숫자 상수만 둔다.

var MAX_BODY_CHARS_ = 20000;
var LOCK_WAIT_MS_ = 10000;
var PROP_SECRET_ = 'SECRET_TOKEN';

/** 지금 시각(epoch ms). 테스트에서 바꿔 끼울 수 있게 시각은 여기서만 읽는다. */
function now_() {
  return Date.now();
}

/** 배포 확인용. 데이터는 돌려주지 않는다. */
function doGet() {
  return ContentService.createTextOutput('모비노예 서버가 켜져 있어요')
    .setMimeType(ContentService.MimeType.TEXT);
}

/** 모든 요청의 입구. 본문은 JSON 글자({ token, action, ...인자 }). */
function doPost(e) {
  var t0 = Date.now();
  resetRequest_();
  TIMING_ = {};
  WANT_TIMING_ = false;
  var res;
  try {
    res = route_(e);
  } catch (err) {
    if (err && err.apiCode) {
      res = fail_(err.apiCode, err.message);
    } else {
      // 자세한 내용은 소유자만 보는 실행 기록에만 남기고, 응답에는 넣지 않는다.
      Logger.log('처리 중 예외: ' + safeErrText_(err));
      res = fail_('server_error', '서버에서 오류가 났어요. 잠시 뒤 다시 해 주세요.');
    }
  }
  try {
    tcacheFlushPending_(); // 잠금 밖에서 시트를 읽은 탭은 캐시에 넣어 둔다
  } catch (cacheErr) {
    // 캐시는 없어도 동작한다
  }
  res.ms = Date.now() - t0; // 서버 안에서 걸린 시간(실행기가 느린 곳을 찾을 때 씀)
  if (WANT_TIMING_) res.timing = TIMING_;
  return json_(res);
}

/** 요청 해석 → 토큰 확인 → 처리 함수 호출 */
function route_(e) {
  var secret = getSecret_();
  if (!secret) {
    return fail_('no_token_config', '서버에 토큰 설정이 없어요. 스크립트 속성 SECRET_TOKEN을 넣어 주세요.');
  }
  var body = parseBody_(e);
  var action = body.action;
  if (typeof action !== 'string' || !action) throw badRequest_('action이 없어요.');

  // 폰 연결 코드 확인은 토큰 없이 받는다(코드가 곧 일회용 비밀번호).
  // 이미 횟수 제한에 걸렸으면 잠금을 잡기 전에 거절한다(토큰 없이 잠금을 차지하는 길을 막음).
  if (action === 'pairClaim') {
    if (pairRateLimited_()) throw rateLimited_();
    return ok_(withLock_(function () { return pairClaim_(body.code, secret); }));
  }

  if (!safeEqual_(body.token, secret)) return fail_('forbidden', '토큰이 맞지 않아요.');
  WANT_TIMING_ = body.timing === true;

  var table = actions_();
  if (!hasOwn_(table, action)) {
    throw badRequest_('모르는 요청이에요: ' + String(action).slice(0, 40));
  }
  var a = table[action];
  var result = a.write ? withLock_(function () { return a.run(body); }) : a.run(body);
  return ok_(result);
}

/** action 이름 → 처리 함수. write=true면 스크립트 잠금 안에서 실행한다. */
function actions_() {
  return {
    dashboard: { write: false, run: function () { return dashboard_(); } },
    check: { write: true, run: function (b) { return checkAction_(b); } },
    itemSave: { write: true, run: function (b) { return itemSave_(b); } },
    itemDelete: { write: true, run: function (b) { return itemDelete_(b); } },
    itemRestore: { write: true, run: function (b) { return itemRestore_(b); } },
    itemReorder: { write: true, run: function (b) { return itemReorder_(b); } },
    command: { write: true, run: function (b) { return commandAction_(b); } },
    commandCancel: { write: true, run: function (b) { return commandCancel_(b); } },
    settingsSave: { write: true, run: function (b) { return settingsSave_(b); } },
    buyCheck: { write: true, run: function (b) { return buyCheck_(b); } },
    pairStart: { write: true, run: function () { return pairStart_(); } },
    // 실행기(runner/)용 (docs/API.md 5장)
    runnerSync: { write: true, run: function (b) { return runnerSync_(b); } },
    runnerProgress: { write: true, run: function (b) { return runnerProgress_(b); } },
    runnerResult: { write: true, run: function (b) { return runnerResult_(b); } },
    runnerEnqueueAuto: { write: true, run: function (b) { return runnerEnqueueAuto_(b); } },
    runnerPoll: { write: false, run: function (b) { return runnerPoll_(b); } }, // claim이면 안에서 잠금
    runnerWork: { write: true, run: function (b) { return runnerWork_(b); } },
    runnerMemo: { write: true, run: function (b) { return runnerMemo_(b); } },
    runnerWorkshop: { write: true, run: function (b) { return runnerWorkshop_(b); } }
  };
}

// ---------- 응답 ----------

function ok_(obj) {
  var out = { ok: true };
  if (obj) {
    for (var k in obj) {
      if (hasOwn_(obj, k) && k !== 'ok') out[k] = obj[k];
    }
  }
  return out;
}

function fail_(code, message) {
  return { ok: false, error: code, message: message || '' };
}

function json_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
}

function apiError_(code, message) {
  var e = new Error(message);
  e.apiCode = code;
  return e;
}

function badRequest_(message) {
  return apiError_('bad_request', message || '요청 형식이 잘못됐어요.');
}

function notFound_(message) {
  return apiError_('not_found', message || '찾을 수 없어요. 새로고침해 주세요.');
}

/** 실행 기록용 오류 글자. 긴 영숫자 덩어리(ID·토큰일 수 있음)는 가린다. */
function safeErrText_(err) {
  var s = err && err.message ? String(err.name || 'Error') + ': ' + err.message : String(err);
  return s.replace(/[A-Za-z0-9_-]{20,}/g, '***').slice(0, 300);
}

// ---------- 요청 해석·토큰 ----------

function parseBody_(e) {
  var text = e && e.postData && typeof e.postData.contents === 'string' ? e.postData.contents : '';
  if (!text) throw badRequest_('요청 본문이 비어 있어요.');
  if (text.length > MAX_BODY_CHARS_) throw badRequest_('요청이 너무 커요.');
  var body;
  try {
    body = JSON.parse(text);
  } catch (err) {
    throw badRequest_('요청 본문이 JSON이 아니에요.');
  }
  if (!isPlainObject_(body)) throw badRequest_('요청 본문 형식이 잘못됐어요.');
  return body;
}

function getSecret_() {
  var v = timed_('토큰', function () { return PropertiesService.getScriptProperties().getProperty(PROP_SECRET_); });
  v = v === null || v === undefined ? '' : String(v).trim();
  return v;
}

/** 길이와 상관없이 끝까지 비교한다(시간차 공격 방지). */
function safeEqual_(given, secret) {
  var a = typeof given === 'string' ? given : '';
  var b = String(secret);
  var diff = a.length ^ b.length;
  var n = Math.max(a.length, b.length);
  for (var i = 0; i < n; i++) {
    var x = i < a.length ? a.charCodeAt(i) : 0;
    var y = i < b.length ? b.charCodeAt(i) : 0;
    diff |= x ^ y;
  }
  return diff === 0;
}

// ---------- 잠금 ----------

/** 쓰기 요청: 스크립트 잠금을 10초 기다리고, 못 잡으면 busy. */
function withLock_(fn) {
  var lock = LockService.getScriptLock();
  if (!timed_('잠금', function () { return lock.tryLock(LOCK_WAIT_MS_); })) {
    throw apiError_('busy', '다른 작업이 진행 중이에요. 잠시 뒤 다시 해 주세요.');
  }
  IN_LOCK_ = true; // 잠금 안에서는 표를 늘 시트에서 읽는다(캐시 안 씀)
  var saved = false;
  try {
    resetRequest_(); // 잠금 전에 읽은 표는 그사이 바뀌었을 수 있다
    var result = fn();
    timed_('저장', function () { SpreadsheetApp.flush(); });
    saved = true;
    tcacheCommit_(false); // 쓴 탭은 새 버전·새 값으로(앱 새로고침에 바로 보이게)
    return result;
  } finally {
    if (!saved) {
      // 중간에 실패해도 이미 쓴 칸은 남을 수 있으니, 저장한 뒤 그 탭 캐시를 버린다
      try {
        SpreadsheetApp.flush();
      } catch (flushErr) {
        // 그래도 캐시는 버린다
      }
      tcacheCommit_(true);
    }
    IN_LOCK_ = false;
    lock.releaseLock();
  }
}

/**
 * 시트 단순 트리거: 시트를 손으로 고치면 그 탭의 캐시를 버린다(다음 새로고침에 바로 보이게).
 * 줄 삽입·삭제나 다른 프로그램으로 고친 것은 여기로 안 오고, 늦어도 5분 뒤 저절로 새로 읽는다.
 */
function onEdit(e) {
  try {
    var name = e && e.range ? String(e.range.getSheet().getName()) : '';
    tcacheInvalidate_([name]);
  } catch (err) {
    // 캐시는 없어도 동작한다
  }
}

// ---------- 작은 도우미 ----------

function hasOwn_(obj, key) {
  return obj !== null && obj !== undefined && Object.prototype.hasOwnProperty.call(obj, key);
}

function isPlainObject_(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

/**
 * 글자 인자 검사·정리. 제어 문자를 없애고 앞뒤 공백을 자른다.
 * opt: { required: 비면 오류, multiline: 줄바꿈 허용 }
 */
function textArg_(v, label, max, opt) {
  opt = opt || {};
  if (v === undefined || v === null) v = '';
  if (typeof v !== 'string') throw badRequest_(label + ' 형식이 잘못됐어요.');
  var s = opt.multiline
    ? v.replace(/\r\n?/g, '\n').replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '')
    : v.replace(/[\u0000-\u001F\u007F]/g, ' ');
  s = s.trim();
  if (opt.required && !s) throw badRequest_(label + ' 칸이 비어 있어요.');
  if (s.length > max) throw badRequest_(label + ' 칸은 ' + max + '자까지예요.');
  return s;
}

/** id 인자 검사: 영문·숫자·-·_ 1~64자 */
function idArg_(v, label) {
  if (typeof v !== 'string' || !/^[A-Za-z0-9_-]{1,64}$/.test(v)) {
    throw badRequest_((label || 'id') + ' 형식이 잘못됐어요.');
  }
  return v;
}

/** 정해진 값 중 하나인지 검사 */
function oneOfArg_(v, list, label) {
  if (typeof v !== 'string' || list.indexOf(v) < 0) throw badRequest_(label + ' 값이 잘못됐어요.');
  return v;
}
