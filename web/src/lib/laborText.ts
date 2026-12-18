// 노동 기준(설정) 글자 ↔ 서버 목록. 한 줄에 하나, 칸은 '|'로 나눈다.
// - 제작표:   야채볶음 | 요리 | 감자 8, 양파 3        (한 번에 여러 개면 끝에 "| 3개씩", 같은 이름 레시피가 여럿이면 이름#번호)
// - 기본 재료: 통나무 20~40                          (최대를 안 쓰면 최소의 2배)
// - 후반 재료: 특급 목재 20
// - 목표:     최상급 치명타 비약 15                   (이름 유지 수, 0이면 안 만듦)
// - 레벨업 표: 요리 | 요리 | 야채볶음 | 2             (스킬 | 방법 | 대상 | 횟수)
// - 사다 주세요 상점표: 셀러리 | 던바튼 식료품점 | 120   (이름 | 상점 | 가격(골드), 모르는 칸은 비움)
import { LABOR_HOWS, type BuyShop, type LaborBase, type LaborHow, type LaborLate, type LaborLevel, type LaborRecipe, type LaborTarget } from './types';

type Parsed<T> = { list: T[]; error: string | null };

const lines = (text: string) =>
  text
    .split('\n')
    .map((l, i) => ({ n: i + 1, l: l.trim() }))
    .filter((x) => x.l !== '');

const nameOk = (s: string) => s.length > 0 && s.length <= 40;

/** '이름#2' → { name, variant } */
function splitVariant(s: string): { name: string; variant: number | null } | null {
  const m = /^(.*?)\s*#\s*(\d{1,2})$/.exec(s.trim());
  if (!m) return { name: s.trim(), variant: null };
  return { name: m[1].trim(), variant: Number(m[2]) };
}
const withVariant = (name: string, v: number | null) => (v === null ? name : `${name}#${v}`);

/** '감자 8' → { name, qty } */
function nameQty(s: string): { name: string; qty: number } | null {
  const m = /^(.+?)\s+(\d{1,6})$/.exec(s.trim());
  if (!m) return null;
  return { name: m[1].trim(), qty: Number(m[2]) };
}

export function recipesToText(list: LaborRecipe[]): string {
  return list
    .map((r) => {
      const parts = [withVariant(r.name, r.variant), r.how];
      const inputs = r.inputs.map((i) => `${i.name} ${i.qty}`).join(', ');
      if (inputs || r.makes > 1) parts.push(inputs);
      if (r.makes > 1) parts.push(`${r.makes}개씩`);
      return parts.join(' | ');
    })
    .join('\n');
}

export function parseRecipes(text: string): Parsed<LaborRecipe> {
  const list: LaborRecipe[] = [];
  const seen = new Set<string>();
  for (const { n, l } of lines(text)) {
    const at = `제작표 ${n}번째 줄`;
    const cols = l.split('|').map((c) => c.trim());
    if (cols.length < 2 || cols.length > 4) return { list, error: `${at}: '물품 | 방법 | 재료'처럼 써 주세요.` };
    const nv = splitVariant(cols[0]);
    if (!nv || !nameOk(nv.name)) return { list, error: `${at}: 물품 이름은 1~40자예요.` };
    if (!LABOR_HOWS.includes(cols[1] as LaborHow)) return { list, error: `${at}: 방법은 ${LABOR_HOWS.join('/')} 중 하나예요.` };
    const inputs: { name: string; qty: number }[] = [];
    if (cols[2]) {
      for (const part of cols[2].split(',').map((x) => x.trim()).filter(Boolean)) {
        const q = nameQty(part);
        if (!q || !nameOk(q.name) || q.qty < 1) return { list, error: `${at}: 재료는 '감자 8, 양파 3'처럼 써 주세요.` };
        inputs.push(q);
      }
      if (inputs.length > 10) return { list, error: `${at}: 재료는 10개까지예요.` };
    }
    let makes = 1;
    if (cols[3]) {
      const m = /^(\d{1,4})\s*(개씩)?$/.exec(cols[3]);
      if (!m || Number(m[1]) < 1) return { list, error: `${at}: 끝 칸은 '3개씩'처럼 한 번에 만드는 수예요.` };
      makes = Number(m[1]);
    }
    if (seen.has(nv.name)) return { list, error: `${at}: ${nv.name}이(가) 두 번 있어요.` };
    seen.add(nv.name);
    list.push({ name: nv.name, how: cols[1] as LaborHow, makes, variant: nv.variant, inputs });
  }
  if (list.length > 80) return { list, error: '제작표는 80줄까지만 돼요.' };
  return { list, error: null };
}

export function baseToText(list: LaborBase[]): string {
  return list.map((b) => `${b.name} ${b.min}~${b.max}`).join('\n');
}

export function parseBase(text: string): Parsed<LaborBase> {
  const list: LaborBase[] = [];
  const seen = new Set<string>();
  for (const { n, l } of lines(text)) {
    const at = `기본 재료 ${n}번째 줄`;
    const m = /^(.+?)\s+(\d{1,6})(?:\s*~\s*(\d{1,6}))?$/.exec(l);
    if (!m || !nameOk(m[1].trim())) return { list, error: `${at}: '통나무 20~40'(최소~최대)처럼 써 주세요.` };
    const name = m[1].trim();
    const min = Number(m[2]);
    const max = m[3] === undefined ? min * 2 : Number(m[3]);
    if (max < min) return { list, error: `${at}: 최대는 최소보다 작을 수 없어요.` };
    if (seen.has(name)) return { list, error: `${at}: ${name}이(가) 두 번 있어요.` };
    seen.add(name);
    list.push({ name, min, max });
  }
  if (list.length > 40) return { list, error: '기본 재료는 40줄까지만 돼요.' };
  return { list, error: null };
}

export function lateToText(list: LaborLate[]): string {
  return list.map((t) => `${t.name} ${t.target}`).join('\n');
}

export function parseLate(text: string): Parsed<LaborLate> {
  const list: LaborLate[] = [];
  const seen = new Set<string>();
  for (const { n, l } of lines(text)) {
    const at = `후반 재료 ${n}번째 줄`;
    const q = nameQty(l);
    if (!q || !nameOk(q.name) || q.qty < 1) return { list, error: `${at}: '특급 목재 20'(이름 목표)처럼 써 주세요.` };
    if (seen.has(q.name)) return { list, error: `${at}: ${q.name}이(가) 두 번 있어요.` };
    seen.add(q.name);
    list.push({ name: q.name, target: q.qty });
  }
  if (list.length > 60) return { list, error: '후반 재료는 60줄까지만 돼요.' };
  return { list, error: null };
}

export function targetsToText(list: LaborTarget[]): string {
  return list.map((t) => `${t.name} ${t.keep}`).join('\n');
}

export function parseTargets(text: string): Parsed<LaborTarget> {
  const list: LaborTarget[] = [];
  const seen = new Set<string>();
  for (const { n, l } of lines(text)) {
    const at = `목표 ${n}번째 줄`;
    const q = nameQty(l);
    if (!q || !nameOk(q.name) || q.qty > 100000) return { list, error: `${at}: '최상급 치명타 비약 15'(이름 유지 수)처럼 써 주세요.` };
    if (seen.has(q.name)) return { list, error: `${at}: ${q.name}이(가) 두 번 있어요.` };
    seen.add(q.name);
    list.push({ name: q.name, keep: q.qty });
  }
  if (list.length > 10) return { list, error: '목표는 10줄까지만 돼요.' };
  return { list, error: null };
}

export function levelToText(list: LaborLevel[]): string {
  return list.map((e) => [e.skill, e.how, withVariant(e.name, e.variant), String(e.count)].join(' | ')).join('\n');
}

export function parseLevel(text: string): Parsed<LaborLevel> {
  const list: LaborLevel[] = [];
  const seen = new Set<string>();
  const hows: string[] = LABOR_HOWS.filter((h) => h !== '직접');
  for (const { n, l } of lines(text)) {
    const at = `레벨업 표 ${n}번째 줄`;
    const cols = l.split('|').map((c) => c.trim());
    if (cols.length < 3 || cols.length > 4) return { list, error: `${at}: '스킬 | 방법 | 대상 | 횟수'처럼 써 주세요.` };
    if (!nameOk(cols[0])) return { list, error: `${at}: 스킬 이름은 1~40자예요.` };
    if (!hows.includes(cols[1])) return { list, error: `${at}: 방법은 ${hows.join('/')} 중 하나예요.` };
    const nv = splitVariant(cols[2]);
    if (!nv || !nameOk(nv.name)) return { list, error: `${at}: 대상 이름은 1~40자예요.` };
    const count = cols[3] ? Number(cols[3]) : 1;
    if (!Number.isInteger(count) || count < 1 || count > 20) return { list, error: `${at}: 횟수는 1~20이에요.` };
    if (seen.has(cols[0])) return { list, error: `${at}: ${cols[0]}이(가) 두 번 있어요.` };
    seen.add(cols[0]);
    list.push({ skill: cols[0], how: cols[1] as LaborLevel['how'], name: nv.name, variant: nv.variant, count });
  }
  if (list.length > 40) return { list, error: '레벨업 표는 40줄까지만 돼요.' };
  return { list, error: null };
}

export function shopsToText(list: BuyShop[]): string {
  return list.map((s) => [s.name, s.shop, s.price == null ? '' : String(s.price)].join(' | ').replace(/(\s\|\s)+$/, '')).join('\n');
}

export function parseShops(text: string): Parsed<BuyShop> {
  const list: BuyShop[] = [];
  const seen = new Set<string>();
  for (const { n, l } of lines(text)) {
    const at = `상점표 ${n}번째 줄`;
    const cols = l.split('|').map((c) => c.trim());
    if (cols.length < 2 || cols.length > 3) return { list, error: `${at}: '셀러리 | 식료품점 | 120'(이름 | 상점 | 가격)처럼 써 주세요.` };
    const name = cols[0];
    if (!nameOk(name)) return { list, error: `${at}: 이름은 1~40자예요.` };
    const shop = cols[1] ?? '';
    if (shop.length > 40) return { list, error: `${at}: 상점은 40자까지예요.` };
    const raw = (cols[2] ?? '').replace(/[,\s]|골드/g, '');
    if (raw && !/^\d{1,10}$/.test(raw)) return { list, error: `${at}: 가격은 골드 숫자만 써 주세요.` };
    const price = raw ? Number(raw) : null;
    if (!shop && price === null) return { list, error: `${at}: 상점이나 가격 중 하나는 써 주세요.` };
    if (price !== null && price > 1_000_000_000) return { list, error: `${at}: 가격이 너무 커요.` };
    if (seen.has(name)) return { list, error: `${at}: ${name}이(가) 두 번 있어요.` };
    seen.add(name);
    list.push({ name, shop, price });
  }
  if (list.length > 40) return { list, error: '상점표는 40줄까지만 돼요.' };
  return { list, error: null };
}
