import { useCallback, useEffect, useRef, useState } from 'react';

export type ToastTone = 'default' | 'success' | 'error';

export interface ToastData {
  id: number;
  text: string;
  tone: ToastTone;
  /** 되돌리기 토스트일 때 */
  undo?: { label: string; onClick: () => void };
}

const TOAST_MS = 3200;
const UNDO_MS = 5000;

/** 화면 아래 토스트 하나 (새것이 오면 바꿔 끼운다) */
export function useToast() {
  const [toast, setToast] = useState<ToastData | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const seq = useRef(0);

  const hide = useCallback(() => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    setToast(null);
  }, []);

  const open = useCallback((data: Omit<ToastData, 'id'>, ms: number) => {
    if (timer.current) clearTimeout(timer.current);
    const id = ++seq.current;
    setToast({ ...data, id });
    timer.current = setTimeout(() => {
      setToast((cur) => (cur?.id === id ? null : cur));
    }, ms);
  }, []);

  const show = useCallback((text: string, tone: ToastTone = 'default') => open({ text, tone }, TOAST_MS), [open]);

  const showUndo = useCallback(
    (text: string, onUndo: () => void) =>
      open({ text, tone: 'default', undo: { label: '되돌리기', onClick: onUndo } }, UNDO_MS),
    [open],
  );

  useEffect(() => () => {
    if (timer.current) clearTimeout(timer.current);
  }, []);

  return { toast, show, showUndo, hide };
}

export type ToastApi = ReturnType<typeof useToast>;
