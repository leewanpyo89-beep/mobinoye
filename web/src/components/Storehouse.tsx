import { whenLabel } from '../lib/status';
import type { Dashboard } from '../lib/types';

const fmt = (n: number | null | undefined) =>
  n == null || !Number.isFinite(n) ? '–' : n.toLocaleString('ko-KR');

/** 곳간·공방 (디자인 '재료 · 가공') */
export function Storehouse({ data, now, onCollect }: { data: Dashboard; now: number; onCollect: () => void }) {
  const m = data.materials;
  const s = data.settings;
  const bagPct = m && m.bagMax > 0 ? Math.round((m.bagWeight / m.bagMax) * 100) : null;
  const heavy = bagPct != null && bagPct >= 85;
  const keepLogs = s.tracyHideLimit * s.tracyHideLogs + s.tracyFineLimit * s.tracyFineLogs;
  const ready = m?.alteringDone ?? 0;

  const cells: [string, number | undefined][] = [
    ['통나무', m?.logs],
    ['생가죽', m?.hide],
    ['상급 생가죽', m?.fineHide],
    ['상급 생가죽+', m?.fineHidePlus],
  ];

  return (
    <section className="border-b border-[#1F2229]">
      <div className="border-b border-[#1F2229] bg-[#111215]/40 px-4 py-2.5 flex items-center justify-between text-[13px]">
        <span className="font-semibold text-[#EDEDEF]">곳간·공방</span>
        <span className={`text-[12.5px] font-medium tabular-nums ${heavy ? 'text-[#F59E0B]' : 'text-[#8A8F98]'}`}>
          가방 무게 {bagPct == null ? '–' : `${bagPct}%`}
        </span>
      </div>

      {/* 재료 4칸 */}
      <div className="grid grid-cols-4 divide-x divide-[#1F2229] border-b border-[#1F2229]">
        {cells.map(([label, value]) => (
          <div key={label} className="px-3 py-3 min-w-0">
            <div className="text-[12.5px] leading-tight text-[#8A8F98] break-keep">{label}</div>
            <div className="text-[15px] font-semibold tabular-nums text-[#EDEDEF] mt-0.5 truncate">{fmt(value)}</div>
          </div>
        ))}
      </div>

      {/* 가방 무게 4px 막대 + 안내 */}
      <div className="px-4 py-3 border-b border-[#1F2229] space-y-2">
        <div className="h-[4px] w-full bg-[#1F2229] overflow-hidden">
          <div
            className={`h-full ${heavy ? 'bg-[#F59E0B]' : 'bg-[#34D399]'}`}
            style={{ width: `${bagPct == null ? 0 : Math.min(100, Math.max(0, bagPct))}%` }}
          />
        </div>
        <div className="text-[12.5px] text-[#8A8F98]">
          통나무는 교환용으로 {Number.isFinite(keepLogs) ? keepLogs.toLocaleString('ko-KR') : '–'}개 이상 남겨둬요
        </div>
        <div className="text-[12px] text-[#5C616B] tabular-nums">
          {m ? `${whenLabel(m.at, now)} 기준` : '아직 읽은 기록이 없어요'}
        </div>
      </div>

      {/* 가공 완료 + 받기 */}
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
    </section>
  );
}
