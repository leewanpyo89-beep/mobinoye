// 폰 연결: PC 화면에서 일회용 코드(8자, 5분)를 만들고, 폰이 토큰 없이 그 코드로 토큰을 받는다.
// - 코드는 CacheService에만 둔다(시트에 남기지 않음). 한 번 쓰면 바로 지운다.
// - 틀린 코드 시도가 10분 동안 20번을 넘으면 rate_limited (전체 공통 카운터).

var PAIR_ALPHABET_ = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'; // 헷갈리는 I, L, O, 0, 1 뺌 (31자)
var PAIR_LEN_ = 8;
var PAIR_TTL_SEC_ = 300;
var PAIR_FAIL_MAX_ = 20;
var PAIR_FAIL_WINDOW_MS_ = 10 * 60000;
var PAIR_CACHE_PREFIX_ = 'pair:';
var PAIR_FAIL_KEY_ = 'pair_fail';

/** 무작위 코드. Utilities.getUuid()의 무작위 바이트를 거절 표본추출로 고르게 쓴다. */
function randomPairCode_() {
  var n = PAIR_ALPHABET_.length;
  var limit = 256 - (256 % n); // 248 이상은 버려서 치우침을 없앤다
  var out = '';
  while (out.length < PAIR_LEN_) {
    var hex = Utilities.getUuid().replace(/-/g, '').toLowerCase();
    // UUID v4의 버전(13번째)·변형(17번째) 자리는 무작위가 아니라 뺀다
    hex = hex.slice(0, 12) + hex.slice(13, 16) + hex.slice(17);
    for (var i = 0; i + 1 < hex.length && out.length < PAIR_LEN_; i += 2) {
      var v = parseInt(hex.substr(i, 2), 16);
      if (!isNaN(v) && v < limit) out += PAIR_ALPHABET_.charAt(v % n);
    }
  }
  return out;
}

function isPairCodeShape_(code) {
  if (code.length !== PAIR_LEN_) return false;
  for (var i = 0; i < code.length; i++) {
    if (PAIR_ALPHABET_.indexOf(code.charAt(i)) < 0) return false;
  }
  return true;
}

/** pairStart: 코드 발급 { code, expiresAt } */
function pairStart_() {
  var code = randomPairCode_();
  CacheService.getScriptCache().put(PAIR_CACHE_PREFIX_ + code, '1', PAIR_TTL_SEC_);
  return { code: code, expiresAt: now_() + PAIR_TTL_SEC_ * 1000 };
}

function readPairFail_(cache, now) {
  var raw = cache.get(PAIR_FAIL_KEY_);
  var f = null;
  if (raw) {
    try { f = JSON.parse(raw); } catch (e) { f = null; }
  }
  if (!f || typeof f.n !== 'number' || typeof f.start !== 'number' || now - f.start >= PAIR_FAIL_WINDOW_MS_) {
    f = { n: 0, start: now };
  }
  return f;
}

function savePairFail_(cache, f, now) {
  var ttl = Math.max(1, Math.ceil((f.start + PAIR_FAIL_WINDOW_MS_ - now) / 1000));
  cache.put(PAIR_FAIL_KEY_, JSON.stringify(f), ttl);
}

function rateLimited_() {
  return apiError_('rate_limited', '연결 코드 시도가 너무 많아요. 10분 뒤 다시 해 주세요.');
}

/**
 * 잠금 밖에서 먼저 보는 횟수 제한. 이미 막힌 상태면 스크립트 잠금을 잡지 않고 바로 거절한다
 * (토큰 없는 요청이 잠금을 계속 차지해 화면의 쓰기 요청이 busy로 실패하지 않게).
 * 동시 요청 대비 검사는 pairClaim_ 안에도 그대로 둔다.
 */
function pairRateLimited_() {
  return readPairFail_(CacheService.getScriptCache(), now_()).n > PAIR_FAIL_MAX_;
}

/** pairClaim(토큰 없이): 코드가 맞으면 토큰을 주고 코드는 바로 지운다. */
function pairClaim_(code, secret) {
  var cache = CacheService.getScriptCache();
  var now = now_();
  var fail = readPairFail_(cache, now);
  if (fail.n > PAIR_FAIL_MAX_) throw rateLimited_();

  var norm = typeof code === 'string' ? code.toUpperCase().replace(/[\s-]/g, '') : '';
  if (isPairCodeShape_(norm) && cache.get(PAIR_CACHE_PREFIX_ + norm)) {
    cache.remove(PAIR_CACHE_PREFIX_ + norm);
    return { token: secret };
  }

  fail.n += 1;
  savePairFail_(cache, fail, now);
  if (fail.n > PAIR_FAIL_MAX_) throw rateLimited_();
  throw notFound_('연결 코드가 맞지 않거나 만료됐어요. PC에서 QR을 다시 띄워 주세요.');
}
