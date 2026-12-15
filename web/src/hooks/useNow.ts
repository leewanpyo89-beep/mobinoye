import { useEffect, useState } from 'react';
import { now } from '../lib/clock';

/** 서버 보정 현재 시각. intervalMs마다 다시 그린다(화면이 다시 보일 때도). */
export function useNow(intervalMs = 15_000): number {
  const [t, setT] = useState(now);
  useEffect(() => {
    const tick = () => setT(now());
    const timer = setInterval(tick, intervalMs);
    const onVis = () => {
      if (document.visibilityState === 'visible') tick();
    };
    document.addEventListener('visibilitychange', onVis);
    return () => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', onVis);
    };
  }, [intervalMs]);
  return t;
}
