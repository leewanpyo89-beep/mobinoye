// 서버(Apps Script) 요청. docs/API.md 5장.
export class ApiError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

/** 느린 요청으로 보는 시간(ms): 보통 2~5초라 그보다 많이 느릴 때만. 가벼운 확인(runnerPoll)은 3초 */
const SLOW_MS = { runnerPoll: 3000 };
const SLOW_DEFAULT_MS = 6000;

/**
 * opts.onSlow(action, ms, serverMs, res): 느린 요청 알림(시간 기록용, 인자·주소는 안 넘김).
 * serverMs는 서버 안에서 걸린 시간(응답의 ms, 없으면 null). 돌려주는 응답에는 왕복 시간 rtt(ms)를 붙인다.
 */
export function makeApi(url, token, { onSlow } = {}) {
  return async function call(action, args = {}, timeoutMs = 60_000) {
    const t0 = Date.now();
    let res = null;
    try {
      res = await send(action, args, timeoutMs);
      return res;
    } finally {
      const ms = Date.now() - t0;
      if (res) res.rtt = ms;
      if (onSlow && ms > (SLOW_MS[action] || SLOW_DEFAULT_MS)) {
        try {
          onSlow(action, ms, res && typeof res.ms === 'number' ? res.ms : null, res);
        } catch {
          /* 무시 */
        }
      }
    }
  };

  async function send(action, args, timeoutMs) {
    let res;
    try {
      res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'text/plain;charset=utf-8' },
        body: JSON.stringify({ token, action, ...args }),
        redirect: 'follow',
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (e) {
      throw new ApiError('network', '서버에 연결하지 못했어요: ' + (e && e.name === 'TimeoutError' ? '시간 초과' : String(e && e.message)));
    }
    const text = await res.text();
    let j;
    try {
      j = JSON.parse(text);
    } catch {
      throw new ApiError('bad_response', `서버 응답이 JSON이 아니에요 (HTTP ${res.status})`);
    }
    if (!j || j.ok !== true) throw new ApiError(j && j.error ? j.error : 'unknown', (j && j.message) || '서버 오류');
    return j;
  }
}
