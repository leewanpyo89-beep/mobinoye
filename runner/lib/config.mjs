// 실행기 설정: 경로·비밀값 읽기
// 비밀값(서버 주소·토큰)은 Windows 사용자 환경변수 MOBINOYE_URL / MOBINOYE_TOKEN에만 둔다.
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HOME = os.homedir();
const LOCAL = process.env.LOCALAPPDATA || path.join(HOME, 'AppData', 'Local');

export const BASE_DIR = path.join(LOCAL, 'Mobinoye');
export const LOG_DIR = path.join(BASE_DIR, 'logs');
/** 헤드리스 Claude의 작업 폴더(항상 비어 있음) */
export const WORK_DIR = path.join(BASE_DIR, 'work');
/** 작업마다 만드는 허용 목록·설정 파일 자리(Claude 작업 폴더 밖) */
export const JOB_DIR = path.join(BASE_DIR, 'job');
export const LOCK_FILE = path.join(BASE_DIR, 'runner.pid');

export const CLAUDE_EXE = path.join(HOME, '.local', 'bin', 'claude.exe');
export const NODE_EXE = process.execPath;
export const GIT_BASH = 'C:\\Program Files\\Git\\bin\\bash.exe';
const RUNNER_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
export const GUARD_JS = path.join(RUNNER_DIR, 'guard.cjs');
export const POST_JS = path.join(RUNNER_DIR, 'post.cjs');
/** 실행기 상태(감독관 팝업 추정·자동 점호 시각 등) */
export const STATE_FILE = path.join(BASE_DIR, 'state.json');
/** 노동·명령창 때 Claude에게 넘기는 기존 마비노기 작업 규칙(읽기만) */
export const MABI_RULES = path.join(HOME, 'Desktop', 'WANPYO', '마비노기', 'CLAUDE.md');

/** 커넥터: Claude의 Bash(Git Bash)에서 부르는 경로. 실행기는 직접 부르지 않는다. */
export const CLI = '/c/Nexon/MabinogiMobile/MabinogiMobile_CLI.exe';
export const CLI_WIN = 'C:\\Nexon\\MabinogiMobile\\MabinogiMobile_CLI.exe';
export const GAME_EXE = 'MabinogiMobile.exe';
/** 커넥터가 마지막 결과를 남기는 파일(읽기만) */
export const LAST_RESPONSE = path.join(LOCAL, 'MabinogiMobileCLI', 'last-response.json');

export const SYNC_MS = 30_000;
/** 가벼운 확인(runnerPoll) 간격: 놀 때 새 지시, 일할 때 퇴근 신호 */
export const POLL_MS = 5_000;
export const HEARTBEAT_MS = 30_000;

/** reg query HKCU\Environment /v NAME → 값 (없으면 '') */
function fromRegistry(name) {
  const r = spawnSync('reg', ['query', 'HKCU\\Environment', '/v', name], { encoding: 'utf8', shell: false, windowsHide: true });
  if (r.status !== 0 || !r.stdout) return '';
  const m = r.stdout.match(new RegExp('^\\s*' + name + '\\s+REG_(?:EXPAND_)?SZ\\s+(.*?)\\s*$', 'm'));
  return m ? m[1] : '';
}

/** 레지스트리(사용자 환경변수)를 먼저 읽는다: 토큰을 바꾼 뒤 다시 켜지면 새 값을 쓰도록 */
export function readSecret(name) {
  return fromRegistry(name).trim() || (process.env[name] || '').trim();
}
