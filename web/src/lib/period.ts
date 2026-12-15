// 게임 기간 계산 (기기 시간대와 상관없이 한국시간 기준)
// - 게임일: 한국시간 06:00에 바뀜. 키는 'D2026-12-15'
// - 게임주: 월요일 06:00에 시작. 키는 그 주 월요일 날짜 'W2026-12-14'
// 한국은 서머타임이 없으므로 UTC+9 고정으로 계산한다.
// apps-script/Period.js와 같은 계산이어야 한다(바꾸면 둘 다 바꿀 것).

export const KST_OFFSET_MS = 9 * 3600_000;
export const RESET_HOUR = 6;
const RESET_SHIFT_MS = RESET_HOUR * 3600_000;
const DAY_MS = 86_400_000;
/** 초기화 직후 이 시간 안에는 직전 기간 체크도 받아준다 */
export const GRACE_MS = 10 * 60_000;

export type Cycle = '매일' | '매주';

const pad = (n: number) => String(n).padStart(2, '0');

/** 한국시간에서 6시간을 뺀 '게임 시계' (UTC 필드로 읽는다) */
function shifted(ms: number): number {
  return ms + KST_OFFSET_MS - RESET_SHIFT_MS;
}

function ymdUtc(ms: number): string {
  const d = new Date(ms);
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
}

function gameDayStartShifted(ms: number): number {
  return Math.floor(shifted(ms) / DAY_MS) * DAY_MS;
}

function gameWeekStartShifted(ms: number): number {
  const dayStart = gameDayStartShifted(ms);
  const dow = new Date(dayStart).getUTCDay(); // 0=일 ... 6=토
  return dayStart - ((dow + 6) % 7) * DAY_MS;
}

/** 게임 시계 값을 실제 시각(epoch ms)으로 되돌림 */
function unshift(shiftedMs: number): number {
  return shiftedMs - KST_OFFSET_MS + RESET_SHIFT_MS;
}

export function dayKey(ms: number): string {
  return 'D' + ymdUtc(gameDayStartShifted(ms));
}

export function weekKey(ms: number): string {
  return 'W' + ymdUtc(gameWeekStartShifted(ms));
}

export function periodKey(cycle: Cycle, ms: number): string {
  return cycle === '매주' ? weekKey(ms) : dayKey(ms);
}

/** 이번 게임일이 시작된 실제 시각 */
export function dailyResetAt(ms: number): number {
  return unshift(gameDayStartShifted(ms));
}

export function nextDailyReset(ms: number): number {
  return unshift(gameDayStartShifted(ms) + DAY_MS);
}

export function weeklyResetAt(ms: number): number {
  return unshift(gameWeekStartShifted(ms));
}

export function nextWeeklyReset(ms: number): number {
  return unshift(gameWeekStartShifted(ms) + 7 * DAY_MS);
}

/** 직전 기간 키 */
export function prevPeriodKey(cycle: Cycle, ms: number): string {
  return cycle === '매주'
    ? weekKey(weeklyResetAt(ms) - 1)
    : dayKey(dailyResetAt(ms) - 1);
}

/** 체크 요청의 기간키를 받아줄지: 현재 기간이거나, 초기화 직후 GRACE_MS 안의 직전 기간 */
export function isAcceptablePeriodKey(cycle: Cycle, key: string, ms: number): boolean {
  if (key === periodKey(cycle, ms)) return true;
  const resetAt = cycle === '매주' ? weeklyResetAt(ms) : dailyResetAt(ms);
  return ms - resetAt <= GRACE_MS && key === prevPeriodKey(cycle, ms);
}

/** 한국시간 벽시계 (표시용) */
export function kstWall(ms: number) {
  const d = new Date(ms + KST_OFFSET_MS);
  return {
    year: d.getUTCFullYear(),
    month: d.getUTCMonth() + 1,
    date: d.getUTCDate(),
    hour: d.getUTCHours(),
    minute: d.getUTCMinutes(),
    dow: d.getUTCDay(),
  };
}

const DOW_KO = ['일', '월', '화', '수', '목', '금', '토'];

/** 'HH:MM' (한국시간) */
export function kstHHMM(ms: number): string {
  const w = kstWall(ms);
  return `${pad(w.hour)}:${pad(w.minute)}`;
}

/** 게임일 기준 날짜 표시: '12월 15일 화요일' (새벽 0~6시는 전날로 표시) */
export function gameDayLabel(ms: number): string {
  const d = new Date(gameDayStartShifted(ms));
  return `${d.getUTCMonth() + 1}월 ${d.getUTCDate()}일 ${DOW_KO[d.getUTCDay()]}요일`;
}

/** 남은 시간 → { hours, minutes } (0 미만은 0) */
export function splitRemaining(ms: number): { days: number; hours: number; minutes: number } {
  const totalMin = Math.max(0, Math.floor(ms / 60_000));
  return {
    days: Math.floor(totalMin / 1440),
    hours: Math.floor((totalMin % 1440) / 60),
    minutes: totalMin % 60,
  };
}
