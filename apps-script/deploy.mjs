// 모비노예 서버(Apps Script) 배포
// 사용: node apps-script/deploy.mjs "설명"
// - 처음(.deploy-id 없음): clasp push -f → clasp create-deployment → 배포 ID를 .deploy-id에 저장하고
//   웹앱 주소를 사용자 환경변수 MOBINOYE_URL에 넣는다(화면에 출력하지 않음).
// - 그다음부터: clasp push -f → clasp redeploy <기존 배포 ID> (새 버전을 만들어 같은 주소에 올림)
//   clasp 3.4.1 확인: redeploy에서 -V(버전)를 빼면 clasp가 새 버전을 만들어 그 버전으로 배포한다.
// - clasp 출력은 20자 넘는 영숫자 덩어리(배포 ID·scriptId 등)를 ***로 가려서만 보여준다.
// - 편집기의 '새 배포'는 쓰지 않는다(주소가 바뀜).
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const ID_FILE = path.join(here, '.deploy-id');
const CLASP_JSON = path.join(here, '.clasp.json');
const isWin = process.platform === 'win32';

/** 비밀일 수 있는 긴 영숫자 덩어리를 가린다 */
export const mask = (s) => String(s).replace(/[A-Za-z0-9_-]{20,}/g, '***');

function die(reason) {
  console.error('배포 실패: ' + reason);
  process.exit(1);
}

function printMasked(text) {
  for (const line of String(text).split(/\r?\n/)) {
    if (line.trim()) console.log('  ' + mask(line));
  }
}

/** 설명: 영문·숫자·한글·공백·.,-_ 만, 80자까지 */
export function sanitizeDescription(raw) {
  let s = String(raw ?? '').normalize('NFC');
  s = s.replace(/[^A-Za-z0-9 ㄱ-ㆎ가-힣.,_-]/g, ' ');
  s = s.replace(/\s+/g, ' ').trim().replace(/^[-\s]+/, '');
  s = s.slice(0, 80).trim();
  if (!s) {
    const d = new Date(Date.now() + 9 * 3600000).toISOString().slice(0, 16).replace('T', ' ');
    s = '모비노예 배포 ' + d;
  }
  return s;
}

/** clasp 실행(쉘 없이). Windows에서는 clasp가 .cmd라 cmd.exe /d /s /c 로 부른다. */
function runClasp(args) {
  const cmd = isWin ? 'cmd.exe' : 'clasp';
  const fullArgs = isWin ? ['/d', '/s', '/c', 'clasp', ...args] : args;
  const r = spawnSync(cmd, fullArgs, {
    cwd: here,
    encoding: 'utf8',
    shell: false,
    windowsHide: true,
    timeout: 5 * 60000,
    env: { ...process.env, NO_COLOR: '1', FORCE_COLOR: '0' },
  });
  if (r.error) die('clasp를 실행하지 못했어요 (' + mask(r.error.code || r.error.message) + ')');
  return { code: r.status, out: (r.stdout || '') + (r.stderr ? '\n' + r.stderr : '') };
}

/** 사용자 환경변수 설정(값은 명령줄이 아니라 자식 환경변수로 넘겨 화면·기록에 남지 않게). 바꿨으면 true */
function setUserEnv(name, value) {
  if (!isWin) die('사용자 환경변수 저장은 Windows에서만 해요.');
  const script =
    `if ([Environment]::GetEnvironmentVariable('${name}', 'User') -ne $env:MOBINOYE_SET_VALUE) {` +
    ` [Environment]::SetEnvironmentVariable('${name}', $env:MOBINOYE_SET_VALUE, 'User'); 'changed' } else { 'same' }`;
  const r = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {
    encoding: 'utf8',
    shell: false,
    windowsHide: true,
    timeout: 60000,
    env: { ...process.env, MOBINOYE_SET_VALUE: value },
  });
  if (r.error || r.status !== 0) die(`사용자 환경변수 ${name}을(를) 저장하지 못했어요.`);
  return /changed/.test(r.stdout || '');
}

/** clasp push -f, 올린 파일이 확인돼야 통과 */
function push() {
  console.log('서버 코드 올리는 중 (clasp push)…');
  const r = runClasp(['push', '-f']);
  printMasked(r.out);
  if (r.code !== 0) die('clasp push가 실패했어요.');
  const m = r.out.match(/Pushed (one|\d+) files?/);
  if (m) {
    const n = m[1] === 'one' ? 1 : Number(m[1]);
    if (n > 0) return n;
  }
  // 바뀐 파일이 없으면 clasp가 아무것도 올리지 않는다(원격이 이미 최신). 그대로 새 버전 배포는 해도 된다.
  if (/Script is already up to date/.test(r.out)) {
    console.log('  바뀐 파일이 없어요(원격 코드가 이미 최신).');
    return 0;
  }
  die('clasp push 결과에서 올린 파일을 확인하지 못했어요.');
}

/** 배포 전에 오프라인 서버 테스트(tools/test-server.mjs)를 돌려 깨진 코드가 올라가지 않게 한다. */
export function offlineTests() {
  const testFile = path.join(here, '..', 'tools', 'test-server.mjs');
  if (!fs.existsSync(testFile)) {
    console.log('  (tools/test-server.mjs가 없어 오프라인 테스트는 건너뜀)');
    return;
  }
  console.log('오프라인 서버 테스트 중…');
  const r = spawnSync(process.execPath, [testFile], { encoding: 'utf8', shell: false, windowsHide: true, timeout: 120000 });
  const last = String(r.stdout || '').trim().split(/\r?\n/).filter((l) => l.trim()).slice(-1)[0] || '';
  if (r.error || r.status !== 0) {
    printMasked(String(r.stdout || '').split(/\r?\n/).filter((l) => /실패/.test(l)).slice(0, 10).join('\n'));
    die('오프라인 서버 테스트가 실패했어요(node tools/test-server.mjs로 확인).');
  }
  console.log('  ' + mask(last));
}

function main() {
  const desc = sanitizeDescription(process.argv.slice(2).join(' '));
  if (!fs.existsSync(CLASP_JSON)) die('apps-script/.clasp.json이 없어요. 먼저 clasp로 스프레드시트 스크립트를 연결하세요.');
  if (!fs.existsSync(path.join(here, 'appsscript.json'))) die('apps-script/appsscript.json이 없어요.');
  offlineTests();

  if (!fs.existsSync(ID_FILE)) {
    // 첫 배포
    push();
    console.log('첫 배포 만드는 중 (clasp create-deployment)…');
    const r = runClasp(['create-deployment', '-d', desc]);
    printMasked(r.out);
    if (r.code !== 0) die('clasp create-deployment가 실패했어요.');
    const m = r.out.match(/Deployed\s+([A-Za-z0-9_-]{20,})\s+@(\d+)/);
    if (!m) die('배포 ID를 출력에서 찾지 못했어요. Apps Script 편집기의 배포 관리에서 확인하세요.');
    const id = m[1];
    // ID부터 저장해 두면, 다음 단계가 실패해도 다시 실행할 때 배포가 두 개 생기지 않는다.
    fs.writeFileSync(ID_FILE, id + '\n', { encoding: 'utf8' });
    setUserEnv('MOBINOYE_URL', `https://script.google.com/macros/s/${id}/exec`);
    console.log('버전 ' + m[2]);
    console.log('첫 배포 완료 (주소는 사용자 환경변수 MOBINOYE_URL에 저장)');
    return;
  }

  // 기존 배포에 새 버전
  const id = fs.readFileSync(ID_FILE, 'utf8').trim();
  if (!/^[A-Za-z0-9_-]{20,200}$/.test(id)) die('apps-script/.deploy-id 내용이 배포 ID 모양이 아니에요.');
  push();
  console.log('새 버전으로 배포하는 중 (clasp redeploy)…');
  const r = runClasp(['redeploy', id, '-d', desc]);
  printMasked(r.out);
  if (r.code !== 0) die('clasp redeploy가 실패했어요.');
  const m = r.out.match(/Redeployed\s+\S+\s+@(\d+)/);
  if (!m) die('새 버전 번호를 출력에서 찾지 못했어요.');
  // 환경변수가 지워졌거나 달라졌으면 자동으로 다시 넣는다(주소는 출력하지 않음).
  if (setUserEnv('MOBINOYE_URL', `https://script.google.com/macros/s/${id}/exec`)) {
    console.log('  사용자 환경변수 MOBINOYE_URL을 다시 저장했어요.');
  }
  console.log('배포 완료: 버전 ' + m[1]);
}

// 직접 실행했을 때만 배포한다(테스트에서 import할 때는 실행 안 함).
// Windows는 경로 대소문자가 달라도 같은 파일이므로 실제 경로를 소문자로 비교한다.
function isMain() {
  if (!process.argv[1]) return false;
  const norm = (p) => {
    let r = p;
    try { r = fs.realpathSync(p); } catch { r = path.resolve(p); }
    return isWin ? r.toLowerCase() : r;
  };
  return norm(process.argv[1]) === norm(fileURLToPath(import.meta.url));
}
if (isMain()) main();
