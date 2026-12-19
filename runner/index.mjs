// 모비노예 실행기 (집 PC). 로그인할 때 작업 스케줄러가 숨김으로 켠다(runner/install-task.ps1).
// - 30초마다 서버에 상태를 보고하고(runnerSync), 놀고 있으면 지시를 하나 가져와 실행한다.
// - 커넥터는 반드시 헤드리스 Claude Code가 부른다. 실행기는 커넥터 CLI를 직접 부르지 않는다.
// - 정해진 일(점호·상태 읽기·노동 실행·멈추기)은 번호 명령(mbny, lib/bundle.mjs): Claude가 한 응답에 몰아 부르고 끝 답 없이 끝,
//   읽기는 여러 명령을 셸 한 번에 묶는다. 다음 작업용 Claude를 미리 켜 두고, 앱이 열려 있으면 1.5초마다 대기 지시를 본다.
//   작업분 기록·상태 보고는 기다리지 않고 뒤에서 차례로 보낸다.
// - 지시: 점호(haiku) · 수거·채집·퇴근(haiku) · 노동(haiku, 목록 실행만) · 명령창(sonnet). 모델은 앱 설정.
// - 노동·교환 준비는 짧은 묶음으로 계속 돌리고, 묶음 사이에 다른 지시를 먼저 한다(퇴근 > 점호 > 수거·채집·명령창 > 노동).
// - 노동: 할 일은 코드(lib/plan.mjs)가 정한다. 묶음마다 게임 상태를 읽고 → 할 일 목록을 만들고 → Claude는 그 명령만 그대로 실행.
//   순서 ① 가공 시설 ② 미션 ③ 교환 물품 부족분 ④ 기본 재료 ⑤ 후반 재료 ⑥ 레벨업. 막힌 일은 몇 시간 쉬고 다음 줄로.
//   노동 전체를 멈추는 건 1시간 팝업, 로그아웃·게임 꺼짐, 사용량 한도, 가방 가득 참뿐. 팝업이 가까우면 새 묶음을 안 연다.
// - 명령창에 '노동 계획 보여줘'면 실행 없이 지금 상태로 만든 할 일 목록만 돌려준다.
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
import { startClaude, warmDown, warmUp } from './lib/claude.mjs';
import { exactPrompt, exactSpec, sizeClass } from './lib/bundle.mjs';
import { showToast, toastDue, toastForAlterBlock, toastForBag, toastForConnector, toastForFall, toastForHand, toastForResult, toastForTool } from './lib/toast.mjs';
import { SCREEN_RETRY_MS, buildRollCall, isPopup, popupKind, prepNames, rollCallCommands, screenBlock } from './lib/rollcall.mjs';
import {
  EXECUTE_RE, POLICY, STOP_COMMANDS, collectPrompt, connectorFromCalls, freePrompt, gatherPrompt,
  parseSnapshot, preparedText, rulesSystem, snapshotCommands, summaryOf, tagLines,
} from './lib/jobs.mjs';
import {
  DEFAULT_LEVEL, isFood, blockText, buildPlan, buyList, classifyCall, defaultBase, defaultLate, execLines, keepBuy, matchCalls, refreshBuyBag,
  connectorCmd, parseRead, planReadCommands, planText, readTargets, recipeLookupCommands, recipesFromLookup, retryFirst, snapshotOf, bagOfCall, ITEMS_CMD,
  actionCleared, gainedOf, messageOf, usageOf, toolNameOf, stoppedBy, gatherDueAt, learnGatherRate, NIGHT_WAKE, blockFor, withBagReads,
  ACTIVITY_CMD, activityStoppable, stopOutcome, fallBlock, STEP, restReason, rawOf, fishWaitUntil,
  stopAgain, fishingAfter, targetsOf, STOP_RETRY_MS, SCRAP_NAME, SCRAP_LOW,
  CONSUMABLE_REASON, consumableFromMessage, consumableOf, nextKstAt,
  targetChain,
} from './lib/plan.mjs';
import { NIGHT_RAW_BATCH_MAX, RAW_FACS, RAW_PRODUCTS, buildRawPlan, buildSparePlan, handNow, learnBig, rawKey, rawMode, stockMade, stockNext, stockView, tally } from './lib/rawplan.mjs';
import { nightLeft, workChange } from './lib/work.mjs';
import { cleanShop, emptyShop, emptySince, facilityTimes, fillShop, idleAdd, learnDiff, learnFull, learnRead, markLevelFacs, nameAlter, peekDue, shopFromRows, shopRows, workshopRows, worksAfter, worksGap } from './lib/workshop.mjs';

const ONCE = process.argv.includes('--once');
const RUNNER_ID = 'r' + randomUUID().replace(/-/g, '').slice(0, 15);
const STARTED_AT = Date.now();
const MIN = 60_000;
const POPUP_LIMIT_MIN = 60; // 감독관 팝업 한도 기본값(커넥터 사용 시간 합, 쉬어도 다시 세지 않음)
const POPUP_RETRY_MS = 10 * MIN; // 팝업 대기 중인 노동이 행동 명령을 다시 해 보는 간격
const READ_FAIL_MAX = 2; // 게임 상태를 연달아 이만큼 못 읽으면 잠깐 쉼
const IDLE_MAX = 3; // 할 일은 있는데 아무것도 못 한 묶음이 연달아 이만큼이면 그동안 해 본 일을 30분 쉬게 함
const REST_MIN_MS = 2 * MIN; // 할 일이 없을 때 쉬는 시간: 막힌 일이 먼저 풀리면 그때까지(최소)
const REST_MAX_MS = 10 * MIN; // (최대)
const RETRY_REST_MS = 5 * MIN; // 상태를 못 읽었거나 Claude가 커넥터를 못 불렀을 때 쉬는 시간
const NO_CALL_MAX = 3; // Claude가 연달아 이만큼 커넥터를 못 부르면 노동을 끝냄
const GATHER_LIST_MS = 6 * 3600_000; // 채집 목록은 6시간마다 새로 읽음
const TOOL_LIST_MS = 30 * 60_000; // 도구가 필요한 채집이 있으면 채집 목록을 이만큼마다 새로 읽음(도구를 넣었는지 봄)
const LV_ASK_MS = 24 * 3600_000; // 레벨업 재료 제작표 찾기는 이름마다 하루에 한 번
const TOOL_RETRY_MS = 30 * 60_000; // 도구 고장 뒤 이 안에 또 고장이면 다른 도구가 없는 것으로 봄
const SHORT_BLOCK_MS = 30 * MIN; // 같은 이유로 연달아 실패한 일은 30분 쉼
const LACK_MAX = 2; // 재료 부족 실패: 다음 묶음에서 재료부터 구하고, 연달아 이만큼 실패하면 30분 쉼
const SHOP_PUSH_MS = 60_000; // 공방표 바뀐 줄은 이 간격으로 모아서 시트에 적음
const COLLECT_RETRY_MS = 5 * MIN; // 받기에 실패한 이름은 이만큼 다른 이름으로 받기
const VISIT_WAKE_MS = 5000; // 가공 시설 방문 시각까지 쉴 때 조금 늦게 깸(그때 다 끝나 있게)
const VISIT_REST_MAX_MS = 30 * MIN; // 방문까지 쉬는 최대(그 뒤 다시 읽고 계획)
const DUE_REST_MS = 20_000; // 방문 시각인데 할 일이 없음(곧 끝날 가공을 읽은 직후): 잠깐 쉬고 새로 읽음
const RECIPE_CACHE_MS = 6 * 3600_000; // 레시피·재료 사용처 조회는 6시간 저장해 두고 다시 씀
const MISSION_MS = 15 * MIN; // 미션·성장 가이드는 15분마다만 읽음(읽으면 서버가 바로 자동 체크)
const NEXT_READ_MS = 5 * MIN; // 실행 끝에 읽어 둔 상태는 5분 안에만 다음 묶음에 씀
const FAST_POLL_MS = 1500; // 앱이 열려 있으면 이 간격으로 대기 지시 확인
const EXACT_RETRY = 2; // 번호 명령 중 빠진 것을 다시 하는 횟수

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
  buy: null, // 사다 주세요 [{ name, need, bag, buy, for }] (null이면 아직 안 셈 → 서버 값 그대로)
  buyShort: {}, // 사다 주세요: 이름 → 마지막으로 모자랐던 시각(가방에 들어와도 하루 동안 자동 체크로 남김)
  falls: {}, // 채집 중 넘어짐(25번): 채집물 → { day: 그날이 끝나는 06:00, n }
  consumables: null, // 채집에 드는 소모품(37번): 채집물 → { name, msg(게임 답), at }
  fallBuy: {}, // 넘어져서 다음 06:00까지 쉬는 교환·미션 채집물: 이름 → { until, need, bag, for }
  blocked: {}, // 막힌 일: 키 → { until, name, reason } (몇 시간 쉬고 다시)
  gatherList: null, // 채집 목록 { at, items }
  skills: null, // 마지막으로 읽은 생활 스킬
  defaults: {}, // 기본값을 넣은 설정 키(laborBase·laborLate·laborLevel): 한 번 넣은 뒤 사용자가 비우면 그대로 둠
  craftCache: {}, // 제작 레시피 조회: 이름 → { at, list }
  usesCache: {}, // 교환용 재료를 쓰는 가공: 이름 → { at, users }
  missions: null, // 미션 { at, list }
  outSize: {}, // 명령 종류별 출력 크기(글자, 최근 큰 값): 읽기 묶음 나누기에 씀
  shop: emptyShop(), // 공방표: 가공 재료·시설·시간·시설 칸 수(lib/workshop.mjs)
  shopDirty: {}, // 시트 공방표에 아직 안 적은 줄: '종류|이름' → true
  stock: null, // 가공템 개수와 오늘 늘어난 수(앱 첫 화면, lib/rawplan.mjs stockNext)
  hand: [], // 사람이 게임에서 넣을 큰 묶음(목재 50개짜리): 마지막 계획의 plan.hand
  emptyAt: {}, // 시설 → 다 비기 시작한 시각(lib/workshop.mjs emptySince)
};
const live = { lastError: '', currentCmdId: '', progress: '', planNow: '', planNext: '', workshop: null, works: null, planBlocks: [] }; // works: { at, works } 마지막으로 확인한 가공 현황

/**
 * 막힌 일 정리하고 지금 쉬는 것들 → ['호박 수프 (요리 레벨 부족)', ...]. 실제로 해 보고 막힌 것(시간으로 쉼) 다음에
 * 이번 계획에서 목록만 보고 뺀 것(live.planBlocks, 시간 없이 이번 묶음만)
 */
function blockedNow() {
  const now = Date.now();
  if (!state.blocked || typeof state.blocked !== 'object') state.blocked = {};
  for (const [k, v] of Object.entries(state.blocked)) if (!v || !(v.until > now)) delete state.blocked[k];
  // 아랫단계 노동이면 그 줄(원재료·아랫단계 가공)과 남는 시간에 하는 목표 사슬만: 예전 방식에서 막힌 일은 지금과 상관없음
  const mine = rawMode(lastSettings) ? (k) => rawKey(k, lastSettings) : () => true;
  const timed = Object.entries(state.blocked)
    .filter(([k]) => mine(k))
    .map(([, v]) => v)
    .sort((a, b) => b.until - a.until)
    .map((v) => `${v.name} (${v.reason})`);
  const plan = (live.planBlocks || []).filter((b) => !state.blocked[b.key] && mine(b.key)).map((b) => `${b.name} (${b.reason})`);
  return [...new Set([...timed, ...plan])].slice(0, 5);
}
function block(key, name, reason, ms, extra = {}) {
  if (!state.blocked || typeof state.blocked !== 'object') state.blocked = {};
  state.blocked[key] = { until: Date.now() + ms, name: String(name).slice(0, 30), reason: String(reason).slice(0, 30), ...extra };
  log(`  막힘: ${name} (${reason}) · ${ms >= 2 * 3_600_000 ? hhmm(Date.now() + ms) + '까지' : Math.round(ms / MIN) + '분'} 쉼`);
}

function loadState() {
  try {
    Object.assign(state, JSON.parse(fs.readFileSync(STATE_FILE, 'utf8')));
  } catch {
    /* 처음 */
  }
  if (state.blocked && typeof state.blocked === 'object') {
    for (const k of Object.keys(state.blocked)) if (k.startsWith('collect:') || k === 'alter:은합금괴') delete state.blocked[k];
  }
  if (!state.consumables || typeof state.consumables !== 'object') {
    // 처음 한 번: 예전에 '소모품 없음'으로 막힌 채집을 풀어 다시 해 보고, 게임 답에서 소모품 이름을 배운다(37번)
    state.consumables = {};
    for (const [k, b] of Object.entries(state.blocked || {})) if (b && b.reason === CONSUMABLE_REASON && !b.use) delete state.blocked[k];
  }
  delete state.defaultsSaved;
  state.shop = cleanShop(state.shop);
  if (!state.shopDirty || typeof state.shopDirty !== 'object') state.shopDirty = {};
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
  const old = state.toasts[t.key];
  if (old && !toastDue(old, now, t.repeatMs || 0)) return;
  // 보낸 시각(at)과 다시 안 보낼 때까지(until, 긴 간격이 남아 있으면 그대로)
  state.toasts[t.key] = { at: now, until: Math.max(old ? Number(old.until) || 0 : 0, now + (t.repeatMs || 0)) };
  saveState();
  showToast(t.title, t.body, 'mbny').then((r) => {
    if (!r.ok) log('Windows 알림 실패: ' + r.error);
  });
}

/**
 * 연결 상태 바꾸기. calls: 그 작업의 커넥터 호출(팝업이 풀렸는지 볼 때).
 * 팝업이 떠 있어도 읽기 명령은 정상으로 돌아오므로, 팝업은 행동 명령이 성공했을 때나 앱의 [눌렀어요]로만 푼다.
 */
function setConnector(c, calls = []) {
  if (!c) return;
  if (state.connector === '팝업' && c === '정상') {
    const i = actionCleared(calls);
    if (i < 0) return; // 읽기만 성공: 아직 팝업으로 봄
    popupCleared('행동 명령이 성공했어요', calls.slice(i));
    return;
  }
  notify(toastForConnector(state.connector, c, !!labor && labor.mode === '야근'));
  state.connector = c;
  state.connectorAt = Date.now();
  saveState();
}

/** 팝업 풀림: 감독관 시간을 처음부터(풀린 뒤에 쓴 시간만) 세고, 팝업 대기 중인 노동을 바로 이어감 */
function popupCleared(why, callsAfter = []) {
  state.usageMs = usageOf(callsAfter);
  state.connector = '정상';
  state.connectorAt = Date.now();
  saveState();
  log('팝업 풀림: ' + why);
  if (labor) labor.nightWait = false;
  if (labor && labor.popupRetryAt) {
    labor.popupRetryAt = 0;
    live.progress = '';
  }
}

/** 커넥터 사용 시간 세기(감독관 팝업 추정). 쉬어도 다시 세지 않고 팝업이 풀릴 때만 0. 묶음으로 읽은 명령은 시간이 겹치므로 겹친 만큼은 한 번만 */
function countUsage(calls) {
  state.usageMs += usageOf(calls, state.lastCallEnd);
  for (const c of calls) if (c && !c.denied && c.endedAt) state.lastCallEnd = Math.max(state.lastCallEnd, c.endedAt);
  saveState();
}

function popupMinutes(settings) {
  if (state.connector === '팝업') return 0;
  if (!state.lastCallEnd) return null; // 아직 커넥터를 쓴 적 없음
  const limit = (settings && settings.popupLimitMin) || POPUP_LIMIT_MIN;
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
 * 로그아웃 풀기: 사용자가 원격 화면에서 다시 로그인한 뒤
 * 다른 Claude 창 등에서 커넥터가 정상 응답을 남기면 last-response.json(읽기만)이 새로 바뀐다.
 * 팝업은 여기서 풀지 않는다(팝업이 떠 있어도 읽기는 정상 응답을 남김).
 */
function checkConnectorCleared() {
  if (state.connector !== '로그아웃') return;
  try {
    const st = fs.statSync(LAST_RESPONSE);
    if (st.mtimeMs <= state.connectorAt) return;
    const text = fs.readFileSync(LAST_RESPONSE, 'utf8').replace(/^﻿/, '');
    const v = JSON.parse(text);
    const bad = /continuous_run_limit|"blocked"/.test(text) ||
      (v && typeof v === 'object' && !Array.isArray(v) && (typeof v.error === 'string' || v.status === 'rejected' || v.pipe === 'disconnected'));
    if (!bad) {
      log('로그아웃 풀림: 커넥터가 새 정상 응답을 남겼어요');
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
let labor = null; // { cmd, mode, batch, history, idle, stop, first, last, waitUntil, pending, gatherLog, fishing, readFails, retryFirst, popupRetryAt, restUntil, restText, timeouts, noCalls, idleLines, levelLog }
let lastPrep = null; // 서버가 준 교환 준비물 { names, need }
let current = null; // { kind, cmdId, handle, stopping }

/** runnerSync 인자(runnerPoll에 claim과 같이 보내면 대기 지시가 있을 때 확인하면서 바로 접수) */
function syncBody(claim, gameRunning) {
  return {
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
      planNow: live.planNow,
      planNext: live.planNext,
      blocked: blockedNow(),
      labor: laborLive(),
      ...(Array.isArray(state.buy) ? { buy: state.buy } : {}),
      ...workshopLive(),
      ...(state.stock ? { stock: stockView(state.stock, state.tools) } : {}),
      handPut: handList(),
    },
  };
}

/** runnerSync 결과(또는 runnerPoll의 sync)에서 설정·준비물을 기억 */
function applySync(res) {
  if (res.settings) lastSettings = res.settings;
  if (res.prep) lastPrep = res.prep;
  return res;
}

async function sync(claim, gameRunning) {
  return applySync(await api('runnerSync', syncBody(claim, gameRunning)));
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

// 진행도·지금 할 일·시설 상태를 앱에: 보통은 5초 모아서, 가공을 넣거나 받은 바로 뒤(soon)는 1초 모아서.
// 한 번에 하나만 보냄(앞 요청이 안 끝났으면 끝난 뒤 가장 새 것으로 한 번 더) → 예전 상태가 나중에 덮지 않음
const PROGRESS_MS = 5000;
const PROGRESS_SOON_MS = 1000;
let progressTimer = null;
let progressAt = 0;
let progressDue = null;
let progressBusy = false;
let worksSentAt = 0; // 마지막으로 서버에 저장된 시설 상태의 확인 시각
function sendProgress(cmdId, text, soon = false) {
  live.progress = String(text).slice(0, 60);
  progressDue = { cmdId, text: live.progress };
  progressSoon(soon ? PROGRESS_SOON_MS : PROGRESS_MS);
}
function progressSoon(ms) {
  if (progressBusy) return;
  const at = Date.now() + ms;
  if (progressTimer && progressAt <= at) return;
  if (progressTimer) clearTimeout(progressTimer);
  progressAt = at;
  progressTimer = setTimeout(async () => {
    progressTimer = null;
    const p = progressDue;
    progressDue = null;
    if (!p) return;
    progressBusy = true;
    const worksAt = live.works ? live.works.at : 0;
    try {
      const ok = await safeApi('runnerProgress', { id: p.cmdId, progress: p.text, labor: laborLive(), planNow: live.planNow, planNext: live.planNext, ...workshopLive() });
      // 얼마나 늦게 보이는지 점검용: 게임에서 확인(읽기·넣기·받기)하고 서버에 저장될 때까지
      if (ok && worksAt > worksSentAt) {
        worksSentAt = worksAt;
        log(`  시설 상태 보냄: 확인하고 ${((Date.now() - worksAt) / 1000).toFixed(1)}초 뒤 서버에 저장`);
      }
    } finally {
      progressBusy = false;
      if (progressDue) progressSoon(PROGRESS_SOON_MS);
    }
  }, ms);
}

/** 앱 '지금 가공 중'에 보낼 것: 시설 줄과 게임에서 마지막으로 확인한 시각(읽기·넣기·받기) */
function workshopLive() {
  return Array.isArray(live.workshop) ? { workshop: live.workshop, ...(live.works ? { workshopAt: live.works.at } : {}) } : {};
}

/** 가공 현황({ at, works }) 기억. 노동 중이면 시설마다 비어 있던 시간도 셈(기록 '빈 시간') */
function setWorks(cur) {
  if (labor && labor.mode === '노동') labor.empty = idleAdd(labor.empty, live.works, cur.at, state.shop, RAW_FACS);
  state.emptyAt = emptySince(state.emptyAt, live.works, cur, state.shop, RAW_FACS);
  live.works = cur;
}

/** 사람이 게임에서 넣을 큰 묶음(목재 50개짜리) 중 지금 넣을 수 있는 것: 앱 안내 줄과 알림에 씀 */
function handList() {
  if (!rawMode(lastSettings) || !live.works) return [];
  const o = { now: Date.now(), wait: state.connector === '팝업' };
  return (Array.isArray(state.hand) ? state.hand : []).map((h) => handNow(labor ? h : { ...h, more: false }, live.works, state.shop, o)).filter(Boolean);
}

/** PC 알림: 노동·야근 중에만. 넣거나 시설이 넉넉해지면 잊어서, 다음에 빌 때 바로 다시 알림 */
function handTick() {
  if (!labor) return;
  const due = handList().filter((x) => x.due);
  for (const h of Array.isArray(state.hand) ? state.hand : []) {
    const x = due.find((d) => d.name === h.name);
    const key = 'hand-' + h.name;
    if (!x) {
      if (state.toasts && state.toasts[key]) delete state.toasts[key];
      continue;
    }
    const t = toastForHand(x, labor.mode === '야근' || state.connector === '팝업');
    if (toastDue(state.toasts && state.toasts[key], Date.now(), t.repeatMs)) log(`  직접 넣기 알림: ${t.body}`);
    notify(t);
  }
}

/** 확인한 가공 현황({ at, works })으로 시설 줄을 새로 만듦. 다음 방문 시각은 계획이 정한 것을 그대로 둠 */
function showWorks(cur) {
  if (!cur) return;
  setWorks(cur);
  const old = new Map((live.workshop || []).map((x) => [x.fac, x.visitAt]));
  live.workshop = workshopRows(facilityTimes(cur.works, state.shop, { base: cur.at, now: Date.now() }), null).map((x) => ({ ...x, visitAt: labor ? old.get(x.fac) ?? null : null }));
}

/** 캐는 동안 시설 상태만 다시 읽어 앱에 보냄(앱이 열려 있을 때만). 읽기는 정령의 날개가 안 들고 캐기를 안 끊음(12-19 확인) */
let peekBusy = false;
let peekAt = 0;
async function peekWorks(settings) {
  peekBusy = true;
  peekAt = Date.now();
  try {
    const cmd = connectorCmd('get_altering_works');
    const r = await runExact({ kind: '시설 보기', cmdId: '', model: settings.modelRollCall || 'haiku', reads: [cmd], timeoutMs: 60_000, bare: true, retry: 0 });
    const got = parseRead([{ key: 'works', cmd }], r.calls);
    const call = r.calls.find((c) => c.command === cmd);
    const at = (call && call.endedAt) || Date.now();
    if (got.problems.length || !labor || (live.works && live.works.at > at)) return;
    const gap = live.works ? worksGap(live.works, { at, works: got.works }, state.shop) : null;
    if (gap) log(`  시설 보기(캐는 중): ${gap.count ? `개수가 다른 시설 ${gap.count}곳` : '개수 같음'} · 끝나는 시각 차이 최대 ${gap.sec}초`);
    showWorks({ at, works: got.works });
    progressDue = progressDue || { cmdId: labor.cmd.id, text: live.progress };
    progressSoon(PROGRESS_SOON_MS);
  } catch (e) {
    log('  시설 보기 실패: ' + e.message);
  } finally {
    peekBusy = false;
  }
}

/**
 * 앱 상태 줄용 노동 상태(보낼 때 계산): { mode, state: 실행|쉼|팝업, until, why } (노동이 꺼져 있으면 null).
 * why: 쉬는 이유를 앱에 그대로 보여 줄 말(예 '14:51 금속 가공 시설 들를 때까지')
 */
function laborLive() {
  if (!labor) return null;
  const now = Date.now();
  const base = { mode: labor.mode, until: null, why: '' };
  if (state.connector === '팝업' && labor.popupRetryAt && now < labor.popupRetryAt) return { ...base, state: '팝업' };
  if (labor.restUntil && now < labor.restUntil) return { ...base, state: '쉼', until: labor.restUntil, why: labor.restShow || '' };
  if (labor.waitUntil && now < labor.waitUntil) return { ...base, state: '쉼', until: labor.waitUntil, why: `${labor.fishing ? labor.fishing + ' ' : ''}자동 낚시 기다리는 중` };
  return { ...base, state: '실행' };
}

/** 노동 중에 앱에서 [노동]을 또 누름(서버가 '이미 노동 중'으로 끝내고 runnerPoll의 wake로 알려 줌): 쉬거나 팝업 대기 중이면 바로 다시 */
function wakeLabor() {
  if (!labor) return;
  const now = Date.now();
  const popup = state.connector === '팝업' && labor.popupRetryAt && now < labor.popupRetryAt;
  const resting = labor.restUntil > now;
  if (!popup && !resting) return;
  if (popup) labor.popupRetryAt = now;
  if (resting) labor.restUntil = 0;
  log(`앱에서 [노동]: ${popup ? '팝업 대기' : '쉬는'} 중이라 지금 바로 다시 해 봐요`);
}

// ---------- Claude 작업 하나 ----------

/** 퇴근 신호: 채집 중이면 바로 stop_action, 그 밖에는 지금 명령이 끝나면 멈춤 */
function requestStop() {
  if (!current || current.stopping) return;
  if (!['노동', '준비', '야근', '채집', '자유'].includes(current.kind)) return;
  current.stopping = true;
  stopRequested = true;
  if (labor) labor.stop = true;
  const inf = current.handle.inflight();
  log(`퇴근 신호: ${current.kind} 멈추는 중` + (inf ? ` (실행 중: ${inf.command.split(' ')[1] || '?'})` : ''));
  if (inf && /\sexecute_gathering(\s|$)/.test(inf.command)) {
    stopAsked = runStopAction('퇴근: 실행기가 하던 채집 멈춤');
  }
  current.handle.stopAfterCurrentCall();
}

async function runStopAction(why) {
  log(why + ' → stop_action');
  const r = await runExact({ kind: '멈추기', cmdId: '', model: lastSettings.modelCollect || 'haiku', lines: STOP_COMMANDS, timeoutMs: 120_000, bare: true });
  const c = r.calls.find((x) => x.command === STOP_COMMANDS[0]);
  // 멈춤 확인('Stop confirmed…'·accepted) / 이미 멈춰 있음(invalid_state) / 그 밖(못 알아봄)만 get_activity로 확인(14번)
  let out = stopOutcome(c);
  if (out === 'error') {
    log(`  stop_action 결과를 못 알아봄: ${c ? `종료 코드 ${c.exitCode} · ${String(c.stdout || '').replace(/\s+/g, ' ').trim().slice(0, 160) || '(빈 출력)'}` : '호출 없음'} → 지금 하는 행동을 읽어 확인`);
    const a = await runExact({ kind: '행동 확인', cmdId: '', model: lastSettings.modelCollect || 'haiku', reads: [ACTIVITY_CMD], timeoutMs: 60_000, bare: true });
    const busy = activityStoppable(a.calls.find((x) => x.command === ACTIVITY_CMD));
    if (busy === false) out = 'none';
    log(`  행동 확인: ${busy === false ? '멈출 행동 없음(이미 멈춰 있음)' : busy ? '아직 멈출 행동이 있어요(게임 화면 확인 필요)' : '못 읽음'}`);
  }
  if (out !== 'error') lastStop = { at: Date.now(), out };
  return out;
}
let lastStop = { at: 0, out: '' };

const POPUP_PROBE_MS = 20_000; // 멈춤을 보낸 뒤 이만큼 지나도 채집 호출이 안 끝나면 지금 행동을 한 번 읽어 남김(28번 가)
/**
 * 멈춤 확인(28번 가·34번): 실행기가 멈춘 채집 호출이 POPUP_PROBE_MS 뒤에도 안 끝났으면 get_activity를 한 번 읽어 그대로 기록한다
 * (보통은 몇 초 안에 끝남. 팝업이면 1~3분 더 걸렸음). '멈출 행동 있음'이고 팝업 표시가 없으면 멈춤이 안 먹은 것이라
 * stop_action을 다시 보내고 STOP_RETRY_MS 뒤 또 본다(최대 STOP_RETRY_MAX번, 12-18 진정초는 멈춤이 안 먹어 80개를 더 캠).
 */
function probeAfterStop(line, inf, stopAt, tries = 0) {
  const job = current;
  setTimeout(async () => {
    try {
      if (!labor || !current || current !== job || current.handle.inflight() !== inf) return;
      const a = await runExact({ kind: '행동 확인', cmdId: '', model: lastSettings.modelCollect || 'haiku', reads: [ACTIVITY_CMD], timeoutMs: 60_000, bare: true });
      const c = a.calls.find((x) => x.command === ACTIVITY_CMD);
      const busy = activityStoppable(c);
      const still = !!current && current === job && current.handle.inflight() === inf;
      const popup = !!(c && isPopup(c.stdout));
      log(`  팝업 기록(28번): ${line.name} 멈춤 보낸 뒤 ${Math.round((Date.now() - stopAt) / 1000)}초째 채집 호출이 ${still ? '안 끝남' : '방금 끝남'} → get_activity: ${busy === true ? '멈출 행동 있음' : busy === false ? '멈출 행동 없음' : '못 읽음'}${popup ? ' · 팝업 표시 있음' : ''} · ${rawOf(c)}`);
      if (stopAgain({ still, busy, popup, tries })) {
        const at = Date.now();
        await runStopAction(`${line.name}: 멈춤이 안 먹어 다시 보내요(${tries + 2}번째)`);
        probeAfterStop(line, inf, at, tries + 1);
      }
    } catch (e) {
      log('  팝업 기록(28번) 실패: ' + e.message);
    }
  }, Math.max(0, stopAt + (tries ? STOP_RETRY_MS : POPUP_PROBE_MS) - Date.now()));
}
/** 퇴근 신호로 보낸 stop_action(퇴근 결과에 씀, 두 번 보내지 않게) */
let stopAsked = null;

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
  recordWork(cmdId, kind, before, after);
  return after;
}
let stopRequested = false;

/**
 * Claude 작업 실행: 진행·메모 줄 처리. bare가 아니면 실행 중 대기 지시를 자주 보고(퇴근 신호 확인) 30초마다 상태 보고.
 * bare: 상태 보고·퇴근 확인 없이(재료 읽기·멈추기처럼 다른 작업 앞뒤나 도중에 하는 짧은 것)
 */
async function runJob({ kind, cmdId, model, prompt, policy, decode = false, system = '', timeoutMs, onCall, maxTurns = 0, quick = false, bare = false }) {
  const memos = [];
  const handle = startClaude({
    model, prompt, policy, decode, system, timeoutMs, onCall, maxTurns, quick,
    onText: (t) => {
      const pr = tagLines(t, '진행');
      if (pr.length && cmdId) sendProgress(cmdId, pr[pr.length - 1]);
      memos.push(...tagLines(t, '메모'));
    },
  });
  let hb = null;
  if (!bare) {
    current = { kind, cmdId, handle, stopping: false };
    let hbBusy = false;
    let lastFull = Date.now();
    hb = setInterval(() => {
      if (hbBusy) return;
      hbBusy = true;
      const full = Date.now() - lastFull >= HEARTBEAT_MS;
      if (full) lastFull = Date.now();
      const p = full ? isGameRunning().then((g) => sync(false, (lastGame = g))) : api('runnerPoll', {});
      p.then((res) => {
        if (res && typeof res.appActive === 'boolean') appActive = res.appActive;
        if (res && res.stopWaiting) requestStop();
        if (res && res.wake) wakeLabor();
      }).catch((e) => log('상태 확인 실패: ' + e.message)).finally(() => {
        hbBusy = false;
      });
    }, appActive ? FAST_POLL_MS : POLL_MS);
  }
  let r;
  try {
    r = await handle.done;
  } finally {
    if (hb) clearInterval(hb);
    if (!bare) current = null;
  }
  // 다른 작업이 도는 동안 한 읽기·멈추기(bare)는 그 작업 시간에 이미 들어 있음: 여기서 세면 1시간 팝업 예상이 줄어듦
  if (!(bare && current)) countUsage(r.calls);
  learnSizes(r.calls);
  log(`Claude 끝(${kind}, ${model}${r.warm ? ', 미리 켜 둠' : ''}): ${(r.ms / 1000).toFixed(1)}초${timing(r)}, 호출 ${r.calls.length}개, 거절 ${r.denials.length}개` +
    (r.timedOut ? ', 시간 초과' : '') + (r.killed && !r.timedOut ? ', 멈춤' : ''));
  for (const d of r.denials) log('  거절된 명령: ' + String(d).slice(0, 160));
  if (r.stderr.trim()) log('  stderr: ' + r.stderr.trim().slice(0, 300));
  if (memos.length && cmdId) {
    const res = await safeApi('runnerMemo', { id: cmdId, memos: [...new Set(memos)].slice(0, 10) });
    if (res) log(`  메모 ${res.added}개 저장`);
  }
  return r;
}

/** 시간 나눠 보기: ' [켜기 0.0 · 판단 2.1 · 실행 4.8 · 마무리 0.0]'(초) */
function timing(r) {
  const t = r.t || {};
  if (!t.spawn || !t.init) return '';
  const s = (a, b) => (a && b && b >= a ? ((b - a) / 1000).toFixed(1) : '-');
  if (!t.firstTool) return ` [켜기 ${s(t.spawn, t.init)}]`;
  return ` [켜기 ${s(t.spawn, t.init)} · 판단 ${s(t.init, t.firstTool)} · 실행 ${s(t.firstTool, t.lastResult)} · 마무리 ${s(t.lastResult, t.result || t.spawn + r.ms)}]`;
}

/** 명령 종류별 출력 크기 기억(최근 큰 값, 천천히 줄어듦): 읽기 묶음이 Bash 출력 한도를 넘지 않게 */
function learnSizes(calls) {
  if (!state.outSize || typeof state.outSize !== 'object') state.outSize = {};
  const seen = {};
  for (const c of calls) {
    if (c.denied || typeof c.stdout !== 'string' || !c.command) continue;
    const k = sizeClass(c.command);
    seen[k] = Math.max(seen[k] || 0, c.stdout.length);
  }
  for (const [k, n] of Object.entries(seen)) state.outSize[k] = Math.max(n, Math.round((state.outSize[k] || 0) * 0.9));
  if (Object.keys(seen).length) saveState();
}

/** 아직 결과가 없는 명령(같은 명령이 여럿이면 개수로 셈) */
function callCounts(calls) {
  const got = new Map();
  for (const c of calls) if (!c.denied) got.set(c.command, (got.get(c.command) || 0) + 1);
  return got;
}
/** list 중 아직 안 부른 명령(got: callCounts, 센 만큼 줄어듦) */
function missingOf(list, got) {
  return list.filter((cmd) => {
    const n = got.get(cmd) || 0;
    if (n > 0) {
      got.set(cmd, n - 1);
      return false;
    }
    return true;
  });
}

/**
 * 정해진 명령 실행(번호 명령, lib/bundle.mjs): Claude는 한 응답에서 번호를 모두 부르고 끝난다(--max-turns 1, 결과는 실행기가 직접 읽음).
 * lines: 하나씩 실행할 명령(노동 줄·멈추기), reads: 묶어 읽을 명령. 빠진 명령은 retry번까지 다시 하고,
 * 하나도 못 부르면 예전 방식(하나씩, 결과를 보며)으로 다시. 돌려줌: runJob과 같은 모양(여러 번 했으면 합침)
 */
async function runExact({ kind, cmdId, model, lines = [], reads = [], timeoutMs, onCall, bare = false, retry = EXACT_RETRY }) {
  const t0 = Date.now();
  const all = { calls: [], denials: [], stderr: '', text: '', final: '', isError: false, timedOut: false, killed: false, ms: 0, costUsd: 0 };
  let todo = { lines, reads };
  let slow = false;
  for (let round = 0; ; round++) {
    const spec = exactSpec({ lines: todo.lines, reads: todo.reads, learned: state.outSize });
    const r = await runJob({
      kind, cmdId, model, bare, onCall, quick: true,
      prompt: exactPrompt(spec.order, { oneShot: !slow }),
      policy: spec.policy,
      maxTurns: slow ? 0 : 1,
      timeoutMs: Math.max(60_000, timeoutMs - (Date.now() - t0)),
    });
    all.calls.push(...r.calls);
    all.denials.push(...r.denials);
    if (r.stderr && all.stderr.length < 2000) all.stderr += r.stderr;
    all.text = r.text;
    all.final = r.final;
    all.isError = r.isError;
    all.timedOut = all.timedOut || r.timedOut;
    all.killed = all.killed || r.killed;
    all.costUsd += r.costUsd || 0;
    all.ms = Date.now() - t0;
    if (r.timedOut || r.killed || (stopRequested && !bare) || usageLimited(r)) break;
    if (r.calls.some((c) => !c.denied && classifyCall(c).outcome === 'stop')) break; // 팝업·로그아웃·가방 가득: 다시 해도 안 됨
    const got = callCounts(r.calls);
    const miss = { lines: missingOf(todo.lines, got), reads: missingOf(todo.reads, got) };
    const n = miss.lines.length + miss.reads.length;
    if (!n) break;
    if (!r.calls.some((c) => !c.denied)) {
      if (slow) break;
      slow = true;
      log(`  ${kind}: 번호 명령을 하나도 못 불러서 하나씩 하는 방식으로 다시 해요`);
      // 원인 찾기(12-16 점호 첫 시도 0개 3번): Claude 답 앞부분과 끝난 모양
      const said = String(r.final || r.text || '').replace(/\s+/g, ' ').trim().slice(0, 160);
      log(`    Claude 답: ${said || '(없음)'}${r.isError ? ' · 오류로 끝남' : ''}${r.warm ? ' · 미리 켜 둔 것' : ''}`);
    } else if (round >= retry) {
      log(`  ${kind}: 끝까지 못 한 명령 ${n}개`);
      break;
    } else {
      log(`  ${kind}: 빠진 명령 ${n}개 다시`);
    }
    todo = miss;
  }
  return all;
}

/** 재료 읽기(작업 전후 차이용) */
async function snapshot(settings, extra = []) {
  const list = snapshotCommands(settings, extra);
  const r = await runExact({ kind: '재료 읽기', cmdId: '', model: settings.modelRollCall || 'haiku', reads: list.map((x) => x.cmd), timeoutMs: 120_000, bare: true });
  const s = parseSnapshot(list, r.calls);
  if (!s) log('  재료 읽기 실패');
  return s ? { ...s, at: Date.now() } : null;
}

/** 서버에 보내고 기다리지 않는 일(작업분 기록·상태 보고): 보낸 순서대로 하나씩 */
let bgChain = Promise.resolve();
function bg(label, fn) {
  bgChain = bgChain.then(fn).catch((e) => log(`${label} 실패: ${e.code || ''} ${e.message}`));
}

/** 공방표에서 바뀐 줄 [{ kind, name }] → 시트에 적을 목록에 올림 */
function markShop(changed) {
  if (!changed || !changed.length) return;
  for (const c of changed) if (c) state.shopDirty[c.kind + '|' + c.name] = true;
  saveState();
}

let shopPushAt = 0;
let shopPulled = false;
let shopBusy = false;
/**
 * 공방표: 처음 한 번은 시트에서 읽어 비어 있는 것만 채우고, 바뀐 줄은 SHOP_PUSH_MS마다 모아서 시트에 적는다(기다리지 않음).
 * 보내는 사이에 또 바뀐 줄은 다음에 다시 보낸다.
 */
function syncShop(force = false) {
  const now = Date.now();
  const keys = Object.keys(state.shopDirty || {});
  if (shopBusy || (shopPulled && !keys.length) || (!force && now - shopPushAt < SHOP_PUSH_MS)) return;
  shopPushAt = now;
  shopBusy = true;
  const want = !shopPulled;
  const send = keys.slice(0, 60).map((k) => ({ key: k, kind: k.split('|')[0], name: k.split('|').slice(1).join('|') }));
  const rows = shopRows(state.shop, send);
  const valueOf = (x) => (shopRows(state.shop, [x])[0] || {}).value;
  const sent = new Map(send.map((x) => [x.key, valueOf(x)]));
  bg('공방표 저장', async () => {
    try {
      const res = await api('runnerWorkshop', { rows, want });
      for (const x of send) if (valueOf(x) === sent.get(x.key)) delete state.shopDirty[x.key];
      if (want) {
        shopPulled = true;
        if (Array.isArray(res.rows) && fillShop(state.shop, shopFromRows(res.rows))) log('  공방표: 시트에 적어 둔 가공 정보를 불러왔어요');
      }
      saveState();
    } finally {
      shopBusy = false;
    }
  });
}

/**
 * 채집 결과로 그 채집물의 개당 시간·이동 시간을 배운다(끝까지·9분·멈춤만, 공격받아 넘어진 건 빼고).
 * cut: 실행기가 멈춘 결과면 'target'·'visit'·'other'(이동 시간은 안 배움, plan.mjs learnGatherRate), target: 목표 개수
 */
function learnGather(name, c, call, cut = null, target = 0) {
  if (!(c.outcome === 'ok' || ['timeout', 'stopped', 'stopped_by_user', 'canceled'].includes(c.code))) return;
  // 실행기가 안 멈췄는데 중간에 끝남(게임에서 멈춤 등)도 멈춘 시각이 제멋대로라 이동 시간은 안 배움
  if (!cut && !(c.outcome === 'ok' || c.code === 'timeout')) cut = 'other';
  const got = gainedOf(call) || 0;
  const sec = (call.endedAt - call.startedAt) / 1000;
  if (!(sec > 0)) return;
  if (!state.gatherRate || typeof state.gatherRate !== 'object') state.gatherRate = {};
  const prev = state.gatherRate[name];
  const next = learnGatherRate(prev, got, sec, { cut, target });
  if (!next || JSON.stringify(next) === JSON.stringify(prev || null)) return;
  delete state.gatherRate[name];
  state.gatherRate[name] = next; // 최근 것을 뒤로(오래된 것부터 버림)
  const keys = Object.keys(state.gatherRate);
  for (const k of keys.slice(0, Math.max(0, keys.length - 60))) delete state.gatherRate[k];
  const how = cut === 'target' ? ` (목표 ${target}개 어림으로 멈춤)` : cut === 'visit' ? ' (방문 시각이라 멈춤)' : cut ? ' (중간에 멈춤)' : '';
  log(`  ${name} 채집 시간: ${got}개 ${Math.round(sec)}초${how} → 개당 ${next.per}초 · 이동 ${next.travel}초${next.slack ? ` · 여유 ${next.slack}초` : ''}`);
}

/** 넘어져서 다음 06:00까지 쉬는 교환·미션 채집물을 사다 주세요 줄로(25번) */
function fallRows(now = Date.now()) {
  const out = [];
  for (const [name, v] of Object.entries(state.fallBuy || {})) {
    if (!(v && v.until > now)) {
      delete state.fallBuy[name];
      continue;
    }
    out.push({ name, need: v.need, bag: v.bag, buy: Math.max(0, v.need - v.bag), for: v.for });
  }
  return out;
}

/** 서버 판정용 미션(새로 읽었고 아직 안 보냈을 때만, 한 번 보내면 끔): { daily, weekly, growth } 점호와 같은 모양 */
function missionsOf(read) {
  if (!read || !read.missionsFresh) return null;
  read.missionsFresh = false;
  const pick = (cycle) => (read.missionsOk && read.missionsOk[cycle]
    ? read.missions.filter((m) => m.cycle === cycle).map(({ title, cur, goal, done }) => ({ title, cur, goal, done }))
    : null);
  const m = { daily: pick('daily'), weekly: pick('weekly'), growth: read.growth || null };
  return m.daily || m.weekly || m.growth ? m : null;
}

/**
 * 노동 묶음 작업분(기다리지 않음): 실행기 명령이 바꾼 양(lib/work.mjs)만 남긴다. 쉬는 시간·팝업 대기에 직접 한 교환이 섞이지 않게.
 * cur(묶음 끝에 읽은 재료)·missions가 있으면 서버가 점호를 기다리지 않고 교환·구매·미션을 바로 판정한다.
 */
function recordChange(cmdId, kind, startedAt, r, run, read, cur, missions) {
  const ch = workChange(r.calls, run, { shop: state.shop, craft: read ? read.craft : {} });
  if (ch.unknown.length) log('  작업분: 재료를 몰라 못 셈 → ' + ch.unknown.join(', '));
  const changed = Object.keys(ch.items).length > 0 || ch.gold !== 0;
  if (!changed && !cur && !missions && !workBacklog.length) return;
  const body = { id: cmdId, kind, startedAt, endedAt: Date.now(), change: { items: ch.items, gold: ch.gold } };
  bg('작업분 기록', async () => {
    // 서버가 바빠 못 보낸 작업분부터(12-16 15:43~15:47 busy로 9번 사라짐): 판정보다 먼저 남아야 함
    while (workBacklog.length) {
      try {
        await api('runnerWork', workBacklog[0]);
        workBacklog.shift();
      } catch (e) {
        if (changed && e.code === 'busy') keepWork(body);
        throw e;
      }
    }
    try {
      const res = await api('runnerWork', { ...body, ...(cur ? { cur: { items: cur.items, gold: cur.gold } } : {}), ...(missions ? { missions } : {}) });
      if (res && res.recorded) log('  작업분 기록: ' + JSON.stringify(res.delta));
      if (res && res.judged) log(`  자동 체크 ${res.judged}개 갱신(묶음 끝)`);
    } catch (e) {
      // busy(서버가 잠금을 못 얻어 아무것도 안 씀)만 다시 보냄. 시간 초과는 서버가 이미 남겼을 수 있어 두 번 빼지 않게 버림.
      // 판정용 재료·미션은 다음 묶음 것을 쓰므로 버림
      if (changed && e.code === 'busy') keepWork(body);
      throw e;
    }
  });
}

/** 서버가 바빠(busy) 못 보낸 작업분(재료 변화만, 최대 30개): 다음 묶음 때 먼저 보냄 */
const workBacklog = [];
function keepWork(body) {
  workBacklog.push(body);
  if (workBacklog.length > 30) workBacklog.shift();
}

/** 작업 전후 재료 차이 기록(명령창 채집·수거, 기다리지 않음) */
function recordWork(cmdId, kind, before, after) {
  if (!before || !after) {
    if (before || after) log('  작업 전후 재료를 다 못 읽어서 차이를 못 남겼어요');
    return;
  }
  bg('작업분 기록', async () => {
    const res = await api('runnerWork', { id: cmdId, kind, startedAt: before.at, endedAt: after.at, before, after });
    if (res && res.recorded) log('  작업분 기록: ' + JSON.stringify(res.delta));
  });
}

function preflight(gameRunning) {
  if (gameRunning === false) return '실패: 게임이 꺼져 있어요.';
  if (!fs.existsSync(CLI_WIN)) return '실패: 커넥터 프로그램을 찾을 수 없어요.';
  if (!fs.existsSync(CLAUDE_EXE)) return '실패: Claude Code를 찾을 수 없어요.';
  return null;
}

/** Claude 사용량 한도(노동 전체를 멈추는 이유 중 하나) */
const USAGE_RE = /usage limit|rate.?limit|limit reached|hit your limit|out of usage|사용량 한도/i;
function usageLimited(r) {
  return USAGE_RE.test([r.stderr, r.text, r.final].filter(Boolean).join(' '));
}
function noCallsReason(r) {
  if (r.timedOut) return 'Claude가 제한 시간 안에 끝내지 못했어요.';
  if (usageLimited(r)) return 'Claude 사용량 한도에 걸렸어요.';
  if (/log ?in|auth|credential/i.test(r.stderr + r.text)) return 'Claude 로그인이 필요해요(tools/claude-login.cmd).';
  return 'Claude가 커넥터를 부르지 못했어요.';
}

// ---------- 지시별 ----------

async function doRollCall(cmd, settings, gameRunning) {
  const pre = preflight(gameRunning);
  if (pre) return { status: '실패', result: pre };
  const buyNames = (state.buy || []).filter((r) => r.buy > 0 && !r.tool).map((r) => r.name).slice(0, 8); // 도구 줄은 가방 이름이 아님
  const list = rollCallCommands(settings, [...prepNames(lastPrep), ...buyNames, ...RAW_PRODUCTS]);
  const at = Date.now();
  const r = await runExact({ kind: '점호', cmdId: cmd.id, model: settings.modelRollCall || 'haiku', reads: list.map((x) => x.cmd), timeoutMs: 240_000 });
  if (!r.calls.length) return { status: '실패', result: '실패: ' + noCallsReason(r) };
  const b = buildRollCall(list, r.calls, at, gameRunning !== false);
  setConnector(b.connector);
  if (b.problems.length) log('  일부 못 읽음: ' + b.problems.join(', '));
  if (b.rollCall) {
    state.lastRollCallAt = Date.now();
    saveState();
  }
  if (b.rollCall && b.rollCall.bagItems && buyNames.length) setBuy(refreshBuyBag(state.buy, b.rollCall.bagItems, buyNames));
  // 앱 첫 화면: 가공템 개수·가방 %와 시설 상태를 점호 때도 새로(노동이 꺼져 있을 때)
  if (b.rollCall && b.rollCall.items) {
    const w = b.rollCall.bag;
    setStock(b.rollCall.items, w && w.cur !== null && w.max ? Math.round((w.cur / w.max) * 100) : null);
  }
  const wl = list.filter((x) => x.key === 'altering').map((x) => ({ ...x, key: 'works' }));
  const wr = parseRead(wl, r.calls);
  if (wl.length && !wr.problems.length) {
    showWorks({ at, works: wr.works });
    // 사람이 넣을 큰 묶음의 원재료 개수도 점호 때 맞춤(노동이 꺼져 있을 때)
    const inBag = b.rollCall && b.rollCall.bagItems;
    if (inBag) state.hand = (Array.isArray(state.hand) ? state.hand : []).map((h) => (h.raw in inBag ? { ...h, have: inBag[h.raw] } : h));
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
  setConnector(conn.connector, r.calls);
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

/** 작업 전후 기록에 남길 이름: 재료(통나무·생가죽·상급·상급+) + 교환 준비물 */
function workNames(settings, need) {
  return [...new Set([settings.nameLogs, settings.nameHide, settings.nameFineHide, settings.nameFineHidePlus, ...need.map((r) => r.name)]
    .filter((s) => typeof s === 'string' && s.trim()).map((s) => s.trim()))].slice(0, 60);
}

/** 서버가 준 교환 준비물 필요 수 → [{ name, need }] */
/** 이번 주 남은 교환에 필요한 양(서버 prep.week, 일일 교환은 남은 날 수만큼). 예전 서버면 null */
function prepWeek() {
  const v = lastPrep && Array.isArray(lastPrep.week) ? lastPrep.week : null;
  return v ? v.filter((r) => r && typeof r.name === 'string' && typeof r.need === 'number' && r.need > 0).slice(0, 40) : null;
}

/** 사다 주세요 목록을 바꾸고, 살 게 달라졌으면 기록에 남긴다 */
function setBuy(rows) {
  const falls = fallRows();
  const fallNames = new Set(falls.map((r) => r.name));
  rows = [...toolRows(), ...falls, ...(rows || []).filter((r) => !r.tool && !(state.tools && state.tools[r.name]) && !fallNames.has(r.name))];
  const k = keepBuy(rows, state.buyShort, Date.now());
  const text = (list) => (list || []).filter((r) => r.buy > 0).map((r) => `${r.name} ${r.buy}개(${r.for.join('·')})`).join(', ');
  const before = text(state.buy);
  state.buyShort = k.short;
  state.buy = k.rows;
  const after = text(state.buy);
  if (after !== before) log('  사다 주세요: ' + (after || '없음(다 있어요)'));
  saveState();
}

/** 가공템 개수(가방+창고)와 오늘 늘어난 수, 가방 %를 새로 읽은 값으로 */
function setStock(items, bagPct) {
  if (!items) return;
  state.stock = stockNext(state.stock, items, { now: Date.now(), bagPct });
  saveState();
}

/** 사다 주세요의 도구 줄(tool 표시는 실행기 안에서만, 서버는 이름·개수·어디에만 받음) */
function toolRows() {
  return Object.entries(state.tools || {}).map(([name, v]) => ({ name, need: 1, bag: 0, buy: 1, for: (v.items || []).slice(0, 4), tool: true }));
}

/** 채집 도구가 필요함: 사다 주세요에 올리고 알림(도구마다 6시간에 한 번) */
function needTool(item, why) {
  if (!state.tools || typeof state.tools !== 'object') state.tools = {};
  const tool = toolNameOf(item, lastSettings);
  const cur = state.tools[tool];
  if (cur && cur.items.includes(item)) return;
  state.tools[tool] = { items: [...(cur ? cur.items : []), item].slice(-6), at: Date.now() };
  log(`  ${tool} 필요: ${item} (${why}) → 사다 주세요에 올림`);
  notify(toastForTool(tool, item));
  setBuy(state.buy || []);
}

/** 채집이 되거나 채집 목록에서 도구가 돌아옴: 그 채집물을 도구 줄에서 빼고, 도구 때문에 막힌 것도 풂 */
function toolFixed(item, why) {
  let changed = false;
  for (const [tool, v] of Object.entries(state.tools || {})) {
    if (!v.items.includes(item)) continue;
    v.items = v.items.filter((x) => x !== item);
    if (!v.items.length) delete state.tools[tool];
    changed = true;
    log(`  ${tool}: ${item} 도구 확인(${why})`);
  }
  const b = state.blocked && state.blocked['gather:' + item];
  if (b && /도구/.test(b.reason)) {
    delete state.blocked['gather:' + item];
    changed = true;
  }
  if (labor && labor.toolBroken) delete labor.toolBroken[item];
  if (changed) setBuy(state.buy || []);
}

/** 새로 읽은 채집 목록: 도구가 필요하다던 채집물(도구로 막힌 것 포함)이 ToolOk면 풂 */
function toolsFromList(list) {
  const ok = new Set(list.filter((g) => g && g.toolOk !== false).map((g) => g.name));
  const items = new Set(Object.values(state.tools || {}).flatMap((v) => v.items || []));
  for (const [k, b] of Object.entries(state.blocked || {})) if (k.startsWith('gather:') && b && /도구/.test(b.reason)) items.add(k.slice(7));
  for (const item of items) if (ok.has(item)) toolFixed(item, '채집 목록');
}

/** 사다 주세요: 가방 전체를 읽었을 때 이번 주 남은 교환 기준으로 다시 센다 */
function updateBuy(read, settings) {
  // 아랫단계 노동: 교환·레벨업 재료는 안 세고 도구 + 남는 시간에 하는 목표(요리·약품)에 드는 소모품만
  const raw = rawMode(settings);
  if (raw) read = { ...read, skills: [] };
  const week = raw ? [] : prepWeek();
  if (!week || !read || !read.ok) return;
  const stuck = Object.values(state.blocked || {}).filter((b) => b && b.use && b.until > Date.now()).map((b) => ({ name: b.name, qty: b.qty || 0, why: b.why || '' }));
  setBuy(buyList({
    read, settings, week, gatherable: read.gather || (state.gatherList && state.gatherList.items) || null, shop: state.shop,
    consumables: state.consumables, stuck,
  }));
}

function prepNeed() {
  const n = lastPrep && Array.isArray(lastPrep.need) ? lastPrep.need : [];
  return n.filter((r) => r && typeof r.name === 'string' && typeof r.need === 'number' && r.need > 0).slice(0, 30);
}

/**
 * 노동 끝: 결과에 한 줄 요약(준비한 것 · 가방 %)을 남긴다. 작업분은 묶음마다 이미 남겼다(recordChange).
 * defer: 예전 호환(퇴근처럼 빨리 끝낼 때). 지금은 끝에 따로 읽지 않는다.
 */
async function endLabor(status, result, { defer = false } = {}) {
  if (!labor) return;
  const l = labor;
  labor = null;
  live.progress = '';
  live.planNow = '';
  live.planNext = '';
  // 공방 줄은 남겨 둠(가공은 계속됨), 다음 방문은 노동이 끝났으니 지움
  if (Array.isArray(live.workshop)) live.workshop = live.workshop.map((w) => ({ ...w, visitAt: null }));
  const raw = rawMode(lastSettings);
  const prepared = raw ? stockMade(l.stock0, state.stock) : preparedText(lastPrep, l.first, l.last);
  const pct = l.last && typeof l.last.bagPct === 'number' ? ` · 가방 ${l.last.bagPct}%` : '';
  const text = `${String(result).slice(0, 300)} · 묶음 ${l.batch}개 · ${raw ? '늘어난 것' : '준비한 것'}: ${prepared || '없음'}${pct}`;
  log(`노동 끝: ${status} · ${text}`);
  if (l.empty) log('  ' + emptyText(l.empty));
  notify(toastForResult(l.cmd, status, text));
  await sendResult(l.cmd.id, status, text, null);
}

const POPUP_WAIT_TEXT = '팝업 대기: 게임에서 팝업을 누르고 앱에서 [눌렀어요]를 눌러 주세요';

/** 노동을 잠깐 쉬는 이유(팝업 대기, 할 일이 없어 쉼, 자동 낚시 대기). 쉬지 않으면 null */
function laborHold() {
  if (!labor) return null;
  const now = Date.now();
  if (state.connector === '팝업' && labor.popupRetryAt && now < labor.popupRetryAt) return labor.mode === '야근' ? NIGHT_POPUP_TEXT : POPUP_WAIT_TEXT;
  if (labor.restUntil && now < labor.restUntil) return labor.restText;
  if (labor.waitUntil && now < labor.waitUntil) return `${labor.fishing ? labor.fishing + ' 낚시 ' : ''}기다리는 중(${Math.ceil((labor.waitUntil - now) / MIN)}분)`;
  return null;
}

const hhmm = (ms) => new Date(ms + 9 * 3600_000).toISOString().slice(11, 16);

/**
 * 지금은 할 일이 없거나 잠깐 못 함: 노동을 끝내지 않고 쉬었다가 다시 본다(퇴근할 때까지 계속).
 * ms를 안 주면 막힌 일이 먼저 풀리는 때까지(REST_MIN_MS~REST_MAX_MS).
 * show: 앱 상태 줄에 보일 이유(없으면 '이유 · HH:MM에 다시')
 */
function restLabor(cmdId, why, ms = 0, show = '') {
  const now = Date.now();
  if (!ms) {
    const until = Object.values(state.blocked || {}).map((b) => (b ? b.until : 0)).filter((u) => u > now);
    ms = Math.min(REST_MAX_MS, Math.max(REST_MIN_MS, until.length ? Math.min(...until) - now + 5000 : REST_MAX_MS));
  }
  labor.restUntil = now + ms;
  labor.restText = `쉬는 중(${hhmm(labor.restUntil)}에 다시): ${why}`;
  labor.restShow = show || `${why} · ${hhmm(labor.restUntil)}에 다시`;
  labor.nextRead = null; // 쉬고 나면 게임 상태를 새로 읽음(가공 남은 시간·완료가 바뀜)
  labor.idle = 0;
  labor.readFails = 0;
  live.currentCmdId = '';
  live.planNow = '';
  live.planNext = '';
  live.progress = labor.restText;
  sendProgress(cmdId, labor.restText);
  log('노동 ' + labor.restText);
}

/**
 * 팝업에 막힘: 노동을 끝내지 않고 '팝업 대기'로 멈춘다(알림은 연결 상태가 팝업으로 바뀔 때).
 * POPUP_RETRY_MS마다 묶음을 다시 해 봐서 행동 명령이 성공하면 이어가고, 앱의 [눌렀어요]면 바로 이어간다.
 */
/**
 * 로딩 화면·다른 창에 가려 행동 명령이 막힘(36번): 게임을 누르지 않고 SCREEN_RETRY_MS 간격으로 다시 해 본다.
 * 다 해 봐도 막히면 다음 묶음에서 팝업 대기로 넘어간다(알림·앱 배너).
 */
function screenWait(cmdId, kind) {
  const t = labor.screenTries || 0;
  labor.screenTries = t + 1;
  if (labor.mode === '야근') labor.nightFrom = labor.batch;
  const what = kind === 'loading' ? '게임 로딩 화면' : '게임에 다른 창이 떠 있음';
  restLabor(cmdId, `${what} ${t + 1}번째`, SCREEN_RETRY_MS[t], `${what}(${t + 1}번째) · 곧 다시 해요`);
}

const NIGHT_POPUP_TEXT = POPUP_WAIT_TEXT + '(야근을 이어서 걸어요)';

/**
 * 야근 중 팝업(36번): 끝내지 않고 기다렸다가 앱의 [눌렀어요](팝업 풀림)면 야근을 이어서 건다. 노동과 달리 10분마다 다시 해 보지 않는다
 * (사용자가 그사이 켜 둔 낚시를 이동으로 끊지 않게). 기상 시각까지 안 풀리면 '실패'로 끝낸다(endNightPopup).
 */
function nightPopupWait(cmdId, plan) {
  const put = Object.entries(labor.nightPut || {}).map(([n, k]) => `${n} ${k}건`);
  labor.nightLeft = plan ? nightLeft(plan, labor.batchPut || {}) : labor.nightLeft || null;
  labor.nightWait = true;
  labor.nightAt = 0; // 기다린 시간은 채우는 시간(NIGHT_FILL_MAX_MS)에 안 셈
  labor.nightQuick = false; // 마지막 캐기가 막혔을 수 있으니 다시 봄
  labor.nightFrom = labor.batch;
  labor.screenTries = 0;
  labor.nextRead = null;
  labor.popupRetryAt = labor.nightEnd || nextKstAt(Date.now(), NIGHT_WAKE);
  live.currentCmdId = '';
  live.planNow = '';
  live.planNext = '';
  live.progress = NIGHT_POPUP_TEXT;
  sendProgress(cmdId, NIGHT_POPUP_TEXT);
  log(`야근 팝업 대기: 앱에서 [눌렀어요]를 누르면 야근을 이어서 걸어요(기상 ${hhmm(labor.popupRetryAt)}까지 기다림) · 넣은 것 ${put.join(', ') || '없음'} · 못 채운 시설: ${labor.nightLeft ? labor.nightLeft.join(', ') || '없음' : '계획 전에 막혀서 모름'}`);
}

function popupWait(cmdId) {
  const first = !labor.popupRetryAt;
  labor.popupRetryAt = Date.now() + POPUP_RETRY_MS;
  labor.screenTries = 0; // 팝업이 풀린 뒤 화면이 또 가려지면 다시 처음부터 세어 봄
  live.currentCmdId = '';
  live.planNow = '';
  live.planNext = '';
  live.progress = POPUP_WAIT_TEXT;
  sendProgress(cmdId, POPUP_WAIT_TEXT);
  log(first
    ? `노동 팝업 대기: ${POPUP_RETRY_MS / MIN}분마다 다시 해 봐요(앱에서 [눌렀어요]를 누르면 바로 이어가요)`
    : `  아직 팝업: ${POPUP_RETRY_MS / MIN}분 뒤 다시 해 봐요`);
}

/** 게임 상태 읽기(정해진 명령만, 가벼운 모델). 연결 문제면 read.stop에 이유 */
/** 이번에 읽을 명령: 저장해 둔 레시피·사용처·미션·채집 목록은 오래됐을 때만 다시 */
function readList(settings, need) {
  const now = Date.now();
  const fresh = (c) => c && now - c.at < RECIPE_CACHE_MS;
  const withGather = !state.gatherList || now - state.gatherList.at > (Object.keys(state.tools || {}).length ? TOOL_LIST_MS : GATHER_LIST_MS);
  // 아랫단계 노동: 남는 시간에 하는 목표(요리·약품)의 레시피만. 교환 재료 사용처·미션은 안 읽음(미션 자동 체크는 1시간 점호가 함)
  if (rawMode(settings)) return planReadCommands({ withGather, withMissions: false, craftNames: targetChain(settings).filter((n) => !fresh((state.craftCache || {})[n])) });
  const { craftNames, useNames } = readTargets(settings, need, state.skills, prepWeek());
  return planReadCommands({
    withGather,
    withMissions: !state.missions || now - state.missions.at > MISSION_MS,
    craftNames: craftNames.filter((n) => !fresh((state.craftCache || {})[n])),
    useNames: useNames.filter((n) => !fresh((state.usesCache || {})[n])),
  });
}

/** 읽은 결과 정리 + 저장해 둔 것 채우기 + 새로 읽은 것 저장 */
function finishRead(list, calls) {
  const read = parseRead(list, calls);
  const now = Date.now();
  if (!state.craftCache || typeof state.craftCache !== 'object') state.craftCache = {};
  if (!state.usesCache || typeof state.usesCache !== 'object') state.usesCache = {};
  for (const [n, l] of Object.entries(read.craft)) if (l.length) state.craftCache[n] = { at: now, list: l };
  for (const [n, u] of Object.entries(read.uses)) state.usesCache[n] = { at: now, users: u };
  for (const [n, c] of Object.entries(state.craftCache)) {
    if (now - c.at > RECIPE_CACHE_MS) delete state.craftCache[n];
    else if (!read.craft[n]) read.craft[n] = c.list;
  }
  for (const [n, c] of Object.entries(state.usesCache)) {
    if (now - c.at > RECIPE_CACHE_MS) delete state.usesCache[n];
    else if (!read.uses[n]) read.uses[n] = c.users;
  }
  read.missionsFresh = !!read.missions;
  if (read.missions) state.missions = { at: now, list: read.missions };
  else read.missions = state.missions ? state.missions.list : [];
  if (read.gather) {
    state.gatherList = { at: now, items: read.gather };
    toolsFromList(read.gather);
  }
  if (read.skills.length) state.skills = read.skills;
  read.at = now;
  if (read.ok) setStock(read.items, read.bagPct);
  if (!read.problems.includes('works') && !read.problems.includes('alter')) {
    const ch = learnRead(state.shop, read, now);
    for (const c of ch) {
      const e = c.kind === '같은 이름' && state.shop.alter[c.name];
      if (e && e.same) log(`  같은 이름 가공: ${c.name} ${e.same.n}개(${e.same.list})${e.same.tried === e.same.sig ? '' : ' → 처음 넣을 때 가방 차이로 어느 것이 들어가는지 확인해요'}`);
    }
    markShop(ch);
  }
  saveState();
  return read;
}

async function readGame(settings, need, cmdId, kind) {
  const list = readList(settings, need);
  const r = await runExact({ kind, cmdId, model: settings.modelRollCall || 'haiku', reads: list.map((x) => x.cmd), timeoutMs: 8 * MIN });
  const read = finishRead(list, r.calls);
  const conn = connectorFromCalls(r.calls, true);
  setConnector(conn.connector);
  read.stop = conn.fail ? conn.fail.replace(/^실패:\s*/, '') : null;
  if (!r.calls.length && !read.stop) {
    read.stop = noCallsReason(r);
    read.noCalls = true; // 연결 문제가 아니라 Claude가 커넥터를 못 부름
  }
  if (read.problems.length) log('  못 읽음: ' + read.problems.join(', '));
  return read;
}

/**
 * 교환 물품 제작표: 교환 준비물(과 그 재료)이 제작표에 없으면 커넥터의 레시피·채집 조회로 찾아 설정에 더한다.
 * 처음 한 번은 기본 재료·후반 재료·레벨업 표 기본값도 넣는다. 고친 설정을 돌려준다.
 */
async function ensureRecipes(settings, need, read, cmdId, kind) {
  if (rawMode(settings)) need = []; // 아랫단계 노동: 남는 시간에 하는 목표의 제작표만(교환 준비물은 안 찾음)
  const recipes = Array.isArray(settings.laborRecipes) ? settings.laborRecipes.slice() : [];
  const have = new Set(recipes.map((r) => r && r.name));
  let names = [...need.map((r) => r.name), ...targetsOf(settings).map((t) => t.name)]; // 목표(계속 만들 것)도 사슬을 배움
  for (const r of recipes) for (const i of (r && r.inputs) || []) names.push(i.name);
  // 레벨업 재료인데 구하는 방법을 몰랐던 것(지난 계획): 캘 수도 만들 수도 없으면 '직접' → 사다 주세요
  const lvNames = new Set((state.levelUnknown || []).filter((n) => typeof n === 'string' && n));
  if (!state.lvAsked || typeof state.lvAsked !== 'object') state.lvAsked = {};
  for (const n of lvNames) {
    state.lvAsked[n] = Date.now();
    names.push(n);
  }
  state.levelUnknown = [];
  names = [...new Set(names.filter((n) => n && !have.has(n)))];
  const added = [];
  for (let round = 0; round < 3 && names.length; round++) {
    const batch = names.slice(0, 8);
    const list = recipeLookupCommands(batch);
    log(`  제작표 찾기(${round + 1}): ${batch.join(', ')}`);
    const r = await runExact({ kind, cmdId, model: settings.modelRollCall || 'haiku', reads: list.map((x) => x.cmd), timeoutMs: 8 * MIN });
    const res = recipesFromLookup(batch, list, r.calls, read.cats);
    for (const row of res.rows) {
      if (have.has(row.name)) continue;
      // 레벨업 재료가 가공으로 나오면 제작표에 안 넣음(가공은 가공 목록·공방표로 계산, 찾은 재료는 모자란 것만이라서)
      if (lvNames.has(row.name) && row.how === '가공') continue;
      recipes.push(row);
      have.add(row.name);
      added.push(row);
    }
    for (const n of res.failed) if (lvNames.has(n)) delete state.lvAsked[n]; // 못 읽은 건 다음 묶음에 다시
    if (res.failed.length === batch.length) break;
    names = [...new Set([...names.slice(8), ...res.next])].filter((n) => !have.has(n));
  }
  const patch = {};
  if (added.length) patch.laborRecipes = recipes.slice(0, 80);
  // 기본값: 비어 있고, 아직 넣은 적 없고, 넣을 게 있을 때만(키마다)
  if (!state.defaults || typeof state.defaults !== 'object') state.defaults = {};
  const fill = { laborLate: () => defaultLate(read), laborBase: () => defaultBase(recipes), laborLevel: () => DEFAULT_LEVEL };
  for (const [k, make] of Object.entries(fill)) {
    const cur = settings[k];
    if (Array.isArray(cur) && cur.length) {
      state.defaults[k] = true;
      continue;
    }
    if (state.defaults[k]) continue;
    const v = make();
    if (v.length) patch[k] = v;
  }
  let out = settings;
  if (Object.keys(patch).length) {
    const res = await safeApi('settingsSave', { settings: patch });
    if (res && res.settings) {
      lastSettings = res.settings;
      out = res.settings;
      if (added.length) log(`  제작표에 ${added.length}줄 더함: ${added.map((x) => x.name + '=' + x.how).join(', ')}`);
    } else {
      out = { ...settings, ...patch };
    }
  }
  for (const k of Object.keys(fill)) if (patch[k] && out[k] && out[k].length) state.defaults[k] = true;
  // 커넥터로 못 만드는 교환 요리(가방에 모자란 것만) → 곳간에 '직접 요리 필요'
  const manual = (out.laborRecipes || [])
    .filter((r) => r && r.how === '직접' && isFood(r.name, read.cats) && need.some((n) => n.name === r.name && (read.bag[r.name] || 0) < n.need))
    .map((r) => r.name);
  state.manualCook = manual.slice(0, 10);
  saveState();
  return out;
}

/** 할 일 목록 만들기 + 계획에서 알게 된 막힌 일 기록 */
function makePlan(read, settings, need, mode) {
  const blockedMap = {};
  blockedNow();
  for (const [k, v] of Object.entries(state.blocked)) blockedMap[k] = v;
  const gatherable = read.gather || (state.gatherList && state.gatherList.items) || null;
  // 노동 방식(설정 laborPlan): 아랫단계 = 시설 4곳을 첫 단계 가공으로 늘 채움 + 남는 시간에 목표(lib/rawplan.mjs), 전체 = 예전 방식
  const now = Date.now();
  setWorks({ at: Number.isFinite(read.at) ? read.at : now, works: read.works || [] });
  const common = {
    read, settings, blocked: blockedMap, now, gatherable, shop: state.shop, collectAvoid: collectAvoid(),
    gatherLog: labor ? labor.gatherLog : [], fishing: labor ? labor.fishing : null,
  };
  const makeRaw = () => {
    const pm = mode === '야근' ? null : popupMinutes(settings); // 예상 시각이 지났는데 안 떴거나 모르면 평소대로
    const raw = buildRawPlan({
      ...common, mode, batch: labor ? labor.batch - (mode === '야근' ? labor.nightFrom || 0 : 0) : 0, rates: state.gatherRate,
      popupAt: pm > 0 ? now + pm * MIN : null, nightMs: labor && labor.nightAt ? now - labor.nightAt : 0, need, quickDone: !!(labor && labor.nightQuick), emptyAt: state.emptyAt,
    });
    return raw.free ? buildSparePlan(raw, common) : raw;
  };
  const plan = rawMode(settings) ? makeRaw() : buildPlan({
    read, settings, need, week: prepWeek(), mode, blocked: blockedMap, now: Date.now(),
    gatherLog: labor ? labor.gatherLog : [], fishing: labor ? labor.fishing : null, levelLog: labor ? labor.levelLog || [] : [],
    gatherable, shop: state.shop,
    collectAvoid: collectAvoid(),
  });
  // 목록만 보고 안 되는 일(시설·스킬 레벨 등): 시간으로 막지 않고 이번 묶음에서만 뺌(다음 묶음에 목록을 새로 읽어 다시 봄, 22번 다)
  const prevPlanBlocks = new Set((live.planBlocks || []).map((b) => b.key + '|' + b.reason));
  live.planBlocks = plan.blocks.map((b) => ({ key: b.key, name: b.key.split(':').slice(1).join(':'), reason: b.reason }));
  const fresh = live.planBlocks.filter((b) => !prevPlanBlocks.has(b.key + '|' + b.reason));
  if (fresh.length) log('  이번 묶음에서 뺌(목록에서 안 됨): ' + fresh.map((b) => `${b.name} (${b.reason})`).join(', '));
  // 같은 이름 가공 '커넥터로 못 넣음': 목록에서 시설 레벨 부족이 사라짐 → 06:00까지 안 기다리고 바로 다시
  for (const key of plan.unblocks || []) {
    const b = state.blocked[key];
    if (!b) continue;
    delete state.blocked[key];
    log(b.use ? `  ${b.name}: ${b.use}이(가) 가방에 생겨서 바로 다시 해요` : `  ${b.name}: 목록에서 시설 레벨 부족이 사라져서 바로 다시 해 봐요`);
  }
  for (const item of plan.tools || []) needTool(item, '채집 목록에서 도구 없음·고장');
  if (plan.bagFull != null) notify(toastForBag(plan.bagFull, false, !!plan.raw));
  // 레벨업 재료인데 구하는 방법을 모르는 것: 다음 묶음의 제작표 찾기에서 찾아봄(하루에 한 번)
  if (!state.lvAsked || typeof state.lvAsked !== 'object') state.lvAsked = {};
  for (const [k, at] of Object.entries(state.lvAsked)) if (!(Date.now() - at < LV_ASK_MS)) delete state.lvAsked[k];
  state.levelUnknown = (plan.levelUnknown || []).filter((n) => !state.lvAsked[n]).slice(0, 8);
  markLevelFacs(state.shop, plan.levelFacs);
  live.workshop = plan.workshop;
  state.hand = plan.hand || [];
  handTick();
  saveState();
  return plan;
}

/** 받기에 실패한 시설과 그 이름(COLLECT_RETRY_MS 안): 다음 받기는 다른 이름으로 */
function collectAvoid() {
  const out = {};
  const now = Date.now();
  for (const [f, v] of Object.entries((labor && labor.collectFail) || {})) if (v && now - v.at < COLLECT_RETRY_MS) out[f] = v.name;
  return out;
}

/** 명령창 '노동 계획 보여줘': 실행하지 않고 지금 상태로 만든 할 일 목록만 */
async function doPlanPreview(cmd, settings, gameRunning) {
  const pre = preflight(gameRunning);
  if (pre) return { status: '실패', result: pre };
  const need = prepNeed();
  const read = await readGame(settings, need, cmd.id, '자유');
  if (read.stop) return { status: '실패', result: '실패: ' + read.stop };
  if (!read.ok) return { status: '실패', result: '실패: 게임 상태를 못 읽었어요(' + read.problems.join(', ') + ')' };
  const s2 = await ensureRecipes(settings, need, read, cmd.id, '자유');
  const plan = makePlan(read, s2, need, '노동');
  updateBuy(read, s2);
  const bl = blockedNow();
  const bag = typeof read.bagPct === 'number' ? ` · 가방 ${read.bagPct}%` : '';
  const extra = [];
  if (plan.manual.length) extra.push('직접 요리 필요: ' + plan.manual.join(', '));
  const toBuy = (state.buy || []).filter((r) => r.buy > 0);
  if (toBuy.length) extra.push('사다 주세요: ' + toBuy.map((r) => `${r.name} ${r.buy}개`).join(', '));
  else if (plan.buy.length) extra.push('직접 구할 것: ' + plan.buy.join(', '));
  if (plan.unknown.length) extra.push('만드는 법 모름: ' + plan.unknown.join(', '));
  if (plan.levelWhy.length) extra.push('레벨업 못 한 스킬: ' + plan.levelWhy.join(' / '));
  return { status: '완료', result: `노동 계획: ${planText(plan, 8)}${bl.length ? ' · 막힌 일: ' + bl.join(', ') : ''}${extra.length ? ' · ' + extra.join(' · ') : ''}${bag}` };
}

async function laborBatch(settings, gameRunning) {
  const pre = preflight(gameRunning);
  if (pre) return endLabor('실패', pre);
  // 야근인데 기상 시각이 지남(팝업을 안 눌러 기다리다 아침이 됨 등): 낮에 긴 가공을 넣지 않게 끝냄
  if (labor.mode === '야근' && labor.nightEnd && Date.now() >= labor.nightEnd) return labor.nightWait ? endNightPopup() : endNight(null);
  // 팝업이면 이번 묶음이 '다시 해 보기': 첫 행동 명령이 성공하면 풀림, 또 막히면 다시 팝업 대기
  if (state.connector === '로그아웃') return endLabor('실패', '실패: 로그아웃: 원격 화면에서 로그인 필요');
  const cmdId = labor.cmd.id;
  const mode = labor.mode;
  const need = prepNeed();
  live.currentCmdId = cmdId;
  let read = labor.nextRead && Date.now() - labor.nextRead.at < NEXT_READ_MS ? labor.nextRead : null;
  labor.nextRead = null;
  if (!read) {
    sendProgress(cmdId, '게임 상태 읽는 중');
    read = await readGame(settings, need, cmdId, mode);
  }
  if (!labor || labor.stop) return; // 그사이 퇴근
  if (read.stop && state.connector === '팝업') return mode === '야근' ? nightPopupWait(cmdId, null) : popupWait(cmdId);
  // Claude가 커넥터를 못 부름: 로그인 문제가 아니면 연달아 NO_CALL_MAX번까지는 쉬었다가 다시
  if (read.stop && read.noCalls && !/로그인/.test(read.stop) && ++labor.noCalls < NO_CALL_MAX) return restLabor(cmdId, read.stop, RETRY_REST_MS);
  if (read.stop) return endLabor('실패', '실패: ' + read.stop);
  if (!read.ok) {
    labor.readFails++;
    live.currentCmdId = '';
    if (labor.readFails >= READ_FAIL_MAX) return restLabor(cmdId, '게임 상태를 못 읽었어요', RETRY_REST_MS);
    return;
  }
  labor.readFails = 0;
  labor.noCalls = 0;
  if (!labor.lack) labor.lack = {};
  if (!labor.collectFail) labor.collectFail = {};
  if (!labor.toolBroken) labor.toolBroken = {};
  const snap = snapshotOf(read, workNames(settings, need));
  if (snap && !labor.first) labor.first = snap;
  if (snap) labor.last = snap;
  if (!labor.stock0) labor.stock0 = state.stock; // 노동 끝 요약(늘어난 가공템)
  settings = await ensureRecipes(settings, need, read, cmdId, mode);
  if (!labor || labor.stop) return;

  if (mode === '준비' && need.every((r) => (read.bag[r.name] || 0) >= r.need)) {
    live.currentCmdId = '';
    return endLabor('완료', need.length ? '완료: 교환 준비 끝(부족한 게 없어요)' : '완료: 이번 기간에 준비할 교환 재료가 없어요');
  }
  const plan = makePlan(read, settings, need, mode);
  updateBuy(read, settings);
  // 같은 레벨업 제작을 연달아 해서 이번엔 레벨업이 없으면, 한 번 쉰 것으로 쳐서 다음엔 다시 할 수 있게
  if (plan.levelSkipped) labor.levelLog = [...labor.levelLog, ''].slice(-6);
  // 지난 묶음에서 공격받아 넘어진 채집은 이번 묶음에서 먼저 다시
  if (labor.retryFirst) {
    plan.lines = retryFirst(plan.lines, labor.retryFirst);
    labor.retryFirst = null;
  }
  // 가공 시설 방문 규칙(계획에서 정함): 방문 시각이 된 시설(묶음)만 받기·넣기. 다음 방문이 가까우면 그 전에 끝날 일만 하고
  // 채집은 방문 시각에 멈춘다(cutAt). 할 일이 없으면 방문 시각까지 쉼.
  const visit = plan.visit || { group: [], at: null, due: false, next: null };
  const night = mode === '야근';
  const nextAt = night ? null : visit.due ? visit.next : visit.at;
  // 가공 재료 확인: 확인 전 재료로 넣는 가공은 한 묶음에 하나만, 그 줄 바로 앞뒤로 가방을 읽어 차이로 재료를 확인한다
  // (받기·낚시 멈춤 뒤에: 받으면 가방이 늘어서). 다른 확인 줄은 다음 묶음에.
  const firstVerify = plan.lines.find((l) => l.verify) || null;
  let run = execLines(plan.lines.filter((l) => !l.verify || l === firstVerify), { now: Date.now(), nextAt: plan.noCut ? null : nextAt, spare: plan.spare, ...(plan.noCut ? { maxLong: plan.lines.length } : {}) });
  const verifyLine = run.includes(firstVerify) ? firstVerify : null;
  if (verifyLine) {
    run = run.filter((l) => l !== verifyLine);
    const at = run.reduce((k, l, i) => (l.kind === 'stop' || l.kind === 'collect' ? i + 1 : k), 0);
    const readLine = (t) => ({ key: 'read:items:' + t, kind: 'read', name: '', how: '', text: `가방 읽기(${verifyLine.name} 넣기 ${t})`, cmd: ITEMS_CMD, when: t });
    run.splice(at, 0, readLine('전'), verifyLine, readLine('후'));
  }
  // 채집 작업분 = 채집 바로 앞뒤 가방 차이(같은 자리에서 같이 나오는 것까지, 20번). 이어진 채집은 사이 읽기 하나를 같이 씀
  run = withBagReads(run, ITEMS_CMD);
  // 야근: 긴 가공의 앞 단계(강철괴 등)가 끝나거나 자리가 날 때까지 기다렸다가 마저 넣음
  if (!run.length && night && plan.nightWaitAt && labor.batch - (labor.nightFrom || 0) < NIGHT_RAW_BATCH_MAX) {
    if (plan.longs.length) log(`  야근 긴 가공: ${longsText(plan.longs)}`);
    return restLabor(cmdId, `야근: 긴 가공을 넣을 자리·재료가 되면(${hhmm(plan.nightWaitAt)}) 마저 넣어요`, Math.max(30_000, plan.nightWaitAt - Date.now() + VISIT_WAKE_MS), `${hhmm(plan.nightWaitAt)}에 긴 가공을 마저 넣어요(야근)`);
  }
  if (!run.length && night) return endNight(plan);
  if (!run.length) {
    const bl = blockedNow();
    if (bl.length) log('  막힌 일: ' + bl.join(', '));
    const now = Date.now();
    // 쉬는 이유(27번 가): 가방·레벨업 못 한 스킬·참고를 기록에 남김(앞과 같으면 짧게). 가방 때문이면 앱 상태에도 붙이고 1시간마다 알림(나)
    const bagWhy = plan.bagFull != null;
    const restWhy = restReason(plan);
    log(`  쉬는 이유: ${restWhy === labor.lastRestWhy ? '앞과 같음' : restWhy}`);
    labor.lastRestWhy = restWhy;
    if (bagWhy) notify(toastForBag(plan.bagFull, true, !!plan.raw));
    const tail = bagWhy ? ` · 가방 ${plan.bagFull}%라 채집 쉬어요` : '';
    if (visit.due && (labor.dueRests || 0) < 2) {
      // 방문 시각인데 받을 게 안 보임: 읽은 직후에 끝나는 가공 → 잠깐 뒤 새로 읽으면 받을 수 있음(연달아 2번까지)
      labor.dueRests = (labor.dueRests || 0) + 1;
      return restLabor(cmdId, `가공 시설(${visit.group.join('·')})이 곧 끝나요`, DUE_REST_MS);
    }
    if (nextAt && nextAt > now) {
      // 가공 시설 다음 방문까지 쉼(막힌 일이 먼저 풀리면 그때)
      const wake = [nextAt + VISIT_WAKE_MS, ...Object.values(state.blocked || {}).map((b) => (b ? b.until + 5000 : 0)).filter((u) => u > now)];
      const ms = Math.min(VISIT_REST_MAX_MS, Math.max(30_000, Math.min(...wake) - now));
      const g = visit.due ? '' : `, ${visit.group.join('·')}`;
      const show = `${hhmm(nextAt)} ${visit.due || !visit.group.length ? '가공 시설' : visit.group.join('·')} 들를 때까지`;
      return restLabor(cmdId, `가공 시설 다음 방문(${hhmm(nextAt)}${g})까지 기다려요${tail}`, ms, show + tail);
    }
    return restLabor(cmdId, '지금 할 수 있는 일이 없어요' + tail);
  }
  labor.dueRests = 0;
  labor.lastRestWhy = '';
  labor.batch++;
  const n = labor.batch;
  const gReads = run.filter((l) => l.kind === 'read' && String(l.key).startsWith('read:items:g')).length;
  const goldReads = run.filter((l) => l.kind === 'read' && String(l.key).startsWith('read:gold:g')).length;
  log(`${mode === '준비' ? '교환 준비' : night ? '야근' : '노동'} 묶음 ${n}: ${tally(run.filter((l) => !/^read:(items|gold):g/.test(String(l.key))).map((l) => l.text)).join(' / ')}${gReads ? ` (채집 앞뒤 가방 읽기 ${gReads}번${goldReads ? ` · 골드 ${goldReads}번` : ''})` : ''}`);
  if (plan.raw) log(`  시설 칸(넣은 뒤): ${fillText(plan.fill)}${plan.spareTime ? ' · 남는 시간: 요리·약품' : plan.prep ? ' · 팝업 전이라 칸을 가득 채워요' : ''}`);
  if (plan.raw && labor.empty) log('  ' + emptyText(labor.empty));
  if (plan.raw) log('  쌓인 것: ' + plan.stockLines.map((x) => `${x.product} ${x.have}${x.coming ? `(+${x.coming})` : ''} · 원재료 ${x.rawBag}`).join(' / '));
  if (night) log(plan.raw ? `  야근: 긴 가공(기상 ${hhmm(plan.wakeAt)}까지): ${longsText(plan.longs)} · 남는 칸은 아랫단계로${plan.nightDone ? '(이번에 넣으면 끝)' : ''}` : `  야근: 시설마다 기상 ${hhmm(plan.wakeAt)}까지 끝나는 긴 가공만`);
  else if (visit.group.length && !plan.noCut) {
    log(visit.due
      ? `  가공 시설 들름: ${visit.group.join(', ')}${visit.next ? ` · 다음 방문 ${hhmm(visit.next)}` : ''}`
      : `  가공 시설 다음 방문: ${hhmm(visit.at)} (${visit.group.join(', ')})`);
  }
  if (verifyLine) log(`  가공 재료 확인: ${verifyLine.name} 넣기 바로 전후로 가방을 읽어 비교해요`);
  // 채집 멈춤: 가공 시설 방문 시각(cutAt)이나 목표 개수(target, 배운 개당 시간으로 어림한 시각) 중 먼저 오는 때
  const cutLines = run.filter((l) => l.kind === 'gather' && (l.cutAt || l.target));
  for (const l of cutLines) {
    const parts = [l.target ? `목표 ${l.target}개` : '', l.cutAt ? `가공 시설 방문(${hhmm(l.cutAt)})` : ''].filter(Boolean);
    log(`  ${l.text}: ${parts.join(' 또는 ')}에 맞춰 멈춰요`);
  }
  for (const l of run.filter((x) => x.kind === 'fish' && x.cutAt)) log(`  ${l.text}: 가공 시설 방문(${hhmm(l.cutAt)})에 맞춰 멈춰요`);
  if (plan.notes.length) log('  참고: ' + plan.notes.slice(0, 6).join(' / '));
  if (plan.levelWhy && plan.levelWhy.length) log('  레벨업 못 한 스킬: ' + plan.levelWhy.join(' / '));
  if (plan.scrapLow != null) {
    log(`  ${SCRAP_NAME} ${plan.scrapLow}개: 목표 재료인데 ${SCRAP_LOW}개 아래예요(교환용 몫은 먼저 남겨요)`);
    notify({ title: `${SCRAP_NAME} 부족`, body: `목표 재료 ${SCRAP_NAME}가 ${plan.scrapLow}개예요(${SCRAP_LOW}개 아래). 교환용 몫은 먼저 남겨요.`, key: 'scrap-low', repeatMs: 24 * 3_600_000 });
  }
  const rest = plan.lines.filter((l) => !run.includes(l));
  let idx = 0;
  const showLine = () => {
    // 가방 읽기 줄(1초 남짓)은 건너뛰고 보여 줌
    const at = (i) => {
      while (run[i] && run[i].kind === 'read') i++;
      return i;
    };
    const i = at(idx);
    const j = at(i + 1);
    live.planNow = run[i] ? run[i].text : '다음 할 일 준비(게임 상태 읽기)';
    live.planNext = run[j] ? run[j].text : rest[0] ? rest[0].text : '';
    live.progress = live.planNow;
    sendProgress(cmdId, live.planNow);
  };
  showLine();
  let stopWhy = null;
  // 방문 시각에 채집 멈춤: 그때 그 채집이 실행 중이면 stop_action(아직 전이면 5초마다 다시 봄)
  const cutDone = new Set();
  const cutWhy = new Map(); // key → '방문 시각이라' | '목표 n개라'
  const cutSent = []; // stop_action을 보낸 시각(그사이 다음 채집이 시작돼 같이 멈춘 경우를 가리려고)
  const cutStopAt = new Map(); // key → 멈춤을 보낸 시각(팝업 기록에 씀)
  let cutTimer = null;
  if (cutLines.length) {
    const tick = () => {
      cutTimer = null;
      if (!labor || !current) return;
      const inf = current.handle.inflight();
      const l = inf ? cutLines.find((x) => x.cmd === inf.command && !cutDone.has(x.key)) : null;
      if (l) {
        const byTarget = l.target ? gatherDueAt(inf.startedAt, l.target, state.gatherRate && state.gatherRate[l.name]) : null;
        const due = Math.min(l.cutAt || Infinity, byTarget ?? Infinity);
        if (Date.now() >= due) {
          const visit = !!l.cutAt && l.cutAt <= (byTarget ?? Infinity);
          cutDone.add(l.key);
          cutWhy.set(l.key, visit ? '방문 시각이라' : `목표 ${l.target}개라`);
          const stopAt = Date.now();
          cutSent.push(stopAt);
          cutStopAt.set(l.key, stopAt);
          runStopAction(visit ? `가공 시설 방문 시각(${hhmm(l.cutAt)}): 채집 멈춤` : `${l.name} 목표 ${l.target}개: 채집 멈춤`)
            .then(() => probeAfterStop(l, inf, stopAt)) // 결과를 못 알아봤어도 20초 뒤 확인(34번)
            .catch((e) => log('채집 멈춤 실패: ' + e.message));
        }
      }
      if (cutLines.some((x) => !cutDone.has(x.key))) cutTimer = setTimeout(tick, 5000);
    };
    cutTimer = setTimeout(tick, 5000);
  }
  // 캐는 동안 몇 분마다 시설 상태 다시 읽기
  const peekTimer = setInterval(() => {
    if (!labor || labor.stop || !current || current.stopping || peekBusy) return;
    const inf = current.handle.inflight();
    const gatherAt = inf && /\sexecute_gathering(\s|$)/.test(inf.command) ? inf.startedAt : NaN;
    if (peekDue({ now: Date.now(), appActive, gatherAt, readAt: live.works ? live.works.at : 0, triedAt: peekAt })) peekWorks(settings);
  }, 5000);
  // 실행이 끝나면 같은 Claude가 다음 묶음용 상태도 읽는다(Claude를 한 번만 띄워 빠르게)
  const nextList = readList(settings, need);
  const batchAt = Date.now();
  labor.batchPut = {}; // 이번 묶음에 넣은 야근 가공(팝업으로 멈추면 못 채운 시설 계산)
  const r = await runExact({
    kind: mode, cmdId, model: settings.modelLabor || 'haiku', timeoutMs: 40 * MIN,
    lines: run.map((l) => l.cmd), reads: nextList.map((x) => x.cmd),
    onCall: (call) => {
      const c = classifyCall(call);
      if (c.code === 'popup') {
        // 팝업 중 커넥터 답 모으기(28번 가): 어느 줄이 얼마나 걸려서 무슨 답으로 끝났는지 그대로 남김(내일 점검용)
        const ln = run.find((l) => l.cmd === call.command);
        const sec = Number.isFinite(call.startedAt) && Number.isFinite(call.endedAt) ? Math.round((call.endedAt - call.startedAt) / 1000) : null;
        const sent = ln ? cutStopAt.get(ln.key) : null;
        log(`  팝업 기록(28번): ${ln ? ln.text : '(줄 모름)'} 호출 ${sec ?? '?'}초${sent ? `, 멈춤 보낸 뒤 ${Math.round((call.endedAt - sent) / 1000)}초` : ''}에 팝업 답(${popupKind(call.stdout)}) · ${rawOf(call)}`);
      }
      if (c.outcome === 'stop' && !stopWhy) {
        stopWhy = c.reason;
        if (current) current.handle.kill(); // 남은 줄은 실행하지 않음(한 응답에 이미 불러 둔 것도)
      }
      // 끝난 줄의 다음 줄을 보여 줌(읽기 명령이면 '다음 할 일 준비')
      let j = run.findIndex((l, k) => k >= idx && l.cmd === call.command);
      if (j < 0) j = run.findIndex((l) => l.cmd === call.command);
      idx = j >= 0 ? j + 1 : Math.max(idx, run.length);
      showLine();
      // 가공을 받거나 넣은 바로 뒤: 시설 상태를 계산해서 묶음이 끝나기 전에 앱에 보냄
      if (j >= 0 && c.outcome === 'ok' && (run[j].kind === 'collect' || run[j].kind === 'alter')) {
        showWorks(worksAfter(live.works, run[j], state.shop, call.endedAt || Date.now()));
        sendProgress(cmdId, live.planNow, true);
      }
      if (j >= 0 && c.code === 'interrupted_by_attack') sendProgress(cmdId, `${run[j].text}: 공격받아 넘어짐(그 채집은 쉬고 다른 일)`);
    },
  }).finally(() => clearInterval(peekTimer));
  if (cutTimer) clearTimeout(cutTimer);
  live.currentCmdId = '';
  live.planNow = '';
  live.planNext = rest[0] ? rest[0].text : '';
  if (!labor) return recordChange(cmdId, mode, batchAt, r, run, read, null, missionsOf(read)); // 그사이 끝남(퇴근): 한 만큼은 남김
  const conn = connectorFromCalls(r.calls, gameRunning !== false);
  // 로딩 화면·다른 창에 가려 막힘(36번): 감독관 팝업이 아니니 팝업 대기로 가지 않고 조금 뒤 다시(SCREEN_RETRY_MS를 다 쓰면 팝업 대기)
  const screen = state.connector !== '팝업' && (labor.screenTries || 0) < SCREEN_RETRY_MS.length ? screenBlock(r.calls) : '';
  setConnector(screen ? null : conn.connector, r.calls);

  // 줄마다 결과: 성공 / 넘김 / 막힘(몇 시간 쉼) / 멈춤
  const hours = (settings.laborBlockHours || 3) * 60 * MIN;
  const done = [];
  const gathered = [];
  let again = false; // 넘어진 채집을 다음 묶음에서 다시 함(아무것도 못 한 묶음으로 안 셈)
  let verifyCall = null; // 들어간 확인용 가공
  let lastGather = ''; // 바로 앞에 한 채집(같은 자리에서 이어 캔 것은 이동이 없어 개당 시간을 안 배움)
  let toolRecheck = false; // 도구 고장: 다음 묶음 전에 채집 목록부터 새로 읽음
  const lackSeen = new Set(); // 이번 묶음에서 재료 부족으로 센 줄(같은 줄 여러 번은 한 번만)
  const fullAlters = new Set(); // 가득 참(queue_full)으로 못 넣은 가공 이름 → 그 시설 칸 수를 배움
  const matched = matchCalls(run, r.calls);
  const lineCalls = new Set(matched.map((m) => m.call).filter(Boolean)); // 줄로 쓴 호출(다음 묶음 읽기에서 뺌)
  const results = []; // 줄마다 결과(자동 낚시 기억, 35번)
  const usedUp = []; // 소모품이 떨어져 막은 채집 줄(37번)
  for (const { line, call, tries } of matched) {
    if (!call || line.kind === 'read') continue;
    const c = classifyCall(call);
    results.push({ kind: line.kind, name: line.name, ok: c.outcome === 'ok', error: c.code || '' });
    if (line.kind === 'stop' && c.code === 'invalid_state') {
      log('  자동 낚시 멈춤: 이미 멈춰 있었어요'); // 실패 아님(35번: 낚시가 먼저 끝났거나 다른 행동으로 끊김)
      continue;
    }
    if (line === verifyLine && c.outcome === 'ok') verifyCall = call;
    if (line.kind === 'collect') {
      // 받기에 실패한 이름은 COLLECT_RETRY_MS 동안 다른 이름으로(12-16 금속 시설 헛걸음 원인 찾기)
      if (c.outcome === 'ok') delete labor.collectFail[line.name];
      else if (/no_completed|not_completed|not_found/.test(c.code)) labor.collectFail[line.name] = { name: line.pick, at: Date.now() };
    }
    if (tries > 1) log(`  ${line.text}: 공격받아 넘어져서 다시 함(${tries}번째${c.outcome === 'ok' ? '에 성공' : ''})`);
    if (c.outcome === 'stop') break;
    if (c.code === 'interrupted_by_attack') {
      // 공격받아 넘어짐(25번): 바로 다시 가면 또 넘어지므로 그 채집물만 1시간 쉬고 다른 일. 하루 2번째면 다음 06:00까지 쉬고
      // 알림 + 교환·미션에 모자란 양은 사다 주세요(레벨업 재료면 계획이 다른 요리·스킬로 넘어감). 넘어지기 전에 캔 것은 한 일로 셈
      const now = Date.now();
      const got = gainedOf(call);
      if (got > 0) {
        done.push(`${line.text}(${got}개, 넘어짐)`);
        if (line.kind === 'gather') gathered.push(line.name);
      }
      const name = line.name || line.text;
      if (!state.falls || typeof state.falls !== 'object') state.falls = {};
      const f = fallBlock(state.falls[name], now, tries);
      state.falls[name] = f.rec;
      for (const [k, v] of Object.entries(state.falls)) if (!(v && v.day > now)) delete state.falls[k];
      log(`  ${line.text}: 공격받아 넘어짐(오늘 ${f.n}번째${got ? `, ${got}개 캔 뒤` : ''}) → ${f.allDay ? '내일 06:00까지 그 채집은 쉬어요' : '그 채집만 1시간 쉬고 다른 일'}`);
      block(line.key, name, f.reason, f.until - now);
      if (f.allDay) {
        let buyQty = 0;
        if (line.short > 0 && (line.step === STEP.trade || line.step === STEP.mission)) {
          const bag = Math.max(0, Number((read.bag || {})[name]) || 0) + (got || 0);
          buyQty = Math.max(0, line.short - (got || 0));
          if (!state.fallBuy || typeof state.fallBuy !== 'object') state.fallBuy = {};
          if (buyQty > 0) state.fallBuy[name] = { until: f.until, need: bag + buyQty, bag, for: [`${line.why || '교환'}(넘어져서 못 캠)`] };
          setBuy(state.buy || []);
        }
        notify(toastForFall(name, f.n, buyQty));
      }
      again = true;
      continue;
    }
    // 멈춤을 보낸 바로 뒤에 시작한 채집이 같이 멈췄으면 그것도 실행기가 멈춘 것으로 봄
    const caught = line.kind === 'gather' && cutSent.some((t) => Number.isFinite(call.startedAt) && call.startedAt >= t - 1000 && call.startedAt <= t + 20_000);
    const stopped = stoppedBy(c, { cut: cutDone.has(line.key) || caught, quitting: !!labor.stop });
    if (line.kind === 'gather') {
      const why = cutWhy.get(line.key) || '';
      const cut = !stopped ? null : stopped === 'cut' && cutDone.has(line.key) ? (why.startsWith('목표') ? 'target' : 'visit') : 'other';
      if (lastGather === line.name) log(`  ${line.name} 이어서 캠: ${gainedOf(call) || 0}개 ${Math.round((call.endedAt - call.startedAt) / 1000)}초`);
      else learnGather(line.name, c, call, cut, line.target || 0);
    }
    lastGather = line.kind === 'gather' ? line.name : line.kind === 'read' ? lastGather : '';
    if (stopped) {
      // 가공 시설 방문 시각·목표 개수·퇴근으로 멈춘 줄: 캔 만큼 한 일로 셈, 못 캤어도 막지 않음(12-16 17:52 퇴근 뒤 진정초 30분 막힘)
      const got = gainedOf(call);
      log(`  ${line.text}: ${stopped === 'cut' ? cutWhy.get(line.key) || '실행기가 멈춘 채집이라' : '퇴근이라'} 멈춤(${got || 0}개)`);
      if (got > 0) {
        done.push(`${line.text}(${got}개)`);
        if (line.kind === 'gather') gathered.push(line.name);
        if (line.levelUp) labor.levelLog = [...labor.levelLog, line.key].slice(-6);
      } else if (stopped === 'cut') again = true;
      continue;
    }
    if (c.code === 'timeout' || c.code === 'stopped') {
      // 9분 한도로 끝남·중간에 끝남: 캔 게 있으면 한 일로 셈. 하나도 못 했으면 그 일은 30분 쉼(같은 노동에서 또 그러면 막힌 일처럼 오래)
      const why = blockText(c.code);
      const got = gainedOf(call);
      if (got > 0) {
        log(`  ${line.text}: ${why}(${got}개)`);
        done.push(`${line.text}(${got}개)`);
        if (line.kind === 'gather') gathered.push(line.name);
        if (line.levelUp) labor.levelLog = [...labor.levelLog, line.key].slice(-6);
        continue;
      }
      if (line.kind === 'collect') {
        log(`  ${line.text}: ${why}`);
        continue;
      }
      const t = (labor.timeouts[line.key] || 0) + 1;
      labor.timeouts[line.key] = t;
      block(line.key, line.name || line.text, why, t >= 2 ? hours : SHORT_BLOCK_MS);
      continue;
    }
    if (c.code === 'not_enough_ingredient' && line.kind !== 'collect') {
      // 재료 부족: 막지 않고 다음 묶음에서 모자란 재료부터 구한다(가공 목록·레시피를 새로 읽어 계산).
      // 같은 줄이 연달아 LACK_MAX번 재료 부족이면 그때만 30분 쉼
      if (lackSeen.has(line.key)) continue;
      lackSeen.add(line.key);
      if (line.kind === 'craft' && state.craftCache) delete state.craftCache[line.name];
      const t = (labor.lack[line.key] || 0) + 1;
      if (t >= LACK_MAX) {
        delete labor.lack[line.key];
        block(line.key, line.name || line.text, '재료 부족(연달아)', SHORT_BLOCK_MS);
      } else {
        labor.lack[line.key] = t;
        again = true;
        log(`  ${line.text}: 재료 부족 → 다음 묶음에서 모자란 재료부터 구해요`);
      }
      continue;
    }
    if ((line.kind === 'gather' || line.kind === 'fish') && (c.code === 'tool_broken' || c.code === 'tool_missing')) {
      // 도구 고장: 쓰던 도구가 다 닳은 것. 다음 채집 때 게임이 가방의 다른 도구를 고르니 막지 않고 다시 한다(채집 목록도 새로 읽음).
      // 도구 없음이거나 TOOL_RETRY_MS 안에 또 고장이면 다른 도구가 없는 것 → 막고 사다 주세요·알림
      const got = gainedOf(call);
      if (got > 0) {
        done.push(`${line.text}(${got}개)`);
        if (line.kind === 'gather') gathered.push(line.name);
      }
      const prev = labor.toolBroken[line.name];
      if (c.code === 'tool_broken' && !(prev && Date.now() - prev < TOOL_RETRY_MS)) {
        labor.toolBroken[line.name] = Date.now();
        toolRecheck = true;
        again = true;
        log(`  ${line.text}: 도구 고장${got ? `(${got}개 캠)` : ''} → 막지 않고 다음 묶음에서 다시 해요(게임이 다른 도구를 골라요, 채집 목록 새로 읽음)`);
      } else {
        block(line.key, line.name || line.text, c.code === 'tool_missing' ? '도구 없음' : '도구 고장(다른 도구 없음)', hours);
        needTool(line.name, c.code === 'tool_missing' ? '도구 없음' : '또 고장');
      }
      continue;
    }
    if (c.outcome === 'block') {
      // 가공품 받기는 막지 않는다(다음 묶음에 다시 확인)
      if (line.kind === 'collect') {
        log(`  ${line.text} 실패: ${blockText(c.code, line)}${messageOf(call) ? ' · ' + messageOf(call) : ''}`);
        continue;
      }
      const now = Date.now();
      const b = blockFor(line, c.code, { now, hours });
      if (c.code === 'required_consumable_missing' && line.kind === 'gather') {
        // 채집에 드는 소모품(빈 병 등)이 떨어짐(37번): 이름을 배우고 사다 주세요에 올림. 떨어지기 전에 캔 것은 한 일로 셈.
        // 가방에 그 소모품이 생기면 계획이 바로 풂
        const got = gainedOf(call);
        if (got > 0) {
          done.push(`${line.text}(${got}개)`);
          gathered.push(line.name);
        }
        const m = messageOf(call);
        const found = consumableFromMessage(m, line.name);
        if (found || m) state.consumables[line.name] = { name: found || (state.consumables[line.name] || {}).name || '', msg: String(m).slice(0, 160), at: now };
        const use = consumableOf(line.name, state.consumables);
        log(`  ${line.text}: 소모품 없음(${use || '이름 모름'}${found ? ', 게임 답에서 확인' : use ? ', 표에서' : ''})${got ? ` · ${got}개 캔 뒤` : ''} · 게임 답: ${m || '(글 없음)'}`);
        const qty = Math.max(1, (line.short || line.target || 0) - (got || 0));
        block(line.key, line.name, b.reason, b.until - now, use ? { use, had: 0, qty, why: line.why || '' } : {});
        if (use) usedUp.push(line.key);
        continue;
      }
      block(line.key, line.name || line.text, b.reason, b.until - now, b.same ? { same: b.same } : {});
      if (b.same) {
        // 같은 이름 가공: 이름으로 넣었더니 시설 레벨 부족 레시피가 들어감 → 공방표에 남김(레시피를 고를 방법이 없음)
        const e = state.shop.alter[line.name] || (state.shop.alter[line.name] = {});
        e.same = { ...(e.same && e.same.sig === b.same ? e.same : { sig: b.same }), fail: '이름으로 넣으면 시설 레벨 부족 레시피(커넥터로 못 넣음)', failAt: now };
        markShop([{ kind: '같은 이름', name: line.name }]);
        log(`  ${line.name}: 같은 이름 가공을 이름으로 넣으니 시설 레벨 부족 레시피가 골라져요 → 게임에서 직접 넣거나 시설 레벨업 필요`);
      }
      if (b.alert) notify(toastForAlterBlock(line.name || line.text, line.fac || (state.shop.alter[line.name] || {}).fac || '', !!b.same));
      continue;
    }
    if (c.outcome !== 'ok') {
      // 안 된 이유를 기록에 남김(다음에 원인을 찾을 수 있게)
      const m = messageOf(call);
      log(`  ${line.text}: ${c.reason || c.code || '안 됨'}${c.code ? ' (' + c.code + ')' : ''}${m ? ' · ' + m : ''}`);
      if (c.code === 'queue_full' && line.kind === 'alter') fullAlters.add(line.name);
      if (line.kind === 'collect' && /no_completed|not_completed/.test(c.code)) {
        // 헛걸음 원인 찾기: 그때 읽은 그 시설의 작업들
        const at = (read.works || []).filter((w) => w.facility === line.name);
        log(`    (그때 읽은 ${line.name}: ${at.map((w) => `${w.name} ${w.done ? '끝남' : w.state === 'InProgress' ? '가공 중' : '대기'}`).join(', ') || '작업 없음'} · 받기에 쓴 이름: ${line.pick || '?'})`);
      }
      continue;
    }
    if (labor.lack[line.key]) delete labor.lack[line.key];
    done.push(line.text);
    if (line.kind === 'alter' && mode === '야근') {
      labor.nightPut[line.name] = (labor.nightPut[line.name] || 0) + 1;
      labor.batchPut[line.name] = (labor.batchPut[line.name] || 0) + 1;
    }
    if (line.kind === 'gather') {
      gathered.push(line.name);
      if (labor.toolBroken[line.name] || Object.values(state.tools || {}).some((v) => v.items.includes(line.name))) toolFixed(line.name, '채집 성공');
    }
    if (line.levelUp) labor.levelLog = [...labor.levelLog, line.key].slice(-6); // 같은 레벨업 제작 연달아 막기용
    if (line.kind === 'fish') {
      // 다음 가공 시설 방문 시각(cutAt)이 먼저 오면 그때까지만 기다림 → 그 묶음이 낚시를 멈추고 들름
      labor.waitUntil = fishWaitUntil(Date.now(), settings.laborFishMin || 10, line.cutAt, VISIT_WAKE_MS);
    }
  }
  labor.fishing = fishingAfter(labor.fishing, results); // 멈춤 성공·이미 멈춤·다른 행동 성공이면 지움, 낚시 성공이면 그 낚시
  saveState();
  labor.gatherLog = [...labor.gatherLog, gathered].slice(-20);
  if (night && plan.raw) labor.nightQuick = !!plan.quick; // 야근 마지막 묶음이었으면 다음에 넣고 끝
  // 실행 끝에 읽은 상태: 다 읽었으면 작업분을 바로 기록하고 다음 묶음에 씀
  const nr = finishRead(nextList, r.calls.filter((c) => !lineCalls.has(c)));
  // 가공 재료 확인: 그 가공 1번 넣기 바로 앞뒤 가방 읽기의 차이 = 1번 재료 전부(사이에 다른 호출이 끼었으면 안 셈)
  const k = verifyCall ? r.calls.indexOf(verifyCall) : -1;
  const bagAt = (j) => (j >= 0 && r.calls[j] && r.calls[j].command === ITEMS_CMD ? bagOfCall(r.calls[j]) : null);
  const bagBefore = bagAt(k - 1);
  const bagAfter = k >= 0 ? bagAt(k + 1) : null;
  if (verifyCall && !(bagBefore && bagAfter)) log(`  가공 재료 확인 못 함: ${verifyLine.name} 넣기 바로 앞뒤 가방 읽기가 없어요 → 다음 묶음에 다시`);
  if (verifyCall && bagBefore && bagAfter) {
    // 만드는 수: 이름으로 넣으면 들어가는 것(같은 이름이면 목록 첫 번째, 33번)
    const a = nameAlter((read.alter || []).filter((x) => x.name === verifyLine.name));
    const makes = verifyLine.makes || (a ? a.makes : 0);
    const ch = learnDiff(state.shop, verifyLine.name, bagBefore, bagAfter, { cats: { ...read.cats, ...(nr.cats || {}) }, makes, same: verifyLine.same || '' });
    if (ch) {
      markShop([ch]);
      const e = state.shop.alter[verifyLine.name];
      log(`  가공 재료 확인: ${verifyLine.name} = ${e.inputs.map((i) => `${i.name} ${i.qty}`).join(' + ')} → ${e.makes}개(가방 차이)`);
      if (verifyLine.same && e.same) log(`  같은 이름 가공 ${verifyLine.name}: 이름으로 넣으니 ${e.same.went} 레시피가 들어갔어요(${e.same.list || '같은 이름 여럿'})`);
      if (verifyLine.bigTry) {
        const went = learnBig(state.shop, verifyLine, Math.max(0, ...e.inputs.map((i) => i.qty)));
        log(`  큰 묶음 시험(${verifyLine.name} ${verifyLine.bigTry.makes}개짜리): ${went === 'yes' ? '이름으로 넣으니 큰 묶음이 들어가요 → 앞으로 큰 묶음으로' : '이름으로 넣으면 작은 묶음이 들어가요(커넥터로는 못 고름)'}`);
      }
    } else {
      log(`  가공 재료 확인 못 함: ${verifyLine.name}(가방에서 줄어든 게 없음) → 1시간 뒤 다시`);
    }
    saveState();
  }
  // 가득 참: 그 시설의 지금 작업 수(끝났는데 안 받은 것 포함) = 칸 수
  if (fullAlters.size && nr.ok) {
    for (const name of fullAlters) {
      const e = state.shop.alter[name];
      const fac = e && e.fac;
      if (!fac) continue;
      const n = (nr.works || []).filter((w) => w.facility === fac).length;
      const ch = learnFull(state.shop, fac, n);
      if (ch) {
        markShop([ch]);
        log(`  ${fac}: 가득 참 → 칸 수 ${n}칸으로 기록`);
      }
    }
  }
  // 소모품 없음으로 막은 채집: 지금 가방 개수를 기준으로 남김(그보다 늘면 다음 계획이 풂). 사다 주세요는 다음 묶음 계획 때 다시 셈
  if (usedUp.length && nr.ok) {
    for (const key of usedUp) if (state.blocked[key]) state.blocked[key].had = Math.max(0, Number((nr.bag || {})[state.blocked[key].use]) || 0);
    saveState();
  }
  // 작업분(명령이 바꾼 양) + 묶음 끝 재료·미션으로 바로 판정(가공 재료 확인으로 새로 배운 재료까지 넣어서 셈)
  const after = nr.ok ? snapshotOf(nr, workNames(settings, need)) : null;
  recordChange(cmdId, mode, batchAt, r, run, { ...read, craft: { ...read.craft, ...(nr.craft || {}) } }, after, missionsOf(nr) || missionsOf(read));
  if (nr.ok && !stopWhy) {
    labor.nextRead = nr;
    if (after) labor.last = after;
  }
  if (toolRecheck) {
    if (state.gatherList) state.gatherList.at = 0;
    labor.nextRead = null; // 다음 묶음은 채집 목록(도구 상태)까지 새로 읽고 계획
  }
  syncShop();
  const doneText = tally(done).join(', ') || '한 일 없음';
  labor.history.push(`묶음 ${n}: ${doneText}`);
  log(`  묶음 ${n} 결과: ${doneText}`);

  // 화면이 가려져 막힘: 팝업 대기로 가지 않고 잠깐 뒤 다시(야근은 묶음 수에 안 셈)
  if (!labor.stop && screen) return screenWait(cmdId, screen);
  // 팝업: 이번에 막혔거나 아직 안 풀림(다른 이유로 멈춘 건 그 이유로 끝냄) → 끝내지 않고 팝업 대기
  if (!labor.stop && (conn.connector === '팝업' || (state.connector === '팝업' && !stopWhy))) {
    return night ? nightPopupWait(cmdId, plan) : popupWait(cmdId);
  }
  labor.screenTries = 0;
  if (conn.fail && conn.connector !== '팝업') return endLabor('실패', conn.fail);
  if (labor.stop) return; // 퇴근이 끝낸다
  if (r.isError && usageLimited(r)) return endLabor('실패', '멈춤: Claude 사용량 한도');
  if (stopWhy) return endLabor('실패', '멈춤: ' + stopWhy);
  if (!r.calls.length) {
    // Claude가 커넥터를 못 부름: 로그인 문제거나 연달아 NO_CALL_MAX번이면 끝냄, 아니면 잠깐 쉬었다가 다시
    const why = noCallsReason(r);
    labor.noCalls++;
    if (/로그인/.test(why) || labor.noCalls >= NO_CALL_MAX) return endLabor('실패', '실패: ' + why);
    return restLabor(cmdId, why, RETRY_REST_MS);
  }
  labor.noCalls = 0;
  // 야근: 한 일이 없거나 묶음을 NIGHT_BATCH_MAX번 했으면 끝(남은 확인용 가공은 다음 묶음에서)
  if (night && (!done.length || (plan.nightDone && !plan.lines.some((l) => l.verify && l !== verifyLine)) || labor.batch - (labor.nightFrom || 0) >= (plan.raw ? NIGHT_RAW_BATCH_MAX : NIGHT_BATCH_MAX))) return endNight(plan);
  if (done.length || again) {
    labor.idle = 0;
    labor.idleLines = {};
  } else {
    labor.idle++;
    for (const l of run) if (l.kind !== 'collect' && l.kind !== 'stop' && l.kind !== 'read') labor.idleLines[l.key] = l.name || l.text;
  }
  if (labor.idle >= IDLE_MAX) {
    // 연달아 한 일이 없음: 그동안 해 본 일은 30분 쉬게 해서 다음 묶음은 다른 일부터(해 본 일이 없으면 잠깐 쉼)
    const tried = Object.entries(labor.idleLines);
    for (const [key, name] of tried) {
      const old = (state.blocked || {})[key];
      if (!(old && old.until > Date.now())) block(key, name, '연달아 한 일 없음', SHORT_BLOCK_MS); // 이미 더 길게 막힌 건 그대로
    }
    saveState();
    labor.idleLines = {};
    labor.idle = 0;
    if (!tried.length) return restLabor(cmdId, '연달아 한 일이 없어요');
  }
}

const NIGHT_BATCH_MAX = 4;

/** 새 노동(노동·교환 준비·야근) 상태 */
function newLabor(cmd, mode, extra = {}) {
  return {
    cmd, mode, batch: 0, history: [], idle: 0, stop: false, first: null, last: null, waitUntil: 0, gatherLog: [], fishing: null, batchPut: {},
    readFails: 0, retryFirst: null, popupRetryAt: 0, restUntil: 0, restText: '', timeouts: {}, noCalls: 0, idleLines: {},
    levelLog: [], lack: {}, collectFail: {}, toolBroken: {}, nightPut: {}, ...extra,
  };
}

/** 아랫단계 시설 4곳의 찬 칸과 다 끝나는 시각: '목재 8/8(18:20까지) · 금속 3/8(18:40까지)' */
function fillText(fill) {
  return (fill || []).map((f) => `${f.fac.replace(/ 가공 시설$/, '')} ${Math.min(f.used, f.slots)}/${f.slots}${f.end ? `(${hhmm(f.end)}까지)` : ''}`).join(' · ');
}

/** 노동을 켠 뒤 시설마다 비어 있던 시간: '빈 시간(노동 켠 뒤 63분): 목재 4분(6%) · 금속 2분(3%)' */
function emptyText(e) {
  const all = Math.max(1, e.at - e.from);
  return `빈 시간(노동 켠 뒤 ${Math.round(all / 60_000)}분): ${Object.entries(e.ms).map(([f, ms]) => `${f.replace(/ 가공 시설$/, '')} ${Math.round(ms / 60_000)}분(${Math.round((ms / all) * 100)}%)`).join(' · ')}`;
}

/** 야근 긴 가공 계획: '금속 운철괴·합금강괴×6(07:50까지, 앞으로 넣을 것 3)' */
function longsText(longs) {
  return (longs || []).map((x) => `${x.fac.replace(/ 가공 시설$/, '')} ${tally(x.planned).join('·')}(${hhmm(x.end)}까지${x.feeds.length ? `, 앞 단계 ${x.feeds.map((f) => `${f.name}×${f.works}`).join('·')} 먼저` : ''}${x.waiting ? `, 앞으로 넣을 것 ${x.waiting}` : ''})`).join(' / ') || '없음';
}

/** 야근 끝: 넣은 긴 가공을 결과에 남긴다(밤엔 점호만) */
async function endNight(plan) {
  const put = Object.entries(labor.nightPut || {}).map(([n, k]) => `${n} ${k}건`);
  const wake = plan && plan.wakeAt ? hhmm(plan.wakeAt) : NIGHT_WAKE;
  const why = put.length ? '' : (plan && plan.notes.length ? ' · ' + plan.notes.slice(0, 3).join(' / ') : '');
  live.currentCmdId = '';
  if (rawMode(lastSettings)) {
    const until = plan && plan.fill ? ` · 시설 칸: ${fillText(plan.fill)}` : '';
    return endLabor('완료', put.length
      ? `완료: 야근 걸었어요(긴 가공 + 아랫단계): ${put.join(', ')}${until}`
      : `완료: 야근으로 더 넣을 게 없어요${until}${why}`);
  }
  return endLabor('완료', put.length
    ? `완료: 야근 걸었어요(기상 ${wake}까지 끝나는 긴 가공): ${put.join(', ')}`
    : `완료: 야근으로 넣을 긴 가공이 없어요(기상 ${wake}까지)${why}`);
}

/** 야근이 팝업에 막힌 채 기상 시각이 됨: 넣은 것과 못 채운 시설을 결과·실행기 기록에 남기고 끝냄(다음 날 점검용) */
async function endNightPopup() {
  const put = Object.entries(labor.nightPut || {}).map(([n, k]) => `${n} ${k}건`);
  const left = labor.nightLeft;
  log(`야근 멈춤(팝업): 기상 ${hhmm(labor.nightEnd)}까지 [눌렀어요]가 없었어요 · 넣은 것 ${put.join(', ') || '없음'} · 못 채운 시설: ${left ? left.join(', ') || '없음' : '계획 전에 막혀서 모름'}`);
  live.currentCmdId = '';
  const tail = [`넣은 것: ${put.join(', ') || '없음'}`, left && left.length ? `못 채운 시설: ${left.join(', ')}` : left ? '' : '못 채운 시설: 계획 전에 막힘'].filter(Boolean);
  return endLabor('실패', `팝업 때문에 야근을 못 걸었어요(기상 ${hhmm(labor.nightEnd)}까지 [눌렀어요]가 없었어요) · ${tail.join(' · ')}`);
}

/**
 * 퇴근: 노동을 멈춘다. 행동 멈춤(stop_action)은 실행기가 켠 채집·낚시가 돌 때만 보낸다
 * (직접 켠 낚시·채집은 그대로: 늘 보내면 그것도 꺼짐). 하던 채집은 퇴근 신호(requestStop)가 이미 멈춤.
 */
async function doStop(cmd, settings, gameRunning) {
  const parts = [];
  const fishing = labor ? labor.fishing : null; // 실행기가 켠 자동 낚시(게임에서 계속 도는 중)
  if (labor) {
    const last = labor.history.length ? labor.history[labor.history.length - 1] : '';
    const nightStuck = labor.mode === '야근' && !!labor.popupRetryAt && state.connector === '팝업';
    await endLabor('완료', (nightStuck ? '팝업 때문에 야근을 못 건 채 퇴근했어요.' : '퇴근으로 멈췄어요.') + (last ? ' ' + last : ''), { defer: true });
    parts.push(nightStuck ? '야근은 팝업 때문에 못 걸었어요' : '노동 멈춤');
  }
  const asked = stopAsked;
  stopAsked = null;
  const said = (s, what) => (s === 'accepted' ? what + ' 멈춤' : s === 'none' ? '이미 멈춰 있음' : 'stop_action 확인 못 함');
  if (gameRunning === false) {
    parts.push('게임 꺼짐');
  } else if (asked) {
    parts.push(said(await asked, '실행기가 하던 채집'));
  } else if (fishing && fs.existsSync(CLAUDE_EXE)) {
    parts.push(said(await runStopAction(`퇴근: 실행기가 켠 ${fishing} 자동 낚시 멈춤`), `실행기가 켠 ${fishing} 낚시`));
  } else {
    parts.push('직접 하던 행동은 그대로');
  }
  return { status: '완료', result: '완료: 퇴근했어요' + (parts.length ? ` (${parts.join(', ')})` : '') };
}

async function execute(cmd, settings, memos, gameRunning) {
  live.currentCmdId = cmd.id;
  live.progress = '';
  log(`지시 시작: ${cmd.kind} (${cmd.source}) ${cmd.id}`);

  // 앱의 [눌렀어요]: 게임에서 팝업을 눌렀다는 표시. 감독관 시간을 처음부터 세고 팝업 대기 중인 노동을 바로 이어감
  if (cmd.kind === '팝업확인') {
    live.currentCmdId = '';
    const was = state.connector === '팝업';
    if (was) popupCleared('앱에서 [눌렀어요]');
    // 화면이 가려져 잠깐 쉬던 중이면 기다리지 않고 바로 다시
    const screen = !was && !!labor && labor.screenTries > 0 && labor.restUntil > Date.now();
    if (screen) labor.restUntil = 0;
    const go = !labor ? ' · 노동은 꺼져 있어요(하려면 [노동]을 눌러 주세요)' : labor.mode === '야근' ? ' · 야근을 이어서 걸어요' : ' · 노동을 이어서 해요';
    const text = was || screen ? '완료: 팝업을 눌렀다고 표시했어요' + go : '완료: 팝업 대기 중이 아니었어요' + (labor ? '' : go);
    await sendResult(cmd.id, '완료', text, null);
    log('지시 끝: 완료 · ' + text);
    return;
  }

  // 야근 걸기: 하던 노동은 끝내고(실행기가 켠 자동 낚시는 야근 첫 줄에서 멈춤) 받기 → 시설마다 기상 시각까지 긴 가공
  if (cmd.kind === '야근') {
    live.currentCmdId = '';
    const fishing = labor ? labor.fishing : null;
    if (labor) await endLabor('완료', '야근 걸기로 멈췄어요.', { defer: true });
    // 퇴근 신호로 실행기가 하던 채집을 멈추는 중이면 끝난 뒤에 시작
    if (stopAsked) await stopAsked.catch(() => null);
    stopAsked = null;
    const pre = preflight(gameRunning);
    if (pre) {
      await sendResult(cmd.id, '실패', pre);
      return;
    }
    labor = newLabor(cmd, '야근', { fishing, nightEnd: nextKstAt(Date.now(), NIGHT_WAKE), nightAt: Date.now() });
    log(rawMode(settings)
      ? '야근 걸기: 받기 → 재료를 캐서 시설 4곳을 긴 가공으로 기상까지 채우고, 남는 칸은 아랫단계로(다 채우면 끝, 밤엔 점호만)'
      : `야근 걸기: 받기 → 시설마다 기상 ${NIGHT_WAKE}까지 끝나는 긴 가공(채집·제작은 안 함, 밤엔 점호만)`);
    return;
  }

  if (cmd.kind === '노동' || cmd.kind === '준비') {
    live.currentCmdId = '';
    if (cmd.kind === '준비' && rawMode(settings)) {
      await sendResult(cmd.id, '완료', '교환 준비는 꺼 뒀어요(설정 → 노동 방식을 전체로 바꾸면 다시 해요).');
      return;
    }
    if (labor) {
      // 팝업 대기·쉬는 중에 다시 누르면 기다리지 않고 바로 다시 해 봄(팝업이 풀렸으면 이어감)
      const popup = !!labor.popupRetryAt && state.connector === '팝업';
      const resting = labor.restUntil > Date.now();
      if (popup) labor.popupRetryAt = Date.now();
      if (resting) labor.restUntil = 0;
      const now = popup ? ' 팝업 대기 중이라 지금 바로 다시 해 봐요.' : resting ? ' 쉬던 중이라 지금 바로 다시 봐요.' : '';
      if (cmd.kind === '노동' && labor.mode !== '노동') {
        const was = labor.mode === '야근' ? '야근 걸기' : '교환 준비';
        labor.mode = '노동';
        labor.idle = 0;
        await sendResult(cmd.id, '완료', `${was} 중이던 걸 노동으로 이어서 해요(노동도 교환 준비를 같이 해요).` + now);
      } else {
        const text = labor.mode === '노동' ? (rawMode(settings) ? '이미 노동 중이에요.' : '이미 노동 중이에요. 노동이 교환 준비도 같이 해요.') : labor.mode === '야근' ? '야근을 거는 중이에요. 끝난 뒤에 다시 눌러 주세요.' : '이미 교환 준비 중이에요.';
        await sendResult(cmd.id, '완료', text + now);
      }
      return;
    }
    const pre = preflight(gameRunning);
    if (pre) {
      await sendResult(cmd.id, '실패', pre);
      return;
    }
    labor = newLabor(cmd, cmd.kind);
    log(cmd.kind === '노동' ? '노동 시작: 묶음으로 계속 돌려요(퇴근할 때까지)' : '교환 준비 시작: 부족분을 다 채우거나 퇴근할 때까지');
    return;
  }

  let out;
  try {
    if (cmd.kind === '점호') out = await doRollCall(cmd, settings, gameRunning);
    else if (cmd.kind === '자유' && /노동\s*계획/.test(String(cmd.text || ''))) out = await doPlanPreview(cmd, settings, gameRunning);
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
  // 팝업이 떠 있어도 읽기 명령은 정상으로 돌아오므로 점호는 팝업 때도 한다
  if (gameRunning !== true || state.connector === '로그아웃') return;
  const k = kstNow();
  const now = Date.now();
  let why = null;
  if (k.hhmm >= '05:40' && k.hhmm < '06:00' && state.last0540Day !== k.date) {
    state.last0540Day = k.date;
    why = '05:40';
  } else if (!current && now - state.lastRollCallAt >= 60 * MIN && now - state.lastAutoAt >= 60 * MIN) {
    // 노동 중이어도(노동은 퇴근할 때까지 계속 도니까) 묶음 사이에 끼워서 한다
    why = '1시간';
  }
  if (!why) return;
  state.lastAutoAt = now;
  saveState();
  const res = await safeApi('runnerEnqueueAuto', { id: 'auto-' + randomUUID().slice(0, 18) });
  if (res) log(`자동 점호(${why}) ${res.added ? '넣음' : '이미 대기 중'}`);
}

// ---------- 반복 ----------

let lastGame = null; // 마지막으로 본 게임 켜짐(접수와 동시에 새로 봄)
let appActive = false; // 앱이 열려 있음(runnerPoll): 이때는 대기 지시를 더 자주 확인

/** 게임이 켜져 있으면 다음 작업용 Claude를 미리 켜 둔다(꺼져 있으면 끔) */
function keepWarm(game, settings) {
  if (game === true) warmUp((settings && settings.modelRollCall) || 'haiku');
  else if (game === false) warmDown();
}

/**
 * 지시 가져와 실행(접수). 게임 확인은 접수와 동시에, 상태 보고는 뒤에서. 노동을 막 시작했으면 첫 묶음까지 바로.
 * pre: 확인(runnerPoll)에서 이미 접수한 결과(있으면 다시 접수하지 않음)
 */
async function tick(pre) {
  checkConnectorCleared();
  const gp = isGameRunning().then((g) => (lastGame = g));
  let res = pre;
  if (!res) {
    await maybeAutoRollCall(lastGame);
    res = await sync(true, lastGame);
  }
  const game = await gp;
  keepWarm(game, res.settings || lastSettings);
  if (res.command) {
    const cmd = res.command;
    const sec = (ms) => (Math.max(0, ms || 0) / 1000).toFixed(1);
    if (cmd.createdAt && res.serverNow) {
      log(`접수: 지시가 들어온 지 ${sec(res.serverNow - cmd.createdAt)}초 · 접수 요청 ${sec(res.rtt)}초(서버 안 ${sec(res.ms)}초${pre ? ', 확인과 함께' : ''})`);
    }
    await execute(cmd, res.settings || {}, res.memos, game);
    if (cmd.kind === '퇴근' || cmd.kind === '야근') {
      stopRequested = false;
      if (deferredWork) {
        const w = deferredWork;
        deferredWork = null;
        recordWork(w.cmdId, w.kind, w.before, await snapshot(w.settings));
      }
    }
    bg('상태 보고', () => sync(false, lastGame));
    // 노동·교환 준비를 막 시작했으면 다시 접수하지 않고 첫 묶음을 바로
    if (labor && labor.cmd.id === cmd.id && labor.batch === 0) await laborStep(game);
    return true;
  }
  // 퇴근 지시가 취소돼서 안 왔으면 미뤄 둔 재료 읽기를 지금
  if (deferredWork) {
    const w = deferredWork;
    deferredWork = null;
    stopRequested = false;
    recordWork(w.cmdId, w.kind, w.before, await snapshot(w.settings));
  }
  return labor ? laborStep(game) : false;
}

/** 노동 묶음 하나(쉬는 중이면 안 함). game을 모르면 새로 봄 */
async function laborStep(game) {
  if (!labor) return false;
  checkConnectorCleared();
  const hold = laborHold();
  if (hold) {
    if (live.progress !== hold) log('노동 쉼: ' + hold);
    live.progress = hold;
    handTick();
    await maybeAutoRollCall(lastGame); // 쉬는 동안에도 1시간 점호는 함(필요할 때만 넣음)
    return false;
  }
  if (game === undefined) {
    game = lastGame = await isGameRunning();
    await maybeAutoRollCall(game);
  }
  await laborBatch(lastSettings, game);
  return true;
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
  api = makeApi(url, token, {
    onSlow: (action, ms, serverMs, res) => {
      if (action === 'runnerPoll' && res && res.sync) return; // 확인하면서 접수한 건 접수 줄에 남김
      log(`서버 느림: ${action} ${(ms / 1000).toFixed(1)}초${serverMs !== null ? ` (서버 안 ${(serverMs / 1000).toFixed(1)}초)` : ''}`);
    },
  });
  process.on('exit', () => warmDown());
  pruneLogs();
  log(`실행기 시작 (id ${RUNNER_ID}, node ${process.version}${ONCE ? ', 한 번만' : ''})`);
  syncShop(true); // 시트 공방표에서 비어 있는 것 채우기 + 못 적은 줄 적기

  let errors = 0;
  let lastFull = 0;
  for (;;) {
    let worked = false;
    try {
      // 대기 지시는 가벼운 확인(runnerPoll)으로 본다. 확인에 접수 인자를 같이 보내서, 대기 지시가 있으면
      // 서버가 같은 요청에서 바로 접수까지 한다(왕복 한 번 줄임). 30초마다는 상태 보고 겸 접수.
      // 노동 중에는 묶음 사이에 접수를 기다리지 않음: 대기 지시가 있을 때만 접수하고, 상태 보고는 뒤에서.
      const due = Date.now() - lastFull >= SYNC_MS;
      let waiting = false;
      let pre = null;
      if (!due || labor) {
        const p = await api('runnerPoll', syncBody(true, lastGame));
        waiting = p.waiting === true;
        appActive = p.appActive === true;
        if (p.wake) wakeLabor();
        if (p.sync) pre = Object.assign(applySync(p.sync), { rtt: p.rtt, ms: p.ms });
      }
      if (waiting || (due && !labor)) {
        lastFull = Date.now();
        worked = await tick(pre);
      } else if (labor) {
        if (due) {
          lastFull = Date.now();
          bg('상태 보고', () => sync(false, lastGame));
        }
        worked = await laborStep();
      }
      errors = 0;
    } catch (e) {
      // 잠금을 못 잡은 건(busy) 잠깐 겹친 것이라 30초 쉬지 않고 다음 확인에서 다시
      if (e.code === 'busy') log('서버가 다른 요청을 처리 중이라 바로 다시 확인해요');
      else errors++;
      if (e.code !== 'busy' && (errors <= 3 || errors % 20 === 0)) log(`반복 중 오류(${errors}): ${e.code || ''} ${e.message}`);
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
    if (!worked) await sleep(errors ? SYNC_MS : appActive ? FAST_POLL_MS : POLL_MS);
  }
  log('한 번 실행 끝');
  process.exit(0);
}

main();
