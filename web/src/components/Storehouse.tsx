import { ChevronDown, ChevronRight } from 'lucide-react';
import { useCollapse } from '../hooks/useCollapse';
import { KEYS } from '../lib/storage';
import { whenLabel } from '../lib/status';
import type { Dashboard } from '../lib/types';

const fmt = (n: number | null | undefined) =>
  n == null || !Number.isFinite(n) ? '–' : n.toLocaleString('ko-KR');

const CELL = 'px-2 py-2 text-right tabular-nums';

/**
 * 곳간·공방: 가방 무게(숫자와 막대만), 교환·구매에 필요한 재료·요리(필요 / 가방 / 부족), 골드, 가공 완료.
 * 필요 수 = 1회 재료 수 × 이번 기간에 남은 교환 횟수. 가방만 센다(창고는 없는 셈).
 */
export function Storehouse({ data, now, onCollect }: { data: Dashboard; now: number; onCollect: () => void }) {
  const m = data.materials;
  const prep = data.prep;
  const bagPct = m && m.bagMax > 0 ? Math.round((m.bagWeight / m.bagMax) * 100) : null;
  const ready = m?.alteringDone ?? 0;
  const rows = prep.rows;
  const known = rows.every((r) => r.short !== null);
  const readyRows = rows.filter((r) => r.short === 0).length;
  const g = prep.gold;
  const goldShort = g.have == null ? null : Math.max(0, g.need - g.have);
  const total = rows.length + (g.need > 0 ? 1 : 0);
  const done = readyRows + (g.need > 0 && goldShort === 0 ? 1 : 0);
  const allDone = total > 0 && known && done === total;
  const [collapsed, toggle] = useCollapse(KEYS.collapseStore, allDone);
  const Chevron = collapsed ? ChevronRight : ChevronDown;

  return (
    <section className="border-b border-[#1F2229]">
      <button
        type="button"
        onClick={toggle}
        aria-expanded={!collapsed}
        className="w-full min-h-[44px] border-b border-[#1F2229] bg-[#111215]/40 hover:bg-[#17191E] px-4 py-2 flex items-center justify-between text-[13px] text-left transition-colors"
      >
        <span className="flex items-center gap-2">
          <Chevron className="w-4 h-4 text-[#5C616B] -ml-1" />
          <span className="font-semibold text-[#EDEDEF]">곳간·공방</span>
          {total > 0 && (
            <span className={`tabular-nums font-medium ${allDone ? 'text-[#34D399]' : 'text-[#8A8F98]'}`}>
              {known ? `${done}/${total}` : `–/${total}`}
            </span>
          )}
        </span>
        <span className="text-[12.5px] text-[#8A8F98] tabular-nums">가방 {bagPct == null ? '–' : `${bagPct}%`}</span>
      </button>

      {!collapsed && (
        <>
          {/* 가방 무게: 숫자와 막대만 */}
          <div className="px-4 py-3 border-b border-[#1F2229] space-y-1.5">
            <div className="flex items-baseline justify-between text-[13px]">
              <span className="text-[#8A8F98]">가방</span>
              <span className="font-semibold tabular-nums text-[#EDEDEF]">{bagPct == null ? '–' : `${bagPct}%`}</span>
            </div>
            <div className="h-[4px] w-full bg-[#1F2229] overflow-hidden">
              <div
                className="h-full bg-[#8A8F98]"
                style={{ width: `${bagPct == null ? 0 : Math.min(100, Math.max(0, bagPct))}%` }}
              />
            </div>
          </div>

          {/* 교환 준비물: 필요 / 가방 / 부족 */}
          <div className="border-b border-[#1F2229]">
            {rows.length === 0 && g.need === 0 && g.unknown === 0 ? (
              <div className="px-4 py-3 text-[12.5px] text-[#5C616B]">이번 기간에 남은 교환·구매가 없어요</div>
            ) : (
              <table className="w-full text-[13px]">
                <thead>
                  <tr className="text-[12px] text-[#5C616B] border-b border-[#1F2229]">
                    <th className="pl-4 pr-2 py-2 text-left font-medium">교환 준비물</th>
                    <th className={`${CELL} font-medium`}>필요</th>
                    <th className={`${CELL} font-medium`}>가방</th>
                    <th className={`${CELL} pr-4 font-medium`}>부족</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((r) => (
                    <tr key={r.name} className="border-b border-[#1F2229] last:border-b-0">
                      <td className="pl-4 pr-2 py-2 text-[#EDEDEF] break-keep">
                        {r.name}
                        {r.manualCook && <div className="text-[11.5px] text-[#F59E0B] mt-0.5">직접 요리 필요</div>}
                      </td>
                      <td className={`${CELL} text-[#8A8F98]`}>{fmt(r.need)}</td>
                      <td className={`${CELL} text-[#EDEDEF]`}>{fmt(r.bag)}</td>
                      <td
                        className={`${CELL} pr-4 font-semibold ${
                          r.short == null ? 'text-[#5C616B]' : r.short > 0 ? 'text-[#F59E0B]' : 'text-[#34D399]'
                        }`}
                      >
                        {r.short == null ? '–' : r.short > 0 ? fmt(r.short) : '0'}
                      </td>
                    </tr>
                  ))}
                  {(g.need > 0 || g.unknown > 0) && (
                    <tr className="border-t border-[#1F2229]">
                      <td className="pl-4 pr-2 py-2 text-[#EDEDEF]">
                        골드
                        {g.unknown > 0 && <div className="text-[11.5px] text-[#5C616B] mt-0.5">가격 모름 {g.unknown}건 빼고</div>}
                      </td>
                      <td className={`${CELL} text-[#8A8F98]`}>{fmt(g.need)}</td>
                      <td className={`${CELL} text-[#EDEDEF]`}>{fmt(g.have)}</td>
                      <td
                        className={`${CELL} pr-4 font-semibold ${
                          goldShort == null ? 'text-[#5C616B]' : goldShort > 0 ? 'text-[#F59E0B]' : 'text-[#34D399]'
                        }`}
                      >
                        {goldShort == null ? '–' : fmt(goldShort)}
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            )}
            <div className="px-4 pb-2.5 pt-1 text-[12px] text-[#5C616B] tabular-nums">
              {m ? `${whenLabel(m.at, now)} 점호 기준 · 창고는 세지 않아요` : '아직 읽은 기록이 없어요'}
              {m && !m.bagItems && rows.length > 0 ? ' · 다음 점호부터 가방 개수가 보여요' : ''}
            </div>
          </div>
        </>
      )}

      {/* 가공 완료 + 받기 (접혀 있어도 받을 게 있으면 보임) */}
      {(!collapsed || ready > 0) && (
          <div className="px-4 py-3 flex items-center justify-between gap-3">
            <div className="min-w-0">
              <div className="text-[14px] font-medium text-[#EDEDEF]">
                {!m ? '가공 완료 –' : ready > 0 ? `가공 완료 ${ready}건` : '가공 완료 없음'}
              </div>
              <div className="text-[12.5px] text-[#8A8F98] mt-0.5 truncate">
                {!m ? '–' : ready > 0 ? '받을 수 있어요' : '제작대에 남은 품목이 없어요'}
              </div>
            </div>
            <button
              type="button"
              disabled={ready === 0}
              onClick={onCollect}
              className={`min-h-[44px] px-4 rounded border text-[13.5px] font-medium flex-shrink-0 transition-colors ${
                ready > 0
                  ? 'bg-[#EDEDEF] border-[#EDEDEF] text-[#0B0C0E] font-semibold hover:bg-white'
                  : 'bg-[#111215] border-[#1F2229] text-[#5C616B]'
              }`}
            >
              {ready > 0 ? '받기' : '완료'}
            </button>
          </div>
      )}
    </section>
  );
}
