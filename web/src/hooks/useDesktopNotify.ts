// Windows(브라우저) 알림: 앱이 열려 있지만 다른 창을 보고 있을 때만 띄운다.
// - 결근·로그아웃·감독관 팝업·미점호 배너가 새로 생길 때
// - 지시가 실패로 끝났을 때(앱을 켠 뒤 끝난 것만)
// - 사람이 넣을 큰 묶음(목재 50개짜리)이 새로 생겼을 때
// - 사다 주세요에 새 재료가 생겼을 때(이 기기에서 이름마다 한 번, 앱을 보고 있으면 토스트로)
// 폰 푸시는 하지 않는다(서버가 보내는 푸시 없음). 알림 글은 텍스트로만 넣는다.
import { useEffect, useRef } from 'react';
import { KEYS, getStr, setStr } from '../lib/storage';
import type { BannerKind } from '../lib/status';
import { cmdLabel, handText } from '../lib/status';
import type { Dashboard } from '../lib/types';

const BANNER_TEXT: Partial<Record<BannerKind, string>> = {
  absent: '결근: 집 PC 응답 없음',
  logout: '로그아웃: 원격 화면에서 로그인 필요',
  popup: '감독관 등장: 팝업 확인 필요',
  rollcall: '아직 점호 안 했어요',
};

export function notifySupported(): boolean {
  return typeof window !== 'undefined' && 'Notification' in window;
}

export function notifyPermission(): NotificationPermission | 'unsupported' {
  return notifySupported() ? Notification.permission : 'unsupported';
}

/** 알림 권한 요청(버튼을 눌렀을 때만 부를 것) */
export async function requestNotify(): Promise<NotificationPermission | 'unsupported'> {
  if (!notifySupported()) return 'unsupported';
  try {
    return await Notification.requestPermission();
  } catch {
    return Notification.permission;
  }
}

/** 알림 하나 띄우기 (서비스워커가 있으면 그걸로: 안드로이드 Chrome은 new Notification을 막음) */
export async function showNotify(body: string, tag: string): Promise<void> {
  if (!notifySupported() || Notification.permission !== 'granted') return;
  const opts: NotificationOptions = { body: body.slice(0, 200), tag, icon: import.meta.env.BASE_URL + 'icons/icon-192.png' };
  try {
    const reg = 'serviceWorker' in navigator ? await navigator.serviceWorker.getRegistration() : undefined;
    if (reg) {
      await reg.showNotification('모비노예', opts);
      return;
    }
  } catch {
    // 아래로
  }
  try {
    new Notification('모비노예', opts);
  } catch {
    // 못 띄우면 배너로 충분
  }
}

function lookingAtApp(): boolean {
  return document.visibilityState === 'visible' && document.hasFocus();
}

export function useDesktopNotify(data: Dashboard | null, banner: BannerKind | null) {
  const lastBanner = useRef<BannerKind | null | undefined>(undefined);
  const seenFail = useRef<Set<string> | null>(null);

  useEffect(() => {
    if (!data) return;
    // 배너: 처음 화면을 열 때는 알리지 않고, 바뀔 때만
    if (lastBanner.current !== undefined && banner !== lastBanner.current && banner && BANNER_TEXT[banner] && !lookingAtApp()) {
      void showNotify(BANNER_TEXT[banner]!, 'banner-' + banner);
    }
    lastBanner.current = banner;

    // 실패한 지시: 처음 받은 목록은 '이미 본 것'으로
    const fails = data.commands.filter((c) => c.status === '실패');
    if (!seenFail.current) {
      seenFail.current = new Set(fails.map((c) => c.id));
      return;
    }
    for (const c of fails) {
      if (seenFail.current.has(c.id)) continue;
      seenFail.current.add(c.id);
      if (!lookingAtApp()) void showNotify(`${cmdLabel(c)} · ${c.result || '실패'}`, 'cmd-' + c.id);
    }
  }, [data, banner]);
}

/** 사람이 게임에서 넣을 큰 묶음: 알릴 때(due)가 새로 되면 한 번. 앱을 보고 있으면 배너로 충분 */
export function useHandNotify(data: Dashboard | null) {
  const last = useRef<Set<string> | null>(null);
  useEffect(() => {
    if (!data) return;
    const due = data.pc.handPut.filter((h) => h.due);
    const fresh = last.current ? due.filter((h) => !last.current!.has(h.name)) : [];
    last.current = new Set(due.map((h) => h.name));
    if (fresh.length && !lookingAtApp()) void showNotify(fresh.map(handText).join(', '), 'hand');
  }, [data]);
}

function readSeen(): string[] | null {
  const raw = getStr(KEYS.buySeen);
  if (raw === null) return null;
  try {
    const v: unknown = JSON.parse(raw);
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : null;
  } catch {
    return null;
  }
}

/**
 * 사다 주세요 알림: 살 게 있는(아직 [샀어요] 안 누른) 재료가 새로 생기면 한 번.
 * 목록에서 빠지면 '본 것'에서도 지워서, 나중에 다시 생기면 또 알린다. 이 기기에서 처음 켤 때는 지금 목록을 본 것으로.
 */
export function useBuyNotify(data: Dashboard | null, toast: (text: string) => void) {
  useEffect(() => {
    if (!data) return;
    const rows = data.pc.buy;
    const bought = new Set(data.pc.bought);
    const open = rows.filter((r) => r.buy > 0 && !bought.has(r.name));
    const seen = readSeen();
    if (seen === null) {
      setStr(KEYS.buySeen, JSON.stringify(open.map((r) => r.name)));
      return;
    }
    const inList = new Set(rows.map((r) => r.name));
    const fresh = open.filter((r) => !seen.includes(r.name));
    const next = [...seen.filter((n) => inList.has(n)), ...fresh.map((r) => r.name)];
    if (fresh.length) {
      const text = '사다 주세요: ' + fresh.map((r) => `${r.name} ${r.buy.toLocaleString('ko-KR')}개`).join(', ');
      if (lookingAtApp()) toast(text);
      else void showNotify(text, 'buy');
    }
    if (JSON.stringify(next) !== JSON.stringify(seen)) setStr(KEYS.buySeen, JSON.stringify(next));
  }, [data, toast]);
}
