import { ChevronRight, Terminal } from 'lucide-react';

/** 하단 고정 바: Claude에게 떠넘기기 */
export function BottomBar({ onOpen }: { onOpen: () => void }) {
  return (
    <div className="border-t border-[#1F2229] bg-[#111215] p-3 pb-[calc(12px+env(safe-area-inset-bottom))] flex-shrink-0">
      <button
        type="button"
        onClick={onOpen}
        className="w-full min-h-[46px] px-3.5 rounded bg-[#1C1E24] border border-[#2A2D35] hover:bg-[#242730] flex items-center justify-between text-[14px] font-medium text-[#EDEDEF] transition-colors"
      >
        <div className="flex items-center gap-2.5">
          <Terminal className="w-4 h-4 text-[#8A8F98]" />
          <span>Claude에게 떠넘기기</span>
        </div>
        <ChevronRight className="w-4 h-4 text-[#8A8F98]" />
      </button>
    </div>
  );
}
