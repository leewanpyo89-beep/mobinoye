import { Check } from 'lucide-react';
import { isMission, parseProgress, sourceLabel } from '../lib/status';
import { prepBadge } from '../lib/trades';
import { effectiveStatus, type CheckOp, type CheckState, type Item, type PrepItem } from '../lib/types';

/** 할 일 한 줄 (디자인 renderTaskRow: 카드 없이 1px 구분선) */
export function TaskRow({
  item,
  check,
  prep,
  onOp,
}: {
  item: Item;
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

  // 1) 미션 줄: 진행도 숫자는 읽기 전용, 숫자 옆 작은 체크 버튼으로 완료 표시만 바꿈, 숫자 밑에 얇은 막대
  if (isMission(item) && !review) {
    const progress = check?.auto?.progress || '';
    const p = parseProgress(progress);
    const pct = done ? 100 : p ? p.pct : 0;
    return (
      <div className="border-b border-[#1F2229] pl-4 pr-2 py-1.5 flex items-center justify-between gap-3">
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
            <span className={`w-1.5 h-1.5 rounded-full flex-shrink-0 ${done ? 'bg-[#34D399]' : 'bg-[#8A8F98]'}`} />
            <span
              className={`text-[14.5px] font-medium truncate ${done ? 'text-[#5C616B] line-through' : 'text-[#EDEDEF]'}`}
            >
              {item.title}
            </span>
          </div>
          {item.desc && <div className="text-[12.5px] text-[#8A8F98] mt-0.5 pl-3.5">{item.desc}</div>}
        </div>
        <div className="flex items-center flex-shrink-0">
          <div className="w-[64px] flex flex-col items-end">
            <span className="text-[14.5px] font-semibold tabular-nums text-[#EDEDEF] leading-tight">{progress || '–'}</span>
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
  const rowCls = 'w-full min-h-[54px] px-4 py-3 text-left flex items-center justify-between gap-3';
  const inner = (
    <>
        <div className="flex items-start gap-3 min-w-0">
          <div className="mt-0.5 flex-shrink-0">
            {done ? (
              <div className="w-[18px] h-[18px] rounded-[4px] bg-[#34D399]/15 border border-[#34D399] text-[#34D399] flex items-center justify-center">
                <Check className="w-3.5 h-3.5 stroke-[2.5]" />
              </div>
            ) : review ? (
              <div className="w-[18px] h-[18px] rounded-[4px] bg-[#F59E0B]/15 border border-[#F59E0B] text-[#F59E0B] flex items-center justify-center text-[12px] font-bold">
                !
              </div>
            ) : (
              <div className="w-[18px] h-[18px] rounded-[4px] border border-[#3A3F4B]" />
            )}
          </div>

          <div className="min-w-0">
            <div
              className={`text-[14.5px] font-medium leading-snug break-words ${
                done ? 'text-[#5C616B] line-through' : 'text-[#EDEDEF]'
              }`}
            >
              {item.title}
              {item.place && (
                <span className="inline-block ml-1.5 align-[1px] px-1.5 rounded-[4px] bg-[#1F2229] text-[11.5px] font-normal text-[#8A8F98]">
                  {item.place}
                </span>
              )}
            </div>
            {sub && <div className="text-[12.5px] text-[#8A8F98] mt-0.5 break-words">{sub}</div>}
            {badge && !done && (
              <div className={`text-[12px] mt-0.5 break-words ${badge.ok ? 'text-[#34D399]' : 'text-[#F59E0B]'}`}>{badge.text}</div>
            )}
          </div>
        </div>

        <span className={`text-[12.5px] flex-shrink-0 ${review ? 'text-[#F59E0B] font-medium' : 'text-[#5C616B]'}`}>
          {sourceLabel(item, check)}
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
        <div className="px-4 pb-3.5 pl-11 grid grid-cols-2 gap-2">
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
