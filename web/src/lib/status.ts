// 서버 자료에서 화면 상태를 계산하는 도우미 (그리기와 분리)
import { kstHHMM, kstWall, nextDailyReset, nextWeeklyReset, periodKey } from './period';
import {
  effectiveStatus,
  type CheckState,
  type CmdKind,
  type CmdStatus,
  type Command,
  type Cycle,
  type Dashboard,
  type HandPut,
  type Item,
  type PcState,
  type WorkshopRow,
} from './types';

/** 실행기 응답이 이보다 오래되면 결근 */
export const ABSENT_MS = 3 * 60_000;

export type Tone = 'red' | 'amber' | 'green' | 'gray';

export const TONE_BG: Record<Tone, string> = {
  red: 'bg-[#EF4444]',
  amber: 'bg-[#F59E0B]',
  green: 'bg-[#34D399]',
  gray: 'bg-[#5C616B]',
};

export function isAbsent(pc: PcState, now: number): boolean {
  return pc.lastReport == null || now - pc.lastReport > ABSENT_MS;
}

/** 집 PC 상태 문구와 점 색 */
export function pcStatus(pc: PcState, now: number): { label: string; tone: Tone } {
  if (isAbsent(pc, now)) return { label: '결근', tone: 'red' };
  if (pc.gameRunning === false) return { label: '게임 꺼짐', tone: 'amber' };
  if (pc.connector === '로그아웃') return { label: '로그아웃', tone: 'amber' };
  if (pc.connector === '팝업') return { label: '감독관 대기', tone: 'amber' };
  if (pc.connector === '끊김') return { label: '커넥터 끊김', tone: 'amber' };
  return { label: '출근 중', tone: 'green' };
}

const KIND_LABEL: Record<CmdKind, string> = {
  점호: '점호',
  노동: '노동',
  퇴근: '퇴근',
  수거: '가공품 수거',
  채집: '채집',
  자유: '지시',
  준비: '교환 준비',
  팝업확인: '팝업 확인',
  야근: '야근 걸기',
};

/** 명령을 짧게 부르는 이름 (자유·채집은 내용 그대로) */
export function cmdLabel(cmd: Command): string {
  if ((cmd.kind === '자유' || cmd.kind === '채집') && cmd.text.trim()) return cmd.text.trim();
  return KIND_LABEL[cmd.kind] ?? cmd.text;
}

export const STATUS_TEXT: Record<CmdStatus, string> = {
  대기: '대기 중',
  진행: '진행 중',
  완료: '완료',
  실패: '실패',
  취소: '취소',
};

export const STATUS_COLOR: Record<CmdStatus, string> = {
  대기: 'text-[#F59E0B]',
  진행: 'text-[#EDEDEF]',
  완료: 'text-[#34D399]',
  실패: 'text-[#EF4444]',
  취소: 'text-[#5C616B]',
};

/** 'N/M' 진행도 읽기 */
export function parseProgress(text: string | null | undefined): { done: number; total: number; pct: number } | null {
  const m = /(\d+)\s*\/\s*(\d+)/.exec(text ?? '');
  if (!m) return null;
  const done = Number(m[1]);
  const total = Number(m[2]);
  if (!total) return null;
  return { done, total, pct: Math.max(0, Math.min(100, Math.round((done / total) * 100))) };
}

/** 진행 중인 명령 (pc.currentCmdId가 가리키는 것을 먼저) */
export function runningCommand(d: Dashboard): Command | null {
  const running = d.commands.filter((c) => c.status === '진행');
  if (!running.length) return null;
  return running.find((c) => c.id === d.pc.currentCmdId) ?? running[running.length - 1];
}

/** 대기 중인 명령들 (오래된 것부터) */
export function waitingCommands(d: Dashboard): Command[] {
  return d.commands.filter((c) => c.status === '대기');
}

const LABOR_KINDS: CmdKind[] = ['노동', '준비', '야근'];

/** PC 상태 줄 하나 */
export interface LiveLine {
  text: string;
  tone: Tone;
  /** 실행 중(돌아가는 표시) */
  spin: boolean;
  /** 개수 (예 '12/30', 없으면 '') */
  count: string;
}

/**
 * PC 상태 줄: 마지막 지시가 아니라 실행기의 실제 상태.
 * - 실행 중: 초록 '지금: ○○ → 다음: ○○' (점호·수거 등 다른 지시를 하는 중이면 그 지시)
 * - 쉬는 중(다음 시설 방문·팝업 대기 등): 회색 '쉬는 중 · 이유'
 * - 대기 중(실행기가 아직 안 가져간 지시만 있음): 주황 '○○ 대기 중 · PC가 가져가면 시작해요'
 * - 꺼짐: 회색 '노동 꺼짐' (실행기를 다시 켜서 끊긴 거면 주황 '실행기를 다시 켰어요 — [노동]을 눌러 주세요')
 */
export function liveLine(d: Dashboard, now: number): LiveLine {
  const pc = d.pc;
  const absent = isAbsent(pc, now);
  const running = d.commands.filter((c) => c.status === '진행');
  const laborCmd = running.find((c) => LABOR_KINDS.includes(c.kind)) ?? null;
  const other = running.find((c) => !LABOR_KINDS.includes(c.kind)) ?? null;
  const waiting = waitingCommands(d);
  const line = (text: string, tone: Tone, spin = false, count = ''): LiveLine => ({ text, tone, spin, count });

  if (!absent && other) {
    const p = pc.currentCmdId === other.id ? pc.progress || other.progress : other.progress;
    const prog = parseProgress(p);
    return line(`지금: ${cmdLabel(other)}${p ? ' · ' + p : ''}`, 'green', true, prog ? `${prog.done}/${prog.total}` : '');
  }
  if (!absent && laborCmd) {
    const ls = pc.labor ?? null;
    // 예전 실행기는 노동 상태를 안 보냄: 진행도 글자로 짐작
    const state = ls ? ls.state : /^팝업 대기/.test(pc.progress) ? '팝업' : /^쉬는 중/.test(pc.progress) ? '쉼' : '실행';
    if (state === '팝업' && laborCmd.kind === '야근') return line('야근이 팝업에 막혔어요 · 게임에서 팝업 누르고 [눌렀어요] → 야근을 이어서 걸어요', 'amber');
    if (state === '팝업') return line('쉬는 중 · 팝업 때문에 멈춤 · 게임에서 팝업 누르고 [눌렀어요]', 'gray');
    if (state === '쉼') {
      const why = ls ? ls.why || (ls.until ? `${kstHHMM(ls.until)}까지` : '') : pc.progress.replace(/^쉬는 중\s*/, '');
      return line(`쉬는 중${why ? ' · ' + why : ''}`, 'gray');
    }
    const nowText = pc.planNow || pc.progress || '게임 상태 읽는 중';
    // 개수는 진행도가 지금 할 일과 다를 때만(할 일 이름 안의 '미션 0/3'은 개수가 아님)
    const prog = pc.progress && pc.progress !== pc.planNow ? parseProgress(pc.progress) : null;
    return line(`지금: ${nowText}${pc.planNext ? ' → 다음: ' + pc.planNext : ''}`, 'green', true, prog ? `${prog.done}/${prog.total}` : '');
  }
  if (waiting.length) return line(`${cmdLabel(waiting[0])} 대기 중 · PC가 가져가면 시작해요`, 'amber');
  if (laborCmd) return line('노동 멈춤 · 실행기 응답 없음', 'gray');
  const lost = absent ? null : laborLost(d, now);
  if (lost) return line(`실행기를 다시 켰어요 — [${LABOR_BTN[lost] ?? '노동'}]을 눌러 주세요`, 'amber');
  return line('노동 꺼짐', 'gray');
}

/** 노동 지시마다 다시 누를 버튼 이름 */
const LABOR_BTN: Partial<Record<CmdKind, string>> = { 노동: '노동', 준비: '교환', 야근: '야근' };
/** 실행기를 다시 켜면 서버가 하던 지시를 이 결과로 닫는다(apps-script/Runner.js runnerSync_) */
const LOST_RE = /실행기가 결과를 보내지 못했어요/;
/** 이만큼 지나면 '다시 켰어요' 안내를 그만 보임 */
const LOST_MS = 12 * 60 * 60_000;

/**
 * 실행기를 다시 켜서 끊긴 노동(노동·교환 준비·야근)의 종류. 그 뒤에 노동을 다시 눌렀거나 퇴근했으면 null.
 * 실행기를 다시 켜면 노동은 꺼진 채라 [눌렀어요]만으로는 이어지지 않는다.
 */
export function laborLost(d: Dashboard, now: number): CmdKind | null {
  let last: Command | null = null;
  for (const c of d.commands) {
    if (c.status === '취소' || (c.kind !== '퇴근' && !LABOR_KINDS.includes(c.kind))) continue;
    if (!last || c.createdAt >= last.createdAt) last = c;
  }
  if (!last || last.kind === '퇴근' || last.status !== '실패' || !LOST_RE.test(last.result)) return null;
  return now - (last.endedAt ?? last.createdAt) < LOST_MS ? last.kind : null;
}

/** 야근을 거는 중(팝업 안내 글을 야근에 맞추려고) */
export function nightOnOf(d: Dashboard): boolean {
  return d.commands.some((c) => c.kind === '야근' && c.status === '진행');
}

/** 끝난 지시 결과를 보여 주는 시간 */
export const RESULT_MS = 10 * 60_000;

/** 가장 최근에 끝난 지시 (RESULT_MS 안, 닫은 것이면 없음) */
export function lastResult(d: Dashboard, now: number, hiddenId: string | null): Command | null {
  let best: Command | null = null;
  for (const c of d.commands) {
    if (c.status !== '완료' && c.status !== '실패' && c.status !== '취소') continue;
    const at = c.endedAt ?? c.createdAt;
    if (now - at >= RESULT_MS) continue;
    if (!best || at >= (best.endedAt ?? best.createdAt)) best = c;
  }
  return best && best.id !== hiddenId ? best : null;
}

/** 같은 게임일이면 'HH:MM', 아니면 'M/D HH:MM' (한국시간) */
export function whenLabel(ms: number | null | undefined, now: number): string {
  if (ms == null || !Number.isFinite(ms)) return '–';
  const a = kstWall(ms);
  const b = kstWall(now);
  const sameDay = a.year === b.year && a.month === b.month && a.date === b.date;
  return sameDay ? kstHHMM(ms) : `${a.month}/${a.date} ${kstHHMM(ms)}`;
}

// ---------- 첫 화면: 지금 가공 중·가방 ----------

/** 첫 화면에 보일 가공 시설 4곳 */
export const HOME_FACS = ['목재 가공 시설', '금속 가공 시설', '옷감 가공 시설', '가죽 가공 시설'];

export interface FacLive {
  fac: string;
  /** 지금 만드는 것 ('' = 없음) */
  name: string;
  /** 지금 만드는 것이 끝나는 시각(ms) */
  end: number | null;
  /** 그 뒤에 기다리는 개수 */
  waiting: number;
  /** 다 끝나서 받을 것 */
  done: number;
  /** 칸 수(모르면 0) */
  slots: number;
  /** 지금 만드는 것이 얼마나 됐는지 0~1 (가공 시간을 모르면 null) */
  ratio: number | null;
  /** 걸어 둔 것이 다 끝나는 시각(ms) */
  allEnd: number | null;
  /** 시설 상태를 읽은 적이 있는지 */
  known: boolean;
}

/** 가공 이름에서 레시피 구분 괄호를 뺌: '철괴(철 광석)' → '철괴' */
export const shortMake = (name: string): string => name.replace(/\(.+\)$/, '') || name;

/** 시설마다 지금 만드는 것·남은 시간·대기 개수. 읽은 뒤 지난 시간만큼은 끝나는 시각으로 앞당겨 셈 */
export function facLive(d: Dashboard, now: number): FacLive[] {
  const rows = d.pc.workshop;
  return HOME_FACS.map((fac) => facNow(fac, rows.find((x) => x.fac === fac), rows.length > 0, now));
}

/** 시설 한 줄의 지금 상태(받은 뒤 지난 시간은 화면이 셈). known: 시설 상태를 받은 적이 있는지 */
export function facNow(fac: string, r: WorkshopRow | undefined, known: boolean, now: number): FacLive {
  const none = { fac, name: '', end: null, waiting: 0, done: 0, slots: r?.slots ?? 0, ratio: null, allEnd: null, known };
  if (!r) return none;
  if (!r.queue) {
    // 예전 실행기: 지금 만드는 것과 다 끝나는 시각만 앎
    const left = Math.max(0, r.total - r.done);
    return { ...none, name: left ? shortMake(r.busy) : '', end: left === 1 ? r.end : null, waiting: Math.max(0, left - 1), done: r.done };
  }
  const left = r.queue.filter((q) => q.end > now);
  const passed = r.queue.length - left.length;
  // 시간을 아직 모르는 것(처음 넣어 본 가공): 개수만 앎
  const blind = Math.max(0, r.total - r.done - r.queue.length);
  const cur = left[0];
  // 시작 시각 = 앞의 것이 끝난 때, 맨 앞이면 가공 시간으로 거꾸로 셈
  const sec = cur?.sec ?? 0;
  const from = cur && sec > 0 ? cur.end - sec * 1000 : passed > 0 ? r.queue[passed - 1].end : null;
  return {
    ...none,
    name: cur ? shortMake(cur.name) : blind ? shortMake(r.busy) : '',
    end: cur ? cur.end : null,
    waiting: Math.max(0, left.length + blind - 1),
    done: r.done + passed,
    ratio: cur && from !== null && cur.end > from ? Math.min(1, Math.max(0, (now - from) / (cur.end - from))) : null,
    allEnd: left.length && !blind ? left[left.length - 1].end : null,
  };
}

/** 1초마다 줄어드는 남은 시간: '45초', '3분 05초', '1시간 5분' */
export function countdown(ms: number): string {
  const s = Math.max(0, Math.ceil(ms / 1000));
  if (s < 60) return `${s}초`;
  if (s < 3600) return `${Math.floor(s / 60)}분 ${String(s % 60).padStart(2, '0')}초`;
  return `${Math.floor(s / 3600)}시간 ${Math.floor((s % 3600) / 60)}분`;
}

/** 사람이 게임에서 넣을 큰 묶음: '목재 50개짜리 3개 넣어 주세요(통나무 충분)' */
export const handText = (h: HandPut): string => `${h.name} ${h.makes}개짜리 ${h.n}개 넣어 주세요(${h.raw} 충분)`;

/** 얼마나 지났는지: '방금', '3분 전', '2시간 전' */
export function agoLabel(ms: number): string {
  const min = Math.floor(Math.max(0, ms) / 60_000);
  return min < 1 ? '방금' : min < 60 ? `${min}분 전` : min < 1440 ? `${Math.floor(min / 60)}시간 전` : `${Math.floor(min / 1440)}일 전`;
}

/** 가방 %(노동·점호가 읽은 것, 없으면 마지막 점호의 무게) */
export function bagPctOf(d: Dashboard): number | null {
  const p = d.pc.stock?.bagPct;
  if (typeof p === 'number') return p;
  const m = d.materials;
  return m && m.bagWeight != null && m.bagMax ? Math.round((m.bagWeight / m.bagMax) * 100) : null;
}

// ---------- 할 일 ----------

/** 화면이 보고 있는 기간이 이미 지났는지 (초기화 뒤 아직 새로 못 받았을 때) */
export function isPeriodOver(d: Dashboard, cycle: Cycle, now: number): boolean {
  return now >= (cycle === '매주' ? d.nextWeeklyReset : d.nextDailyReset);
}

/** 화면에 보여줄 체크 상태 (기간이 지났으면 빈 상태) */
export function viewCheck(d: Dashboard, item: Item, now: number): CheckState | undefined {
  if (isPeriodOver(d, item.cycle, now)) return undefined;
  return d.checks[item.id];
}

/** 체크 요청에 보낼 기간키 (화면이 보던 기간, 이미 지났으면 지금 기간) */
export function periodKeyFor(d: Dashboard, cycle: Cycle, now: number): string {
  if (isPeriodOver(d, cycle, now)) return periodKey(cycle, now);
  return cycle === '매주' ? d.weekKey : d.dayKey;
}

/** 현재 게임일 키 (dashboard가 지났으면 계산값) */
export function currentDayKey(d: Dashboard, now: number): string {
  return isPeriodOver(d, '매일', now) ? periodKey('매일', now) : d.dayKey;
}

export function itemsOf(d: Dashboard, cycle: Cycle): Item[] {
  return d.items.filter((i) => i.cycle === cycle).sort((a, b) => a.order - b.order);
}

/** 아직 안 열린 항목(여는 날 게임일 전)이면 '12/21(월)부터', 열렸으면 '' */
export function opensLabel(d: Dashboard, item: Item, now: number): string {
  const on = item.opensOn || '';
  if (!/^\d{4}-\d{2}-\d{2}$/.test(on)) return '';
  if (currentDayKey(d, now) >= 'D' + on) return '';
  const [y, m, day] = on.split('-').map(Number);
  const wd = '일월화수목금토'[new Date(Date.UTC(y, m - 1, day)).getUTCDay()];
  return `${m}/${day}(${wd})부터`;
}

/** 지금 열린 항목만(세기·배너용) */
export function openItemsOf(d: Dashboard, cycle: Cycle, now: number): Item[] {
  return itemsOf(d, cycle).filter((i) => !opensLabel(d, i, now));
}

export function isDone(d: Dashboard, item: Item, now: number): boolean {
  return effectiveStatus(viewCheck(d, item, now)) === '완료';
}

/**
 * 할 일 줄 오른쪽 글자: '자동 체크'(점호가 게임을 읽어 체크) / '직접 체크'(눌러서 체크) / '검수 필요'.
 * 자동으로 완료된 줄은 그 시각(at: 오늘이면 HH:MM, 아니면 M/D)도 함께.
 */
export function sourceLabel(item: Item, c: CheckState | undefined, now: number): { label: string; at: string } {
  if (effectiveStatus(c) === '검수 필요') return { label: '검수 필요', at: '' };
  if (c?.manual) return { label: '직접 체크', at: '' };
  if (c?.auto?.status === '완료' && c.auto.at) {
    const a = kstWall(c.auto.at);
    const b = kstWall(now);
    const sameDay = a.year === b.year && a.month === b.month && a.date === b.date;
    return { label: '자동 체크', at: sameDay ? kstHHMM(c.auto.at) : `${a.month}/${a.date}` };
  }
  return { label: item.kind === '직접' ? '직접 체크' : '자동 체크', at: '' };
}

export function isMission(item: Item): boolean {
  return item.autoKey.startsWith('mission:');
}

/** 다음 초기화 시각 (서버 값이 지났으면 계산값) */
export function nextResetOf(d: Dashboard | null, cycle: Cycle, now: number): number {
  if (cycle === '매주') {
    return d && d.nextWeeklyReset > now ? d.nextWeeklyReset : nextWeeklyReset(now);
  }
  return d && d.nextDailyReset > now ? d.nextDailyReset : nextDailyReset(now);
}

// ---------- 알림 배너 ----------

export type BannerKind = 'absent' | 'logout' | 'popup' | 'rollcall' | 'done';

/** 한 번에 가장 중요한 배너 하나 */
export function pickBanner(d: Dashboard, now: number, doneDismissedKey: string | null): BannerKind | null {
  const pc = d.pc;
  if (isAbsent(pc, now)) return 'absent';
  if (pc.connector === '로그아웃') return 'logout';
  if (pc.connector === '팝업') return 'popup';
  // 할 일 칸을 숨겼으면 할 일 배너(미점호·다 했어요)도 안 띄움
  if (d.settings.homeTasks !== '보임') return null;

  const daily = openItemsOf(d, '매일', now);
  const allDone = daily.length > 0 && daily.every((i) => isDone(d, i, now));

  const hour = kstWall(now).hour;
  const alertHour = Number.isFinite(d.settings.rollCallAlertHour) ? d.settings.rollCallAlertHour : 22;
  // 'alertHour시 ~ 다음 06시'. 0~5시로 두면 그 시각부터 같은 날 06시까지만(하루 종일 뜨지 않게).
  const inAlertTime = alertHour >= 6 ? hour >= alertHour || hour < 6 : hour >= alertHour && hour < 6;
  const rollCallStale = pc.lastRollCallOk == null || now - pc.lastRollCallOk > 3_600_000;
  if (inAlertTime && !allDone && daily.length > 0 && rollCallStale) return 'rollcall';

  if (allDone && doneDismissedKey !== currentDayKey(d, now)) return 'done';
  return null;
}
