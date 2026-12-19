// 개발용 가짜 서버 (메모리 상태, 지연 300ms).
// api.ts에서 import.meta.env.DEV이고 서버 주소가 'mock'일 때만 동적으로 불러온다 → 배포 빌드에는 들어가지 않는다.
// 토큰이 'bad'면 forbidden을 돌려준다(연결 화면 시험용).
import {
  dayKey,
  isAcceptablePeriodKey,
  nextDailyReset,
  nextWeeklyReset,
  weekKey,
} from './period';
import type {
  CheckState,
  CmdKind,
  CmdSource,
  Command,
  Cycle,
  Dashboard,
  Item,
  Kind,
  Materials,
  PcState,
  Prep,
  Settings,
  Trade,
} from './types';

/** 배포 빌드에 이 파일이 섞였는지 찾을 때 쓰는 표식 */
export const MOCK_MARKER = 'MOBINOYE_DEV_MOCK_SERVER_7f3a';

const DELAY_MS = 300;
const MIN = 60_000;

type Req = Record<string, unknown>;
type Res = Record<string, unknown>;

interface StoredItem extends Item {
  deletedAt: number | null;
}

const t0 = Date.now();

const items: StoredItem[] = [
  ['i1', '매일', '일일 미션', '미션 진행도 · 자동', '자동', 'mission:daily'],
  ['i2', '매일', '트레이시 · 생가죽 교환', '통나무 1개씩 하루 10회', '자동', 'barter:tracy_hide'],
  ['i3', '매일', '트레이시 · 상급 생가죽 교환', '통나무 10개씩 하루 10회', '자동', 'barter:tracy_fine'],
  ['i4', '매일', '말콤 · 생가죽 구매', '상점 · 30개', '자동', 'shop:malcolm_hide'],
  ['i5', '매일', '코너 · 상급 생가죽+ 구매', '상점 · 30개', '자동', 'shop:connor_fineplus'],
  ['i6', '매일', '아르바이트', '커넥터로 못 읽어요', '직접', ''],
  ['i7', '매주', '주간 미션', '미션 진행도 · 자동', '자동', 'mission:weekly'],
  ['i8', '매주', '어비스', '성장 가이드', '자동', 'growth:abyss'],
  ['i9', '매주', '레이드', '성장 가이드', '자동', 'growth:raid'],
].map(([id, cycle, title, desc, kind, autoKey], idx) => ({
  id: id as string,
  cycle: cycle as Cycle,
  title: title as string,
  desc: desc as string,
  kind: kind as Kind,
  autoKey: autoKey as string,
  order: idx < 6 ? idx : idx - 6,
  town: '',
  place: '',
  trades: [] as Trade[],
  deletedAt: null,
}));

// 교환 항목 예시(마을별 묶음·곳간 표 시험용)
const tr = (name: string, qty: number, times = 1): Trade => ({ options: [[{ name, qty }]], gold: 0, times });
items.push(
  { id: 'i10', cycle: '매일', title: '라사 · 고급 연금술 재연소 촉매', desc: '사과 주스 1개 또는 연금술 부스러기 3개 · 게임에서 확인 필요', kind: '직접', autoKey: '', order: 6, town: '티르코네일', place: '학교', trades: [{ options: [[{ name: '사과 주스', qty: 1 }], [{ name: '연금술 부스러기', qty: 3 }]], gold: 0, times: 1 }], deletedAt: null },
  { id: 'i11', cycle: '매주', title: '앨빈 · 상급 목재 교환', desc: '야채볶음 2개 → 상급 목재 8개', kind: '직접', autoKey: '', order: 3, town: '두갈드아일', place: '벌목장', trades: [tr('야채볶음', 2)], deletedAt: null },
  { id: 'i12', cycle: '매주', title: '아그네스 · 산뜻 버섯 진액 구매', desc: '30개 · 개당 2,050골드', kind: '직접', autoKey: '', order: 4, town: '이멘마하', place: '힐러', trades: [{ options: [], gold: 61500, times: 1 }], deletedAt: null },
  { id: 'i13', cycle: '매주', title: '델렌 · 교환·구매', desc: '가든 샐러드 4개 → 특급 목재 2개 외', kind: '직접', autoKey: '', order: 5, town: '이멘마하', place: '잡화점', trades: [tr('가든 샐러드', 4), tr('호박 수프', 8), { options: [], gold: 35000, times: 7 }], deletedAt: null },
  // 아직 안 열린 항목(여는 날 전: 흐리게 + 'M/D(요일)부터', 세기에서 뺌)
  { id: 'i14', cycle: '매주', title: '크라테아 레이드', desc: '시즌3', kind: '직접', autoKey: '', order: 6, town: '', place: '', trades: [], opensOn: '2099-12-21', deletedAt: null },
);
items[1].town = '두갈드아일';
items[1].place = '벌목 캠프';
items[2].town = '두갈드아일';
items[2].place = '벌목 캠프';

/** 체크: '항목id|기간키' → 상태 */
const checks = new Map<string, CheckState>();
const ck = (itemId: string, key: string) => `${itemId}|${key}`;

{
  const d = dayKey(t0);
  const w = weekKey(t0);
  const at = t0 - 25 * MIN;
  checks.set(ck('i1', d), { auto: { status: '안 함', progress: '5/7', memo: '', at } });
  checks.set(ck('i2', d), { auto: { status: '완료', progress: '10/10', memo: '', at } });
  checks.set(ck('i3', d), { auto: { status: '완료', progress: '10/10', memo: '', at } });
  checks.set(ck('i4', d), {
    auto: { status: '검수 필요', progress: '', memo: '골드 변화가 애매해요 (−7,200 / 예상 −7,500)', at },
  });
  checks.set(ck('i7', w), { auto: { status: '안 함', progress: '12/20', memo: '', at } });
  checks.set(ck('i8', w), { auto: { status: '완료', progress: '', memo: '', at } });
}

const pc: PcState = {
  lastReport: t0 - 40_000,
  gameRunning: true,
  connector: '정상',
  currentCmdId: 'mock-c3',
  progress: '철 광석 채집 (철괴용)',
  lastRollCall: t0 - 25 * MIN,
  lastRollCallOk: t0 - 25 * MIN,
  popupMinutes: 38,
  runnerStart: t0 - 180 * MIN,
  lastError: '',
  manualCook: ['호박 수프'],
  planNow: '철 광석 채집 (철괴용)',
  planNext: '거미줄 채집 (실크용)',
  blocked: [],
  buy: [
    { name: '셀러리', need: 6, bag: 2, buy: 4, for: ['가든 샐러드'] },
    { name: '식용유', need: 6, bag: 0, buy: 6, for: ['가든 샐러드'] },
    { name: '생강', need: 4, bag: 1, buy: 3, for: ['호박 수프'] },
    { name: '후추', need: 3, bag: 3, buy: 0, for: ['크림소스 스테이크'] },
  ],
  bought: ['생강'],
  workshop: [
    { fac: '옷감 가공 시설', slots: 7, total: 4, done: 1, busy: '실크', end: t0 + 5 * MIN, visitAt: t0 + 12 * MIN,
      queue: [{ name: '실크', end: t0 + 0.4 * MIN, sec: 90 }, { name: '실크', end: t0 + 1.9 * MIN, sec: 90 }, { name: '옷감', end: t0 + 5 * MIN, sec: 186 }] },
    { fac: '금속 가공 시설', slots: 8, total: 2, done: 0, busy: '철괴(철 광석)', end: t0 + 1 * MIN, visitAt: t0 + 12 * MIN,
      queue: [{ name: '철괴(철 광석)', end: t0 + 0.15 * MIN, sec: 30 }, { name: '철괴(철 광석)', end: t0 + 0.3 * MIN, sec: 30 }] },
    { fac: '목재 가공 시설', slots: 7, total: 0, done: 0, busy: '', end: null, visitAt: null, queue: [] },
    { fac: '가죽 가공 시설', slots: 7, total: 5, done: 3, busy: '상급 가죽', end: t0 + 79 * MIN, visitAt: t0 + 29 * MIN,
      queue: [{ name: '상급 가죽', end: t0 + 29 * MIN, sec: 3000 }, { name: '상급 가죽', end: t0 + 79 * MIN, sec: 3000 }] },
  ],
  workshopAt: t0 - 1.4 * MIN,
  stock: {
    at: t0 - 2 * MIN,
    bagPct: 41,
    items: [
      { name: '목재', qty: 47, today: 21 },
      { name: '철괴', qty: 1027, today: 118 },
      { name: '실크', qty: 16, today: 4 },
      { name: '옷감', qty: 124, today: 0 },
      { name: '가죽', qty: 2, today: 0 },
    ],
    notes: [],
  },
  handPut: [{ name: '목재', makes: 50, n: 3, raw: '통나무', have: 463, free: 7, due: true }],
  labor: { mode: '노동', state: '실행', until: null, why: '' },
};

const commands: Command[] = [
  {
    id: 'mock-c1',
    text: '점호',
    kind: '점호',
    source: '자동',
    status: '완료',
    result: '점호 끝. 트레이시 교환 2건은 완료, 말콤 구매는 골드 변화가 애매해서 검수 필요로 뒀어요.',
    progress: '',
    createdAt: t0 - 26 * MIN,
    startedAt: t0 - 26 * MIN,
    endedAt: t0 - 25 * MIN,
  },
  {
    id: 'mock-c2',
    text: '가공품 수거',
    kind: '수거',
    source: '버튼',
    status: '실패',
    result: '실패: 팝업 확인 필요',
    progress: '',
    createdAt: t0 - 20 * MIN,
    startedAt: t0 - 20 * MIN,
    endedAt: t0 - 19 * MIN,
  },
  {
    id: 'mock-c3',
    text: '노동 시작',
    kind: '노동',
    source: '버튼',
    status: '진행',
    result: '',
    progress: '경갑 제작 12/30',
    createdAt: t0 - 8 * MIN,
    startedAt: t0 - 7 * MIN,
    endedAt: null,
  },
];

const materials: NonNullable<Materials> = {
  at: t0 - 25 * MIN,
  dayKey: dayKey(t0),
  logs: 342,
  hide: 18,
  fineHide: 4,
  fineHidePlus: 2,
  gold: 1_234_567,
  bagWeight: 89,
  bagMax: 100,
  alteringDone: 2,
  bagItems: { 통나무: 40, '연금술 부스러기': 33745, 야채볶음: 2, '가든 샐러드': 1 },
};

let settings: Settings = {
  remoteName: 'Chrome 원격 데스크톱',
  remoteUrl: 'https://remotedesktop.google.com/access',
  rollCallAlertHour: 22,
  popupLimitMin: 60,
  tracyHideLimit: 10,
  tracyHideLogs: 1,
  tracyFineLimit: 10,
  tracyFineLogs: 10,
  malcolmQty: 30,
  malcolmGold: 7500,
  connorQty: 30,
  connorGold: 18000,
  goldTolerance: 5000,
  nameLogs: '통나무',
  nameHide: '생가죽',
  nameFineHide: '상급 생가죽',
  nameFineHidePlus: '상급 생가죽+',
  modelRollCall: '',
  modelCollect: '',
  modelLabor: '',
  modelChat: '',
  laborPlan: '아랫단계',
  homeTasks: '숨김',
  homeStore: '숨김',
  laborBlockHours: 3,
  laborLevelKeep: 20,
  laborBagMax: 85,
  laborLevelGather: 30,
  laborUnitMin: 20,
  laborFishMin: 10,
  laborLevelFirst: '중갑 제작, 경갑 제작',
  laborRecipes: [
    { name: '야채볶음', how: '요리', makes: 1, variant: null, inputs: [{ name: '감자', qty: 8 }, { name: '양파', qty: 3 }, { name: '양배추', qty: 6 }, { name: '허브', qty: 2 }] },
    { name: '강철괴', how: '가공', makes: 3, variant: null, inputs: [{ name: '철괴', qty: 3 }] },
    { name: '농어', how: '낚시', makes: 1, variant: null, inputs: [] },
    { name: '호박 수프', how: '직접', makes: 1, variant: null, inputs: [] },
  ],
  laborBase: [{ name: '통나무', min: 20, max: 40 }, { name: '감자', min: 20, max: 40 }],
  laborLate: [{ name: '상급 목재', target: 20 }, { name: '특급 목재', target: 20 }],
  laborLevel: [
    { skill: '요리', how: '요리', name: '야채볶음', variant: null, count: 2 },
    { skill: '목공', how: '제작', name: '라이트 크로스보우S', variant: null, count: 3 },
  ],
  laborTargets: [{ name: '최상급 치명타 비약', keep: 15 }, { name: '상급 산성 마법 유탄', keep: 0 }, { name: '파이크퍼치 필레 리소토', keep: 5 }],
  buyShops: [{ name: '셀러리', shop: '던바튼 식료품점', price: 120 }, { name: '식용유', shop: '', price: 300 }],
};

let pair: { code: string; expiresAt: number } | null = null;

const fail = (error: string, message: string): Res => ({ ok: false, error, message });
const str = (v: unknown) => (typeof v === 'string' ? v : '');
const clone = <T>(v: T): T => structuredClone(v);

function liveItems(): Item[] {
  return items
    .filter((i) => i.deletedAt == null)
    .sort((a, b) => (a.cycle === b.cycle ? a.order - b.order : a.cycle === '매일' ? -1 : 1))
    .map(({ deletedAt: _d, ...rest }) => rest);
}

/** 서버 Needs.js computePrep_를 줄인 것(개발 화면 확인용) */
function mockPrep(list: Item[], map: Record<string, CheckState>): Prep {
  const bag = materials.bagItems ?? {};
  const need = new Map<string, number>();
  const prep: Prep = { rows: [], gold: { need: 0, have: materials.gold, unknown: 0 }, items: {}, names: [] };
  for (const it of list) {
    const st = map[it.id]?.manual?.status ?? map[it.id]?.auto?.status;
    const trades: Trade[] =
      it.autoKey === 'barter:tracy_hide' ? [tr(settings.nameLogs, settings.tracyHideLogs, settings.tracyHideLimit)]
        : it.autoKey === 'barter:tracy_fine' ? [tr(settings.nameLogs, settings.tracyFineLogs, settings.tracyFineLimit)]
          : it.trades;
    if (!trades.length || st === '완료') continue;
    const short: { name: string; qty: number }[] = [];
    for (const t of trades) {
      if (t.gold) prep.gold.need += t.gold * t.times;
      if (t.gold === null) prep.gold.unknown++;
      const o = t.options.find((op) => op.every((i) => (bag[i.name] ?? 0) >= i.qty * t.times)) ?? t.options[0];
      for (const i of o ?? []) {
        const q = i.qty * t.times;
        need.set(i.name, (need.get(i.name) ?? 0) + q);
        if ((bag[i.name] ?? 0) < q) short.push({ name: i.name, qty: q - (bag[i.name] ?? 0) });
      }
    }
    prep.items[it.id] = { ready: short.length === 0, short, goldShort: 0, goldUnknown: false };
  }
  prep.rows = [...need].map(([name, n]) => {
    const b = bag[name] ?? 0;
    return { name, need: n, bag: b, short: Math.max(0, n - b), manualCook: pc.manualCook.includes(name) };
  });
  prep.names = prep.rows.map((r) => r.name);
  return prep;
}

function dashboard(): Res {
  const now = Date.now();
  const d = dayKey(now);
  const w = weekKey(now);
  const list = liveItems();
  const map: Record<string, CheckState> = {};
  for (const it of list) {
    const c = checks.get(ck(it.id, it.cycle === '매주' ? w : d));
    if (c) map[it.id] = c;
  }
  const out: Dashboard = {
    serverNow: now,
    dayKey: d,
    weekKey: w,
    nextDailyReset: nextDailyReset(now),
    nextWeeklyReset: nextWeeklyReset(now),
    items: list,
    checks: map,
    pc,
    commands: commands.slice(-30),
    materials,
    settings,
    prep: mockPrep(list, map),
  };
  return { ok: true, ...clone(out) };
}

function doCheck(req: Req): Res {
  const item = items.find((i) => i.id === req.itemId && i.deletedAt == null);
  if (!item) return fail('not_found', '항목을 찾지 못했어요');
  const key = str(req.periodKey);
  const now = Date.now();
  if (!isAcceptablePeriodKey(item.cycle, key, now)) return fail('stale_period', '기간이 바뀌었어요');
  const cur: CheckState = clone(checks.get(ck(item.id, key)) ?? {});
  switch (req.op) {
    case 'done':
    case 'approve':
      cur.manual = { status: '완료', at: now };
      break;
    case 'reject':
      cur.manual = { status: '안 함', at: now };
      break;
    case 'undo':
      if (cur.auto?.status === '완료') cur.manual = { status: '안 함', at: now };
      else delete cur.manual;
      break;
    default:
      return fail('bad_request', 'op가 맞지 않아요');
  }
  checks.set(ck(item.id, key), cur);
  return { ok: true, check: clone(cur) };
}

function endOrder(cycle: Cycle): number {
  const same = items.filter((i) => i.cycle === cycle && i.deletedAt == null);
  return same.length ? Math.max(...same.map((i) => i.order)) + 1 : 0;
}

function itemSave(req: Req): Res {
  const src = (req.item ?? {}) as Record<string, unknown>;
  const title = str(src.title).trim();
  const cycle = src.cycle as Cycle;
  const kind = src.kind as Kind;
  if (!title || (cycle !== '매일' && cycle !== '매주') || (kind !== '자동' && kind !== '직접')) {
    return fail('bad_request', '항목 형식이 맞지 않아요');
  }
  const fields = {
    title, desc: str(src.desc).trim(), cycle, kind, autoKey: kind === '자동' ? str(src.autoKey) : '',
    town: str(src.town).trim(), place: str(src.place).trim(), trades: Array.isArray(src.trades) ? (src.trades as Trade[]) : [],
  };
  const id = str(src.id);
  if (id) {
    const it = items.find((i) => i.id === id && i.deletedAt == null);
    if (!it) return fail('not_found', '항목을 찾지 못했어요');
    const moved = it.cycle !== cycle;
    Object.assign(it, fields);
    if (moved) it.order = endOrder(cycle);
    const { deletedAt: _d, ...rest } = it;
    return { ok: true, item: clone(rest) };
  }
  const created: StoredItem = { id: 'i' + crypto.randomUUID().slice(0, 8), ...fields, order: endOrder(cycle), deletedAt: null };
  items.push(created);
  const { deletedAt: _d, ...rest } = created;
  return { ok: true, item: clone(rest) };
}

function itemDelete(req: Req): Res {
  const it = items.find((i) => i.id === req.id && i.deletedAt == null);
  if (!it) return fail('not_found', '항목을 찾지 못했어요');
  it.deletedAt = Date.now();
  return { ok: true };
}

function itemRestore(req: Req): Res {
  const it = items.find((i) => i.id === req.id);
  if (!it) return fail('not_found', '항목을 찾지 못했어요');
  it.deletedAt = null;
  const { deletedAt: _d, ...rest } = it;
  return { ok: true, item: clone(rest) };
}

function itemReorder(req: Req): Res {
  const cycle = req.cycle as Cycle;
  const ids = Array.isArray(req.ids) ? req.ids.map(String) : null;
  if ((cycle !== '매일' && cycle !== '매주') || !ids) return fail('bad_request', '순서 형식이 맞지 않아요');
  const same = items.filter((i) => i.cycle === cycle && i.deletedAt == null).sort((a, b) => a.order - b.order);
  const ordered = [
    ...ids.map((id) => same.find((i) => i.id === id)).filter((i): i is StoredItem => !!i),
    ...same.filter((i) => !ids.includes(i.id)),
  ];
  ordered.forEach((it, n) => (it.order = n));
  return { ok: true };
}

const KINDS: CmdKind[] = ['점호', '노동', '퇴근', '수거', '채집', '자유', '준비', '팝업확인', '야근'];
const SOURCES: CmdSource[] = ['버튼', '명령창', '자동'];

/** 개발 중 상태 시험: 명령창에 '테스트:결근' 등을 보내면 PC 상태가 바뀐다 */
function devScenario(text: string): boolean {
  const now = Date.now();
  switch (text) {
    case '테스트:결근':
      pc.lastReport = now - 10 * MIN;
      return true;
    case '테스트:로그아웃':
      Object.assign(pc, { lastReport: now, connector: '로그아웃' });
      return true;
    case '테스트:팝업':
      Object.assign(pc, { lastReport: now, connector: '팝업' });
      return true;
    case '테스트:정상':
      Object.assign(pc, { lastReport: now, connector: '정상', gameRunning: true });
      return true;
    case '테스트:가방':
      if (pc.stock) Object.assign(pc.stock, { bagPct: 88, notes: ['거미줄: 도구가 없어서 못 캐요(채집용 낫 필요)'] });
      Object.assign(pc, { lastReport: now });
      return true;
    case '테스트:야근팝업':
    case '테스트:재시작': {
      const lost = text === '테스트:재시작';
      for (const c of commands) if (c.status === '진행' || c.status === '대기') Object.assign(c, { status: '취소', endedAt: now });
      Object.assign(pc, { lastReport: now, connector: lost ? '정상' : '팝업', labor: lost ? null : { mode: '야근', state: '팝업', until: null, why: '' } });
      commands.push({
        id: 'dev-' + now,
        text: lost ? '노동' : '야근 걸기',
        kind: lost ? '노동' : '야근',
        source: '버튼',
        status: lost ? '실패' : '진행',
        result: lost ? '실패: 실행기가 결과를 보내지 못했어요. 다시 지시해 주세요.' : '',
        progress: '',
        createdAt: now,
        startedAt: now,
        endedAt: lost ? now : null,
      });
      return true;
    }
    default:
      return false;
  }
}

function command(req: Req): Res {
  const id = str(req.id);
  const kind = req.kind as CmdKind;
  const source = req.source as CmdSource;
  const text = str(req.text).trim();
  if (!id || !KINDS.includes(kind) || !SOURCES.includes(source) || !text || text.length > 500) {
    return fail('bad_request', '지시 형식이 맞지 않아요');
  }
  const same = commands.find((c) => c.id === id);
  if (same) return { ok: true, command: clone(same) };
  if (kind === '점호' || kind === '수거' || kind === '팝업확인') {
    const waiting = commands.find((c) => c.kind === kind && c.status === '대기');
    if (waiting) return { ok: true, command: clone(waiting) };
  }
  // 가짜 서버엔 실행기가 없으니 [눌렀어요]는 바로 팝업을 푼다
  if (kind === '팝업확인') Object.assign(pc, { lastReport: Date.now(), connector: '정상', labor: pc.labor ? { ...pc.labor, state: '실행' } : pc.labor });
  const isDev = kind === '팝업확인' || devScenario(text);
  const cmd: Command = {
    id,
    text,
    kind,
    source,
    status: isDev ? '완료' : '대기',
    result: isDev ? '가짜 서버 상태를 바꿨어요.' : '',
    progress: '',
    createdAt: Date.now(),
    startedAt: null,
    endedAt: isDev ? Date.now() : null,
  };
  commands.push(cmd);
  return { ok: true, command: clone(cmd) };
}

function commandCancel(req: Req): Res {
  const cmd = commands.find((c) => c.id === req.id);
  if (!cmd) return fail('not_found', '지시를 찾지 못했어요');
  if (cmd.status === '대기') {
    cmd.status = '취소';
    cmd.endedAt = Date.now();
  }
  return { ok: true, command: clone(cmd) };
}

function settingsSave(req: Req): Res {
  const patch = (req.settings ?? {}) as Record<string, unknown>;
  const next: Record<string, unknown> = { ...settings };
  for (const [k, v] of Object.entries(patch)) {
    if (!(k in settings)) continue;
    if (Array.isArray(settings[k as keyof Settings])) {
      if (!Array.isArray(v)) return fail('bad_request', `${k} 형식이 잘못됐어요`);
      next[k] = v;
    } else if (typeof settings[k as keyof Settings] === 'number') {
      const n = Number(v);
      if (!Number.isFinite(n)) return fail('bad_request', `${k} 값이 숫자가 아니에요`);
      next[k] = n;
    } else {
      next[k] = String(v ?? '');
    }
  }
  if (typeof next.remoteUrl === 'string' && next.remoteUrl && !next.remoteUrl.startsWith('https://')) {
    return fail('bad_request', '원격 화면 링크는 https://로 시작해야 해요');
  }
  settings = next as unknown as Settings;
  return { ok: true, settings: clone(settings) };
}

function buyCheck(req: Req): Res {
  const name = str(req.name).trim();
  if (!name || typeof req.done !== 'boolean') return fail('bad_request', '이름과 done이 필요해요');
  pc.bought = req.done ? [...pc.bought.filter((n) => n !== name), name] : pc.bought.filter((n) => n !== name);
  return { ok: true, bought: clone(pc.bought) };
}

function pairStart(): Res {
  const abc = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const code = Array.from(crypto.getRandomValues(new Uint8Array(8)), (b) => abc[b % abc.length]).join('');
  pair = { code, expiresAt: Date.now() + 5 * MIN };
  return { ok: true, ...pair };
}

function pairClaim(req: Req): Res {
  const ok = pair && pair.code === str(req.code) && pair.expiresAt > Date.now();
  pair = null;
  if (!ok) return fail('forbidden', '연결 코드가 맞지 않아요');
  return { ok: true, token: 'dev' };
}

export async function mockRequest(req: Req): Promise<Res> {
  await new Promise((r) => setTimeout(r, DELAY_MS));
  if (req.action === 'pairClaim') return pairClaim(req);
  if (req.token === 'bad') return fail('forbidden', '토큰이 맞지 않아요');
  switch (req.action) {
    case 'dashboard':
      return dashboard();
    case 'check':
      return doCheck(req);
    case 'itemSave':
      return itemSave(req);
    case 'itemDelete':
      return itemDelete(req);
    case 'itemRestore':
      return itemRestore(req);
    case 'itemReorder':
      return itemReorder(req);
    case 'command':
      return command(req);
    case 'commandCancel':
      return commandCancel(req);
    case 'settingsSave':
      return settingsSave(req);
    case 'buyCheck':
      return buyCheck(req);
    case 'pairStart':
      return pairStart();
    default:
      return fail('bad_request', `모르는 action: ${String(req.action)} (${MOCK_MARKER})`);
  }
}
