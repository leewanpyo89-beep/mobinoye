import { ExternalLink, Settings as SettingsIcon, Terminal } from 'lucide-react';

const ICON_BTN = 'min-w-[44px] min-h-[44px] flex items-center justify-center text-[#8A8F98] hover:text-[#EDEDEF]';

/** 홈 헤더: 제목과 설정. 첫 화면을 줄였을 때는 원격 화면·명령창도 여기 작은 아이콘으로 */
export function Header({ onSettings, onRemote, onClaude }: { onSettings: () => void; onRemote?: () => void; onClaude?: () => void }) {
  return (
    <header className="border-b border-[#1F2229] px-4 py-2">
      <div className="flex items-center justify-between gap-2">
        <h1 className="text-[18px] font-semibold tracking-tight text-[#EDEDEF]">모비노예</h1>
        <div className="flex items-center -mr-3">
          {onRemote && (
            <button type="button" onClick={onRemote} className={ICON_BTN} aria-label="원격 화면 열기" title="원격 화면 열기">
              <ExternalLink className="w-[17px] h-[17px]" />
            </button>
          )}
          {onClaude && (
            <button type="button" onClick={onClaude} className={ICON_BTN} aria-label="Claude에게 떠넘기기" title="Claude에게 떠넘기기">
              <Terminal className="w-[18px] h-[18px]" />
            </button>
          )}
          <button type="button" onClick={onSettings} className={ICON_BTN} aria-label="설정" title="설정">
            <SettingsIcon className="w-[18px] h-[18px]" />
          </button>
        </div>
      </div>
    </header>
  );
}
