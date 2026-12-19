import { AlertTriangle, Check, Clock, ExternalLink, Hammer, LogIn, WifiOff, X } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { handText, type BannerKind } from '../lib/status';
import type { HandPut } from '../lib/types';

function RemoteButton({ onClick }: { onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="min-h-[44px] w-full bg-[#1C1E24] hover:bg-[#23262E] border border-[#2A2D35] rounded text-[13.5px] font-medium text-[#EDEDEF] flex items-center justify-center gap-2 transition-colors"
    >
      <ExternalLink className="w-4 h-4 text-[#F59E0B]" />
      <span>원격 화면 열기</span>
    </button>
  );
}

/** 감독관 팝업: [원격 화면 열기] + [눌렀어요](게임에서 팝업을 눌렀다고 PC에 알림 → 팝업 대기 중인 노동이 바로 이어감) */
function PopupButtons({ onRemote, onPopupDone }: { onRemote: () => void; onPopupDone: () => void }) {
  const [sent, setSent] = useState(false);
  return (
    <div className="flex gap-2">
      <div className="flex-1 min-w-0">
        <RemoteButton onClick={onRemote} />
      </div>
      <button
        type="button"
        disabled={sent}
        onClick={() => {
          setSent(true);
          onPopupDone();
        }}
        className="flex-1 min-w-0 min-h-[44px] bg-[#1C1E24] hover:bg-[#23262E] disabled:opacity-60 disabled:hover:bg-[#1C1E24] border border-[#2A2D35] rounded text-[13.5px] font-medium text-[#EDEDEF] flex items-center justify-center gap-2 transition-colors"
      >
        <Check className="w-4 h-4 text-[#34D399]" />
        <span>{sent ? '보냈어요' : '눌렀어요'}</span>
      </button>
    </div>
  );
}

function Shell({
  tone,
  icon,
  title,
  desc,
  children,
  onClose,
}: {
  tone: 'red' | 'amber' | 'green';
  icon: ReactNode;
  title: string;
  desc?: string;
  children?: ReactNode;
  onClose?: () => void;
}) {
  const box =
    tone === 'red'
      ? 'bg-[#161012] border-l-[#EF4444]'
      : tone === 'amber'
        ? 'bg-[#15130E] border-l-[#F59E0B]'
        : 'bg-[#0F1512] border-l-[#34D399]';
  return (
    <div className={`border-b border-[#1F2229] border-l-2 px-4 py-3.5 ${children ? 'space-y-2.5' : ''} ${box}`} role="alert">
      <div className="flex items-start gap-2.5">
        {icon}
        <div className="text-[13.5px] leading-snug flex-1 min-w-0">
          <div className="font-semibold text-[#EDEDEF]">{title}</div>
          {desc && <div className="text-[#8A8F98] mt-0.5">{desc}</div>}
        </div>
        {onClose && (
          <button
            type="button"
            onClick={onClose}
            className="min-w-[44px] min-h-[44px] -my-3 -mr-3 flex items-center justify-center text-[#5C616B] hover:text-[#EDEDEF] flex-shrink-0"
            aria-label="알림 닫기"
          >
            <X className="w-4 h-4" />
          </button>
        )}
      </div>
      {children}
    </div>
  );
}

/** 사람이 게임에서 넣을 큰 묶음(목재 50개짜리): 넣을 수 있는 동안 계속 보임 */
export function HandPutBanner({ rows }: { rows: HandPut[] }) {
  return (
    <>
      {rows.map((h) => (
        <Shell
          key={h.name}
          tone="amber"
          icon={<Hammer className="w-4 h-4 flex-shrink-0 mt-0.5 text-[#F59E0B]" />}
          title={handText(h)}
          desc={`빈 칸 ${h.free}개 · ${h.raw} ${h.have.toLocaleString('ko-KR')}개. PC는 작은 묶음만 넣을 수 있어서 게임에서 직접 넣어야 해요.`}
        />
      ))}
    </>
  );
}

/** 알림 배너: 한 번에 가장 중요한 하나 (우선순위는 lib/status.ts pickBanner) */
export function AlertBanner({
  kind,
  night = false,
  onRemote,
  onPopupDone,
  onDismissDone,
}: {
  kind: BannerKind | null;
  /** 야근을 거는 중(팝업 안내 글을 야근에 맞춤) */
  night?: boolean;
  onRemote: () => void;
  onPopupDone: () => void;
  onDismissDone: () => void;
}) {
  const iconCls = 'w-4 h-4 flex-shrink-0 mt-0.5';
  switch (kind) {
    case 'absent':
      return (
        <Shell
          tone="red"
          icon={<WifiOff className={`${iconCls} text-[#EF4444]`} />}
          title="결근: 집 PC 응답 없음"
          desc="PC가 꺼져 있거나 실행기가 멈췄어요. 지시는 대기열에 남았다가 PC가 돌아오면 실행돼요."
        />
      );
    case 'logout':
      return (
        <Shell
          tone="amber"
          icon={<LogIn className={`${iconCls} text-[#F59E0B]`} />}
          title="로그아웃: 원격 화면에서 로그인 필요"
          desc="다시 로그인할 때까지 자동 점호는 쉬어요."
        >
          <RemoteButton onClick={onRemote} />
        </Shell>
      );
    case 'popup':
      return (
        <Shell
          tone="amber"
          icon={<AlertTriangle className={`${iconCls} text-[#F59E0B]`} />}
          title="감독관 등장: 팝업 확인 필요"
          desc={`게임 화면의 확인 팝업을 누른 뒤 [눌렀어요]를 눌러 주세요. ${night ? '그러면 야근을 이어서 걸어요.' : '노동은 기다렸다가 이어서 해요.'}`}
        >
          <PopupButtons onRemote={onRemote} onPopupDone={onPopupDone} />
        </Shell>
      );
    case 'rollcall':
      return (
        <Shell
          tone="amber"
          icon={<Clock className={`${iconCls} text-[#F59E0B]`} />}
          title="아직 점호 안 했어요"
          desc="초기화 전에 남은 노동을 확인해 주세요."
        />
      );
    case 'done':
      return (
        <Shell
          tone="green"
          icon={<Check className={`${iconCls} text-[#34D399]`} />}
          title="오늘 노동 끝! 퇴근하세요"
          onClose={onDismissDone}
        />
      );
    default:
      return null;
  }
}
