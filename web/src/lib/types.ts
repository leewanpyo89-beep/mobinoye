// 서버와 주고받는 자료 모양 (docs/API.md와 같아야 한다)
import type { Cycle } from './period';
export type { Cycle };

export type Kind = '자동' | '직접';
export type CheckStatus = '완료' | '검수 필요' | '안 함';
export type CmdStatus = '대기' | '진행' | '완료' | '실패' | '취소';
export type CmdKind = '점호' | '노동' | '퇴근' | '수거' | '채집' | '자유' | '준비' | '팝업확인' | '야근';
export type CmdSource = '버튼' | '명령창' | '자동';
export type Connector = '정상' | '팝업' | '끊김' | '로그아웃' | '알 수 없음';
export type CheckOp = 'done' | 'undo' | 'approve' | 'reject';

export interface Item {
  id: string;
  title: string;
  desc: string;
  cycle: Cycle;
  kind: Kind;
  autoKey: string;
  order: number;
  /** NPC가 있는 마을 (빈칸이면 마을 없음) */
  town: string;
  /** 마을 안 장소 (예: 대장간, 잡화점. 빈칸 가능) */
  place: string;
  /** 교환·구매 정보 (트레이시·말콤·코너는 서버가 설정 값으로 계산하므로 빈 목록) */
  trades: Trade[];
  /** 여는 날 'YYYY-MM-DD'(그 게임일 06:00부터). 그 전엔 흐리게 + 날짜, 세기에서 뺌. 빈칸이면 지금 열려 있음 */
  opensOn?: string;
}

export interface TradeInput {
  name: string;
  qty: number;
}

/** 교환 한 줄: options = 대신 낼 수 있는 재료 묶음('또는'), gold = 1회 골드(0 없음, null 가격 모름), times = 기간당 횟수 */
export interface Trade {
  options: TradeInput[][];
  gold: number | null;
  times: number;
}

export interface PrepRow {
  name: string;
  need: number;
  /** 가방 개수 (아직 못 읽었으면 null) */
  bag: number | null;
  short: number | null;
  /** 커넥터로 못 만드는 요리 */
  manualCook: boolean;
}

export interface PrepItem {
  /** true 준비됨, false 부족, null 모름(가방 못 읽음·가격 모름) */
  ready: boolean | null;
  short: TradeInput[];
  goldShort: number;
  goldUnknown: boolean;
}

/** 교환 준비물: 이번 기간에 남은 교환을 다 하는 데 필요한 수 (가방만 셈) */
export interface Prep {
  rows: PrepRow[];
  gold: { need: number; have: number | null; unknown: number };
  items: Record<string, PrepItem>;
  names: string[];
}

export interface CheckState {
  auto?: { status: CheckStatus; progress: string; memo: string; at: number };
  manual?: { status: CheckStatus; at: number };
}

export interface PcState {
  lastReport: number | null;
  gameRunning: boolean | null;
  connector: Connector;
  currentCmdId: string;
  progress: string;
  lastRollCall: number | null;
  lastRollCallOk: number | null;
  popupMinutes: number | null;
  runnerStart: number | null;
  lastError: string;
  /** 커넥터로 못 만드는 요리 (노동 중 확인) */
  manualCook: string[];
  /** 노동: 지금 하는 일 */
  planNow: string;
  /** 노동: 다음 할 일 */
  planNext: string;
  /** 노동: 막혀서 쉬는 일 ('호박 수프 (요리 레벨 부족)') */
  blocked: string[];
  /** 사다 주세요: 채집·가공·제작으로 못 구하는 교환 재료 (실행기가 계산) */
  buy: BuyRow[];
  /** 이번 주에 [샀어요]를 누른 이름 */
  bought: string[];
  /** 가공 시설(공방) 상태 (노동이 계산) */
  workshop: WorkshopRow[];
  /** 시설 상태를 게임에서 마지막으로 확인한 시각(ms: 읽기·넣기·받기, 예전 실행기면 null) */
  workshopAt?: number | null;
  /** 실행기의 실제 노동 상태 (노동이 꺼져 있거나 예전 실행기면 null) */
  labor?: LaborLive | null;
  /** 가공템 개수·오늘 늘어난 수·가방 % (첫 화면, 아직 못 읽었거나 예전 실행기면 null) */
  stock?: StockState | null;
  /** 사람이 게임에서 넣을 큰 묶음(커넥터로 못 고르는 목재 50개짜리). 지금 넣을 것이 없거나 예전 실행기면 [] */
  handPut: HandPut[];
}

/** '목재 50개짜리 3개 넣어 주세요' 한 줄 */
export interface HandPut {
  name: string;
  /** 1건에 나오는 개수 */
  makes: number;
  /** 지금 넣을 수 있는 건수 */
  n: number;
  /** 원재료 이름·가방 개수 */
  raw: string;
  have: number;
  /** 시설 빈 칸 */
  free: number;
  /** 알릴 때(시설이 비거나 곧 비고 원재료가 모임) */
  due: boolean;
}

/** 첫 화면 '가공템 개수' */
export interface StockState {
  /** 읽은 시각(ms) */
  at: number;
  bagPct: number | null;
  /** qty: 가방+창고 개수, today: 오늘(06:00부터) 늘어난 수 */
  items: { name: string; qty: number; today: number }[];
  /** 도구가 없어서 못 캐는 원재료 안내 */
  notes: string[];
}

/** 실행기가 알려 준 노동 상태: 실행(묶음을 도는 중) / 쉼(다음 시설 방문 등을 기다림) / 팝업(감독관 팝업 대기) */
export interface LaborLive {
  mode: '노동' | '준비' | '야근';
  state: '실행' | '쉼' | '팝업';
  /** 쉬는 시각(ms) */
  until: number | null;
  /** 쉬는 이유 (예 '14:51 금속 가공 시설 들를 때까지') */
  why: string;
}

/** 가공 시설 한 곳 (시각은 ms) */
export interface WorkshopRow {
  fac: string;
  /** 칸 수 */
  slots: number;
  /** 지금 작업 수(끝났는데 안 받은 것 포함) */
  total: number;
  /** 끝났는데 안 받은 수 */
  done: number;
  /** 가공 중인 것 */
  busy: string;
  /** 다 끝나는 시각 */
  end: number | null;
  /** 노동이 다음에 들르는 시각(노동 중일 때만) */
  visitAt: number | null;
  /** 가공 순서대로 이름과 끝나는 시각(ms), sec = 그 1건의 가공 시간(초, 모르면 없음). 예전 실행기는 안 보냄 */
  queue?: { name: string; end: number; sec?: number }[];
}

/** 사다 주세요 한 줄: 이번 주 남은 교환에 필요한 양 − 가방 = 살 개수 (0이면 가방에 있음) */
export interface BuyRow {
  name: string;
  need: number;
  bag: number;
  buy: number;
  /** 어디에 쓰는지 ('크림소스 스테이크', 그대로 교환하면 '교환') */
  for: string[];
}

/** 사다 주세요 상점표 한 줄 (상점·가격은 아는 것만) */
export interface BuyShop {
  name: string;
  shop: string;
  /** 골드 (모르면 null) */
  price: number | null;
}

export interface Command {
  id: string;
  text: string;
  kind: CmdKind;
  source: CmdSource;
  status: CmdStatus;
  result: string;
  progress: string;
  createdAt: number;
  startedAt: number | null;
  endedAt: number | null;
}

export type Materials = {
  at: number;
  dayKey: string;
  logs: number;
  hide: number;
  fineHide: number;
  fineHidePlus: number;
  gold: number;
  bagWeight: number;
  bagMax: number;
  alteringDone: number;
  /** 가방(창고 뺀 것)에 있는 교환 준비물 개수 (못 읽었으면 null) */
  bagItems: Record<string, number> | null;
} | null;

export interface Settings {
  remoteName: string;
  remoteUrl: string;
  rollCallAlertHour: number;
  popupLimitMin: number;
  tracyHideLimit: number;
  tracyHideLogs: number;
  tracyFineLimit: number;
  tracyFineLogs: number;
  malcolmQty: number;
  malcolmGold: number;
  connorQty: number;
  connorGold: number;
  goldTolerance: number;
  nameLogs: string;
  nameHide: string;
  nameFineHide: string;
  nameFineHidePlus: string;
  modelRollCall: string;
  modelCollect: string;
  modelLabor: string;
  modelChat: string;
  /** 노동 방식: 아랫단계 = 시설 4곳을 첫 단계 가공으로 늘 채움 + 남는 시간에 목표(요리·약품) + 야근 때만 후반 재료의 긴 가공, 전체 = 목표·레벨업·미션·교환 준비·제작까지 */
  laborPlan: '아랫단계' | '전체';
  /** 첫 화면: 일일미션·숙제·교환 할 일 칸 */
  homeTasks: '숨김' | '보임';
  /** 첫 화면: 곳간·공방(교환 준비물·사다 주세요) 칸 */
  homeStore: '숨김' | '보임';
  /** 노동: 막힌 일을 쉬는 시간(시간) */
  laborBlockHours: number;
  /** 노동: 레벨업으로 만든 것이 가방에 이보다 많으면(이번 주 교환에 쓸 양은 빼고) 그 레시피는 쉼 */
  laborLevelKeep: number;
  /** 노동: 가방이 이만큼(%) 차면 레벨업·기본 재료 채집은 쉬고 '가방 정리 필요'를 알림 */
  laborBagMax: number;
  /** 노동: 채집 스킬 레벨업으로 한 번에 캘 개수 */
  laborLevelGather: number;
  /** 노동 한 단위(분): 가공이 이보다 짧으면 다 끝난 뒤, 길면 마지막 작업이 시작할 때 들름 */
  laborUnitMin: number;
  /** 노동: 자동 낚시를 켜고 기다리는 시간(분) */
  laborFishMin: number;
  laborLevelFirst: string;
  /** 교환 물품 제작표 */
  laborRecipes: LaborRecipe[];
  /** 기본 재료 최소·최대 보유량 */
  laborBase: LaborBase[];
  /** 후반 재료 목표 수량 */
  laborLate: LaborLate[];
  /** 생활 스킬별 레벨업 작업(실행기는 제작 스킬 6개 줄만 씀) */
  laborLevel: LaborLevel[];
  /** 목표(계속 만들 것): 물품과 가방에 둘 개수(유지 수) */
  laborTargets: LaborTarget[];
  /** 사다 주세요 상점표 */
  buyShops: BuyShop[];
}

/** 만드는 방법 */
export type LaborHow = '요리' | '제작' | '가공' | '채집' | '낚시' | '직접';
export const LABOR_HOWS: LaborHow[] = ['요리', '제작', '가공', '채집', '낚시', '직접'];

/** 교환 물품 제작표 한 줄: 물품 → 방법 → 재료 (variant: 같은 이름 레시피가 여럿일 때 번호) */
export interface LaborRecipe {
  name: string;
  how: LaborHow;
  makes: number;
  variant: number | null;
  inputs: { name: string; qty: number }[];
}
export interface LaborBase {
  name: string;
  min: number;
  max: number;
}
export interface LaborLate {
  name: string;
  target: number;
}
/** 목표 한 줄: 계속 만들 물품과 유지 수(가방에 이보다 적으면 만듦, 0이면 안 만듦) */
export interface LaborTarget {
  name: string;
  keep: number;
}
export interface LaborLevel {
  skill: string;
  how: Exclude<LaborHow, '직접'>;
  name: string;
  variant: number | null;
  count: number;
}

export interface Dashboard {
  serverNow: number;
  dayKey: string;
  weekKey: string;
  nextDailyReset: number;
  nextWeeklyReset: number;
  items: Item[];
  checks: Record<string, CheckState>;
  pc: PcState;
  commands: Command[];
  materials: Materials;
  settings: Settings;
  prep: Prep;
}

export type ApiErrorCode =
  | 'forbidden'
  | 'no_token_config'
  | 'bad_request'
  | 'not_found'
  | 'stale_period'
  | 'busy'
  | 'rate_limited'
  | 'server_error'
  | 'network';

/** 보이는 상태 = 직접 > 자동 > 안 함 */
export function effectiveStatus(c: CheckState | undefined): CheckStatus {
  return c?.manual?.status ?? c?.auto?.status ?? '안 함';
}

export const AUTO_KEYS: { key: string; label: string }[] = [
  { key: '', label: '자동 확인 없음' },
  { key: 'mission:daily', label: '일일 미션 진행도' },
  { key: 'mission:weekly', label: '주간 미션 진행도' },
  { key: 'barter:tracy_hide', label: '트레이시 생가죽 교환' },
  { key: 'barter:tracy_fine', label: '트레이시 상급 생가죽 교환' },
  { key: 'shop:malcolm_hide', label: '말콤 생가죽 구매' },
  { key: 'shop:connor_fineplus', label: '코너 상급 생가죽+ 구매' },
  { key: 'growth:abyss', label: '성장 가이드 · 어비스' },
  { key: 'growth:raid', label: '성장 가이드 · 레이드' },
];
