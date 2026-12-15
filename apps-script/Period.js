// 게임 기간 계산 (한국시간 기준, 기기·스크립트 시간대와 무관)
// web/src/lib/period.ts와 같은 계산이어야 한다(바꾸면 둘 다 바꿀 것).
// - 게임일: 한국시간 06:00에 바뀜 → 'D2026-12-15'
// - 게임주: 월요일 06:00 시작 → 그 주 월요일 날짜 'W2026-12-14'

var KST_OFFSET_MS = 9 * 3600000;
var RESET_SHIFT_MS = 6 * 3600000;
var DAY_MS = 86400000;
var GRACE_MS = 10 * 60000;

function pad2_(n) { return (n < 10 ? '0' : '') + n; }

function shifted_(ms) { return ms + KST_OFFSET_MS - RESET_SHIFT_MS; }

function ymdUtc_(ms) {
  var d = new Date(ms);
  return d.getUTCFullYear() + '-' + pad2_(d.getUTCMonth() + 1) + '-' + pad2_(d.getUTCDate());
}

function gameDayStartShifted_(ms) { return Math.floor(shifted_(ms) / DAY_MS) * DAY_MS; }

function gameWeekStartShifted_(ms) {
  var dayStart = gameDayStartShifted_(ms);
  var dow = new Date(dayStart).getUTCDay();
  return dayStart - ((dow + 6) % 7) * DAY_MS;
}

function unshift_(s) { return s - KST_OFFSET_MS + RESET_SHIFT_MS; }

function dayKey_(ms) { return 'D' + ymdUtc_(gameDayStartShifted_(ms)); }
function weekKey_(ms) { return 'W' + ymdUtc_(gameWeekStartShifted_(ms)); }
function periodKey_(cycle, ms) { return cycle === '매주' ? weekKey_(ms) : dayKey_(ms); }

function dailyResetAt_(ms) { return unshift_(gameDayStartShifted_(ms)); }
function nextDailyReset_(ms) { return unshift_(gameDayStartShifted_(ms) + DAY_MS); }
function weeklyResetAt_(ms) { return unshift_(gameWeekStartShifted_(ms)); }
function nextWeeklyReset_(ms) { return unshift_(gameWeekStartShifted_(ms) + 7 * DAY_MS); }

function prevPeriodKey_(cycle, ms) {
  return cycle === '매주' ? weekKey_(weeklyResetAt_(ms) - 1) : dayKey_(dailyResetAt_(ms) - 1);
}

/** 체크 요청의 기간키를 받아줄지: 현재 기간이거나, 초기화 직후 10분 안의 직전 기간 */
function isAcceptablePeriodKey_(cycle, key, ms) {
  if (key === periodKey_(cycle, ms)) return true;
  var resetAt = cycle === '매주' ? weeklyResetAt_(ms) : dailyResetAt_(ms);
  return ms - resetAt <= GRACE_MS && key === prevPeriodKey_(cycle, ms);
}

/** 시트에 쓰는 시각 문자열: 'yyyy-MM-dd HH:mm:ss' (한국시간) */
function kstText_(ms) {
  if (ms === null || ms === undefined || ms === '' || isNaN(ms)) return '';
  var d = new Date(Number(ms) + KST_OFFSET_MS);
  return d.getUTCFullYear() + '-' + pad2_(d.getUTCMonth() + 1) + '-' + pad2_(d.getUTCDate()) + ' ' +
    pad2_(d.getUTCHours()) + ':' + pad2_(d.getUTCMinutes()) + ':' + pad2_(d.getUTCSeconds());
}

/** kstText_로 쓴 문자열 → epoch ms (빈 값이면 null) */
function parseKst_(s) {
  if (s === null || s === undefined || s === '') return null;
  if (Object.prototype.toString.call(s) === '[object Date]') return s.getTime();
  var m = String(s).match(/^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})(?::(\d{2}))?$/);
  if (!m) return null;
  return Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +(m[6] || 0)) - KST_OFFSET_MS;
}

// Node 테스트용 (Apps Script에서는 module이 없어 무시됨)
if (typeof module !== 'undefined') {
  module.exports = {
    dayKey_: dayKey_, weekKey_: weekKey_, periodKey_: periodKey_, dailyResetAt_: dailyResetAt_,
    nextDailyReset_: nextDailyReset_, weeklyResetAt_: weeklyResetAt_, nextWeeklyReset_: nextWeeklyReset_,
    prevPeriodKey_: prevPeriodKey_, isAcceptablePeriodKey_: isAcceptablePeriodKey_, kstText_: kstText_, parseKst_: parseKst_
  };
}
