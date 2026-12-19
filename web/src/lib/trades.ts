// 교환·구매 정보 도우미: 관리 화면의 글자 ↔ 서버 자료, 마을별 묶기, 예전 자료 채우기
import type { Dashboard, Item, Prep, PrepItem, Trade, TradeInput } from './types';

export const EMPTY_PREP: Prep = { rows: [], gold: { need: 0, have: null, unknown: 0 }, items: {}, names: [] };

/** 예전 저장본·예전 서버 응답에 없는 칸을 채운다(화면이 깨지지 않게) */
export function normalizeDashboard(d: Dashboard): Dashboard {
  const items = d.items.map((i) => ({
    ...i,
    town: typeof i.town === 'string' ? i.town : '',
    place: typeof i.place === 'string' ? i.place : '',
    trades: Array.isArray(i.trades) ? i.trades : [],
  }));
  const pc = {
    ...d.pc,
    manualCook: Array.isArray(d.pc?.manualCook) ? d.pc.manualCook : [],
    planNow: typeof d.pc?.planNow === 'string' ? d.pc.planNow : '',
    planNext: typeof d.pc?.planNext === 'string' ? d.pc.planNext : '',
    blocked: Array.isArray(d.pc?.blocked) ? d.pc.blocked : [],
    buy: Array.isArray(d.pc?.buy) ? d.pc.buy.map((r) => ({ ...r, for: Array.isArray(r.for) ? r.for : [] })) : [],
    bought: Array.isArray(d.pc?.bought) ? d.pc.bought : [],
    workshop: Array.isArray(d.pc?.workshop) ? d.pc.workshop : [],
    workshopAt: typeof d.pc?.workshopAt === 'number' ? d.pc.workshopAt : null,
    stock: d.pc?.stock && Array.isArray(d.pc.stock.items) ? { ...d.pc.stock, notes: Array.isArray(d.pc.stock.notes) ? d.pc.stock.notes : [] } : null,
    handPut: Array.isArray(d.pc?.handPut) ? d.pc.handPut : [],
  };
  const arr = <T,>(v: T[] | undefined): T[] => (Array.isArray(v) ? v : []);
  const settings = {
    ...d.settings,
    laborPlan: d.settings?.laborPlan === '전체' ? ('전체' as const) : ('아랫단계' as const),
    homeTasks: d.settings?.homeTasks === '보임' ? ('보임' as const) : ('숨김' as const),
    homeStore: d.settings?.homeStore === '보임' ? ('보임' as const) : ('숨김' as const),
    laborBlockHours: Number.isFinite(d.settings?.laborBlockHours) ? d.settings.laborBlockHours : 3,
    laborLevelKeep: Number.isFinite(d.settings?.laborLevelKeep) ? d.settings.laborLevelKeep : 20,
    laborBagMax: Number.isFinite(d.settings?.laborBagMax) ? d.settings.laborBagMax : 85,
    laborLevelGather: Number.isFinite(d.settings?.laborLevelGather) ? d.settings.laborLevelGather : 30,
    laborUnitMin: Number.isFinite(d.settings?.laborUnitMin) ? d.settings.laborUnitMin : 20,
    laborFishMin: Number.isFinite(d.settings?.laborFishMin) ? d.settings.laborFishMin : 10,
    laborLevelFirst: typeof d.settings?.laborLevelFirst === 'string' && d.settings.laborLevelFirst ? d.settings.laborLevelFirst : '중갑 제작, 경갑 제작',
    laborRecipes: arr(d.settings?.laborRecipes),
    laborBase: arr(d.settings?.laborBase),
    laborLate: arr(d.settings?.laborLate),
    laborLevel: arr(d.settings?.laborLevel),
    laborTargets: arr(d.settings?.laborTargets),
    buyShops: arr(d.settings?.buyShops),
  };
  const materials = d.materials ? { ...d.materials, bagItems: d.materials.bagItems ?? null } : null;
  const prep = d.prep && Array.isArray(d.prep.rows) ? d.prep : EMPTY_PREP;
  return { ...d, items, pc, materials, prep, settings };
}

const fmtNum = (n: number) => n.toLocaleString('ko-KR');

/** 교환 정보 → 관리 화면 글자 (한 줄에 교환 하나) */
export function tradesToText(trades: Trade[]): string {
  return trades
    .map((t) => {
      const opts = t.options.map((o) => o.map((i) => `${i.name} ${i.qty}`).join(', ')).join(' | ');
      const gold = t.gold === 0 ? '' : `골드 ${t.gold === null ? '?' : t.gold}`;
      const body = [opts, gold].filter(Boolean).join(', ');
      return body + (t.times > 1 ? ` ×${t.times}` : '');
    })
    .join('\n');
}

/**
 * 관리 화면 글자 → 교환 정보.
 * 한 줄 = 교환 하나. "야채볶음 2" / "크림소스 스테이크 2, 사과 수플레 2" / "사과 주스 1 | 연금술 부스러기 3"(또는)
 * / "골드 61500" / "골드 ?"(가격 모름) / 끝에 "×4"(기간당 횟수, 없으면 1)
 */
export function parseTrades(text: string): { trades: Trade[]; error: string | null } {
  const trades: Trade[] = [];
  const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  for (let n = 0; n < lines.length; n++) {
    let line = lines[n];
    const where = `${n + 1}번째 줄`;
    let times = 1;
    const tm = /\s*[×xX*]\s*([\d,]+)\s*회?\s*$/.exec(line);
    if (tm) {
      times = Number(tm[1].replace(/,/g, ''));
      line = line.slice(0, tm.index).trim();
    }
    if (!Number.isInteger(times) || times < 1 || times > 1000) return { trades: [], error: `${where}: 횟수는 1~1000이에요.` };
    let gold: number | null = 0;
    const options: TradeInput[][] = [];
    for (const part of line.split(/\s*\|\s*|\s+또는\s+/)) {
      const opt: TradeInput[] = [];
      // 쉼표 뒤가 숫자 세 자리면 천 단위 쉼표(61,500)라서 나누지 않는다
      for (const raw of part.split(/,(?!\d{3}(?!\d))/)) {
        const tok = raw.trim();
        if (!tok) continue;
        const g = /^골드\s*(\?|[\d,]+)$/.exec(tok) ?? /^([\d,]+)\s*골드$/.exec(tok);
        if (g) {
          gold = g[1] === '?' ? null : Number(g[1].replace(/,/g, ''));
          continue;
        }
        const m = /^(.+?)\s+([\d,]+)\s*개?$/.exec(tok);
        if (!m) return { trades: [], error: `${where}: '${tok}'을(를) 읽지 못했어요. "이름 개수"로 써 주세요.` };
        const qty = Number(m[2].replace(/,/g, ''));
        if (!Number.isInteger(qty) || qty < 1 || qty > 100000) return { trades: [], error: `${where}: 개수는 1 이상이에요.` };
        if (m[1].length > 40) return { trades: [], error: `${where}: 이름은 40자까지예요.` };
        opt.push({ name: m[1].trim(), qty });
      }
      if (opt.length) options.push(opt);
    }
    if (!options.length && gold === 0) return { trades: [], error: `${where}: 재료나 골드가 있어야 해요.` };
    if (options.length > 4 || options.some((o) => o.length > 6)) return { trades: [], error: `${where}: 재료가 너무 많아요.` };
    trades.push({ options, gold, times });
  }
  if (trades.length > 10) return { trades: [], error: '교환은 10줄까지예요.' };
  return { trades, error: null };
}

/** 마을별로 묶기: 마을 없는 항목이 먼저, 그다음 마을이 처음 나온 순서대로 (항목 순서는 그대로) */
export function groupByTown(items: Item[]): { town: string; items: Item[] }[] {
  const groups: { town: string; items: Item[] }[] = [];
  const byTown = new Map<string, { town: string; items: Item[] }>();
  const none = { town: '', items: [] as Item[] };
  for (const it of items) {
    const t = it.town.trim();
    if (!t) {
      none.items.push(it);
      continue;
    }
    let g = byTown.get(t);
    if (!g) {
      g = { town: t, items: [] };
      byTown.set(t, g);
      groups.push(g);
    }
    g.items.push(it);
  }
  return none.items.length ? [none, ...groups] : groups;
}

/** 할 일 줄 옆 작은 글자: '준비됨' / '부족: 야채볶음 2' / '' */
export function prepBadge(p: PrepItem | undefined): { text: string; ok: boolean } | null {
  if (!p) return null;
  if (p.ready === true) return { text: '준비됨', ok: true };
  if (p.ready === false) {
    const parts = p.short.map((s) => `${s.name} ${fmtNum(s.qty)}`);
    if (p.goldShort > 0) parts.push(`골드 ${fmtNum(p.goldShort)}`);
    const shown = parts.slice(0, 2).join(', ') + (parts.length > 2 ? ` 외 ${parts.length - 2}` : '');
    return { text: `부족: ${shown}`, ok: false };
  }
  return null;
}
