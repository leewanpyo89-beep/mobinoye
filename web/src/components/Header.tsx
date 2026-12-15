import { Settings as SettingsIcon } from 'lucide-react';
import { gameDayLabel, splitRemaining } from '../lib/period';
import { nextResetOf, whenLabel } from '../lib/status';
import type { Dashboard } from '../lib/types';

/** 홈 헤더: 제목·할당량 마감 카운트다운·게임일·마지막 점호 */
export function Header({ data, now, onSettings }: { data: Dashboard; now: number; onSettings: () => void }) {
  const left = splitRemaining(nextResetOf(data, '매일', now) - now);
  const hours = left.days * 24 + left.hours;
  const lastOk = data.pc.lastRollCallOk;
  const paused = data.pc.connector === '로그아웃';

  return (
    <header className="border-b border-[#1F2229] px-4 py-4">
      <div className="flex items-center justify-between gap-2">
        <h1 className="text-[18px] font-semibold tracking-tight text-[#EDEDEF]">모비노예</h1>
        <div className="flex items-center gap-1">
          <span className="text-[13.5px] font-medium tabular-nums text-[#EDEDEF]">
            할당량 마감까지 {hours}시간 {left.minutes}분
          </span>
          <button
            type="button"
            onClick={onSettings}
            className="min-w-[44px] min-h-[44px] -my-2 -mr-3 flex items-center justify-center text-[#8A8F98] hover:text-[#EDEDEF]"
            aria-label="설정"
          >
            <SettingsIcon className="w-[18px] h-[18px]" />
          </button>
        </div>
      </div>
      <div className="mt-1 flex items-center justify-between gap-2 text-[12.5px] text-[#8A8F98] tabular-nums">
        <span className="flex-shrink-0">{gameDayLabel(now)}</span>
        <span className="truncate">
          {lastOk == null ? '마지막 점호 –' : `마지막 점호 ${whenLabel(lastOk, now)}`}
          {paused ? ' · 자동 점호 쉬는 중' : ' · 1시간마다 자동 점호'}
        </span>
      </div>
    </header>
  );
}
