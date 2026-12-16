import { ChevronDown, ChevronRight } from 'lucide-react';
import { useCollapse } from '../hooks/useCollapse';
import { KEYS } from '../lib/storage';
import { whenLabel } from '../lib/status';
import { kstHHMM } from '../lib/period';
import type { BuyRow, BuyShop, Dashboard, WorkshopRow } from '../lib/types';

const fmt = (n: number | null | undefined) =>
  n == null || !Number.isFinite(n) ? '–' : n.toLocaleString('ko-KR');

const CELL = 'px-2 py-2 text-right tabular-nums';

const key = (s: string) => s.replace(/\s+/g, '');

/** 상점표에서 그 재료 찾기(띄어쓰기는 무시) */
function shopOf(list: BuyShop[], name: string): BuyShop | null {
  return list.find((s) => s.name === name) ?? list.find((s) => key(s.name) === key(name)) ?? null;
}

/** 어디에 쓰는지 · 상점 · 가격 (아는 것만) */
function buyDetail(r: BuyRow, shop: BuyShop | null): string {
  const parts: string[] = [];
  if (r.for.length) parts.push(`${r.for.join(', ')}에 써요`);
  if (shop?.shop) parts.push(shop.shop);
  if (shop && shop.price != null) {
    parts.push(`개당 ${fmt(shop.price)}골드${r.buy > 0 ? ` (${fmt(shop.price * r.buy)}골드)` : ''}`);
  }
  return parts.join(' · ');
}

/**
 * 사다 주세요: 채집·가공·제작으로 못 구하는 교환 재료(실행기가 이번 주 남은 교환 기준으로 계산).
 * 살 개수 = 필요 − 가방. 가방에 들어오면 자동 체크, [샀어요]로 직접 체크(이번 주만).
 */
function BuyList({ rows, bought, shops, onBuy }: { rows: BuyRow[]; bought: Set<string>; shops: BuyShop[]; onBuy: (name: string, done: boolean) => void }) {
  const rank = (r: BuyRow) => (r.buy === 0 ? 2 : bought.has(r.name) ? 1 : 0);
  const list = [...rows].sort((a, b) => rank(a) - rank(b));
  const open = rows.filter((r) => rank(r) === 0).length;
  return (
    <div className="border-b border-[#1F2229]">
      <div className="px-4 pt-3 pb-1.5 flex items-baseline justify-between text-[13px]">
        <span className="font-semibold text-[#EDEDEF]">사다 주세요</span>
        <span className={`text-[12.5px] tabular-nums ${open ? 'text-[#F59E0B]' : 'text-[#34D399]'}`}>
          {open ? `${open}개 남음` : '다 챙겼어요'}
        </span>
      </div>
      <ul>
        {list.map((r) => {
          const inBag = r.buy === 0;
          const did = !inBag && bought.has(r.name);
          const detail = buyDetail(r, shopOf(shops, r.name));
          return (
            <li key={r.name} className="px-4 py-1.5 flex items-center justify-between gap-3 border-t border-[#1F2229]">
              <div className="min-w-0 py-0.5">
                <div className={`text-[13.5px] break-keep ${inBag || did ? 'text-[#8A8F98]' : 'text-[#EDEDEF]'}`}>
                  <span className="font-medium">{r.name}</span>
                  <span className="tabular-nums">{inBag ? ` · 가방 ${fmt(r.bag)}/${fmt(r.need)}` : ` ${fmt(r.buy)}개`}</span>
                </div>
                {detail && <div className="text-[12px] text-[#8A8F98] mt-0.5 break-keep">{detail}</div>}
              </div>
              {inBag ? (
                <span className="flex-shrink-0 text-[12.5px] text-[#34D399]">✓ 가방에 있음</span>
              ) : did ? (
                <button
                  type="button"
                  onClick={() => onBuy(r.name, false)}
                  aria-label={`${r.name} 샀어요 되돌리기`}
                  className="flex-shrink-0 min-h-[44px] px-2 text-[12.5px] text-[#34D399] hover:text-[#EDEDEF] transition-colors"
                >
                  ✓ 샀어요 · 되돌리기
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => onBuy(r.name, true)}
                  className="flex-shrink-0 min-h-[44px] px-4 rounded border border-[#2A2D35] bg-[#17191E] text-[13px] font-medium text-[#EDEDEF] hover:bg-[#1F2229] transition-colors"
                >
                  샀어요
                </button>
              )}
            </li>
          );
        })}
      </ul>
      <div className="px-4 pb-2.5 pt-1 text-[12px] text-[#5C616B]">이번 주 남은 교환 기준 · 가방에 들어오면 자동 체크 · 창고는 세지 않아요</div>
    </div>
  );
}

/** 가공 시설 한 줄: '4/7칸 · 실크 가공 중 · 다 끝남 14:20 · 다음 방문 12:05' (글자로만) */
function workshopText(r: WorkshopRow, now: number): string {
  if (r.total === 0) return `비어 있음 · ${r.slots}칸`;
  const parts = [`${r.total}/${r.slots}칸`];
  if (r.done > 0) parts.push(`받을 것 ${r.done}`);
  if (r.busy) parts.push(`${r.busy} 가공 중`);
  if (r.end != null) parts.push(`다 끝남 ${kstHHMM(r.end)}`);
  if (r.visitAt != null) parts.push(r.visitAt <= now ? '지금 들름' : `다음 방문 ${kstHHMM(r.visitAt)}`);
  return parts.join(' · ');
}

/**
 * 곳간·공방: 가방 무게(숫자와 막대만), 교환·구매에 필요한 재료·요리(필요 / 가방 / 부족), 골드, 가공 완료, 가공 시설별 상태.
 * 필요 수 = 1회 재료 수 × 이번 기간에 남은 교환 횟수. 가방만 센다(창고는 없는 셈).
 */
export function Storehouse({
  data,
  now,
  onCollect,
  onBuy,
}: {
  data: Dashboard;
  now: number;
  onCollect: () => void;
  onBuy: (name: string, done: boolean) => void;
}) {
  const m = data.materials;
  const prep = data.prep;
  const bagPct = m && m.bagMax > 0 ? Math.round((m.bagWeight / m.bagMax) * 100) : null;
  // 실행기와 같은 기준(설정 '가방 정리 기준'): 넘으면 노동이 레벨업·기본 재료 채집을 쉼
  const bagLimit = data.settings.laborBagMax;
  const bagFull = bagPct != null && bagPct >= bagLimit;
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
  const buyRows = data.pc.buy;
  const bought = new Set(data.pc.bought);
  const openBuy = buyRows.filter((r) => r.buy > 0 && !bought.has(r.name)).length;
  const shops = Array.isArray(data.pc.workshop) ? data.pc.workshop : [];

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
        <span className="text-[12.5px] text-[#8A8F98] tabular-nums">
          {openBuy > 0 && <span className="text-[#F59E0B] mr-2">사다 주세요 {openBuy}</span>}
          <span className={bagFull ? 'text-[#F87171]' : undefined}>가방 {bagPct == null ? '–' : `${bagPct}%`}</span>
        </span>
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

      {/* 가방 정리 필요 (접혀 있어도 보임): 사다 주세요 바로 위 한 줄 */}
      {bagFull && (
        <div className="border-b border-[#1F2229] px-4 py-2.5 flex items-baseline justify-between gap-3 text-[13px]">
          <span className="font-semibold text-[#F87171]">가방 정리 필요</span>
          <span className="text-[12.5px] text-[#8A8F98] tabular-nums text-right">
            가방 {bagPct}% · {bagLimit}%부터 레벨업 채집을 쉬어요
          </span>
        </div>
      )}

      {/* 사다 주세요 (접혀 있어도 살 게 있으면 보임) */}
      {buyRows.length > 0 && (!collapsed || openBuy > 0) && (
        <BuyList rows={buyRows} bought={bought} shops={data.settings.buyShops} onBuy={onBuy} />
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

      {/* 가공 시설별: 칸 · 가공 중 · 다 끝나는 시각 · 노동이 다음에 들르는 시각 */}
      {!collapsed && shops.length > 0 && (
        <ul className="px-4 pb-3 -mt-1 space-y-1">
          {shops.map((r) => (
            <li key={r.fac} className="text-[12.5px] leading-snug tabular-nums break-keep">
              <span className="text-[#C9CBD1]">{r.fac}</span>
              <span className="text-[#8A8F98]"> · {workshopText(r, now)}</span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
