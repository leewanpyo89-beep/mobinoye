// 서버(Apps Script) 요청. docs/API.md 5장.
export class ApiError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

export function makeApi(url, token) {
  return async function call(action, args = {}, timeoutMs = 60_000) {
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
  };
}
