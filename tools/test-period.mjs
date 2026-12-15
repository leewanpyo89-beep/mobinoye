// 기간 계산 테스트: 화면(period.ts)과 서버(Period.js)가 같은 답을 내는지 확인
// 실행: node tools/test-period.mjs
import { createRequire } from 'node:module';
import assert from 'node:assert/strict';
import * as web from '../web/src/lib/period.ts';

const require = createRequire(import.meta.url);
const srv = require('../apps-script/Period.js');

// 한국시간 벽시계 → epoch ms
const kst = (s) => Date.parse(s + '+09:00');

const cases = [
  // [한국시간, 기대 게임일, 기대 게임주]
  ['2026-12-15T05:59:59', 'D2026-12-14', 'W2026-12-14'], // 화 05:59 → 월요일 게임일
  ['2026-12-15T06:00:00', 'D2026-12-15', 'W2026-12-14'], // 화 06:00 → 화요일
  ['2026-12-20T23:00:00', 'D2026-12-20', 'W2026-12-14'], // 일 23:00 → 그 주
  ['2026-12-21T05:59:59', 'D2026-12-20', 'W2026-12-14'], // 월 05:59 → 아직 지난주
  ['2026-12-21T06:00:00', 'D2026-12-21', 'W2026-12-21'], // 월 06:00 → 새 주
  ['2027-01-01T03:00:00', 'D2026-12-31', 'W2026-12-28'], // 해 넘김
  ['2028-02-29T12:00:00', 'D2028-02-29', 'W2028-02-28'], // 윤일(화)
];

let n = 0;
for (const [wall, d, w] of cases) {
  const ms = kst(wall);
  for (const [name, impl] of [['web', { dayKey: web.dayKey, weekKey: web.weekKey }], ['srv', { dayKey: srv.dayKey_, weekKey: srv.weekKey_ }]]) {
    assert.equal(impl.dayKey(ms), d, `${name} dayKey ${wall}`);
    assert.equal(impl.weekKey(ms), w, `${name} weekKey ${wall}`);
    n += 2;
  }
}

// 다음 초기화 시각
const t = kst('2026-12-15T05:59:00');
assert.equal(web.nextDailyReset(t), kst('2026-12-15T06:00:00'));
assert.equal(srv.nextDailyReset_(t), kst('2026-12-15T06:00:00'));
assert.equal(web.nextDailyReset(kst('2026-12-15T06:00:00')), kst('2026-12-16T06:00:00'));
assert.equal(web.nextWeeklyReset(kst('2026-12-20T23:00:00')), kst('2026-12-21T06:00:00'));
assert.equal(srv.nextWeeklyReset_(kst('2026-12-21T06:00:00')), kst('2026-12-28T06:00:00'));
assert.equal(web.dailyResetAt(kst('2026-12-15T03:00:00')), kst('2026-12-14T06:00:00'));
n += 6;

// 직전 기간과 유예 시간
assert.equal(web.prevPeriodKey('매일', kst('2026-12-15T06:05:00')), 'D2026-12-14');
assert.equal(srv.prevPeriodKey_('매주', kst('2026-12-21T06:05:00')), 'W2026-12-14');
assert.equal(web.isAcceptablePeriodKey('매일', 'D2026-12-14', kst('2026-12-15T06:09:00')), true);
assert.equal(web.isAcceptablePeriodKey('매일', 'D2026-12-14', kst('2026-12-15T06:11:00')), false);
assert.equal(srv.isAcceptablePeriodKey_('매일', 'D2026-12-14', kst('2026-12-15T06:09:00')), true);
assert.equal(srv.isAcceptablePeriodKey_('매일', 'D2026-12-13', kst('2026-12-15T06:09:00')), false);
assert.equal(srv.isAcceptablePeriodKey_('매주', 'W2026-12-14', kst('2026-12-21T06:05:00')), true);
n += 7;

// 표시
assert.equal(web.gameDayLabel(kst('2026-12-16T01:00:00')), '12월 15일 화요일');
assert.equal(web.kstHHMM(kst('2026-12-15T17:05:00')), '17:05');
assert.equal(srv.kstText_(kst('2026-12-15T17:05:09')), '2026-12-15 17:05:09');
assert.equal(srv.parseKst_('2026-12-15 17:05:09'), kst('2026-12-15T17:05:09'));
assert.equal(srv.parseKst_(''), null);
n += 5;

// 기기 시간대가 달라도 같은지 (TZ를 바꿔 다시 계산)
for (let i = 0; i < 2000; i++) {
  const ms = kst('2026-01-01T00:00:00') + i * 7_919_311; // 약 2시간 12분 간격
  assert.equal(web.dayKey(ms), srv.dayKey_(ms));
  assert.equal(web.weekKey(ms), srv.weekKey_(ms));
  assert.equal(web.nextDailyReset(ms), srv.nextDailyReset_(ms));
  n += 3;
}

console.log(`기간 계산 테스트 ${n}개 통과 (TZ=${process.env.TZ || Intl.DateTimeFormat().resolvedOptions().timeZone})`);
