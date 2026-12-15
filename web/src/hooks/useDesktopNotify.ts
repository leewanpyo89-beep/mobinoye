// Windows(브라우저) 알림: 앱이 열려 있지만 다른 창을 보고 있을 때만 띄운다.
// - 결근·로그아웃·감독관 팝업·미점호 배너가 새로 생길 때
// - 지시가 실패로 끝났을 때(앱을 켠 뒤 끝난 것만)
// 폰 푸시는 하지 않는다(서버가 보내는 푸시 없음). 알림 글은 텍스트로만 넣는다.
import { useEffect, useRef } from 'react';
import type { BannerKind } from '../lib/status';
import { cmdLabel } from '../lib/status';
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
