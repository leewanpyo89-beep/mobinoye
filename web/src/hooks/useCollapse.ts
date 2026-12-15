import { useCallback, useEffect, useRef, useState } from 'react';
import { getStr, setStr, type KEYS } from '../lib/storage';

type CollapseKey = (typeof KEYS)['collapseDaily' | 'collapseWeekly' | 'collapseStore'];

/**
 * 칸 접기·펴기 (기기마다 기억). allDone이 거짓→참으로 바뀌면(칸 항목을 다 하면) 저절로 접는다.
 * 처음 열 때 이미 다 했으면 그때도 접는다.
 */
export function useCollapse(key: CollapseKey, allDone: boolean): [boolean, () => void] {
  const [collapsed, setCollapsed] = useState(() => getStr(key) === '1');
  const prev = useRef(false);
  useEffect(() => {
    if (allDone && !prev.current) {
      setCollapsed(true);
      setStr(key, '1');
    }
    prev.current = allDone;
  }, [allDone, key]);
  const toggle = useCallback(() => {
    setCollapsed((c) => {
      setStr(key, c ? '0' : '1');
      return !c;
    });
  }, [key]);
  return [collapsed, toggle];
}
