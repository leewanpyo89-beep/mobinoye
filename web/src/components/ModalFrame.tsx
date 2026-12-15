import { X } from 'lucide-react';
import type { ReactNode } from 'react';

/** 디자인 모달 틀: 어두운 시트, 1px 테두리 (폰에서는 아래쪽에 붙음) */
export function ModalFrame({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  return (
    <div
      className="fixed inset-0 z-50 bg-black/70 flex items-end sm:items-center justify-center p-4 pb-[calc(16px+env(safe-area-inset-bottom))]"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={title}
        className="w-full max-w-md max-h-[85dvh] flex flex-col bg-[#111215] border border-[#242730] rounded overflow-hidden"
      >
        <div className="px-4 py-3 border-b border-[#1F2229] flex items-center justify-between flex-shrink-0">
          <h3 className="text-[15px] font-semibold text-[#EDEDEF]">{title}</h3>
          <button
            type="button"
            onClick={onClose}
            className="min-w-[44px] min-h-[44px] -mr-2 -my-2 flex items-center justify-center text-[#8A8F98] hover:text-[#EDEDEF]"
            aria-label="닫기"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
        {children}
      </div>
    </div>
  );
}
