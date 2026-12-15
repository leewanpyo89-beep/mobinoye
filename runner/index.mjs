// 모비노예 실행기 (집 PC). 로그인할 때 작업 스케줄러가 숨김으로 켠다(runner/install-task.ps1).
// - 30초마다 서버에 상태를 보고하고(runnerSync), 놀고 있으면 지시를 하나 가져와 실행한다.
// - 커넥터는 반드시 헤드리스 Claude Code가 부른다. 실행기는 커넥터 CLI를 직접 부르지 않는다.
// - 2단계: 점호만 실행한다. 노동·퇴근·수거·채집·명령창은 3단계에서.
// 사용법: node runner/index.mjs          (계속 실행)
//         node runner/index.mjs --once   (지시 하나까지만 처리하고 끝, 시험용)
import fs from 'node:fs';
import { randomUUID } from 'node:crypto';
import { execFile } from 'node:child_process';
import { BASE_DIR, CLAUDE_EXE, CLI_WIN, GAME_EXE, HEARTBEAT_MS, LAST_RESPONSE, LOCK_FILE, SYNC_MS, readSecret } from './lib/config.mjs';
import { log, pruneLogs, setSecrets } from './lib/log.mjs';
import { makeApi } from './lib/api.mjs';
import { runClaude } from './lib/claude.mjs';
import { buildRollCall, rollCallCommands, rollCallPrompt } from './lib/rollcall.mjs';

const ONCE = process.argv.includes('--once');
const RUNNER_ID = 'r' + randomUUID().replace(/-/g, '').slice(0, 15);
const STARTED_AT = Date.now();

const state = {
  connector: '알 수 없음',
  connectorAt: 0, // 커넥터 상태를 마지막으로 정한 시각(로그아웃 해제 판단용)
  lastError: '',
  currentCmdId: '',
  progress: '',
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------- 한 번만 실행 ----------

function isAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return e.code === 'EPERM';
  }
}

function acquireLock() {
  fs.mkdirSync(BASE_DIR, { recursive: true });
  try {
    const old = Number(fs.readFileSync(LOCK_FILE, 'utf8').trim());
    if (old && old !== process.pid && isAlive(old)) return false;
  } catch {
    /* 없음 */
  }
  fs.writeFileSync(LOCK_FILE, String(process.pid));
  const release = () => {
    try {
      if (fs.readFileSync(LOCK_FILE, 'utf8').trim() === String(process.pid)) fs.unlinkSync(LOCK_FILE);
    } catch {
      /* 무시 */
    }
  };
  process.on('exit', release);
  for (const sig of ['SIGINT', 'SIGTERM', 'SIGBREAK']) process.on(sig, () => process.exit(0));
  return true;
}

// ---------- PC 상태 ----------

/** 게임 프로세스가 떠 있는지 (모르면 null) */
function isGameRunning() {
  return new Promise((resolve) => {
    execFile('tasklist', ['/FI', `IMAGENAME eq ${GAME_EXE}`, '/NH', '/FO', 'CSV'], { windowsHide: true, timeout: 15_000 }, (err, stdout) => {
      if (err) return resolve(null);
      resolve(String(stdout).toLowerCase().includes(`"${GAME_EXE.toLowerCase()}"`));
    });
  });
}

/**
 * 로그아웃 상태 풀기: 사용자가 원격 화면에서 다시 로그인한 뒤 다른 Claude 창 등에서 커넥터가 정상 응답을 남기면
 * last-response.json(읽기만)이 새로 바뀐다. 그 파일이 로그아웃 판정 뒤에 바뀌었고 오류가 아니면 '알 수 없음'으로 돌린다.
 */
function checkLogoutCleared() {
  if (state.connector !== '로그아웃') return;
  try {
    const st = fs.statSync(LAST_RESPONSE);
    if (st.mtimeMs <= state.connectorAt) return;
    const v = JSON.parse(fs.readFileSync(LAST_RESPONSE, 'utf8').replace(/^﻿/, ''));
    const bad = v && typeof v === 'object' && !Array.isArray(v) && (typeof v.error === 'string' || v.status === 'rejected' || v.pipe === 'disconnected');
    if (!bad) {
      state.connector = '알 수 없음';
      state.connectorAt = Date.now();
      log('로그아웃 해제: 커넥터가 새 정상 응답을 남겼어요');
    }
  } catch {
    /* 파일 없음·읽기 실패는 무시 */
  }
}

function setConnector(c) {
  state.connector = c;
  state.connectorAt = Date.now();
}

// ---------- 서버 ----------

let api;

async function sync(claim, gameRunning) {
  return api('runnerSync', {
    runnerId: RUNNER_ID,
    startedAt: STARTED_AT,
    claim,
    status: {
      gameRunning,
      connector: state.connector,
      currentCmdId: state.currentCmdId,
      progress: state.progress,
      popupMinutes: null,
      lastError: state.lastError,
    },
  });
}

/** 결과는 꼭 보낸다: 실패하면 30초 간격으로 몇 번 더 */
async function sendResult(id, status, result, rollCall) {
  for (let i = 0; i < 6; i++) {
    try {
      const r = await api('runnerResult', { id, status, result, rollCall: rollCall ?? null }, 90_000);
      return r;
    } catch (e) {
      log(`결과 보내기 실패(${i + 1}/6): ${e.code || ''} ${e.message}`);
      if (e.code === 'forbidden' || e.code === 'bad_request') return null;
      await sleep(30_000);
    }
  }
  return null;
}

// ---------- 지시 실행 ----------

async function runRollCall(cmd, settings, gameRunning) {
  if (gameRunning === false) {
    setConnector('끊김');
    return { status: '실패', result: '실패: 게임이 꺼져 있어요.', rollCall: null };
  }
  if (!fs.existsSync(CLI_WIN)) return { status: '실패', result: '실패: 커넥터 프로그램을 찾을 수 없어요.', rollCall: null };
  if (!fs.existsSync(CLAUDE_EXE)) return { status: '실패', result: '실패: Claude Code를 찾을 수 없어요.', rollCall: null };

  const list = rollCallCommands(settings);
  const at = Date.now();
  const model = settings.modelRollCall || 'haiku';
  log(`점호 시작 (${model}, 명령 ${list.length}개)`);
  const r = await runClaude({ model, prompt: rollCallPrompt(list), commands: list.map((x) => x.cmd), timeoutMs: 240_000 });
  log(`Claude 끝: ${(r.ms / 1000).toFixed(1)}초, 호출 ${r.calls.length}개, 거절 ${r.denials.length}개, 종료코드 ${r.exitCode}${r.timedOut ? ', 시간 초과' : ''}`);
  for (const d of r.denials) log('  거절된 명령: ' + String(d).slice(0, 160));
  if (r.stderr.trim()) log('  stderr: ' + r.stderr.trim().slice(0, 300));

  if (!r.calls.length) {
    const why = r.timedOut ? 'Claude가 4분 안에 끝내지 못했어요.' : /log ?in|auth|credential/i.test(r.stderr + r.text) ? 'Claude 로그인이 필요해요(tools/claude-login.cmd).' : 'Claude가 커넥터를 부르지 못했어요.';
    return { status: '실패', result: '실패: ' + why, rollCall: null };
  }
  const b = buildRollCall(list, r.calls, at, gameRunning !== false);
  setConnector(b.connector);
  if (b.problems.length) log('  일부 못 읽음: ' + b.problems.join(', '));
  return { status: b.ok ? '완료' : '실패', result: b.result, rollCall: b.rollCall };
}

async function execute(cmd, settings, gameRunning) {
  state.currentCmdId = cmd.id;
  state.progress = '';
  log(`지시 시작: ${cmd.kind} (${cmd.source}) ${cmd.id}`);
  let heartbeat = setInterval(() => {
    isGameRunning().then((g) => sync(false, g)).catch((e) => log('상태 보고 실패: ' + e.message));
  }, HEARTBEAT_MS);
  let out;
  try {
    if (cmd.kind === '점호') out = await runRollCall(cmd, settings, gameRunning);
    else out = { status: '실패', result: '실패: 아직 준비 중이에요(3단계에서 돼요).', rollCall: null };
  } catch (e) {
    out = { status: '실패', result: '실패: 실행기 오류 ' + String(e && e.message).slice(0, 120), rollCall: null };
    log('지시 실행 중 예외: ' + (e && e.stack ? e.stack : e));
  } finally {
    clearInterval(heartbeat);
    heartbeat = null;
  }
  state.lastError = out.status === '실패' ? out.result.replace(/^실패:\s*/, '').slice(0, 200) : '';
  const res = await sendResult(cmd.id, out.status, out.result, out.rollCall);
  state.currentCmdId = '';
  state.progress = '';
  const ap = res && res.applied;
  log(`지시 끝: ${out.status} · ${out.result}` + (ap ? ` · 체크 ${ap.updated}개 갱신, 기준 ${ap.baseline || '없음'}` : ''));
}

// ---------- 반복 ----------

async function tick() {
  checkLogoutCleared();
  const game = await isGameRunning();
  const res = await sync(true, game);
  if (res.command) {
    await execute(res.command, res.settings || {}, game);
    // 끝난 뒤 커넥터 상태를 바로 보고(다음 지시는 다음 반복에서 가져감)
    await sync(false, await isGameRunning()).catch((e) => log('상태 보고 실패: ' + e.message));
    return true;
  }
  return false;
}

async function main() {
  const url = readSecret('MOBINOYE_URL');
  const token = readSecret('MOBINOYE_TOKEN');
  setSecrets([url, token]);
  if (!url || !token) {
    log('사용자 환경변수 MOBINOYE_URL / MOBINOYE_TOKEN이 없어서 끝냅니다.');
    process.exit(2);
  }
  if (!acquireLock()) {
    log('실행기가 이미 켜져 있어서 이번 것은 끝냅니다.');
    process.exit(0);
  }
  api = makeApi(url, token);
  pruneLogs();
  log(`실행기 시작 (id ${RUNNER_ID}, node ${process.version}${ONCE ? ', 한 번만' : ''})`);

  let errors = 0;
  for (;;) {
    let worked = false;
    try {
      worked = await tick();
      errors = 0;
    } catch (e) {
      errors++;
      if (errors <= 3 || errors % 20 === 0) log(`반복 중 오류(${errors}): ${e.code || ''} ${e.message}`);
      if (e.code === 'forbidden' || e.code === 'no_token_config') {
        // 토큰이 바뀌었으면 환경변수를 다시 읽어 본다
        const t = readSecret('MOBINOYE_TOKEN');
        const u = readSecret('MOBINOYE_URL');
        if (t && u && (t !== token || u !== url)) {
          log('환경변수가 바뀌어서 실행기를 다시 시작합니다.');
          process.exit(3);
        }
      }
    }
    if (ONCE && worked) break;
    if (!worked) await sleep(SYNC_MS);
  }
  log('한 번 실행 끝');
  process.exit(0);
}

main();
