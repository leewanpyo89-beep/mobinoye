import { ExternalLink } from 'lucide-react';
import type { Settings } from '../lib/types';
import { ModalFrame } from './ModalFrame';

/** https:// 링크만 새 창으로 연다 */
export function openSafeLink(url: string): boolean {
  if (!/^https:\/\//i.test(url.trim())) return false;
  window.open(url.trim(), '_blank', 'noopener,noreferrer');
  return true;
}

/** 원격 화면 열기 모달 */
export function RemoteModal({ settings, onClose }: { settings: Settings; onClose: () => void }) {
  const ok = /^https:\/\//i.test(settings.remoteUrl.trim());
  const name = settings.remoteName.trim() || '원격 화면';
  return (
    <ModalFrame title="원격 화면 열기" onClose={onClose}>
      <div className="p-4 space-y-4 overflow-y-auto">
        <p className="text-[13.5px] leading-relaxed text-[#8A8F98]">
          커넥터는 게임 화면을 보내주지 않아요. 화면을 직접 보려면 원격 앱을 열어주세요.
        </p>
        <div className="space-y-2">
          <button
            type="button"
            disabled={!ok}
            onClick={() => {
              if (openSafeLink(settings.remoteUrl)) onClose();
            }}
            className="w-full min-h-[44px] rounded bg-[#EDEDEF] text-[#0B0C0E] hover:bg-white disabled:opacity-40 disabled:hover:bg-[#EDEDEF] text-[14px] font-semibold flex items-center justify-center gap-2 transition-colors"
          >
            <ExternalLink className="w-4 h-4" />
            <span>{name} 열기</span>
          </button>
          <p className="text-[12.5px] text-[#5C616B]">
            {ok ? '링크는 설정에서 바꿀 수 있어요.' : '설정에서 원격 화면 링크(https://)를 먼저 넣어 주세요.'}
          </p>
        </div>
      </div>
    </ModalFrame>
  );
}
