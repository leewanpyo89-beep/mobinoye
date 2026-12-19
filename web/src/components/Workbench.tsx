import { facLive, leftLabel } from '../lib/status';
import { kstHHMM } from '../lib/period';
import type { Dashboard } from '../lib/types';

/** 첫 화면: 지금 가공 중(시설 4곳)과 가공템 개수. 서버 글은 텍스트로만 */
export function Workbench({ data, now }: { data: Dashboard; now: number }) {
  const facs = facLive(data, now);
  const stock = data.pc.stock ?? null;
  return (
    <>
      <section className="border-b border-[#1F2229] px-4 py-3.5">
        <h2 className="text-[13.5px] font-semibold text-[#EDEDEF] mb-1">지금 가공 중</h2>
        <ul>
          {facs.map((f) => (
            <li key={f.fac} className="flex items-center justify-between gap-3 min-h-[44px] border-b border-[#1F2229] last:border-b-0">
              <div className="min-w-0">
                <div className="text-[12px] text-[#8A8F98]">{f.fac}</div>
                <div className={`text-[14px] truncate ${f.name ? 'text-[#EDEDEF] font-medium' : 'text-[#5C616B]'}`}>
                  {f.name || (f.done ? '다 됐어요' : f.known ? '비어 있음' : '아직 못 읽었어요')}
                </div>
              </div>
              <div className="text-right text-[12.5px] tabular-nums flex-shrink-0 leading-snug">
                {f.name && <div className="text-[#34D399]">{f.end == null ? '가공 중' : `${leftLabel(f.end - now)} 남음`}</div>}
                <div className="text-[#8A8F98]">
                  {[f.name ? `대기 ${f.waiting}개` : '', f.done ? `받을 것 ${f.done}` : ''].filter(Boolean).join(' · ')}
                </div>
              </div>
            </li>
          ))}
        </ul>
      </section>

      <section className="border-b border-[#1F2229] px-4 py-3.5">
        <div className="flex items-baseline justify-between gap-2 mb-1">
          <h2 className="text-[13.5px] font-semibold text-[#EDEDEF]">가공템 개수</h2>
          <span className="text-[11.5px] text-[#5C616B] tabular-nums">{stock ? `${kstHHMM(stock.at)} 기준 · 가방+창고` : ''}</span>
        </div>
        {stock ? (
          <ul>
            {stock.items.map((i) => (
              <li key={i.name} className="flex items-center justify-between gap-3 min-h-[40px] border-b border-[#1F2229] last:border-b-0">
                <span className="text-[14px] text-[#EDEDEF]">{i.name}</span>
                <span className="flex items-baseline gap-2 tabular-nums">
                  <span className={`text-[12px] ${i.today > 0 ? 'text-[#34D399]' : 'text-[#5C616B]'}`}>오늘 +{i.today.toLocaleString('ko-KR')}</span>
                  <span className="text-[17px] font-semibold text-[#EDEDEF] min-w-[56px] text-right">{i.qty.toLocaleString('ko-KR')}</span>
                </span>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-[13px] text-[#5C616B] py-2">아직 못 읽었어요. 노동을 켜면 바로 보여요.</p>
        )}
      </section>
    </>
  );
}
