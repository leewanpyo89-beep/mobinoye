// 배포된 실제 서버 점검(스모크 테스트). 서버 주소·토큰·코드는 화면에 출력하지 않는다.
// 실행: node tools/test-api.mjs
// MOBINOYE_URL / MOBINOYE_TOKEN은 process.env에서, 없으면 Windows 사용자 환경변수(레지스트리)에서 읽는다.
// 서버에 남는 것: 폰 연결 코드 1개 발급·사용(캐시, 5분 뒤 사라짐), 틀린 연결 코드 시도 1번(10분 카운터).
import { spawnSync } from 'node:child_process';

const mask = (s) => String(s).replace(/[A-Za-z0-9_-]{20,}/g, '***');

/** reg query HKCU\Environment /v NAME → 값 (없으면 '') */
function fromRegistry(name) {
  if (process.platform !== 'win32') return '';
  const r = spawnSync('reg', ['query', 'HKCU\\Environment', '/v', name], { encoding: 'utf8', shell: false, windowsHide: true });
  if (r.status !== 0 || !r.stdout) return '';
  const m = r.stdout.match(new RegExp('^\\s*' + name + '\\s+REG_(?:EXPAND_)?SZ\\s+(.*?)\\s*$', 'm'));
  return m ? m[1] : '';
}

function readVar(name) {
  return (process.env[name] || '').trim() || fromRegistry(name).trim();
}

const url = readVar('MOBINOYE_URL');
const token = readVar('MOBINOYE_TOKEN');

let passed = 0;
let failed = 0;
function check(cond, label, detail = '') {
  if (cond) {
    passed++;
    console.log('  통과  ' + label + (detail ? ' · ' + detail : ''));
  } else {
    failed++;
    console.log('  실패  ' + label + (detail ? ' · ' + mask(detail) : ''));
  }
}

async function request(method, body) {
  const started = Date.now();
  const res = await fetch(url, {
    method,
    headers: method === 'POST' ? { 'Content-Type': 'text/plain;charset=utf-8' } : undefined,
    body: method === 'POST' ? JSON.stringify(body) : undefined,
    redirect: 'follow',
    signal: AbortSignal.timeout(30000),
  });
  const text = await res.text();
  return { status: res.status, text, ms: Date.now() - started };
}

async function post(body) {
  const r = await request('POST', body);
  let json = null;
  try { json = JSON.parse(r.text); } catch { /* JSON 아님 */ }
  return { ...r, json };
}

/** 응답 글자에 토큰이 들어 있는지 */
const leaks = (text) => token && String(text).includes(token);

async function main() {
  if (!url) {
    console.log('MOBINOYE_URL이 없어요. 먼저 node apps-script/deploy.mjs "설명"으로 배포해 주세요.');
    process.exit(1);
  }
  if (!token) {
    console.log('MOBINOYE_TOKEN이 없어요. 먼저 tools\\new-token.ps1을 실행해 주세요.');
    process.exit(1);
  }
  if (!/^https:\/\/script\.google\.com\/macros\/s\/[A-Za-z0-9_-]+\/exec$/.test(url)) {
    console.log('MOBINOYE_URL 모양이 이상해요(https://script.google.com/macros/s/…/exec 이어야 해요).');
    process.exit(1);
  }
  console.log('모비노예 서버 점검 (주소·토큰은 가림)');

  // 1. 배포 확인(doGet)
  const g = await request('GET');
  check(g.status === 200 && g.text.includes('모비노예 서버가 켜져 있어요'), 'doGet 응답', `HTTP ${g.status}, ${g.ms}ms`);

  // 2. dashboard
  const d = await post({ token, action: 'dashboard' });
  const dj = d.json || {};
  check(d.status === 200 && dj.ok === true, 'dashboard ok', dj.ok ? `${d.ms}ms` : `HTTP ${d.status} ${dj.error || d.text.slice(0, 80)}`);
  if (dj.ok) {
    const keys = ['serverNow', 'dayKey', 'weekKey', 'nextDailyReset', 'nextWeeklyReset', 'items', 'checks', 'pc', 'commands', 'materials', 'settings'];
    const missing = keys.filter((k) => !(k in dj));
    check(missing.length === 0, 'dashboard 필드', missing.length ? '없음: ' + missing.join(', ') : '모두 있음');
    check(Array.isArray(dj.items), '항목 목록', `${Array.isArray(dj.items) ? dj.items.length : '?'}개`);
    check(/^D\d{4}-\d{2}-\d{2}$/.test(dj.dayKey) && /^W\d{4}-\d{2}-\d{2}$/.test(dj.weekKey), '기간키', `${dj.dayKey} / ${dj.weekKey}`);
    check(Math.abs(Number(dj.serverNow) - Date.now()) < 5 * 60000, '서버 시각', `차이 ${Math.round((Number(dj.serverNow) - Date.now()) / 1000)}초`);
    check(Array.isArray(dj.commands), '명령 목록', `${Array.isArray(dj.commands) ? dj.commands.length : '?'}개`);
    check(dj.settings && typeof dj.settings === 'object' && Object.keys(dj.settings).length === 21, '설정', `키 ${dj.settings ? Object.keys(dj.settings).length : 0}개`);
    check(dj.pc && typeof dj.pc.connector === 'string', 'PC상태', `커넥터 ${dj.pc ? dj.pc.connector : '?'}`);
    check(!leaks(d.text), '응답에 토큰 없음');
  }

  // 3. 틀린 토큰 → forbidden
  const w = await post({ token: 'wrong-' + Math.random().toString(36).slice(2), action: 'dashboard' });
  check(w.json && w.json.ok === false && w.json.error === 'forbidden', '틀린 토큰 거절', w.json ? String(w.json.error) : `HTTP ${w.status}`);
  check(!leaks(w.text), '거절 응답에 토큰 없음');

  // 4. 폰 연결 코드: 발급 → 토큰 없이 받기 → 두 번째는 실패
  const p = await post({ token, action: 'pairStart' });
  const code = p.json && p.json.ok ? p.json.code : '';
  check(/^[A-HJKMNP-Z2-9]{8}$/.test(code), 'pairStart 코드 모양', p.json && p.json.ok ? '8자' : String(p.json && p.json.error));
  if (code) {
    const c1 = await post({ action: 'pairClaim', code });
    check(c1.json && c1.json.ok === true && c1.json.token === token, 'pairClaim(토큰 없이) → 같은 토큰', c1.json && c1.json.ok ? '일치' : String(c1.json && c1.json.error));
    const c2 = await post({ action: 'pairClaim', code });
    check(c2.json && c2.json.ok === false && c2.json.error === 'not_found', '같은 코드 두 번째는 거절', c2.json ? String(c2.json.error) : '');
  }

  console.log(`\n서버 점검: ${passed + failed}개 중 ${passed}개 통과`);
  if (failed) process.exit(1);
}

main().catch((e) => {
  console.log('점검 중 오류: ' + mask((e && e.name ? e.name + ': ' : '') + (e && e.message ? e.message : e)));
  if (e && e.cause && e.cause.code) console.log('  원인: ' + mask(e.cause.code));
  process.exit(1);
});
