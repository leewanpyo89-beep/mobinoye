import { useNow } from '../hooks/useNow';
import { agoLabel, countdown, facLive, type FacLive } from '../lib/status';
import { kstHHMM } from '../lib/period';
import type { Dashboard } from '../lib/types';

/** 칸마다 한 조각: 다 된 것(초록) · 만드는 중(찬 만큼 초록) · 대기(회색) · 빈 칸(흐림) */
function SlotBar({ f }: { f: FacLive }) {
  const busy = f.name ? 1 : 0;
  const n = Math.max(f.slots, f.done + busy + f.waiting);
  if (!n) return null;
  return (
    <div className="flex gap-[3px] mt-1.5" aria-hidden="true">
      {Array.from({ length: n }, (_, i) => {
        const now = busy > 0 && i === f.done;
        const full = i < f.done;
        const wait = !full && !now && i < f.done + busy + f.waiting;
        return (
          <span key={i} className={`h-[5px] flex-1 rounded-sm overflow-hidden ${full ? 'bg-[#34D399]' : now || wait ? 'bg-[#3A3E48]' : 'bg-[#1C1E24]'}`}>
            {now && <span className="block h-full bg-[#34D399]" style={{ width: `${Math.round((f.ratio ?? 0) * 100)}%` }} />}
          </span>
        );
      })}
    </div>
  );
}

/** 지금 가공 중: 실행기가 보낸 끝나는 시각으로 화면이 1초마다 셈(게임·서버를 더 안 읽음) */
function FacilityList({ data }: { data: Dashboard }) {
  const now = useNow(1000);
  const at = data.pc.workshopAt ?? null;
  return (
    <section className="border-b border-[#1F2229] px-4 py-3.5">
      {at != null && <div className="text-[11.5px] text-[#5C616B] tabular-nums mb-0.5">마지막 확인: {agoLabel(now - at)}</div>}
      <h2 className="text-[13.5px] font-semibold text-[#EDEDEF] mb-1">지금 가공 중</h2>
      <ul>
        {facLive(data, now).map((f) => (
          <li key={f.fac} className="py-2 min-h-[44px] border-b border-[#1F2229] last:border-b-0">
            <div className="flex items-center justify-between gap-3">
              <div className="min-w-0">
                <div className="text-[12px] text-[#8A8F98]">{f.fac}</div>
                <div className={`text-[14px] truncate ${f.name ? 'text-[#EDEDEF] font-medium' : f.done ? 'text-[#34D399] font-medium' : 'text-[#5C616B]'}`}>
                  {f.name || (f.done ? '다 됨(받기 전)' : f.known ? '비어 있음' : '아직 못 읽었어요')}
                </div>
              </div>
              <div className="text-right text-[12.5px] tabular-nums flex-shrink-0 leading-snug">
                {f.name && <div className="text-[#34D399]">{f.end == null ? '가공 중' : `${countdown(f.end - now)} 남음`}</div>}
                <div className="text-[#8A8F98]">
                  {[f.name ? `대기 ${f.waiting}개` : '', f.done ? `받을 것 ${f.done}` : '', f.waiting && f.allEnd != null ? `${kstHHMM(f.allEnd)} 다 끝남` : '']
                    .filter(Boolean)
                    .join(' · ')}
                </div>
              </div>
            </div>
            <SlotBar f={f} />
          </li>
        ))}
      </ul>
    </section>
  );
}

/** 첫 화면: 지금 가공 중(시설 4곳)과 가공템 개수. 서버 글은 텍스트로만 */
export function Workbench({ data }: { data: Dashboard }) {
  const stock = data.pc.stock ?? null;
  return (
    <>
      <FacilityList data={data} />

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
