// 서버(Apps Script 웹앱) 통신. 약속은 docs/API.md.
import { syncClock } from './clock';
import { normalizeDashboard } from './trades';
import type { Conn } from './storage';
import type {
  ApiErrorCode,
  CheckOp,
  CheckState,
  CmdKind,
  CmdSource,
  Command,
  Cycle,
  Dashboard,
  Item,
  Kind,
  Settings,
  Trade,
} from './types';

const TIMEOUT_MS = 30_000;
/** 응답이 늦어서 끊은 경우의 문구 (연결이 막힌 경우와 구분) */
export const TIMEOUT_TEXT = '서버 응답이 30초 넘게 없어요. 잠시 뒤 다시 해 주세요.';

export class ApiError extends Error {
  readonly code: ApiErrorCode;
  constructor(code: ApiErrorCode, message: string) {
    super(message);
    this.name = 'ApiError';
    this.code = code;
  }
}

/** 오류 코드별 화면 문구 (서버 메시지가 없을 때 씀) */
export const ERROR_TEXT: Record<ApiErrorCode, string> = {
  forbidden: '토큰이 맞지 않아요',
  no_token_config: '서버에 토큰 설정이 없어요',
  bad_request: '요청 형식이 맞지 않아요',
  not_found: '항목을 찾지 못했어요. 새로 불러올게요.',
  stale_period: '기간이 바뀌었어요. 새로 불러올게요.',
  busy: '서버가 바빠요. 잠시 뒤 다시 해 주세요.',
  rate_limited: '시도가 너무 많아요. 잠시 뒤 다시 해 주세요.',
  server_error: '서버에서 오류가 났어요',
  network: '서버에 연결하지 못했어요',
};

export function errorText(e: unknown): string {
  if (e instanceof ApiError) {
    if (e.code === 'network' && e.message === TIMEOUT_TEXT) return TIMEOUT_TEXT;
    if (e.code === 'network' || e.code === 'forbidden' || e.code === 'no_token_config') return ERROR_TEXT[e.code];
    return e.message || ERROR_TEXT[e.code];
  }
  return ERROR_TEXT.server_error;
}

const KNOWN_CODES = new Set<string>(Object.keys(ERROR_TEXT));

/** 서버 응답 객체를 확인해서 ok:false면 ApiError로 바꾼다 */
function unwrap<T>(res: unknown): T {
  if (!res || typeof res !== 'object') throw new ApiError('server_error', '서버 응답을 읽지 못했어요');
  const r = res as { ok?: unknown; error?: unknown; message?: unknown };
  if (r.ok === true) return res as T;
  const code = typeof r.error === 'string' && KNOWN_CODES.has(r.error) ? (r.error as ApiErrorCode) : 'server_error';
  const message = typeof r.message === 'string' ? r.message.slice(0, 200) : '';
  throw new ApiError(code, message || ERROR_TEXT[code]);
}

type Target = { apiUrl: string; token?: string };

async function post<T>(target: Target, action: string, args: Record<string, unknown> = {}): Promise<T> {
  const body: Record<string, unknown> = { action, ...args };
  if (target.token !== undefined) body.token = target.token;

  // 개발용 가짜 서버: 배포 빌드에서는 이 갈래가 통째로 빠진다
  if (import.meta.env.DEV && target.apiUrl === 'mock') {
    const mock = await import('./mock');
    return unwrap<T>(await mock.mockRequest(body));
  }

  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
  let res: Response;
  try {
    res = await fetch(target.apiUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify(body),
      redirect: 'follow',
      cache: 'no-store',
      credentials: 'omit',
      referrerPolicy: 'no-referrer',
      signal: ctrl.signal,
    });
  } catch {
    throw new ApiError('network', ctrl.signal.aborted ? TIMEOUT_TEXT : ERROR_TEXT.network);
  } finally {
    clearTimeout(timer);
  }
  if (!res.ok) throw new ApiError('server_error', `서버 응답 오류 (${res.status})`);
  let json: unknown;
  try {
    json = await res.json();
  } catch {
    throw new ApiError('server_error', '서버 응답을 읽지 못했어요');
  }
  return unwrap<T>(json);
}

// ---------- action ----------

export async function fetchDashboard(conn: Conn): Promise<Dashboard> {
  const sentAt = Date.now();
  const res = await post<Dashboard & { ok: true; ms?: number }>(conn, 'dashboard');
  syncClock(res.serverNow, sentAt, Date.now());
  const { ok: _ok, ms: _ms, ...data } = res; // ms: 서버 안에서 걸린 시간(화면에는 안 씀)
  return normalizeDashboard(data);
}

export function checkItem(conn: Conn, itemId: string, periodKey: string, op: CheckOp) {
  return post<{ check: CheckState }>(conn, 'check', { itemId, periodKey, op });
}

export interface ItemDraft {
  id?: string;
  title: string;
  desc: string;
  cycle: Cycle;
  kind: Kind;
  autoKey: string;
  town: string;
  place: string;
  trades: Trade[];
  /** 'YYYY-MM-DD' 또는 ''(지움). 안 보내면 서버가 그대로 둠 */
  opensOn?: string;
}

export function saveItem(conn: Conn, item: ItemDraft) {
  return post<{ item: Item }>(conn, 'itemSave', { item });
}

export function deleteItem(conn: Conn, id: string) {
  return post<Record<string, never>>(conn, 'itemDelete', { id });
}

export function restoreItem(conn: Conn, id: string) {
  return post<{ item: Item }>(conn, 'itemRestore', { id });
}

export function reorderItems(conn: Conn, cycle: Cycle, ids: string[]) {
  return post<Record<string, never>>(conn, 'itemReorder', { cycle, ids });
}

export function sendCommand(conn: Conn, cmd: { id: string; kind: CmdKind; text: string; source: CmdSource }) {
  return post<{ command: Command }>(conn, 'command', cmd);
}

export function cancelCommand(conn: Conn, id: string) {
  return post<{ command: Command }>(conn, 'commandCancel', { id });
}

/** 사다 주세요 [샀어요] 표시·취소 (이번 주만) */
export function buyCheck(conn: Conn, name: string, done: boolean) {
  return post<{ bought: string[] }>(conn, 'buyCheck', { name, done });
}

export function saveSettings(conn: Conn, settings: Partial<Settings>) {
  return post<{ settings: Settings }>(conn, 'settingsSave', { settings });
}

export function pairStart(conn: Conn) {
  return post<{ code: string; expiresAt: number }>(conn, 'pairStart');
}

/** 폰 연결: 토큰 없이 코드만 보낸다 */
export function pairClaim(apiUrl: string, code: string) {
  return post<{ token: string }>({ apiUrl }, 'pairClaim', { code });
}
