// dashboard 받아오기·새로고침·낙관적 변경
// - 화면이 보일 때 30초(지시 대기 2초, 짧은 일 진행 3초, 노동 진행 20초), 가려지면 5분마다. 남은 시간은 화면이 스스로 세므로 더 자주 받을 필요 없음. 다시 보이면 바로 한 번. 변경 요청 직후에도 한 번.
// - 변경은 화면에 먼저 반영하고, 실패하면 되돌린 뒤 토스트.
import { useCallback, useEffect, useRef, useState } from 'react';
import { ApiError, errorText, fetchDashboard } from '../lib/api';
import { now } from '../lib/clock';
import { loadCache, saveCache, type Conn } from '../lib/storage';
import type { Dashboard } from '../lib/types';

const VISIBLE_MS = 30_000;
/** 대기 중인 지시가 있으면 자주(실행기가 집어 가는 걸 바로 보이게). 진행 중인 짧은 일(점호·수거·채집·명령창·퇴근)도 자주, 노동·교환 준비는 덜 자주 */
const WAITING_MS = 2_000;
const RUNNING_SHORT_MS = 3_000;
const RUNNING_MS = 20_000;
const LONG_KINDS: readonly string[] = ['노동', '준비'];
const HIDDEN_MS = 5 * 60_000;

export type AuthErrorCode = 'forbidden' | 'no_token_config';

interface Options {
  conn: Conn;
  /** 연결 화면에서 막 받아 온 값이 있으면 그걸로 시작 */
  initial?: Dashboard | null;
  onAuthError: (code: AuthErrorCode) => void;
  onError: (text: string) => void;
}

export interface MutateOptions<R> {
  /** 서버 응답 전에 화면에 먼저 반영 */
  optimistic?: (d: Dashboard) => Dashboard;
  /** 서버 요청 */
  run: () => Promise<R>;
  /** 성공 응답을 화면 자료에 반영 */
  commit?: (d: Dashboard, r: R) => Dashboard;
}

export function useDashboard({ conn, initial, onAuthError, onError }: Options) {
  const [boot] = useState(() => {
    if (initial) return { data: initial, savedAt: now() };
    const c = loadCache();
    return { data: c?.data ?? null, savedAt: c?.savedAt ?? null };
  });
  const [data, setDataState] = useState<Dashboard | null>(boot.data);
  const [savedAt, setSavedAt] = useState<number | null>(boot.savedAt);
  const [offline, setOffline] = useState(false);
  const [loading, setLoading] = useState(!initial);
  const [loadError, setLoadError] = useState<string | null>(null);

  const dataRef = useRef<Dashboard | null>(boot.data);
  const connRef = useRef(conn);
  const authRef = useRef(onAuthError);
  const errRef = useRef(onError);
  connRef.current = conn;
  authRef.current = onAuthError;
  errRef.current = onError;

  const alive = useRef(true);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const inflight = useRef<Promise<void> | null>(null);
  const queued = useRef(false);
  const mutSeq = useRef(0);
  const pending = useRef(0);
  // 서버 변경 요청을 누른 순서대로 하나씩 보내는 줄 (Apps Script·LockService는 도착 순서를 보장하지 않음)
  const chain = useRef<Promise<unknown>>(Promise.resolve());
  const refreshRef = useRef<() => Promise<void>>(async () => undefined);

  const setData = useCallback((next: Dashboard | null) => {
    dataRef.current = next;
    setDataState(next);
  }, []);

  const schedule = useCallback(() => {
    if (timer.current) clearTimeout(timer.current);
    if (!alive.current) return;
    const cmds = dataRef.current?.commands ?? [];
    const ms =
      document.visibilityState !== 'visible'
        ? HIDDEN_MS
        : cmds.some((c) => c.status === '대기')
          ? WAITING_MS
          : cmds.some((c) => c.status === '진행' && !LONG_KINDS.includes(c.kind))
            ? RUNNING_SHORT_MS
            : cmds.some((c) => c.status === '진행')
              ? RUNNING_MS
              : VISIBLE_MS;
    timer.current = setTimeout(() => void refreshRef.current(), ms);
  }, []);

  const refresh = useCallback((): Promise<void> => {
    if (inflight.current) {
      queued.current = true;
      return inflight.current;
    }
    const startSeq = mutSeq.current;
    // 변경 요청이 진행 중일 때 시작한 새로고침은 쓰기 전 값을 받을 수 있어서 버린다(변경이 끝난 뒤 다시 받음)
    const startedIdle = pending.current === 0;
    // 지금 시작하는 받기가 앞서 미뤄 둔 요청을 대신한다(버려지면 아래에서 다시 true)
    queued.current = false;
    const run = async () => {
      try {
        const d = await fetchDashboard(connRef.current);
        if (!alive.current) return;
        setOffline(false);
        setLoadError(null);
        if (startedIdle && pending.current === 0 && mutSeq.current === startSeq) {
          const at = now();
          setData(d);
          setSavedAt(at);
          saveCache(d, at);
        } else {
          // 받는 사이에 변경이 있었으면 이 값은 버리고 다시 받는다
          queued.current = true;
        }
      } catch (e) {
        if (!alive.current) return;
        if (e instanceof ApiError && (e.code === 'forbidden' || e.code === 'no_token_config')) {
          authRef.current(e.code);
          return;
        }
        setOffline(true);
        if (!dataRef.current) setLoadError(errorText(e));
      } finally {
        if (alive.current) setLoading(false);
      }
    };
    const p = run().finally(() => {
      inflight.current = null;
      if (!alive.current) return;
      if (queued.current && pending.current === 0) {
        queued.current = false;
        void refreshRef.current();
      } else {
        schedule();
      }
    });
    inflight.current = p;
    return p;
  }, [schedule, setData]);
  refreshRef.current = refresh;

  // 시작·화면 보임·온라인 복귀·일일 초기화
  useEffect(() => {
    alive.current = true;
    if (initial) schedule();
    else void refreshRef.current();

    const onVis = () => {
      if (document.visibilityState === 'visible') void refreshRef.current();
      else schedule();
    };
    const onOnline = () => void refreshRef.current();
    document.addEventListener('visibilitychange', onVis);
    window.addEventListener('online', onOnline);

    // 초기화 시각이 지나면 한 번 새로 받는다
    let resetDoneFor = 0;
    const resetTimer = setInterval(() => {
      const d = dataRef.current;
      if (!d || inflight.current) return;
      if (now() >= d.nextDailyReset + 3000 && resetDoneFor !== d.nextDailyReset) {
        resetDoneFor = d.nextDailyReset;
        void refreshRef.current();
      }
    }, 15_000);

    return () => {
      alive.current = false;
      if (timer.current) clearTimeout(timer.current);
      clearInterval(resetTimer);
      document.removeEventListener('visibilitychange', onVis);
      window.removeEventListener('online', onOnline);
    };
    // 연결이 바뀌면 App이 이 훅을 새로 만든다(key) → 의존성은 비워 둔다
  }, []);

  /** 낙관적 변경. 성공하면 응답값, 실패하면 undefined */
  const mutate = useCallback(
    async <R,>(opts: MutateOptions<R>): Promise<R | undefined> => {
      const before = dataRef.current;
      const mySeq = ++mutSeq.current;
      pending.current += 1;
      if (before && opts.optimistic) setData(opts.optimistic(before));
      try {
        // 화면 반영은 바로, 서버 요청은 앞 요청이 끝난 뒤에 보낸다
        const job = chain.current.then(() => opts.run());
        chain.current = job.catch(() => undefined);
        const r = await job;
        if (alive.current && opts.commit && dataRef.current) setData(opts.commit(dataRef.current, r));
        return r;
      } catch (e) {
        if (!alive.current) return undefined;
        // 그 뒤에 다른 변경이 없었으면 그대로 되돌리고, 있었으면 서버 값으로 맞춘다
        if (mySeq === mutSeq.current) setData(before);
        if (e instanceof ApiError && (e.code === 'forbidden' || e.code === 'no_token_config')) {
          authRef.current(e.code);
        } else {
          errRef.current(errorText(e));
        }
        return undefined;
      } finally {
        pending.current -= 1;
        if (alive.current && pending.current === 0) void refreshRef.current();
      }
    },
    [setData],
  );

  /** 화면 자료만 고친다 (서버 요청 없음) */
  const patch = useCallback(
    (fn: (d: Dashboard) => Dashboard) => {
      if (dataRef.current) setData(fn(dataRef.current));
    },
    [setData],
  );

  return { data, savedAt, offline, loading, loadError, refresh, mutate, patch };
}

export type DashboardApi = ReturnType<typeof useDashboard>;
