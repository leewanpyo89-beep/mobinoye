// 모비노예 실행기 (집 PC). 로그인할 때 작업 스케줄러가 숨김으로 켠다(runner/install-task.ps1).
// - 30초마다 서버에 상태를 보고하고(runnerSync), 놀고 있으면 지시를 하나 가져와 실행한다.
// - 커넥터는 반드시 헤드리스 Claude Code가 부른다. 실행기는 커넥터 CLI를 직접 부르지 않는다.
// - 지시: 점호(haiku) · 수거·채집·퇴근(haiku) · 노동·명령창(sonnet). 모델은 앱 설정.
// - 노동·교환 준비는 짧은 묶음으로 계속 돌리고, 묶음 사이에 다른 지시를 먼저 한다(퇴근 > 점호 > 수거·채집·명령창 > 노동).
// - 노동 순서: 미션 → 생활 스킬 레벨업 → 교환 준비물 부족분. 교환 준비는 부족분만. 팝업이 가까우면 새 묶음을 안 연다.
// - 퇴근: 채집 중이면 바로 stop_action, 제작·가공은 지금 1건이 끝나면 멈춤. 대기 중 노동·채집은 서버가 취소.
// - 게임이 켜져 있고 일이 없으면 1시간마다, 그리고 매일 05:40에 점호를 자동으로 넣는다.
// 사용법: node runner/index.mjs          (계속 실행)
//         node runner/index.mjs --once   (지시 하나까지만 처리하고 끝, 시험용)
import fs from 'node:fs';
import { randomUUID } from 'node:crypto';
import { execFile } from 'node:child_process';
import { BASE_DIR, CLAUDE_EXE, CLI_WIN, GAME_EXE, HEARTBEAT_MS, LAST_RESPONSE, LOCK_FILE, POLL_MS, STATE_FILE, SYNC_MS, readSecret } from './lib/config.mjs';
import { log, pruneLogs, setSecrets } from './lib/log.mjs';
import { makeApi } from './lib/api.mjs';
import { startClaude } from './lib/claude.mjs';
import { showToast, toastForConnector, toastForResult } from './lib/toast.mjs';
import { buildRollCall, prepNames, rollCallCommands, rollCallPrompt } from './lib/rollcall.mjs';
import {
  EXECUTE_RE, POLICY, STOP_COMMANDS, STOP_PROMPT, collectPrompt, connectorFromCalls, freePrompt, gatherPrompt, laborPrompt,
  parseSnapshot, prepRows, preparedText, rulesSystem, snapshotCommands, snapshotPrompt, summaryOf, tagLines,
} from './lib/jobs.mjs';

const ONCE = process.argv.includes('--once');
const RUNNER_ID = 'r' + randomUUID().replace(/-/g, '').slice(0, 15);
const STARTED_AT = Date.now();
const MIN = 60_000;
const IDLE_RESET_MS = 20 * MIN; // 커넥터를 20분 넘게 안 쓰면 감독관 시간 다시 셈(추정)
const LABOR_MAX_BATCHES = 40;
const POPUP_GUARD_MIN = 10; // 감독관 팝업까지 이보다 적게 남으면 새 묶음을 안 연다
const WAIT_MAX_MIN = 15; // Claude가 '대기: N'으로 쉬라고 할 수 있는 최대(자동 낚시 등)

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------- 상태(파일에 남김) ----------

const state = {
  connector: '알 수 없음',
  connectorAt: 0,
  usageMs: 0, // 감독관 팝업까지 쓴 커넥터 시간(추정)
  lastCallEnd: 0,
  lastRollCallAt: 0,
  lastAutoAt: 0,
  last0540Day: '',
  toasts: {}, // 알림 키 → 마지막으로 띄운 시각(같은 알림은 3시간에 한 번)
  manualCook: [], // 커넥터로 못 만드는 요리(곳간에 '직접 요리 필요')
};
const live = { lastError: '', currentCmdId: '', progress: '' };

function loadState() {
  try {
    Object.assign(state, JSON.parse(fs.readFileSync(STATE_FILE, 'utf8')));
  } catch {
    /* 처음 */
  }
}
function saveState() {
  try {
    fs.writeFileSync(STATE_FILE, JSON.stringify(state));
  } catch {
    /* 무시 */
  }
}

/** 게임 PC에 Windows 알림 (같은 키는 t.repeatMs 안에 한 번) */
function notify(t) {
  if (!t) return;
  const now = Date.now();
  if (!state.toasts || typeof state.toasts !== 'object') state.toasts = {};
  for (const [k, v] of Object.entries(state.toasts)) if (!v || typeof v !== 'object' || now >= v.until) delete state.toasts[k];
  if (state.toasts[t.key]) return;
  state.toasts[t.key] = { until: now + (t.repeatMs || 0) };
  saveState();
  showToast(t.title, t.body, 'mbny').then((r) => {
    if (!r.ok) log('Windows 알림 실패: ' + r.error);
  });
}

function setConnector(c) {
  if (!c) return;
  notify(toastForConnector(state.connector, c));
  if (state.connector === '팝업' && c === '정상') state.usageMs = 0; // 팝업을 확인하고 다시 쓰기 시작
  state.connector = c;
  state.connectorAt = Date.now();
  saveState();
}

/** 커넥터 사용 시간 세기(감독관 팝업 추정) */
function countUsage(calls) {
  for (const c of calls) {
    if (!c.startedAt || !c.endedAt || c.denied) continue;
    if (c.startedAt - state.lastCallEnd > IDLE_RESET_MS) state.usageMs = 0;
    state.usageMs += Math.max(0, c.endedAt - c.startedAt);
    state.lastCallEnd = Math.max(state.lastCallEnd, c.endedAt);
  }
  saveState();
}

function popupMinutes(settings) {
  if (state.connector === '팝업') return 0;
  if (!state.lastCallEnd || Date.now() - state.lastCallEnd > IDLE_RESET_MS || state.usageMs <= 0) return null;
  const limit = (settings && settings.popupLimitMin) || 55;
  return Math.max(0, Math.round(limit - state.usageMs / MIN));
}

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

function isGameRunning() {
  return new Promise((resolve) => {
    execFile('tasklist', ['/FI', `IMAGENAME eq ${GAME_EXE}`, '/NH', '/FO', 'CSV'], { windowsHide: true, timeout: 15_000 }, (err, stdout) => {
      if (err) return resolve(null);
      resolve(String(stdout).toLowerCase().includes(`"${GAME_EXE.toLowerCase()}"`));
    });
  });
}

/**
 * 로그아웃·팝업 풀기: 사용자가 원격 화면에서 다시 로그인하거나 팝업을 확인한 뒤
 * 다른 Claude 창 등에서 커넥터가 정상 응답을 남기면 last-response.json(읽기만)이 새로 바뀐다.
 */
function checkConnectorCleared() {
  if (state.connector !== '로그아웃' && state.connector !== '팝업') return;
  try {
    const st = fs.statSync(LAST_RESPONSE);
    if (st.mtimeMs <= state.connectorAt) return;
    const text = fs.readFileSync(LAST_RESPONSE, 'utf8').replace(/^﻿/, '');
    const v = JSON.parse(text);
    const bad = /continuous_run_limit|"blocked"/.test(text) ||
      (v && typeof v === 'object' && !Array.isArray(v) && (typeof v.error === 'string' || v.status === 'rejected' || v.pipe === 'disconnected'));
    if (!bad) {
      log(`${state.connector} 풀림: 커넥터가 새 정상 응답을 남겼어요`);
      if (state.connector === '팝업') state.usageMs = 0;
      setConnector('알 수 없음');
    }
  } catch {
    /* 파일 없음·읽기 실패는 무시 */
  }
}

function kstNow() {
  const d = new Date(Date.now() + 9 * 3600000);
  const p = (n) => String(n).padStart(2, '0');
  return { date: `${d.getUTCFullYear()}-${p(d.getUTCMonth() + 1)}-${p(d.getUTCDate())}`, hhmm: `${p(d.getUTCHours())}:${p(d.getUTCMinutes())}` };
}

// ---------- 서버 ----------

let api;
let lastSettings = {};
let labor = null; // { cmd, mode, batch, history, memos, idle, stop, first, last, waitUntil }
let lastPrep = null; // 서버가 준 교환 준비물 { names, need }
let current = null; // { kind, cmdId, handle, stopping }

async function sync(claim, gameRunning) {
  const res = await api('runnerSync', {
    runnerId: RUNNER_ID,
    startedAt: STARTED_AT,
    claim,
    holding: labor ? [labor.cmd.id] : [],
    status: {
      gameRunning,
      connector: state.connector,
      currentCmdId: live.currentCmdId || (labor ? labor.cmd.id : ''),
      progress: live.progress,
      popupMinutes: popupMinutes(lastSettings),
      lastError: live.lastError,
      manualCook: Array.isArray(state.manualCook) ? state.manualCook : [],
    },
  });
  if (res.settings) lastSettings = res.settings;
  if (res.prep) lastPrep = res.prep;
  return res;
}

async function sendResult(id, status, result, rollCall) {
  for (let i = 0; i < 6; i++) {
    try {
      return await api('runnerResult', { id, status, result: String(result).slice(0, 500), rollCall: rollCall ?? null }, 90_000);
    } catch (e) {
      log(`결과 보내기 실패(${i + 1}/6): ${e.code || ''} ${e.message}`);
      if (e.code === 'forbidden' || e.code === 'bad_request') return null;
      await sleep(30_000);
    }
  }
  return null;
}

async function safeApi(action, args) {
  try {
    return await api(action, args);
  } catch (e) {
    log(`${action} 실패: ${e.code || ''} ${e.message}`);
    return null;
  }
}

let progressTimer = null;
let progressDue = null;
function sendProgress(cmdId, text) {
  live.progress = String(text).slice(0, 60);
  progressDue = { cmdId, text: live.progress };
  if (progressTimer) return;
  progressTimer = setTimeout(() => {
    progressTimer = null;
    const p = progressDue;
    progressDue = null;
    if (p) safeApi('runnerProgress', { id: p.cmdId, progress: p.text });
  }, 5000);
}

// ---------- Claude 작업 하나 ----------

/** 퇴근 신호: 채집 중이면 바로 stop_action, 그 밖에는 지금 명령이 끝나면 멈춤 */
function requestStop() {
  if (!current || current.stopping) return;
  if (!['노동', '준비', '채집', '자유'].includes(current.kind)) return;
  current.stopping = true;
  stopRequested = true;
  if (labor) labor.stop = true;
  const inf = current.handle.inflight();
  log(`퇴근 신호: ${current.kind} 멈추는 중` + (inf ? ` (실행 중: ${inf.command.split(' ')[1] || '?'})` : ''));
  if (inf && /\sexecute_gathering(\s|$)/.test(inf.command)) {
    runStopAction('퇴근: 채집 멈춤');
  }
  current.handle.stopAfterCurrentCall();
}

async function runStopAction(why) {
  log(why + ' → stop_action');
  const h = startClaude({ model: lastSettings.modelCollect || 'haiku', prompt: STOP_PROMPT, policy: { mode: 'exact', commands: STOP_COMMANDS }, timeoutMs: 120_000 });
  const r = await h.done;
  countUsage(r.calls);
  const c = r.calls.find((x) => x.command === STOP_COMMANDS[0]);
  const out = c ? (/accepted/.test(c.stdout) ? 'accepted' : /invalid_state/.test(c.stdout) ? 'none' : 'error') : 'error';
  if (out !== 'error') lastStop = { at: Date.now(), out };
  return out;
}
let lastStop = { at: 0, out: '' };

/** 퇴근으로 멈춘 작업의 '뒤 재료 읽기'는 퇴근 결과를 먼저 보낸 다음에 한다(퇴근이 빨리 끝나 보이게) */
let deferredWork = null;
/** 작업 뒤 재료를 읽어 차이를 남긴다. 읽은 재료를 돌려줌(퇴근으로 미뤘으면 null) */
async function finishWork(cmdId, kind, before, settings, extra = []) {
  if (!before) return null;
  if (current === null && stopRequested) {
    deferredWork = { cmdId, kind, before, settings };
    return null;
  }
  const after = await snapshot(settings, extra);
  await recordWork(cmdId, kind, before, after);
  return after;
}
let stopRequested = false;

/** Claude 작업 실행: 실행 중에는 30초마다 상태 보고(퇴근 신호 확인), 진행·메모 줄 처리 */
async function runJob({ kind, cmdId, model, prompt, policy, decode = false, system = '', timeoutMs }) {
  const memos = [];
  const handle = startClaude({
    model, prompt, policy, decode, system, timeoutMs,
    onText: (t) => {
      const pr = tagLines(t, '진행');
      if (pr.length) sendProgress(cmdId, pr[pr.length - 1]);
      memos.push(...tagLines(t, '메모'));
    },
  });
  current = { kind, cmdId, handle, stopping: false };
  let hbBusy = false;
  let lastFull = Date.now();
  const hb = setInterval(() => {
    if (hbBusy) return;
    hbBusy = true;
    const full = Date.now() - lastFull >= HEARTBEAT_MS;
    if (full) lastFull = Date.now();
    const p = full ? isGameRunning().then((g) => sync(false, g)) : api('runnerPoll', {});
    p.then((res) => {
      if (res && res.stopWaiting) requestStop();
    }).catch((e) => log('상태 확인 실패: ' + e.message)).finally(() => {
      hbBusy = false;
    });
  }, POLL_MS);
  let r;
  try {
    r = await handle.done;
  } finally {
    clearInterval(hb);
    current = null;
  }
  countUsage(r.calls);
  log(`Claude 끝(${kind}, ${model}): ${(r.ms / 1000).toFixed(1)}초, 호출 ${r.calls.length}개, 거절 ${r.denials.length}개` +
    (r.timedOut ? ', 시간 초과' : '') + (r.killed && !r.timedOut ? ', 멈춤' : ''));
  for (const d of r.denials) log('  거절된 명령: ' + String(d).slice(0, 160));
  if (r.stderr.trim()) log('  stderr: ' + r.stderr.trim().slice(0, 300));
  if (memos.length) {
    const res = await safeApi('runnerMemo', { id: cmdId, memos: [...new Set(memos)].slice(0, 10) });
    if (res) log(`  메모 ${res.added}개 저장`);
    if (labor && labor.cmd.id === cmdId) labor.memos.push(...memos);
  }
  return r;
}

/** 재료 읽기(작업 전후 차이용) */
async function snapshot(settings, extra = []) {
  const list = snapshotCommands(settings, extra);
  const h = startClaude({ model: settings.modelRollCall || 'haiku', prompt: snapshotPrompt(list), policy: { mode: 'exact', commands: list.map((x) => x.cmd) }, timeoutMs: 120_000 });
  const r = await h.done;
  countUsage(r.calls);
  const s = parseSnapshot(list, r.calls);
  if (!s) log('  재료 읽기 실패');
  return s ? { ...s, at: Date.now() } : null;
}

async function recordWork(cmdId, kind, before, after) {
  if (!before || !after) {
    if (before || after) log('  작업 전후 재료를 다 못 읽어서 차이를 못 남겼어요');
    return;
  }
  const res = await safeApi('runnerWork', { id: cmdId, kind, startedAt: before.at, endedAt: after.at, before, after });
  if (res && res.recorded) log('  작업분 기록: ' + JSON.stringify(res.delta));
}

function preflight(gameRunning) {
  if (gameRunning === false) return '실패: 게임이 꺼져 있어요.';
  if (!fs.existsSync(CLI_WIN)) return '실패: 커넥터 프로그램을 찾을 수 없어요.';
  if (!fs.existsSync(CLAUDE_EXE)) return '실패: Claude Code를 찾을 수 없어요.';
  return null;
}

function noCallsReason(r) {
  if (r.timedOut) return 'Claude가 제한 시간 안에 끝내지 못했어요.';
  if (/log ?in|auth|credential/i.test(r.stderr + r.text)) return 'Claude 로그인이 필요해요(tools/claude-login.cmd).';
  return 'Claude가 커넥터를 부르지 못했어요.';
}

// ---------- 지시별 ----------

async function doRollCall(cmd, settings, gameRunning) {
  const pre = preflight(gameRunning);
  if (pre) return { status: '실패', result: pre };
  const list = rollCallCommands(settings, prepNames(lastPrep));
  const at = Date.now();
  const r = await runJob({ kind: '점호', cmdId: cmd.id, model: settings.modelRollCall || 'haiku', prompt: rollCallPrompt(list), policy: { mode: 'exact', commands: list.map((x) => x.cmd) }, timeoutMs: 240_000 });
  if (!r.calls.length) return { status: '실패', result: '실패: ' + noCallsReason(r) };
  const b = buildRollCall(list, r.calls, at, gameRunning !== false);
  setConnector(b.connector);
  if (b.problems.length) log('  일부 못 읽음: ' + b.problems.join(', '));
  if (b.rollCall) {
    state.lastRollCallAt = Date.now();
    saveState();
  }
  return { status: b.ok ? '완료' : '실패', result: b.result, rollCall: b.rollCall };
}

/** 수거·채집·명령창: 작업 전후 재료를 읽어 차이를 남긴다 */
async function doWork(cmd, settings, gameRunning, memos) {
  const pre = preflight(gameRunning);
  if (pre) return { status: '실패', result: pre };
  const k = cmd.kind;
  const job = k === '수거'
    ? { model: settings.modelCollect || 'haiku', prompt: collectPrompt(), policy: POLICY.수거, timeoutMs: 15 * MIN }
    : k === '채집'
      ? { model: settings.modelCollect || 'haiku', prompt: gatherPrompt(cmd.text), policy: POLICY.채집, timeoutMs: 25 * MIN }
      : { model: settings.modelChat || 'sonnet', prompt: freePrompt(cmd.text), policy: POLICY.자유, timeoutMs: 40 * MIN };
  const before = k === '수거' ? null : await snapshot(settings);
  const r = await runJob({ kind: k, cmdId: cmd.id, ...job, decode: true, system: rulesSystem(memos) });
  const execs = r.calls.filter((c) => !c.denied && EXECUTE_RE.test(' ' + c.command)).length;
  if (before && execs) await finishWork(cmd.id, k, before, settings);
  const conn = connectorFromCalls(r.calls, gameRunning !== false);
  setConnector(conn.connector);
  if (conn.fail) return { status: '실패', result: conn.fail };
  const refused = tagLines(r.text, '거절');
  if (refused.length) return { status: '실패', result: '거절: ' + refused[0] };
  const blocked = tagLines(r.text, '막힘');
  if (!r.calls.length && !refused.length) return { status: '실패', result: '실패: ' + noCallsReason(r) };
  const sum = summaryOf(r.text);
  if (r.killed && !r.timedOut) return { status: '완료', result: '퇴근으로 멈췄어요. ' + sum };
  if (blocked.length) return { status: '실패', result: '실패: ' + blocked[blocked.length - 1] };
  if (r.timedOut) return { status: '실패', result: '실패: 시간 초과. ' + sum };
  return { status: '완료', result: '완료: ' + sum };
}

async function endLabor(status, result) {
  if (!labor) return;
  const l = labor;
  labor = null;
  live.progress = '';
  // 한 줄 요약: 준비한 것(가방에서 늘어난 교환 준비물) · 가방 무게
  const prepared = preparedText(lastPrep, l.first, l.last);
  const pct = l.last && typeof l.last.bagPct === 'number' ? ` · 가방 ${l.last.bagPct}%` : '';
  const text = `${String(result).slice(0, 320)} · 묶음 ${l.batch}개 · 준비한 것: ${prepared || '없음'}${pct}`;
  log(`노동 끝: ${status} · ${text}`);
  notify(toastForResult(l.cmd, status, text));
  await sendResult(l.cmd.id, status, text, null);
}

/** 노동을 잠깐 쉬는 이유(자동 낚시 대기, 팝업 가까움). 쉬지 않으면 null */
function laborHold(settings) {
  if (!labor) return null;
  const now = Date.now();
  if (labor.waitUntil && now < labor.waitUntil) return `기다리는 중(${Math.ceil((labor.waitUntil - now) / MIN)}분)`;
  const pm = popupMinutes(settings);
  if (pm !== null && pm < POPUP_GUARD_MIN) return `팝업까지 ${pm}분: 새 묶음 안 함`;
  return null;
}

/** Claude가 쓴 '직접요리:' / '요리가능:' 줄로 커넥터로 못 만드는 요리 목록을 고친다 */
function updateManualCook(text) {
  const add = tagLines(text, '직접요리').map((s) => s.slice(0, 30));
  const ok = tagLines(text, '요리가능').map((s) => s.slice(0, 30));
  if (!add.length && !ok.length) return;
  const cur = new Set(Array.isArray(state.manualCook) ? state.manualCook : []);
  for (const a of add) cur.add(a);
  for (const o of ok) cur.delete(o);
  state.manualCook = [...cur].slice(0, 10);
  saveState();
  log('  직접 요리 필요: ' + (state.manualCook.join(', ') || '없음'));
}

async function laborBatch(settings, gameRunning) {
  const pre = preflight(gameRunning);
  if (pre) return endLabor('실패', pre);
  if (state.connector === '팝업') return endLabor('실패', '실패: 팝업 확인 필요');
  if (state.connector === '로그아웃') return endLabor('실패', '실패: 로그아웃: 원격 화면에서 로그인 필요');
  const prepOnly = labor.mode === '준비';
  const extra = prepNames(lastPrep);
  live.currentCmdId = labor.cmd.id;
  const before = await snapshot(settings, extra);
  if (!labor) return; // 그사이 퇴근
  if (!labor.first) labor.first = before;
  if (before) labor.last = before;
  const rows = prepRows(lastPrep, before && before.bag);
  if (prepOnly && rows && rows.every((x) => x.short === 0)) {
    live.currentCmdId = '';
    return endLabor('완료', rows.length ? '완료: 교환 준비 끝(부족한 게 없어요)' : '완료: 이번 기간에 준비할 교환 재료가 없어요');
  }
  labor.batch++;
  const n = labor.batch;
  log(`${prepOnly ? '교환 준비' : '노동'} 묶음 ${n} 시작`);
  const r = await runJob({
    kind: labor.mode, cmdId: labor.cmd.id, model: settings.modelLabor || 'sonnet',
    prompt: laborPrompt(n, labor.history, { mode: labor.mode, rows, manualCook: state.manualCook || [] }),
    policy: POLICY.노동, decode: true, system: rulesSystem(labor.memos), timeoutMs: 40 * MIN,
  });
  updateManualCook(r.text);
  const execs = r.calls.filter((c) => !c.denied && EXECUTE_RE.test(' ' + c.command)).length;
  const after = execs ? await finishWork(labor.cmd.id, labor.mode, before, settings, extra) : null;
  live.currentCmdId = '';
  if (!labor) return; // 그사이 끝남
  if (after) labor.last = after;
  const conn = connectorFromCalls(r.calls, gameRunning !== false);
  setConnector(conn.connector);
  const sum = summaryOf(r.text) || '(요약 없음)';
  labor.history.push(`묶음 ${n}: ${sum}`);
  log(`  묶음 ${n} 요약: ${sum}`);
  if (conn.fail) return endLabor('실패', conn.fail);
  if (labor.stop) return; // 퇴근이 끝낸다
  const blocked = tagLines(r.text, '막힘');
  if (blocked.length) return endLabor('실패', '실패: ' + blocked[blocked.length - 1]);
  if (!r.calls.length) return endLabor('실패', '실패: ' + noCallsReason(r));
  // '대기: N' = 자동 낚시처럼 게임이 혼자 하는 일을 기다림(묶음을 빈 것으로 세지 않음)
  const wait = tagLines(r.text, '대기').map((s) => parseInt(s, 10)).filter((x) => x > 0);
  if (wait.length) {
    const m = Math.min(WAIT_MAX_MIN, wait[wait.length - 1]);
    labor.waitUntil = Date.now() + m * MIN;
    labor.idle = 0;
    log(`  ${m}분 기다렸다가 다음 묶음`);
  } else {
    labor.idle = execs ? 0 : labor.idle + 1;
  }
  if (labor.idle >= 2) return endLabor('완료', '완료: 더 할 수 있는 작업이 없어요. ' + sum);
  if (labor.batch >= LABOR_MAX_BATCHES) return endLabor('완료', `완료: 묶음 ${LABOR_MAX_BATCHES}개를 마쳐서 쉬어요. ` + sum);
}

async function doStop(cmd, settings, gameRunning) {
  const parts = [];
  if (labor) {
    const last = labor.history.length ? labor.history[labor.history.length - 1] : '';
    await endLabor('완료', '퇴근으로 멈췄어요.' + (last ? ' ' + last : ''));
    parts.push('노동 멈춤');
  }
  if (gameRunning === false) {
    parts.push('게임 꺼짐');
  } else if (Date.now() - lastStop.at < 90_000) {
    parts.push(lastStop.out === 'accepted' ? '하던 행동 멈춤' : '멈출 행동 없음');
  } else if (fs.existsSync(CLAUDE_EXE)) {
    const s = await runStopAction('퇴근');
    parts.push(s === 'accepted' ? '하던 행동 멈춤' : s === 'none' ? '멈출 행동 없음' : 'stop_action 확인 못 함');
  }
  return { status: '완료', result: '완료: 퇴근했어요' + (parts.length ? ` (${parts.join(', ')})` : '') };
}

async function execute(cmd, settings, memos, gameRunning) {
  live.currentCmdId = cmd.id;
  live.progress = '';
  log(`지시 시작: ${cmd.kind} (${cmd.source}) ${cmd.id}`);

  if (cmd.kind === '노동' || cmd.kind === '준비') {
    live.currentCmdId = '';
    if (labor) {
      if (cmd.kind === '노동' && labor.mode === '준비') {
        labor.mode = '노동';
        labor.idle = 0;
        await sendResult(cmd.id, '완료', '교환 준비 중이던 걸 노동으로 이어서 해요(노동도 교환 준비를 같이 해요).');
      } else {
        await sendResult(cmd.id, '완료', labor.mode === '노동' ? '이미 노동 중이에요. 노동이 교환 준비도 같이 해요.' : '이미 교환 준비 중이에요.');
      }
      return;
    }
    const pre = preflight(gameRunning);
    if (pre) {
      await sendResult(cmd.id, '실패', pre);
      return;
    }
    labor = { cmd, mode: cmd.kind, batch: 0, history: [], memos: Array.isArray(memos) ? memos.slice() : [], idle: 0, stop: false, first: null, last: null, waitUntil: 0 };
    log(cmd.kind === '노동' ? '노동 시작: 묶음으로 계속 돌려요(퇴근할 때까지)' : '교환 준비 시작: 부족분을 다 채우거나 퇴근할 때까지');
    return;
  }

  let out;
  try {
    if (cmd.kind === '점호') out = await doRollCall(cmd, settings, gameRunning);
    else if (cmd.kind === '퇴근') out = await doStop(cmd, settings, gameRunning);
    else out = await doWork(cmd, settings, gameRunning, memos);
  } catch (e) {
    out = { status: '실패', result: '실패: 실행기 오류 ' + String(e && e.message).slice(0, 120) };
    log('지시 실행 중 예외: ' + (e && e.stack ? e.stack : e));
  }
  // 명령창 거절은 PC 오류가 아니므로 마지막오류에 안 남김
  live.lastError = out.status === '실패' && !/^거절/.test(out.result) ? out.result.replace(/^실패:\s*/, '').slice(0, 200) : '';
  notify(toastForResult(cmd, out.status, out.result));
  const res = await sendResult(cmd.id, out.status, out.result, out.rollCall);
  live.currentCmdId = '';
  live.progress = '';
  const ap = res && res.applied;
  log(`지시 끝: ${out.status} · ${out.result}` + (ap ? ` · 체크 ${ap.updated}개 갱신, 기준 ${ap.baseline || '없음'}` : ''));
}

// ---------- 자동 점호 ----------

async function maybeAutoRollCall(gameRunning) {
  if (gameRunning !== true || state.connector === '로그아웃' || state.connector === '팝업') return;
  const k = kstNow();
  const now = Date.now();
  let why = null;
  if (k.hhmm >= '05:40' && k.hhmm < '06:00' && state.last0540Day !== k.date) {
    state.last0540Day = k.date;
    why = '05:40';
  } else if (!labor && !current && now - state.lastRollCallAt >= 60 * MIN && now - state.lastAutoAt >= 60 * MIN) {
    why = '1시간';
  }
  if (!why) return;
  state.lastAutoAt = now;
  saveState();
  const res = await safeApi('runnerEnqueueAuto', { id: 'auto-' + randomUUID().slice(0, 18) });
  if (res) log(`자동 점호(${why}) ${res.added ? '넣음' : '이미 대기 중'}`);
}

// ---------- 반복 ----------

async function tick() {
  checkConnectorCleared();
  const game = await isGameRunning();
  await maybeAutoRollCall(game);
  const res = await sync(true, game);
  if (res.command) {
    await execute(res.command, res.settings || {}, res.memos, game);
    if (res.command.kind === '퇴근') {
      stopRequested = false;
      if (deferredWork) {
        const w = deferredWork;
        deferredWork = null;
        await recordWork(w.cmdId, w.kind, w.before, await snapshot(w.settings));
      }
    }
    await sync(false, await isGameRunning()).catch((e) => log('상태 보고 실패: ' + e.message));
    return true;
  }
  // 퇴근 지시가 취소돼서 안 왔으면 미뤄 둔 재료 읽기를 지금
  if (deferredWork) {
    const w = deferredWork;
    deferredWork = null;
    stopRequested = false;
    await recordWork(w.cmdId, w.kind, w.before, await snapshot(w.settings));
  }
  if (labor) {
    const hold = laborHold(res.settings || lastSettings);
    if (hold) {
      if (live.progress !== hold) log('노동 쉼: ' + hold);
      live.progress = hold;
      return false;
    }
    await laborBatch(res.settings || {}, game);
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
  loadState();
  api = makeApi(url, token);
  pruneLogs();
  log(`실행기 시작 (id ${RUNNER_ID}, node ${process.version}${ONCE ? ', 한 번만' : ''})`);

  let errors = 0;
  let lastFull = 0;
  for (;;) {
    let worked = false;
    try {
      let go = (!!labor && !laborHold(lastSettings)) || Date.now() - lastFull >= SYNC_MS;
      if (!go) go = (await api('runnerPoll', {})).waiting === true;
      if (go) {
        lastFull = Date.now();
        worked = await tick();
      }
      errors = 0;
    } catch (e) {
      errors++;
      if (errors <= 3 || errors % 20 === 0) log(`반복 중 오류(${errors}): ${e.code || ''} ${e.message}`);
      if (e.code === 'forbidden' || e.code === 'no_token_config') {
        const t = readSecret('MOBINOYE_TOKEN');
        const u = readSecret('MOBINOYE_URL');
        if (t && u && (t !== token || u !== url)) {
          log('환경변수가 바뀌어서 실행기를 다시 시작합니다(작업 스케줄러가 5분 안에 다시 켬).');
          process.exit(3);
        }
      }
    }
    if (ONCE && worked && !labor) break;
    if (!worked) await sleep(errors ? SYNC_MS : POLL_MS);
  }
  log('한 번 실행 끝');
  process.exit(0);
}

main();
