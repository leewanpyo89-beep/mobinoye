import type { ToastData } from '../hooks/useToast';

/** 화면 아래 토스트 (디자인 모양). 되돌리기 토스트는 버튼 포함 */
export function Toast({ toast }: { toast: ToastData | null }) {
  if (!toast) return null;
  const border =
    toast.tone === 'error' ? 'border-[#EF4444]/60' : toast.tone === 'success' ? 'border-[#34D399]/60' : 'border-[#2A2D35]';
  const dot = toast.tone === 'error' ? 'bg-[#EF4444]' : toast.tone === 'success' ? 'bg-[#34D399]' : 'bg-[#8A8F98]';
  return (
    <div
      className="fixed left-1/2 -translate-x-1/2 z-[60] w-[92%] max-w-[396px] bottom-[calc(76px+env(safe-area-inset-bottom))]"
      role="status"
      aria-live="polite"
    >
      <div
        className={`px-4 ${toast.undo ? 'py-1.5' : 'py-3'} rounded bg-[#111215] border text-[13.5px] font-medium text-[#EDEDEF] flex items-center gap-2.5 ${border}`}
      >
        <span className={`w-1.5 h-1.5 rounded-full flex-shrink-0 ${dot}`} />
        <span className="flex-1 min-w-0 break-words">{toast.text}</span>
        {toast.undo && (
          <button
            type="button"
            onClick={toast.undo.onClick}
            className="min-h-[44px] -mr-2 px-3 rounded text-[13.5px] font-semibold text-[#34D399] hover:bg-[#1C1E24] flex-shrink-0 transition-colors"
          >
            {toast.undo.label}
          </button>
        )}
      </div>
    </div>
  );
}
