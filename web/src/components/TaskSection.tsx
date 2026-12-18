import { ChevronDown, ChevronRight } from 'lucide-react';
import type { ReactNode } from 'react';
import { useCollapse } from '../hooks/useCollapse';
import { KEYS } from '../lib/storage';
import { isDone, isPeriodOver, itemsOf, opensLabel, viewCheck } from '../lib/status';
import { groupByTown } from '../lib/trades';
import type { CheckOp, Cycle, Dashboard, Item } from '../lib/types';
import { TaskRow } from './TaskRow';

/** 오늘의 노동 / 이번 주 노동 섹션 (제목을 누르면 접기·펴기, 마을별로 묶음) */
export function TaskSection({
  data,
  now,
  cycle,
  onOp,
  footer,
}: {
  data: Dashboard;
  now: number;
  cycle: Cycle;
  onOp: (item: Item, op: CheckOp) => void;
  footer?: ReactNode;
}) {
  const items = itemsOf(data, cycle);
  // 아직 안 열린 항목(여는 날 전)은 흐리게 보여 주기만 하고 세지 않음
  const open = items.filter((i) => !opensLabel(data, i, now));
  const doneCount = open.filter((i) => isDone(data, i, now)).length;
  const daily = cycle === '매일';
  const allDone = open.length > 0 && doneCount === open.length;
  const [collapsed, toggle] = useCollapse(daily ? KEYS.collapseDaily : KEYS.collapseWeekly, allDone);
  const title = daily ? '오늘의 노동' : '이번 주 노동';
  const groups = groupByTown(items);
  const Chevron = collapsed ? ChevronRight : ChevronDown;

  return (
    <section>
      <button
        type="button"
        onClick={toggle}
        aria-expanded={!collapsed}
        className="w-full min-h-[44px] border-b border-[#1F2229] bg-[#111215]/40 hover:bg-[#17191E] px-4 py-2 flex items-center justify-between text-[13px] text-left transition-colors"
      >
        <span className="flex items-center gap-2">
          <Chevron className="w-4 h-4 text-[#5C616B] -ml-1" />
          <span className="font-semibold text-[#EDEDEF]">{title}</span>
          <span className={`tabular-nums font-medium ${allDone || daily ? 'text-[#34D399]' : 'text-[#8A8F98]'}`}>
            {doneCount}/{open.length}
          </span>
        </span>
        <span className="text-[12.5px] text-[#5C616B]">{daily ? '매일 06:00 초기화' : '매주 월 06:00 초기화'}</span>
      </button>

      {!collapsed && (
        <div>
          {items.length === 0 ? (
            <div className="border-b border-[#1F2229] px-4 py-3.5 text-[12.5px] text-[#5C616B]">항목이 없어요</div>
          ) : (
            groups.map((g) => (
              <div key={g.town || '-'}>
                {g.town && (
                  <div className="border-b border-[#1F2229] px-4 pt-2.5 pb-1.5 text-[12px] font-semibold text-[#8A8F98] tracking-wide">
                    {g.town}
                  </div>
                )}
                {g.items.map((item) => (
                  <TaskRow
                    key={item.id}
                    item={item}
                    check={viewCheck(data, item, now)}
                    now={now}
                    opens={opensLabel(data, item, now)}
                    prep={isPeriodOver(data, cycle, now) ? undefined : data.prep.items[item.id]}
                    onOp={onOp}
                  />
                ))}
              </div>
            ))
          )}
        </div>
      )}
      {footer}
    </section>
  );
}
