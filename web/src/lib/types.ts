// 서버와 주고받는 자료 모양 (docs/API.md와 같아야 한다)
import type { Cycle } from './period';
export type { Cycle };

export type Kind = '자동' | '직접';
export type CheckStatus = '완료' | '검수 필요' | '안 함';
export type CmdStatus = '대기' | '진행' | '완료' | '실패' | '취소';
export type CmdKind = '점호' | '노동' | '퇴근' | '수거' | '채집' | '자유';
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
