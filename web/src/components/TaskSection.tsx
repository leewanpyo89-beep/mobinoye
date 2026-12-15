import type { ReactNode } from 'react';
import { isDone, itemsOf, viewCheck } from '../lib/status';
import type { CheckOp, Cycle, Dashboard, Item } from '../lib/types';
import { TaskRow } from './TaskRow';

/** 오늘의 노동 / 이번 주 노동 섹션 */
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
  const doneCount = items.filter((i) => isDone(data, i, now)).length;
  const daily = cycle === '매일';

  return (
    <section>
      <div className="border-b border-[#1F2229] bg-[#111215]/40 px-4 py-2.5 flex items-center justify-between text-[13px]">
        <div className="flex items-center gap-2">
          <span className="font-semibold text-[#EDEDEF]">{daily ? '오늘의 노동' : '이번 주 노동'}</span>
          <span className={`tabular-nums font-medium ${daily ? 'text-[#34D399]' : 'text-[#8A8F98]'}`}>
            {doneCount}/{items.length}
          </span>
        </div>
        <span className="text-[12.5px] text-[#5C616B]">{daily ? '매일 06:00 초기화' : '매주 월 06:00 초기화'}</span>
      </div>

      <div>
        {items.length === 0 ? (
          <div className="border-b border-[#1F2229] px-4 py-3.5 text-[12.5px] text-[#5C616B]">항목이 없어요</div>
        ) : (
          items.map((item) => <TaskRow key={item.id} item={item} check={viewCheck(data, item, now)} onOp={onOp} />)
        )}
      </div>
      {footer}
    </section>
  );
}
