// localStorage 도우미. 내비서와 같은 주소(github.io)를 쓰므로 키는 모두 'mobinoye.' 접두사.
// 전체 지우기(clear)는 쓰지 않는다. 이 앱의 키만 하나씩 지운다.
import { normalizeDashboard } from './trades';
import type { Dashboard } from './types';

const PREFIX = 'mobinoye.';

export const KEYS = {
  apiUrl: 'apiUrl',
  token: 'token',
  cache: 'cache.dashboard',
  doneDismissed: 'doneDismissed',
  hiddenCmd: 'hiddenCmd',
  clockOffset: 'clockOffset',
  collapseDaily: 'collapse.daily',
  collapseWeekly: 'collapse.weekly',
  collapseStore: 'collapse.store',
  /** 사다 주세요: 이미 알린 이름(새로 생긴 것만 한 번 알림) */
  buySeen: 'buySeen',
} as const;

type KeyName = (typeof KEYS)[keyof typeof KEYS];

export function getStr(name: KeyName): string | null {
  try {
    return localStorage.getItem(PREFIX + name);
  } catch {
    return null;
  }
}

export function setStr(name: KeyName, value: string): void {
  try {
    localStorage.setItem(PREFIX + name, value);
  } catch {
    // 저장 공간이 없거나 막혀 있으면 조용히 넘어간다
  }
}

export function removeKey(name: KeyName): void {
  try {
    localStorage.removeItem(PREFIX + name);
  } catch {
    // 무시
  }
}

// ---------- 연결 정보 ----------

export interface Conn {
  apiUrl: string;
  token: string;
}

export function loadConn(): Conn | null {
  const apiUrl = getStr(KEYS.apiUrl);
  const token = getStr(KEYS.token);
  if (!apiUrl || !token) return null;
  return { apiUrl, token };
}

/** 연결 화면에 미리 채워 둘 값 (토큰이 없어도 주소는 돌려준다) */
export function loadConnDraft(): { apiUrl: string; token: string } {
  return { apiUrl: getStr(KEYS.apiUrl) ?? '', token: getStr(KEYS.token) ?? '' };
}

export function saveConn(conn: Conn): void {
  setStr(KEYS.apiUrl, conn.apiUrl);
  setStr(KEYS.token, conn.token);
}

/** 이 기기에서만 연결 끊기: 이 앱의 키만 지운다 */
export function clearAll(): void {
  for (const name of Object.values(KEYS)) removeKey(name);
}

// ---------- 마지막 dashboard 저장본 ----------

export interface CachedDashboard {
  savedAt: number; // 저장한 시각(서버 보정 시각)
  data: Dashboard;
}

export function loadCache(): CachedDashboard | null {
  const raw = getStr(KEYS.cache);
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as CachedDashboard;
    if (!parsed || typeof parsed.savedAt !== 'number' || !parsed.data || !Array.isArray(parsed.data.items)) {
      return null;
    }
    return { ...parsed, data: normalizeDashboard(parsed.data) };
  } catch {
    return null;
  }
}

export function saveCache(data: Dashboard, savedAt: number): void {
  setStr(KEYS.cache, JSON.stringify({ savedAt, data } satisfies CachedDashboard));
}
