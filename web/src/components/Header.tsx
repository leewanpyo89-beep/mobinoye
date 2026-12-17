import { Settings as SettingsIcon } from 'lucide-react';

/** 홈 헤더: 제목과 설정만 */
export function Header({ onSettings }: { onSettings: () => void }) {
  return (
    <header className="border-b border-[#1F2229] px-4 py-2">
      <div className="flex items-center justify-between gap-2">
        <h1 className="text-[18px] font-semibold tracking-tight text-[#EDEDEF]">모비노예</h1>
        <button
          type="button"
          onClick={onSettings}
          className="min-w-[44px] min-h-[44px] -mr-3 flex items-center justify-center text-[#8A8F98] hover:text-[#EDEDEF]"
          aria-label="설정"
        >
          <SettingsIcon className="w-[18px] h-[18px]" />
        </button>
      </div>
    </header>
  );
}
