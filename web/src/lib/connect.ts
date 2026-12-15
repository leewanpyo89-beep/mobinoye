// 연결 코드·주소 확인
const SERVER_PREFIX = 'https://script.google.com/macros/s/';
const CODE_PREFIX = 'MBNY1.';

/** 서버 주소가 Apps Script 웹앱 주소인지 (개발 중에는 'mock'도 허용) */
export function isValidApiUrl(url: string): boolean {
  if (import.meta.env.DEV && url === 'mock') return true;
  if (!url.startsWith(SERVER_PREFIX)) return false;
  try {
    const u = new URL(url);
    return u.protocol === 'https:' && u.hostname === 'script.google.com';
  } catch {
    return false;
  }
}

function base64UrlToText(s: string): string {
  const b64 = s.replace(/-/g, '+').replace(/_/g, '/');
  const padded = b64 + '='.repeat((4 - (b64.length % 4)) % 4);
  const bin = atob(padded);
  const bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0));
  return new TextDecoder().decode(bytes);
}

/** 'MBNY1.<base64url(JSON {u, t})>' 를 풀어서 주소·토큰을 돌려준다. 형식이 틀리면 null */
export function parseConnectCode(raw: string): { apiUrl: string; token: string } | null {
  const text = raw.trim().replace(/\s+/g, '');
  if (!text.startsWith(CODE_PREFIX)) return null;
  try {
    const obj = JSON.parse(base64UrlToText(text.slice(CODE_PREFIX.length))) as { u?: unknown; t?: unknown };
    if (typeof obj.u !== 'string' || typeof obj.t !== 'string' || !obj.t) return null;
    return { apiUrl: obj.u.trim(), token: obj.t.trim() };
  } catch {
    return null;
  }
}

/** 주소창 해시 '#pair=<코드>&u=<주소>' 읽기 */
export function readPairHash(hash: string): { code: string; apiUrl: string } | null {
  if (!hash.startsWith('#pair=')) return null;
  const params = new URLSearchParams(hash.slice(1));
  const code = (params.get('pair') ?? '').trim();
  const apiUrl = (params.get('u') ?? '').trim();
  if (!code || !apiUrl) return null;
  return { code, apiUrl };
}

/** 화면에 보여줄 서버 주소 앞부분 (배포 ID는 앞 4자만) */
export function maskApiUrl(url: string): string {
  if (url.startsWith(SERVER_PREFIX)) return SERVER_PREFIX + url.slice(SERVER_PREFIX.length, SERVER_PREFIX.length + 4) + '…';
  return url.length > 12 ? url.slice(0, 12) + '…' : url;
}

/** 토큰은 앞 4자만 */
export function maskToken(token: string): string {
  return token.slice(0, 4) + '••••';
}
