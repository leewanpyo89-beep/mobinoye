import { Check } from 'lucide-react';
import { isMission, parseProgress, sourceLabel } from '../lib/status';
import { prepBadge } from '../lib/trades';
import { effectiveStatus, type CheckOp, type CheckState, type Item, type PrepItem } from '../lib/types';

/** 할 일 한 줄 (디자인 renderTaskRow: 카드 없이 1px 구분선) */
export function TaskRow({
  item,
  check,
  prep,
  now,
  opens = '',
  onOp,
}: {
  item: Item;
  now: number;
  /** 아직 안 열렸으면 '12/21(월)부터'(흐리게, 체크 안 됨) */
  opens?: string;
  check: CheckState | undefined;
  /** 교환 준비 상태(교환·구매 항목만) */
  prep?: PrepItem;
  onOp: (item: Item, op: CheckOp) => void;
}) {
  const status = effectiveStatus(check);
  const done = status === '완료';
  const review = status === '검수 필요';
  // 서버 응답 전의 새 항목(임시 id)은 아직 체크할 수 없다
  const temp = item.id.startsWith('tmp-');

  // 0) 아직 안 열린 줄: 흐리게, 오른쪽 라벨에 여는 날, 누를 수 없음
  if (opens) {
    return (
      <div className="border-b border-[#1F2229] opacity-50" aria-disabled="true">
        <div className="w-full min-h-[44px] px-4 py-1 flex items-center justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0 flex-1">
            <div className="flex-shrink-0">
              <div className="w-[20px] h-[20px] rounded-[4px] border border-[#3A3F4B]" />
            </div>
            <span className="min-w-0 truncate leading-snug">
              <span className="text-[14px] font-medium text-[#EDEDEF]">{item.title}</span>
              {item.place && <span className="ml-1.5 px-1 rounded-[4px] bg-[#1F2229] text-[11px] text-[#8A8F98]">{item.place}</span>}
              {item.desc && <span className="ml-1.5 text-[12px] text-[#8A8F98]">{item.desc}</span>}
            </span>
          </div>
          <span className="flex-shrink-0 text-right leading-tight tabular-nums text-[11.5px] text-[#8A8F98]">{opens}</span>
        </div>
      </div>
    );
  }

  // 1) 미션 줄: 진행도 숫자는 읽기 전용, 숫자 옆 작은 체크 버튼으로 완료 표시만 바꿈, 숫자 밑에 얇은 막대
  if (isMission(item) && !review) {
    const progress = check?.auto?.progress || '';
    const p = parseProgress(progress);
    const pct = done ? 100 : p ? p.pct : 0;
    return (
      <div className="border-b border-[#1F2229] pl-4 pr-1 flex items-center justify-between gap-2">
        <div className="min-w-0 flex-1 flex items-center gap-2">
          <span className={`w-1.5 h-1.5 rounded-full flex-shrink-0 ${done ? 'bg-[#34D399]' : 'bg-[#8A8F98]'}`} />
          <span className="min-w-0 truncate">
            <span className={`text-[14px] font-medium ${done ? 'text-[#5C616B] line-through' : 'text-[#EDEDEF]'}`}>{item.title}</span>
            {item.desc && <span className="ml-1.5 text-[12px] text-[#8A8F98]">{item.desc}</span>}
          </span>
        </div>
        <div className="flex items-center flex-shrink-0">
          <div className="w-[64px] flex flex-col items-end">
            <span className="text-[13.5px] font-semibold tabular-nums text-[#EDEDEF] leading-tight">{progress || '–'}</span>
            <div className="mt-1 h-[2px] w-full bg-[#1F2229] overflow-hidden" aria-hidden="true">
              <div className={`h-full ${done ? 'bg-[#34D399]' : 'bg-[#8A8F98]'}`} style={{ width: `${pct}%` }} />
            </div>
          </div>
          <button
            type="button"
            onClick={() => onOp(item, done ? 'undo' : 'done')}
            disabled={temp}
            aria-pressed={done}
            aria-label={done ? '완료 표시 해제' : '완료로 표시'}
            title={done ? '완료 표시 해제' : '완료로 표시'}
            className="min-w-[44px] min-h-[44px] flex items-center justify-center disabled:opacity-40"
          >
            {done ? (
              <span className="w-[20px] h-[20px] rounded-[4px] bg-[#34D399]/15 border border-[#34D399] text-[#34D399] flex items-center justify-center">
                <Check className="w-3.5 h-3.5 stroke-[2.5]" />
              </span>
            ) : (
              <span className="w-[20px] h-[20px] rounded-[4px] border border-[#3A3F4B] hover:border-[#8A8F98] transition-colors" />
            )}
          </button>
        </div>
      </div>
    );
  }

  // 2) 일반 줄 / 검수 필요 줄
  const sub = review ? check?.auto?.memo || item.desc : item.desc;
  const badge = prepBadge(prep);
  const src = sourceLabel(item, check, now);
  const rowCls = `w-full min-h-[44px] px-4 ${review ? 'pt-2.5 pb-1' : 'py-1'} text-left flex items-center justify-between gap-3`;
  const inner = (
    <>
      <div className="flex items-center gap-3 min-w-0 flex-1">
        <div className="flex-shrink-0">
          {done ? (
            <div className="w-[20px] h-[20px] rounded-[4px] bg-[#34D399]/15 border border-[#34D399] text-[#34D399] flex items-center justify-center">
              <Check className="w-3.5 h-3.5 stroke-[2.5]" />
            </div>
          ) : review ? (
            <div className="w-[20px] h-[20px] rounded-[4px] bg-[#F59E0B]/15 border border-[#F59E0B] text-[#F59E0B] flex items-center justify-center text-[12px] font-bold">
              !
            </div>
          ) : (
            <div className="w-[20px] h-[20px] rounded-[4px] border border-[#3A3F4B]" />
          )}
        </div>

        {review ? (
          <div className="min-w-0">
            <div className="text-[14px] font-medium leading-snug break-words text-[#EDEDEF]">{item.title}</div>
            {sub && <div className="text-[12px] text-[#8A8F98] mt-0.5 break-words">{sub}</div>}
          </div>
        ) : (
          <span className="min-w-0 truncate leading-snug">
            <span className={`text-[14px] font-medium ${done ? 'text-[#5C616B] line-through' : 'text-[#EDEDEF]'}`}>{item.title}</span>
            {item.place && <span className="ml-1.5 px-1 rounded-[4px] bg-[#1F2229] text-[11px] text-[#8A8F98]">{item.place}</span>}
            {badge && !done && (
              <span className={`ml-1.5 text-[12px] ${badge.ok ? 'text-[#34D399]' : 'text-[#F59E0B]'}`}>{badge.text}</span>
            )}
            {sub && <span className="ml-1.5 text-[12px] text-[#8A8F98]">{sub}</span>}
          </span>
        )}
      </div>

      <span
        className={`flex-shrink-0 text-right leading-tight tabular-nums ${review ? 'text-[12px] text-[#F59E0B] font-medium' : 'text-[11.5px] text-[#5C616B]'}`}
      >
        {src.label}
        {src.at && <span className="block text-[10.5px] text-[#5C616B]">{src.at}</span>}
      </span>
    </>
  );

  return (
    <div
      className={`border-b border-[#1F2229] transition-colors ${
        review ? 'bg-[#14120E] border-l-2 border-l-[#F59E0B]' : 'hover:bg-[#17191E]'
      }`}
    >
      {review ? (
        <div className={rowCls}>{inner}</div>
      ) : (
        <button
          type="button"
          onClick={() => onOp(item, done ? 'undo' : 'done')}
          disabled={temp}
          aria-pressed={done}
          aria-busy={temp || undefined}
          className={`${rowCls} disabled:opacity-50`}
        >
          {inner}
        </button>
      )}

      {review && (
        <div className="px-4 pb-2.5 pl-12 grid grid-cols-2 gap-2">
          <button
            type="button"
            onClick={() => onOp(item, 'approve')}
            className="min-h-[44px] rounded bg-[#EDEDEF] text-[#0B0C0E] hover:bg-white text-[13.5px] font-semibold transition-colors"
          >
            검수 통과
          </button>
          <button
            type="button"
            onClick={() => onOp(item, 'reject')}
            className="min-h-[44px] rounded bg-[#1C1E24] border border-[#2A2D35] text-[#EDEDEF] hover:bg-[#242730] text-[13.5px] font-medium transition-colors"
          >
            안 했어요
          </button>
        </div>
      )}
    </div>
  );
}
