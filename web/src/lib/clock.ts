// 서버 시각 보정. 화면의 '지금'은 항상 Date.now() + offset.
import { getStr, KEYS, setStr } from './storage';

let offset = readSaved();

function readSaved(): number {
  const n = Number(getStr(KEYS.clockOffset));
  // 하루 넘게 차이 나는 값은 믿지 않는다
  return Number.isFinite(n) && Math.abs(n) < 86_400_000 ? n : 0;
}

/** dashboard 응답의 serverNow와 요청 중간 시각으로 offset을 맞춘다 */
export function syncClock(serverNow: number, sentAt: number, receivedAt: number): void {
  if (!Number.isFinite(serverNow)) return;
  const mid = sentAt + (receivedAt - sentAt) / 2;
  offset = Math.round(serverNow - mid);
  setStr(KEYS.clockOffset, String(offset));
}

/** 서버 보정 현재 시각 (epoch ms) */
export function now(): number {
  return Date.now() + offset;
}
