// 실행기(runner/) 오프라인 테스트: 점호 명령 목록·결과 해석·감시 훅
// 실행: node tools/test-runner.mjs   (게임·Claude·인터넷 필요 없음)
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { itemQueries, prepNames, rollCallCommands, buildRollCall, isPopup, popupKind, screenBlock, SCREEN_RETRY_MS, sumItems } from '../runner/lib/rollcall.mjs';
import { CLI } from '../runner/lib/config.mjs';
import { POLICY, STOP_COMMANDS, connectorFromCalls, parseSnapshot, prepRows, preparedText, snapshotCommands, summaryOf, tagLines } from '../runner/lib/jobs.mjs';
import { decide } from '../runner/guard.cjs';
import { ALIAS_RE, BUNDLE_LIMIT, aliasCalls, aliasOf, exactPrompt, exactSpec, guessSize, packGroups, sizeClass, splitBundle } from '../runner/lib/bundle.mjs';
import { resultIsError } from '../runner/lib/claude.mjs';
import {
  alterKnown, cleanShop, durText, emptyShop, estimateSec, gradeOf, facilityTimes, fillShop, hm, idleAdd, learnDiff, learnFull, learnRead, levelFacsOf, markLevelFacs, shopFromRows, shopRows, visitPlan, workshopRows, PEEK_MS, peekDue, worksAfter, worksGap, worksLater,
  alterRank, pickAlter, nameAlter, sameSig, sameText,
  emptySince,
} from '../runner/lib/workshop.mjs';
import { toastDue, toastForAlterBlock, toastForFall, toastForHand, toastForBag, toastForConnector, toastForResult, toastForTool } from '../runner/lib/toast.mjs';
import { BATCH_MS, GO_RUN_MS, RAW_FACS, RAW_LINES, RAW_PRODUCTS, buildRawPlan, buildSparePlan, handNow, handText, learnBig, rawKey, rawMode, recipeOf, stockMade, stockNext, stockView, tally } from '../runner/lib/rawplan.mjs';
import { goldCost, nightLeft, rewardItems, workChange } from '../runner/lib/work.mjs';
import {
  DEFAULT_LEVEL, blockText, buildPlan, classifyCall, completedPicks, connectorCmd, defaultBase, defaultLate, execLines, matchCalls,
  parseRead, planReadCommands, planText, readTargets, recipeLookupCommands, recipesFromLookup, retryFirst, skillOrder, snapshotOf,
  CONSUMABLE_REASON, consumableFromMessage, consumableOf,
  stopAgain, fishingAfter, STOP_LEAD_S, STOP_RETRY_MAX, GATHER_SLACK_NEG, targetsOf, TARGET_AHEAD, SCRAP_LOW,
  actionCleared, gainedOf, levelFirst, messageOf, usageOf, buyList, keepBuy, refreshBuyBag, BUY_KEEP_MS, isFood, bagOfCall, ITEMS_CMD, STEP, toolNameOf, stoppedBy, gatherTarget, gatherDueAt, restReason, rawOf, learnGatherRate, weekEndsAt, nextKstAt,
  FAC_BLOCK_MS, blockFor, withBagReads, stopOutcome, activityStoppable, ACTIVITY_CMD, GOLD_CMD, goldOfCall,
  fallBlock, FALL_REST_MS, FALL_DAY_MAX, GATHER_SLACK_MAX, fishWaitUntil, MIN_GATHER_MS,
} from '../runner/lib/plan.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let n = 0;
const eq = (a, b, m) => { n++; assert.deepStrictEqual(a, b, m ?? '값이 달라요'); };
const ok = (v, m) => { n++; assert.ok(v, m ?? '참이어야 해요'); };
const esc = (o) => JSON.stringify(o).replace(/[^\x00-\x7f]/g, (ch) => '\\u' + ch.charCodeAt(0).toString(16).toUpperCase().padStart(4, '0'));

const S = { nameLogs: '통나무', nameHide: '생가죽', nameFineHide: '상급 생가죽', nameFineHidePlus: '상급 생가죽+' };

// 검색어: 다른 이름을 품은 이름은 뺌
eq(itemQueries(S), ['생가죽', '통나무']);
eq(itemQueries({ ...S, nameLogs: '단단한 통나무' }), ['단단한 통나무', '생가죽']);
const list = rollCallCommands(S);
eq(list.map((x) => x.key), ['status', 'daily', 'weekly', 'growth', 'items0', 'items1', 'currencies', 'inventory', 'altering']);
ok(list.every((x) => x.cmd.startsWith(CLI + ' ')), '모두 커넥터 명령');
ok(list.every((x) => /^[\x20-\x7e]+$/.test(x.cmd)), '한글 없이 ASCII만(base64)');
eq(Buffer.from(list[4].cmd.split('base64:')[1], 'base64').toString('utf8'), '{"name":"생가죽"}');

// 정상 결과
const out = {
  status: '{"pipe":"connected"}',
  daily: esc([{ Title: '에린에 돌아왔습니다', CurrentCount: 1, GoalCount: 1, IsCompleted: true }, { Title: '꼬르륵', CurrentCount: 0, GoalCount: 2, IsCompleted: false }]),
  weekly: esc([{ Title: '베테랑 모험가', CurrentCount: 400, GoalCount: 400, IsCompleted: true }]),
  growth: esc({ Contents: [{ Target: '어비스', DayType: 'Weekly', IsUnlocked: true, IsCompleted: false, RemainingCount: 3 }, { Target: '요일 던전', DayType: 'Daily', IsUnlocked: true, IsCompleted: false }] }),
  items0: esc([{ DisplayName: '상급 생가죽', Count: 11, Location: 'inventory' }, { DisplayName: '상급 생가죽+', Count: 20, Location: 'inventory' }]),
  items1: esc([{ DisplayName: '통나무', Count: 2, Location: 'inventory' }, { DisplayName: '통나무', Count: 3, Location: 'account_storage' }, { DisplayName: '상급 통나무', Count: 5, Location: 'inventory' }]),
  currencies: esc([{ DisplayName: '데카', Amount: 3068 }, { DisplayName: '골드', Amount: 4883084 }]),
  inventory: '{"CurrentInventoryWeight":1680.70667,"CurrentInventoryWeightAsDecimal":1680,"MaxInventoryWeight":2070.0,"MaxInventoryWeightAsDecimal":2070}',
  altering: esc({ completedCount: 2, works: [] }),
};
const calls = (o, ex = {}) => list.filter((x) => o[x.key] !== undefined).map((x) => ({ command: x.cmd, ok: true, denied: false, exitCode: 0, stdout: o[x.key], ...(ex[x.key] || {}) }));
let r = buildRollCall(list, calls(out), 1000, true);
eq(r.ok, true);
eq(r.connector, '정상');
eq(r.rollCall.daily, [{ title: '에린에 돌아왔습니다', cur: 1, goal: 1, done: true }, { title: '꼬르륵', cur: 0, goal: 2, done: false }]);
eq(r.rollCall.items, { '상급 생가죽': 11, '상급 생가죽+': 20, '통나무': 5, '상급 통나무': 5 });
eq(r.rollCall.bagItems, { '상급 생가죽': 11, '상급 생가죽+': 20, '통나무': 2, '상급 통나무': 5 }, '가방은 창고 빼고');
eq(r.rollCall.gold, 4883084);
eq(r.rollCall.bag, { cur: 1680, max: 2070 });
eq(r.rollCall.alteringDone, 2);
eq(r.rollCall.growth[1], { target: '요일 던전', dayType: 'Daily', unlocked: true, done: false, remaining: null });
eq(r.result, '완료: 일일 미션 1/2 · 주간 미션 1/1');

// 같은 아이템이 두 검색에 다 나오면 한 번만
r = buildRollCall(list, calls({ ...out, items1: esc([{ DisplayName: '통나무', Count: 2, Location: 'inventory' }, { DisplayName: '상급 생가죽', Count: 11, Location: 'inventory' }]) }), 1000, true);
eq(r.rollCall.items['상급 생가죽'], 11);
// 아이템 검색 하나가 실패하면 items는 null (0으로 잘못 세지 않게)
r = buildRollCall(list, calls(out, { items0: { exitCode: 0, stdout: '{"error":"timeout","message":"x"}' } }), 1000, true);
eq(r.rollCall.items, null);
eq(r.ok, true);
ok(r.result.includes('일부 못 읽음'), r.result);
// 성장 가이드 잠김(rejected) → growth null
r = buildRollCall(list, calls({ ...out, growth: '{"status":"rejected","body":{"error":"guide_locked"}}' }), 1000, true);
eq(r.rollCall.growth, null);
// 연결 끊김: 게임은 떠 있는데 game_off → 로그아웃, option_off → 끊김, 게임도 꺼짐 → 끊김
const off = (reason) => calls({ status: `{"pipe":"disconnected","reason":"${reason}"}` }, { status: { ok: false, exitCode: 5 } });
r = buildRollCall(list, off('game_off'), 1000, true);
eq([r.ok, r.connector, r.result, r.rollCall], [false, '로그아웃', '실패: 로그아웃: 원격 화면에서 로그인 필요', null]);
r = buildRollCall(list, off('option_off'), 1000, true);
eq([r.connector, r.ok], ['끊김', false]);
r = buildRollCall(list, off('game_off'), 1000, false);
eq(r.result, '실패: 게임이 꺼져 있어요.');
// 감독관 팝업
ok(isPopup('{"status":"blocked","body":{"kind":"continuous_run_limit"}}'));
ok(!isPopup(out.daily));
r = buildRollCall(list, calls({ ...out, currencies: '{"status":"blocked","body":{"kind":"continuous_run_limit"}}' }), 1000, true);
eq([r.ok, r.connector, r.result], [false, '팝업', '실패: 팝업 확인 필요']);
ok(r.rollCall && r.rollCall.daily, '팝업 전에 읽은 건 보냄');
// 모두 거절됨
r = buildRollCall(list, list.map((x) => ({ command: x.cmd, ok: false, denied: true, exitCode: null, stdout: '' })), 1000, true);
eq([r.ok, r.rollCall], [false, null]);
ok(r.result.includes('감시 훅'));
// Claude가 명령을 바꿔 실행하면(허용 목록과 다르면) 그 결과는 안 씀
r = buildRollCall(list, [{ command: list[1].cmd + ' 2>&1', ok: true, denied: false, exitCode: 0, stdout: out.daily }], 1000, true);
eq(r.rollCall, null);

// 감시 훅: 허용 목록과 글자 그대로 같은 Bash만 허용, 나머지·오류는 거절
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mobinoye-guard-'));
const allow = path.join(dir, 'allow.json');
fs.writeFileSync(allow, JSON.stringify({ commands: [list[1].cmd] }));
const guard = (ev, file = allow) => {
  const p = spawnSync(process.execPath, [path.join(root, 'runner', 'guard.cjs'), file], { input: typeof ev === 'string' ? ev : JSON.stringify(ev), encoding: 'utf8' });
  if (p.status !== 0) return { code: p.status };
  return { code: 0, d: JSON.parse(p.stdout).hookSpecificOutput.permissionDecision };
};
eq(guard({ tool_name: 'Bash', tool_input: { command: list[1].cmd } }), { code: 0, d: 'allow' });
eq(guard({ tool_name: 'Bash', tool_input: { command: '  ' + list[1].cmd + '\n' } }), { code: 0, d: 'allow' });
for (const bad of [list[1].cmd + '; ls', list[1].cmd + ' && cat ~/.clasprc.json', list[1].cmd + ' > x', 'ls ~', list[2].cmd, `${CLI} stop_action`, '']) {
  eq(guard({ tool_name: 'Bash', tool_input: { command: bad } }).d, 'deny', bad);
}
eq(guard({ tool_name: 'Read', tool_input: { file_path: 'C:/Users/x/.clasprc.json' } }).d, 'deny');
eq(guard({ tool_name: 'Bash', tool_input: {} }).d, 'deny');
eq(guard({ tool_name: 'Bash', tool_input: { command: list[1].cmd } }, path.join(dir, '없음.json')).code, 2, '허용 목록이 없으면 막음');
eq(guard('이건 JSON 아님').code, 2, 'JSON이 아니면 막음');
eq(guard('"글자"').code, 2, '모양이 다르면 막음');
// 노동·명령창용 pattern 정책: 허용된 커넥터 명령만, 본문은 base64로 다시 씀
const pol = path.join(dir, 'pattern.json');
fs.writeFileSync(pol, JSON.stringify({ mode: 'pattern', cli: CLI, allow: ['get_items', 'execute_gathering', 'stop_action'] }));
const pg = (command, extra = {}) => {
  const p = spawnSync(process.execPath, [path.join(root, 'runner', 'guard.cjs'), pol], { input: JSON.stringify({ tool_name: 'Bash', tool_input: { command, ...extra } }), encoding: 'utf8' });
  if (p.status !== 0) return { code: p.status };
  const h = JSON.parse(p.stdout).hookSpecificOutput;
  return { d: h.permissionDecision, cmd: h.updatedInput && h.updatedInput.command };
};
const B = (s) => 'base64:' + Buffer.from(s, 'utf8').toString('base64');
eq(pg(CLI + ' stop_action'), { d: 'allow', cmd: CLI + ' stop_action' });
eq(pg(CLI + ' get_items ' + B('{"name":"통나무"}')), { d: 'allow', cmd: CLI + ' get_items ' + B('{"name":"통나무"}') });
eq(pg(CLI + " get_items '{\"name\":\"통나무\"}'"), { d: 'allow', cmd: CLI + ' get_items ' + B('{"name":"통나무"}') }, '작은따옴표 본문 → base64');
eq(pg(CLI + ' get_items "통나무"'), { d: 'allow', cmd: CLI + ' get_items ' + B('통나무') });
eq(pg(CLI + ' get_items 통나무'), { d: 'allow', cmd: CLI + ' get_items ' + B('통나무') });
for (const bad of [
  CLI + ' write_chat ' + B('안녕'), CLI + ' play_music_score x', CLI + ' get_items; ls', CLI + ' get_items x; rm -rf ~',
  CLI + " get_items 'a' ; ls", CLI + ' get_items "$(cat ~/.clasprc.json)"', CLI + ' get_items `ls`', CLI + ' get_items a | sh',
  CLI + ' get_items a > ~/x', CLI + ' get_items a\nls', 'cd / && ' + CLI + ' stop_action', '"' + CLI + '" stop_action', CLI + 'x stop_action',
  'ls', '/c/Windows/System32/cmd.exe /c dir',
]) eq(pg(bad).d, 'deny', bad);
eq(pg(CLI + ' stop_action', { run_in_background: true }).d, 'deny', '백그라운드');
fs.rmSync(dir, { recursive: true, force: true });

// ---------- 3단계: 지시별 작업 ----------
// 정책: 채팅·연주는 어떤 작업에서도 안 됨, 수거·채집은 필요한 명령만
for (const k of Object.keys(POLICY)) {
  ok(!POLICY[k].allow.includes('write_chat'), k + ' 채팅 금지');
  ok(!POLICY[k].allow.some((x) => /music|instrument|play/.test(x)), k + ' 연주 금지');
}
const cmdOf = (k, name, body) => decide({ tool_name: 'Bash', tool_input: { command: CLI + ' ' + name + (body ? ' ' + body : '') } }, POLICY[k]).ok;
eq(cmdOf('수거', 'complete_altering_work', 'base64:e30='), true);
eq(cmdOf('수거', 'execute_crafting', 'base64:e30='), false, '수거에서 제작 금지');
eq(cmdOf('채집', 'execute_gathering', 'base64:e30='), true);
eq(cmdOf('채집', 'execute_altering', 'base64:e30='), false, '채집에서 가공 금지');
eq(cmdOf('노동', 'execute_crafting', 'base64:e30='), true);
eq(cmdOf('자유', 'get_my_info'), true);
eq(decide({ tool_name: 'Read', tool_input: { file_path: 'C:/x' } }, POLICY.노동).ok, false, 'Read 금지');
eq(decide({ tool_name: 'Bash', tool_input: { command: STOP_COMMANDS[0] } }, { mode: 'exact', commands: STOP_COMMANDS }).ok, true);

// Claude 글에서 태그 줄 뽑기(마크다운 꾸밈 허용)
eq(tagLines('진행: 경갑 12/30\n- **메모: 장갑Z +298**\n**요약:** 끝\n> 메모：a\n메모 없음', '메모'), ['장갑Z +298', 'a']);
eq(tagLines('**진행:** 경갑 제작 3/10', '진행'), ['경갑 제작 3/10']);
eq(summaryOf('작업함\n요약: 경갑 30개'), '경갑 30개');
eq(summaryOf('그냥 끝났어요'), '그냥 끝났어요');

// 연결 상태
eq(connectorFromCalls([{ exitCode: 0, stdout: '{"status":"accepted"}' }], true), { connector: '정상', fail: null });
eq(connectorFromCalls([{ exitCode: 0, stdout: esc({ status: 'blocked', error: 'continuous_run_limit' }) }], true).connector, '팝업');
eq(connectorFromCalls([{ exitCode: 5, stdout: '{"pipe":"disconnected","reason":"game_off"}' }], true).connector, '로그아웃');
eq(connectorFromCalls([{ exitCode: 5, stdout: '{"pipe":"disconnected","reason":"game_off"}' }], false).connector, '끊김');
eq(connectorFromCalls([{ exitCode: 5, stdout: '{"reason":"option_off"}' }], true).connector, '끊김');
eq(connectorFromCalls([{ exitCode: 0, denied: true, stdout: 'blocked' }], true), { connector: null, fail: null }, '거절된 호출은 안 셈');

// 작업 전후 재료 읽기
const snapList = snapshotCommands(S);
eq(snapList.map((x) => x.key), ['items0', 'items1', 'currencies']);
const snapCalls = [
  { command: snapList[0].cmd, exitCode: 0, stdout: esc([{ DisplayName: '생가죽', Count: 3, Location: 'inventory' }, { DisplayName: '상급 생가죽', Count: 11, Location: 'inventory' }, { DisplayName: '상급 생가죽', Count: 2, Location: 'account_storage' }]) },
  { command: snapList[1].cmd, exitCode: 0, stdout: esc([{ DisplayName: '통나무', Count: 50, Location: 'inventory' }]) },
  { command: snapList[2].cmd, exitCode: 0, stdout: esc([{ DisplayName: '골드', Amount: 1234 }]) },
];
eq(parseSnapshot(snapList, snapCalls), { items: { 생가죽: 3, '상급 생가죽': 13, 통나무: 50 }, bag: { 생가죽: 3, '상급 생가죽': 11, 통나무: 50 }, gold: 1234, bagPct: null });

// 교환 준비: 검색어·가방 개수·표·요약
eq(prepNames({ names: ['야채볶음', ' 통나무 ', 3, '야채볶음', ''] }), ['야채볶음', '통나무']);
eq(prepNames(null), []);
eq(itemQueries(S, ['야채볶음', '통나무']), ['생가죽', '야채볶음', '통나무'], '겹치는 이름은 한 번만');
const rcList = rollCallCommands(S, ['야채볶음']);
eq(rcList.map((x) => x.key), ['status', 'daily', 'weekly', 'growth', 'items0', 'items1', 'items2', 'currencies', 'inventory', 'altering']);
const snap2 = snapshotCommands(S, ['야채볶음']);
eq(snap2.map((x) => x.key), ['items0', 'items1', 'items2', 'currencies', 'inventory'], '준비물이 있으면 가방 무게도');
const snapCalls2 = [
  { command: snap2[0].cmd, exitCode: 0, stdout: esc([{ DisplayName: '생가죽', Count: 3, Location: 'inventory' }]) },
  { command: snap2[1].cmd, exitCode: 0, stdout: esc([{ DisplayName: '야채볶음', Count: 1, Location: 'inventory' }, { DisplayName: '야채볶음', Count: 9, Location: 'account_storage' }]) },
  { command: snap2[2].cmd, exitCode: 0, stdout: esc([{ DisplayName: '통나무', Count: 7, Location: 'inventory' }]) },
  { command: snap2[3].cmd, exitCode: 0, stdout: esc([{ DisplayName: '골드', Amount: 5 }]) },
  { command: snap2[4].cmd, exitCode: 0, stdout: '{"CurrentInventoryWeightAsDecimal":920,"MaxInventoryWeightAsDecimal":1000}' },
];
const sn2 = parseSnapshot(snap2, snapCalls2);
eq(sn2.bag, { 생가죽: 3, 야채볶음: 1, 통나무: 7 });
eq(sn2.items.야채볶음, 10);
eq(sn2.bagPct, 92);
eq(parseSnapshot(snap2, snapCalls2.slice(0, 4)).bagPct, null, '가방 무게는 못 읽어도 됨');
const prep = { names: ['야채볶음', '통나무'], need: [{ name: '야채볶음', need: 2 }, { name: '통나무', need: 110 }, { name: '빈값', need: 0 }] };
eq(prepRows(prep, sn2.bag), [{ name: '야채볶음', need: 2, bag: 1, short: 1 }, { name: '통나무', need: 110, bag: 7, short: 103 }]);
eq(prepRows(prep, null), null);
eq(preparedText(prep, { bag: { 야채볶음: 0, 통나무: 7 } }, { bag: { 야채볶음: 2, 통나무: 47 } }), '야채볶음 2, 통나무 40');
eq(preparedText(prep, { bag: { 통나무: 9 } }, { bag: { 통나무: 7 } }), '', '줄어든 건 안 셈');
eq(preparedText(prep, null, { bag: {} }), '');
eq(sumItems([{ DisplayName: 'a', Count: 1, Location: 'inventory' }, { DisplayName: 'a', Count: 1, Location: 'inventory' }, { DisplayName: 'a', Count: 4, Location: 'character_storage' }]), { items: { a: 5 }, bag: { a: 1 } }, '같은 (이름, 위치)는 한 번');
eq(tagLines('대기: 5\n직접요리: 사과 수플레', '대기'), ['5']);
eq(toastForResult({ kind: '준비', id: 'x' }, '완료', '끝').title, '교환 준비 끝');
eq(parseSnapshot(snapList, snapCalls.slice(0, 2)), null, '하나라도 못 읽으면 null');
eq(parseSnapshot(snapList, [snapCalls[0], { ...snapCalls[1], exitCode: 1 }, snapCalls[2]]), null);

// ---------- 노동 할 일 목록 (lib/plan.mjs) ----------
const dec = (cmd) => {
  const m = cmd.match(/ base64:(\S+)$/);
  return m ? Buffer.from(m[1], 'base64').toString('utf8') : null;
};
eq(connectorCmd('get_items'), `${CLI} get_items`);
eq(dec(connectorCmd('get_craftable_items', '야채볶음')), '야채볶음', '문자열 본문은 그대로');
eq(JSON.parse(dec(connectorCmd('execute_crafting', { displayName: '야채볶음', craftCount: 2 }))), { displayName: '야채볶음', craftCount: 2 });
ok(/^[\x20-\x7e]+$/.test(connectorCmd('execute_gathering', { displayName: '통나무' })), '한글 없이 ASCII만');

const rl = planReadCommands({ withGather: true, craftNames: ['야채볶음', '야채볶음'], useNames: ['통나무'] });
eq(rl.map((x) => x.key), ['items', 'works', 'alter', 'info', 'currencies', 'daily', 'weekly', 'growth', 'gather', 'craft:야채볶음', 'uses:통나무']);
eq(planReadCommands({ withMissions: false }).map((x) => x.key), ['items', 'works', 'alter', 'info', 'currencies'], '미션은 가끔만');
eq(planReadCommands().length, 8, '기본은 8개(미션·성장 가이드 포함)');
const bashEv = (command) => ({ tool_name: 'Bash', tool_input: { command } });
ok(rl.every((x) => decide(bashEv(x.cmd), { mode: 'exact', commands: rl.map((y) => y.cmd) }).ok), '읽기 명령은 그대로 허용');
ok(!decide(bashEv(connectorCmd('execute_gathering', { displayName: '통나무' })), { mode: 'exact', commands: rl.map((y) => y.cmd) }).ok, '목록에 없는 명령은 거절');

// 가짜 게임 상태
const G = {
  items: [
    { DisplayName: '통나무', Count: 5, Location: 'inventory', Category: 'Material' },
    { DisplayName: '통나무', Count: 500, Location: 'account_storage', Category: 'Material' },
    { DisplayName: '감자', Count: 30, Location: 'inventory', Category: 'Material' },
    { DisplayName: '양파', Count: 3, Location: 'inventory', Category: 'Material' },
    { DisplayName: '양털', Count: 50, Location: 'inventory', Category: 'Material' },
    { DisplayName: '철 광석', Count: 2, Location: 'inventory', Category: 'Material' },
    { DisplayName: '야채볶음', Count: 1, Location: 'inventory', Category: 'Food' },
    { DisplayName: '목재', Count: 4, Location: 'inventory', Category: 'Material' },
  ],
  works: { completedCount: 1, works: [{ DisplayName: '목재', FacilityName: '목재 가공 시설', State: 'Completed', IsCompleted: true, RemainingSeconds: 0 }] },
  alter: { items: [
    { DisplayName: '목재', Alterable: true, ProducedPerWork: 5 },
    { DisplayName: '상급 목재', Alterable: false, ProducedPerWork: 1, Reason: 'not_enough_ingredient', MissingIngredients: [{ DisplayName: '목재', Required: 10, Owned: 4 }] },
    { DisplayName: '특급 목재', Alterable: false, ProducedPerWork: 1, Reason: 'insufficient_facility_level' },
    { DisplayName: '강철괴', Alterable: false, ProducedPerWork: 3, Reason: 'queue_full' },
  ] },
  info: { LivingSkills: [
    { DisplayName: '대장 기술', Level: 18, Exp: 50, MaxExp: 100 },
    { DisplayName: '요리', Level: 18, Exp: 10, MaxExp: 100 },
    { DisplayName: '연금술', Level: 10, Exp: null, MaxExp: null },
    { DisplayName: '일상 채집', Level: 5, Exp: 0, MaxExp: 100 },
    { DisplayName: '나무 베기', Level: 30, Exp: 0, MaxExp: 100 },
  ], Vitals: { InventoryWeightCurrent: 920, InventoryWeightMax: 1000, SatietyRatio: 0 } },
  daily: [{ Title: '재료 채집', Description: '재료 아이템 3회 채집', CurrentCount: 1, GoalCount: 3, IsCompleted: false }, { Title: '던전', Description: '던전 1회 클리어', CurrentCount: 0, GoalCount: 1, IsCompleted: false }],
  weekly: [],
  growth: { Contents: [{ Target: '레이드', DayType: 'Weekly', IsUnlocked: true, IsCompleted: true, RemainingCount: 0 }] },
  currencies: [{ DisplayName: '골드', Amount: 1234 }],
  gather: { items: [{ DisplayName: '통나무', ToolOk: true }, { DisplayName: '감자', ToolOk: true }, { DisplayName: '양파', ToolOk: true }, { DisplayName: '양털', ToolOk: true }, { DisplayName: '철 광석', ToolOk: false }, { DisplayName: '농어', ToolOk: true }] },
  'craft:야채볶음': { craftingUnlocked: true, items: [{ DisplayName: '야채볶음', Craftable: true, ProducedPerCraft: 1, Ingredients: [{ DisplayName: '감자', Required: 8, Owned: 30 }, { DisplayName: '양파', Required: 3, Owned: 3 }] }] },
};
const gl = planReadCommands({ withGather: true, craftNames: ['야채볶음'] });
const gCalls = gl.map((x) => ({ command: x.cmd, exitCode: 0, stdout: esc(G[x.key]) }));
const rd = parseRead(gl, gCalls);
eq(rd.ok, true);
eq(rd.problems, []);
eq(rd.bag.통나무, 5, '가방 개수만(창고는 없는 셈)');
eq(rd.items.통나무, 505);
eq(rd.cats.야채볶음, 'Food');
eq(rd.gold, 1234);
eq(rd.bagPct, 92);
eq(rd.completed, [{ facility: '목재 가공 시설', name: '목재' }], '받기는 완료된 가공품 이름으로');
eq(completedPicks([
  { name: '상급 옷감', facility: '옷감', done: true }, { name: '상급 옷감', facility: '옷감', done: false },
  { name: '옷감+', facility: '옷감', done: true }, { name: '밀가루', facility: '식재료', done: true },
]), [{ facility: '옷감', name: '옷감+' }, { facility: '식재료', name: '밀가루' }], '아직 진행 중인 이름은 피함');
eq(parseRead(planReadCommands({ withMissions: false }), []).missions, null, '미션을 안 읽으면 null');
eq(rd.missions.length, 2);
eq(rd.skills.find((x) => x.name === '연금술').ratio, null, '만렙은 비율 없음');
eq(rd.craft.야채볶음[0].inputs, [{ name: '감자', qty: 8 }, { name: '양파', qty: 3 }]);
eq(snapshotOf(rd, ['통나무', '생가죽'], 7), { items: { 통나무: 505, 생가죽: 0 }, bag: { 통나무: 5, 생가죽: 0 }, gold: 1234, bagPct: 92, at: 7 }, '기록용은 필요한 이름만');
const bad = parseRead(gl, gCalls.map((c, i) => (i === 0 ? { ...c, exitCode: 5, stdout: '' } : c)));
eq(bad.ok, false, '가방을 못 읽으면 ok=false');
ok(bad.problems.includes('items'));
eq(parseRead(gl, gCalls.map((c, i) => (i === 3 ? { ...c, stdout: '{"status":"blocked","error":"continuous_run_limit"}' } : c))).ok, false, '팝업 응답은 못 읽은 것');
eq(parseRead(gl, gCalls.map((c) => ({ ...c, stdout: JSON.stringify({ status: 'ok', body: JSON.parse(c.stdout) }) }))).bag.감자, 30, '{status, body} 모양도 읽음');

// 레벨업 순서: 만렙·연금술 빼고, 일상 채집은 다른 스킬이 더 높을 때까지 미룸
eq(skillOrder(rd.skills).map((x) => x.name), ['일상 채집', '요리', '대장 기술', '나무 베기'], '나머지가 모두 더 높으면 일상 채집도');
eq(skillOrder([{ name: '일상 채집', level: 5, ratio: 0 }, { name: '요리', level: 3, ratio: 0 }]).map((x) => x.name), ['요리'], '일상 채집이 더 높으면 미룸');

const ST = {
  laborBagMax: 100, // 고정 가방(92%)으로 다른 규칙을 보려고: 가방 기준은 따로 시험
  laborRecipes: [
    { name: '야채볶음', how: '요리', makes: 1, variant: null, inputs: [{ name: '감자', qty: 8 }, { name: '양파', qty: 3 }] },
    { name: '호박 수프', how: '직접', makes: 1, variant: null, inputs: [] },
    { name: '통나무', how: '채집', makes: 1, variant: null, inputs: [] },
  ],
  laborBase: [{ name: '통나무', min: 20, max: 40 }, { name: '양털', min: 20, max: 40 }, { name: '철 광석', min: 20, max: 40 }],
  laborLate: [{ name: '상급 목재', target: 20 }, { name: '특급 목재', target: 20 }],
  laborLevel: DEFAULT_LEVEL,
};
const NEED = [{ name: '야채볶음', need: 3 }, { name: '호박 수프', need: 2 }, { name: '통나무', need: 30 }, { name: '수수께끼', need: 1 }];
const plan = buildPlan({ read: rd, settings: ST, need: NEED, gatherable: rd.gather, now: 1000 });
const keys = plan.lines.map((l) => l.key);
eq(plan.lines[0].key, 'collect:목재 가공 시설', '① 끝난 가공품 받기가 맨 앞');
eq(plan.lines[0].step, 1);
eq(JSON.parse(dec(plan.lines[0].cmd)), { displayName: '목재' }, '시설 이름이 아니라 가공품 이름');
ok(plan.lines.findIndex((l) => l.kind === 'alter') < plan.lines.findIndex((l) => l.kind === 'gather'), '가공 넣기는 채집보다 앞');
eq(plan.lines.filter((l) => l.key === 'alter:목재').length, 1, '상급 목재 재료(목재 부족) → 목재 가공: 재료를 몰라서 1번만(가방 차이로 확인)');
eq(plan.lines.find((l) => l.key === 'alter:목재').verify, true, '확인용 표시');
eq(plan.lines.find((l) => l.key === 'alter:목재').step, 6, '⑥ 후반 재료를 위한 가공');
ok(!keys.includes('alter:특급 목재'), '시설 레벨 부족은 안 넣음');
eq(plan.blocks, [{ key: 'alter:특급 목재', reason: '시설 레벨 부족' }]);
ok(plan.notes.includes('강철괴: 가공 자리 없음') || !keys.includes('alter:강철괴'));
// ② 미션: 채집 미션 → 기본 재료 하나(철 광석은 도구 없음이라 빼고, 통나무가 비율 가장 낮음)
const mission = plan.lines.find((l) => l.step === 2);
eq(mission.key, 'gather:통나무');
ok(mission.text.includes('미션: 재료 채집 1/3'));
// ③ 교환: 야채볶음 부족 2 → 감자 8×2 OK, 양파 3×2 중 3개뿐 → 양파 채집 먼저, 요리는 다음에
ok(keys.includes('gather:양파'), '재료 부족 → 그 재료 채집을 끼워 넣음');
ok(!keys.includes('craft:야채볶음'), '재료가 모자라면 이번엔 요리 안 함');
eq(plan.lines.find((l) => l.key === 'gather:양파').step, 3);
eq(plan.manual, ['호박 수프'], '직접 요리 필요');
eq(plan.buy, [], '직접 구할 것');
const planBuy = buildPlan({ read: { ...rd, completed: [], missions: [] }, settings: { ...ST, laborRecipes: [...ST.laborRecipes, { name: '연금술 부스러기', how: '직접', makes: 1, variant: null, inputs: [] }] }, need: [{ name: '연금술 부스러기', need: 3 }], now: 1000 });
eq([planBuy.manual, planBuy.buy], [[], ['연금술 부스러기']], '요리가 아니면 직접 구할 것');
eq(plan.unknown, ['수수께끼'], '제작표에 없는 건 찾아보기 대상');
// ④ 기본 재료: 통나무(가방 5 < 최소 20)는 이미 미션 줄로 들어감 → 중복 없음
eq(keys.filter((k) => k === 'gather:통나무').length, 1, '같은 줄은 한 번만');
// ⑥ 레벨업: 요리(18, 10%)가 가장 낮음 → 야채볶음 2개 요리인데 양파가 교환 몫으로 잡혀 있어 못 씀 → 양파 채집은 이미 있음 → 다음 스킬(대장 기술: 숏소드 레시피 없음)
ok(plan.lines.every((l) => l.cmd.startsWith(CLI + ' ')), '모두 커넥터 명령');

// 재료가 넉넉하면 요리 줄: 양파가 충분할 때
const rd2 = { ...rd, completed: [], missions: [], bag: { ...rd.bag, 양파: 30 } };
const plan2 = buildPlan({ read: rd2, settings: ST, need: [{ name: '야채볶음', need: 3 }], gatherable: rd.gather, now: 1000 });
const cook = plan2.lines.find((l) => l.key === 'craft:야채볶음');
eq(cook.text, '야채볶음 2개 요리');
eq(cook.step, 3);
eq(JSON.parse(dec(cook.cmd)), { displayName: '야채볶음', craftCount: 2 });
// 요리는 레벨업 안 함(12-18: 레벨업은 제작 스킬 6개만, 요리·물약은 목표로 오름) → 야채볶음은 교환 몫 한 줄만
eq(plan2.lines.filter((l) => l.key === 'craft:야채볶음').length, 1, '교환 요리 한 줄');
ok(!plan2.lines.some((l) => l.step === 4 && l.skill === '요리'), '요리 레벨업 줄 없음');

// 레벨업 규칙: 먼저 할 스킬(기본 중갑·경갑) → 레벨 낮은 순. 재료가 없으면 넘어가지 않고 재료부터(교환용 몫은 따로 더 만듦).
// 같은 레벨업 제작은 연달아 3번까지. 레벨업 줄에는 '(레벨업: 스킬 LvN)', 그 재료 줄에는 '(레벨업 재료: 스킬)'
const SK = [{ name: '요리', level: 3, ratio: 0.1 }, { name: '중갑 제작', level: 10, ratio: 0.2 }, { name: '경갑 제작', level: 12, ratio: 0.5 }];
eq(skillOrder(SK, levelFirst({})).map((x) => x.name), ['중갑 제작', '경갑 제작', '요리'], '설정이 없으면 중갑·경갑 먼저');
eq(skillOrder(SK, levelFirst({ laborLevelFirst: '경갑 제작' })).map((x) => x.name), ['경갑 제작', '요리', '중갑 제작'], '설정 순서 다음은 레벨 낮은 순');
eq(skillOrder(SK, levelFirst({ laborLevelFirst: '' })).map((x) => x.name), ['요리', '중갑 제작', '경갑 제작'], '빈 글이면 레벨 낮은 순만');
eq(levelFirst({ laborLevelFirst: ' 중갑 제작 ,경갑 제작，중갑 제작\n' }), ['중갑 제작', '경갑 제작'], '쉼표·줄바꿈, 같은 이름은 한 번');
eq(levelFirst({ laborLevelFirst: '없음' }), [], "'없음'이면 먼저 할 스킬 없음");
eq(skillOrder([{ name: '중갑 제작', level: 50, ratio: null }, ...SK.slice(0, 1)], ['중갑 제작']).map((x) => x.name), ['요리'], '만렙이면 먼저 할 스킬이어도 뺌');
// 시즌3(12-18) 생활 만렙 40: 30을 넘어도 경험치(MaxExp)가 있으면 그대로 레벨업 대상. 만렙은 커넥터가 MaxExp를 빼서 알 수 있음
{
  const lv = parseRead([{ key: 'info', cmd: 'x' }], [{ command: 'x', exitCode: 0, ok: true, stdout: JSON.stringify({ LivingSkills: [
    { DisplayName: '약초 채집', Level: 31, Exp: 9009, MaxExp: 26960 }, { DisplayName: '나무 베기', Level: 40 }, { DisplayName: '요리', Level: 25, Exp: 1, MaxExp: 15925 },
  ] }) }]).skills;
  eq(lv.map((x) => [x.name, x.ratio === null]), [['약초 채집', false], ['나무 베기', true], ['요리', false]], '31레벨도 비율 있음, 만렙(40)만 없음');
  eq(skillOrder(lv, []).map((x) => x.name), ['요리', '약초 채집'], '31~39레벨도 레벨업 순서에 들어감');
}
const tgL = readTargets(ST, [], SK);
ok(tgL.craftNames.includes('사슬 갑옷 장갑S') && tgL.craftNames.includes('가죽 갑옷 장갑S'), '먼저 할 스킬 레시피는 늘 봄');
ok(!tgL.craftNames.includes('야채볶음'), '요리는 레벨업 안 함(12-18: 제작 스킬 6개만)이라 레벨업 표 요리는 안 찾음');
const ARMOR = { name: '사슬 갑옷 장갑S', variant: null, ok: false, reason: 'not_enough_ingredient', makes: 1, inputs: [{ name: '합금강괴', qty: 2 }, { name: '가죽', qty: 1 }] };
const rdL = {
  ...rd2, skills: SK, completed: [], missions: [],
  bag: { ...rd2.bag, 합금강괴: 0, 가죽: 3, 강철괴: 12, 철괴: 30, 감자: 40, 양파: 30 },
  alter: [{ name: '합금강괴', ok: true, makes: 3, reason: '', missing: [] }, { name: '강철괴', ok: true, makes: 3, reason: '', missing: [] }],
  uses: { 강철괴: ['합금강괴'] },
  craft: { ...rd2.craft, '사슬 갑옷 장갑S': [ARMOR] },
};
// 합금강괴가 없고, 합금강괴 가공은 교환용 강철괴(10개)를 쓸 수 있음 → 요리로 넘어가지 않고 강철괴를 따로 더 만듦(교환 10 + 여유 30 − 12 = 28개)
const pL = buildPlan({ read: rdL, settings: ST, need: [{ name: '강철괴', need: 10 }], gatherable: rd.gather, now: 1000 });
eq(pL.lines.filter((l) => l.key === 'alter:강철괴').length, 1, '강철괴: 재료(기본값)를 확인하기 전이라 1번만');
eq(pL.lines.find((l) => l.key === 'alter:강철괴').text, '강철괴 가공 넣기 (레벨업 재료: 중갑 제작)');
eq(pL.lines.find((l) => l.key === 'alter:강철괴').step, 4);
eq(pL.lines.filter((l) => l.key === 'alter:강철괴').every((l) => l.verify), true, '기본값 재료(철괴 3)는 확인 전이라 확인용 표시');
ok(!pL.lines.some((l) => l.key === 'alter:합금강괴'), '교환용 몫이 모자라는 동안 합금강괴 가공은 안 함');
ok(!pL.lines.some((l) => l.key === 'craft:야채볶음'), '재료가 없다고 요리로 넘어가지 않음');
ok(pL.notes.includes('합금강괴: 강철괴는 교환용이라 강철괴부터 따로 더 만들어요'));
eq(pL.levelWhy, ['경갑 제작(가죽 갑옷 장갑S): 가죽 갑옷 장갑S: 재료를 몰라요(제작표)'], '먼저 할 스킬은 둘 다 해 봄(경갑은 레시피를 몰라 못 함)');
// 재료가 있으면 레벨업 제작, 줄에 이유
const bagOk = { ...rdL.bag, 합금강괴: 6 };
const pL2 = buildPlan({ read: { ...rdL, bag: bagOk }, settings: ST, need: [], gatherable: rd.gather, now: 1000 });
const armor = pL2.lines.find((l) => l.key === 'craft:사슬 갑옷 장갑S');
eq(armor.text, '사슬 갑옷 장갑S 3개 제작 (레벨업: 중갑 제작 Lv10)');
eq([armor.levelUp, armor.step], [true, 4]);
// 같은 레벨업 제작을 연달아 3번 했으면 다음 스킬(경갑은 레시피를 몰라서 못 함, 요리는 레벨업 안 함 → 이번엔 쉼)
const A3 = ['craft:사슬 갑옷 장갑S', 'craft:사슬 갑옷 장갑S', 'craft:사슬 갑옷 장갑S'];
const pL3 = buildPlan({ read: { ...rdL, bag: bagOk }, settings: ST, need: [], gatherable: rd.gather, now: 1000, levelLog: A3 });
ok(!pL3.lines.some((l) => l.key === 'craft:사슬 갑옷 장갑S'), '같은 레벨업 제작은 연달아 3번까지');
ok(!pL3.lines.some((l) => l.levelUp), '요리 레벨업 줄 없음(제작 스킬 6개만)');
eq(pL3.levelSkipped, true);
eq(pL3.levelWhy, ['중갑 제작(사슬 갑옷 장갑S): 연달아 3번 해서 이번엔 다른 스킬', '경갑 제작(가죽 갑옷 장갑S): 가죽 갑옷 장갑S: 재료를 몰라요(제작표)'], '못 한 이유를 기록');
const pL6 = buildPlan({ read: { ...rdL, bag: bagOk }, settings: ST, need: [], now: 1000, blocked: { 'craft:사슬 갑옷 장갑S': { until: 2000 } } });
eq(pL6.levelWhy[0], '중갑 제작(사슬 갑옷 장갑S): 사슬 갑옷 장갑S: 막혀서 쉬는 중', '막힌 일도 이유로');
ok(buildPlan({ read: { ...rdL, bag: bagOk }, settings: ST, need: [], now: 1000, levelLog: A3.slice(1) }).lines.some((l) => l.key === 'craft:사슬 갑옷 장갑S'), '2번까지는 계속');
ok(buildPlan({ read: { ...rdL, bag: bagOk }, settings: ST, need: [], now: 1000, levelLog: [...A3, ''] }).lines.some((l) => l.key === 'craft:사슬 갑옷 장갑S'), '한 번 쉬었으면 다시');
const pL5 = buildPlan({ read: { ...rdL, skills: [SK[1]], bag: bagOk }, settings: ST, need: [], now: 1000, levelLog: A3 });
eq([pL5.levelSkipped, pL5.lines.some((l) => l.levelUp)], [true, false], '다른 레벨업이 없으면 이번엔 쉬고 다음엔 다시');
// 가공 목록 이름이 '철괴(철 광석)'처럼 괄호가 붙거나 띄어쓰기가 달라도('철 괴') 찾는다
const IRON = [
  { name: '철괴(광석)', ok: false, makes: 1, reason: 'not_enough_ingredient', missing: [{ name: '광석', req: 20, own: 0 }] },
  { name: '철괴(철 광석)', ok: false, makes: 1, reason: 'not_enough_ingredient', missing: [{ name: '철 광석', req: 10, own: 6 }] },
  { name: '강철괴', ok: false, makes: 1, reason: 'not_enough_ingredient', missing: [{ name: '철 괴', req: 3, own: 1 }] },
];
const SWORD = { name: '숏소드', variant: null, ok: false, reason: 'not_enough_ingredient', makes: 1, inputs: [{ name: '철괴', qty: 3 }, { name: '통나무', qty: 1 }] };
const rdI = { ...rd2, skills: [{ name: '대장 기술', level: 5, ratio: 0.1 }], completed: [], missions: [], alter: IRON, uses: {},
  bag: { ...rd2.bag, 철괴: 1, '철 광석': 25, 통나무: 50 }, craft: { 숏소드: [SWORD] } }; // 철 광석은 기본 재료 최소(20) 위
const gI = rd.gather.map((g) => (g.name === '철 광석' ? { ...g, toolOk: true } : g)); // 이 시험에선 곡괭이 있음
const pI = buildPlan({ read: rdI, settings: ST, need: [], gatherable: gI, now: 1000 });
const iron = pI.lines.find((l) => l.key === 'gather:철 광석');
ok(iron, '철괴 → 철괴(철 광석)의 모자란 재료(철 광석)부터 채집');
eq(iron && iron.text, '철 광석 채집 (레벨업 재료: 대장 기술)');
eq(pI.levelWhy, [], '숏소드는 재료부터 하니 넘어가지 않음');
const pI2 = buildPlan({ read: { ...rdI, alter: [IRON[0], { ...IRON[1], ok: true, reason: '', missing: [] }, IRON[2]] }, settings: ST, need: [], gatherable: gI, now: 1000 });
const bar = pI2.lines.find((l) => l.kind === 'alter');
eq([bar.key, bar.text], ['alter:철괴(철 광석)', '철괴(철 광석) 가공 넣기 (레벨업 재료: 대장 기술)'], '넣을 수 있는 쪽을 정확한 이름으로');
eq(JSON.parse(dec(bar.cmd)), { displayName: '철괴(철 광석)' });
// 강철괴의 모자란 재료 '철 괴'는 가방의 '철괴'로 셈(3 − 1 = 2개 부족 → 철괴 가공). 레벨업이 먼저 칸을 쓰지 않게 스킬은 비움
const pI3 = buildPlan({ read: { ...rdI, skills: [], alter: [IRON[0], { ...IRON[1], ok: true, reason: '', missing: [] }, IRON[2]] }, settings: ST, need: [{ name: '강철괴', need: 1 }], gatherable: gI, now: 1000 });
eq(pI3.lines.filter((l) => l.key === 'alter:철괴(철 광석)' && l.step === 3).length, 1, "철괴(철 광석) 재료는 기본값(확인 전)이라 1번");
const SHI = { alter: { '철괴(철 광석)': { inputs: [{ name: '철 광석', qty: 10 }], makes: 1, src: '확인', fac: '금속 가공 시설', sec: 30 } }, fac: {} };
const pI4 = buildPlan({ read: { ...rdI, skills: [], alter: [IRON[0], { ...IRON[1], ok: true, reason: '', missing: [] }, IRON[2]] }, settings: ST, need: [{ name: '강철괴', need: 1 }], gatherable: gI, now: 1000, shop: SHI });
eq(pI4.lines.filter((l) => l.key === 'alter:철괴(철 광석)' && l.step === 3).length, 2, "'철 괴' 2개 부족 → 철괴(철 광석) 2번(확인된 재료)");
// 가공 시간을 모르면 긴 것으로 봄(12-18): 레벨업 재료 시설(금속, 숏소드 사슬)엔 낮에 교환 가공을 안 넣음
const SHI0 = { alter: { '철괴(철 광석)': { ...SHI.alter['철괴(철 광석)'], sec: 0 } }, fac: {} };
const pI5 = buildPlan({ read: { ...rdI, alter: [IRON[0], { ...IRON[1], ok: true, reason: '', missing: [] }, IRON[2]] }, settings: ST, need: [{ name: '강철괴', need: 1 }], gatherable: gI, now: 1000, shop: SHI0 });
eq(pI5.lines.filter((l) => l.key === 'alter:철괴(철 광석)' && l.step === 3).length, 0, '시간 모르는 교환 가공은 레벨업 재료 시설에 안 넣음');
ok(pI5.notes.includes('철괴(철 광석): 가공 시간을 몰라 긴 가공으로 보고 낮엔 레벨업 재료 시설(금속 가공 시설)에 안 넣어요'), '이유');

// 설정을 비우면 레벨 낮은 순(요리는 레벨업 안 해서 다음인 중갑 제작)
eq(buildPlan({ read: { ...rdL, bag: bagOk }, settings: { ...ST, laborLevelFirst: '' }, need: [], now: 1000 }).lines.find((l) => l.levelUp).key, 'craft:사슬 갑옷 장갑S');

// 준비 모드: ①과 ③만
const plan3 = buildPlan({ read: rd, settings: ST, need: NEED, mode: '준비', gatherable: rd.gather, now: 1000 });
ok(plan3.lines.every((l) => l.step === 1 || l.step === 3), '준비는 받기 + 교환 부족분만');
ok(plan3.lines.some((l) => l.key === 'gather:통나무' && l.step === 3), '교환 부족분 통나무(30-5)');

// 막힌 일은 쉬는 동안 빠짐, 같은 재료 두 묶음 넘게 연달아 안 캠, 최대 보유량이면 안 캠
const plan4 = buildPlan({ read: rd2, settings: ST, need: [], gatherable: rd.gather, now: 1000, blocked: { 'craft:야채볶음': { until: 2000 } } });
ok(!plan4.lines.some((l) => l.key === 'craft:야채볶음'), '막힌 일은 쉼');
const plan5 = buildPlan({ read: { ...rd2, bag: { ...rd2.bag, 통나무: 5 } }, settings: ST, need: [], gatherable: rd.gather, now: 1000, gatherLog: [['통나무'], ['통나무']] });
ok(!plan5.lines.some((l) => l.key === 'gather:통나무'), '같은 재료 연달아 2묶음 넘게 안 캠');
const plan6 = buildPlan({ read: { ...rd2, bag: { ...rd2.bag, 통나무: 40 } }, settings: ST, need: [], gatherable: rd.gather, now: 1000 });
ok(!plan6.lines.some((l) => l.key === 'gather:통나무'), '최대 보유량이면 안 캠');
const plan7 = buildPlan({ read: { ...rd2, bag: { ...rd2.bag, 통나무: 40 } }, settings: ST, need: [{ name: '통나무', need: 60 }], gatherable: rd.gather, now: 1000 });
ok(plan7.lines.some((l) => l.key === 'gather:통나무' && l.step === 3), '교환에 필요하면 최대 보유량 넘어도 캠');
// 자동 낚시 중이면 먼저 멈춤
eq(buildPlan({ read: rd2, settings: ST, need: [], fishing: '농어', now: 1000 }).lines[0].kind, 'stop');
// 교환용 재료를 쓰는 가공은 여유가 있을 때만
const rd3 = { ...rd2, alter: [{ name: '상급 목재', ok: true, makes: 1, reason: '', missing: [] }], uses: { 목재: ['상급 목재'] } };
ok(!buildPlan({ read: rd3, settings: ST, need: [{ name: '목재', need: 3 }], now: 1000 }).lines.some((l) => l.key === 'alter:상급 목재'), '목재 4개(교환 3+여유30 미만)면 상급 목재 가공 안 함');
ok(buildPlan({ read: { ...rd3, bag: { ...rd3.bag, 목재: 40 } }, settings: ST, need: [{ name: '목재', need: 3 }], now: 1000 }).lines.some((l) => l.key === 'alter:상급 목재'), '여유가 있으면 가공');

// 같은 이름 가공이 여럿이면(22번 가·나, 33번) 이름으로 넣을 때 게임은 목록의 첫 항목을 넣는다(12-18 가방 차이 5건이 모두 첫 항목,
// 최상급 가죽은 둘째가 되는데도 7번 실패). 그래서 첫 항목 재료로 센다: 첫 항목이 모자라면 넣지 않고 그 재료부터
const rd5 = { ...rd2, alter: [
  { name: '은합금괴', ok: false, makes: 3, reason: 'not_enough_ingredient', missing: [{ name: '특수강괴', req: 5, own: 0 }] },
  { name: '은합금괴', ok: true, makes: 3, reason: '', missing: [] },
  { name: '특수강괴', ok: true, makes: 3, reason: '', missing: [] },
] };
const p5 = buildPlan({ read: rd5, settings: { ...ST, laborLate: [{ name: '은합금괴', target: 5 }] }, need: [], now: 1000 });
const p5a = p5.lines.filter((l) => l.key === 'alter:은합금괴');
eq(p5a.length, 0, '같은 이름 은합금괴: 첫 항목(특수강괴 5 모자람)이 들어가니 둘째가 되어도 안 넣음');
ok(p5.lines.some((l) => l.key === 'alter:특수강괴'), '첫 항목의 모자란 재료(특수강괴)부터 가공');
eq(p5.blocks.filter((b) => b.key === 'alter:은합금괴').length, 0, '막지 않음(재료만 모자람)');
// 첫 항목이 되면 넣는다: 처음 한 번은 가방 차이로 확인(verify, same=모양)하고 1번만
const p5b = buildPlan({ read: { ...rd5, alter: [rd5.alter[1], rd5.alter[0], rd5.alter[2]] }, settings: { ...ST, laborLate: [{ name: '은합금괴', target: 5 }] }, need: [], now: 1000 });
const p5ba = p5b.lines.filter((l) => l.key === 'alter:은합금괴');
eq(p5ba.length, 1, '첫 항목이 되면 1번(확인용)');
ok(p5ba[0].verify && p5ba[0].same === '3,3' && p5ba[0].makes === 3, '확인용 표시와 같은 이름 모양');
// 첫 항목의 모자란 재료가 시설에서 곧 들어오면 아무것도 안 넣음(다음 묶음에 받고 넣음)
const p5c = buildPlan({ read: { ...rd5, works: [{ name: '특수강괴', facility: '금속 가공 시설', done: false, state: 'InProgress', left: 60 }] }, settings: { ...ST, laborLate: [{ name: '은합금괴', target: 5 }] }, need: [], now: 1000, shop: { alter: { 특수강괴: { inputs: [{ name: '철괴', qty: 1 }], makes: 5, src: '확인', fac: '금속 가공 시설', sec: 60 } }, fac: {} } });
ok(!p5c.lines.some((l) => l.key === 'alter:은합금괴' || l.key === 'alter:특수강괴'), '곧 들어올 재료면 넣지 않음');
eq(defaultLate({ alter: rd5.alter }).map((x) => x.name), ['은합금괴', '특수강괴'], '후반 재료 기본값은 이름 하나씩');
eq(exactSpec({ lines: p5.lines.map((l) => l.cmd), reads: rl.map((x) => x.cmd) }).commands.slice(-1), [rl[rl.length - 1].cmd], '실행 뒤에 다음 묶음 읽기');

// 실행할 줄: 오래 걸리는 일 최대 2개, 낚시 뒤는 다음 묶음
const ex = execLines(plan.lines);
ok(ex.filter((l) => ['gather', 'craft', 'fish'].includes(l.kind)).length <= 2);
eq(execLines([{ kind: 'fish' }, { kind: 'gather' }]).length, 1, '자동 낚시 뒤는 미룸');
eq(execLines(Array.from({ length: 9 }, () => ({ kind: 'alter' }))).length, 9, '가공 넣기 수는 계획(시설 빈칸)에서 정함');
ok(exactPrompt(exactSpec({ lines: ex.map((l) => l.cmd) }).order).includes('mbny 1'));
ok(exactPrompt(exactSpec({ lines: ex.map((l) => l.cmd) }).order).includes('다른 명령이나 설명은 쓰지 마세요'));
ok(planText(plan).startsWith('① 목재 가공 시설 가공품 받기'));
eq(planText({ lines: [] }), '할 일이 없어요');
eq(planText({ lines: [{ step: 5, text: 'a 가공 넣기' }, { step: 5, text: 'a 가공 넣기' }, { step: 6, text: 'b 채집' }] }), '⑤ a 가공 넣기 ×2 / ⑥ b 채집', '같은 줄은 ×N');
// 같은 가공을 여러 후반 재료가 원하면 시설 빈칸만큼(칸 수를 '가득 참'으로 확인 전이면 1칸 더 넣어 봄)
const rd4 = { ...rd2, alter: [{ name: '은합금괴', ok: true, makes: 1, reason: '', missing: [] }, { name: '특급 A', ok: false, makes: 1, reason: 'not_enough_ingredient', missing: [{ name: '은합금괴', req: 10, own: 0 }] }, { name: '특급 B', ok: false, makes: 1, reason: 'not_enough_ingredient', missing: [{ name: '은합금괴', req: 10, own: 0 }] }] };
const SHOP4 = { alter: { 은합금괴: { inputs: [{ name: '특수강괴', qty: 1 }], makes: 1, src: '확인', fac: '금속 가공 시설' } }, fac: {} };
const ST4 = { ...ST, laborLate: [{ name: '특급 A', target: 5 }, { name: '특급 B', target: 5 }] };
const rd4b = { ...rd4, bag: { ...rd4.bag, 특수강괴: 100 } };
const p4 = buildPlan({ read: rd4b, settings: ST4, need: [], now: 1000, shop: SHOP4 });
eq(p4.lines.filter((l) => l.key === 'alter:은합금괴').length, 8, '빈 시설: 7칸 + 칸 수 확인용 1칸');
ok(p4.notes.includes('은합금괴: 가공 자리 없음(금속 가공 시설 7칸)'), '빈칸이 없으면 이유');
eq(p4.lines.find((l) => l.key === 'alter:은합금괴').fac, '금속 가공 시설');
eq(buildPlan({ read: rd4b, settings: ST4, need: [], now: 1000, shop: { ...SHOP4, fac: { '금속 가공 시설': { slots: 8, src: '가득' } } } }).lines.filter((l) => l.key === 'alter:은합금괴').length, 8, '가득 참으로 확인한 칸 수면 그만큼만');
eq(buildPlan({ read: rd4b, settings: ST4, need: [], now: 1000, shop: { alter: { 은합금괴: { ...SHOP4.alter.은합금괴, fac: '' } }, fac: {} } }).lines.filter((l) => l.key === 'alter:은합금괴').length, 1, '시설을 모르면 1번(넣어 보고 시설을 배움)');
eq(buildPlan({ read: rd4, settings: ST4, need: [], now: 1000 }).lines.filter((l) => l.key === 'alter:은합금괴').length, 1, '재료·시설을 모르면 1번(확인용)');

// ---------- 공방표(lib/workshop.mjs): 가공 재료·시설·시간·칸 수를 배움 ----------
{
  const sh = emptyShop();
  eq(alterKnown(sh, '강철괴'), { tried: 0, fac: '', sec: 0, inputs: [{ name: '철괴', qty: 3 }], makes: 3, src: '기본값' }, '기본값(확인 전)');
  eq(alterKnown(sh, '철괴(철 광석)').inputs, [{ name: '철 광석', qty: 10 }]);
  eq(alterKnown(sh, '목재').src, '', '모르면 빈 재료');
  // 가공 목록의 모자란 재료로 배움(일부만 앎). 같은 이름이 여럿이면 계획과 같은 순서로 고른 것(둘 다 재료 부족 → 덜 모자란 것)
  const r1 = { alter: [
    { name: '합금강괴', ok: false, makes: 3, reason: 'not_enough_ingredient', missing: [{ name: '강철괴', req: 3, own: 1 }] },
    { name: '합금강괴', ok: false, makes: 3, reason: 'not_enough_ingredient', missing: [{ name: '은', req: 9, own: 0 }] },
    { name: '목재', ok: true, makes: 5, reason: '', missing: [] },
  ], works: [
    { name: '상급 옷감+', facility: '옷감 가공 시설', done: false, state: 'NotStarted', left: 9000 },
    { name: '상급 옷감', facility: '옷감 가공 시설', done: false, state: 'InProgress', left: 248 },
    { name: '옷감+', facility: '옷감 가공 시설', done: true, state: 'Completed', left: 0 },
  ] };
  eq(learnRead(sh, r1, 5), [
    { kind: '같은 이름', name: '합금강괴' }, { kind: '가공 재료', name: '합금강괴' }, { kind: '가공 시설', name: '상급 옷감+' }, { kind: '가공 시간', name: '상급 옷감+' },
    { kind: '가공 시설', name: '상급 옷감' }, { kind: '가공 시설', name: '옷감+' },
  ]);
  {
    const { same, ...k } = alterKnown(sh, '합금강괴');
    eq(k, { tried: 0, fac: '', sec: 0, inputs: [{ name: '강철괴', qty: 3 }], makes: 3, src: '모자란 재료' });
    eq([same.sig, same.n, same.list], ['3,3', 2, '재료 부족(강철괴 3) ×3 / 재료 부족(은 9) ×3'], '같은 이름 둘을 구분해서 기록(22번 2)');
  }
  eq([alterKnown(sh, '상급 옷감+').fac, alterKnown(sh, '상급 옷감+').sec], ['옷감 가공 시설', 9000], "'대기' 건의 남은 시간 = 가공 시간");
  eq(alterKnown(sh, '상급 옷감').sec, 0, '가공 중인 건은 남은 시간이라 가공 시간으로 안 씀');
  eq(learnRead(sh, r1, 6), [], '같은 걸 다시 읽으면 바뀐 것 없음');
  // 시설 작업 수가 칸 수(모르면 7)보다 많으면 늘림
  const eight = Array.from({ length: 8 }, () => ({ name: '철괴(철 광석)', facility: '금속 가공 시설', done: false, state: 'NotStarted', left: 120 }));
  ok(learnRead(sh, { alter: [], works: eight }, 7).some((c) => c.kind === '시설 칸' && c.name === '금속 가공 시설'));
  eq(sh.fac['금속 가공 시설'].slots, 8, '금속은 8칸');
  eq(learnFull(sh, '옷감 가공 시설', 7, 8), { kind: '시설 칸', name: '옷감 가공 시설' }, '가득 참이면 그때 작업 수가 칸 수');
  eq(learnFull(sh, '옷감 가공 시설', 7, 9), null);
  // 넣기 전후 가방 차이로 확인: 줄어든 것 전부가 재료(요리·소모품·날개는 뺌)
  eq(learnDiff(sh, '강철괴', { 철괴: 10, 숯: 4, 야채볶음: 5, 통나무: 3 }, { 철괴: 7, 숯: 3, 야채볶음: 4, 통나무: 9 }, { cats: { 야채볶음: 'Food' }, makes: 3, now: 9 }),
    { kind: '가공 재료', name: '강철괴' });
  eq(alterKnown(sh, '강철괴').inputs, [{ name: '숯', qty: 1 }, { name: '철괴', qty: 3 }], '기본값(철괴 3)에 없던 숯도 앎');
  eq(alterKnown(sh, '강철괴').src, '확인');
  eq(learnDiff(sh, '목재', { 통나무: 5 }, { 통나무: 5 }, { now: 10 }), null, '줄어든 게 없으면 확인 못 함');
  eq(alterKnown(sh, '목재').tried, 10, '다음엔 1시간 뒤에 다시');
  // 확인된 재료와 모자란 재료가 맞으면 그대로, 안 맞으면 합쳐서 다시 확인 대상
  eq(learnRead(sh, { alter: [{ name: '강철괴', ok: false, makes: 3, reason: 'not_enough_ingredient', missing: [{ name: '철괴', req: 3, own: 0 }] }], works: [] }, 11), []);
  eq(learnRead(sh, { alter: [{ name: '강철괴', ok: false, makes: 3, reason: 'not_enough_ingredient', missing: [{ name: '철괴', req: 4, own: 0 }] }], works: [] }, 12), [{ kind: '가공 재료', name: '강철괴' }]);
  eq([alterKnown(sh, '강철괴').inputs, alterKnown(sh, '강철괴').src], [[{ name: '숯', qty: 1 }, { name: '철괴', qty: 4 }], '모자란 재료']);
  // 시트 공방표 줄로 적고 다시 읽기
  const rows = shopRows(sh, [{ kind: '가공 재료', name: '강철괴' }, { kind: '가공 시설', name: '상급 옷감+' }, { kind: '가공 시간', name: '상급 옷감+' }, { kind: '시설 칸', name: '금속 가공 시설' }, { kind: '가공 시간', name: '없음' }]);
  eq(rows, [
    { kind: '가공 재료', name: '강철괴', value: '숯 1 + 철괴 4 → 3개 · 모자란 재료만(확인 전)' },
    { kind: '가공 시설', name: '상급 옷감+', value: '옷감 가공 시설' },
    { kind: '가공 시간', name: '상급 옷감+', value: '9000초 (2시간 30분)' },
    { kind: '시설 칸', name: '금속 가공 시설', value: '8칸' },
  ]);
  const back = shopFromRows([...rows, { kind: '가공 재료', name: '상급 옷감+', value: '상급 옷감 3 + 실크 1 → 1개 · 가방 차이로 확인' }, { kind: '가공 재료', name: 'x', value: '엉망' }]);
  eq(back.alter['강철괴'], { inputs: [{ name: '숯', qty: 1 }, { name: '철괴', qty: 4 }], makes: 3, src: '모자란 재료' });
  eq(back.alter['상급 옷감+'], { fac: '옷감 가공 시설', sec: 9000, inputs: [{ name: '상급 옷감', qty: 3 }, { name: '실크', qty: 1 }], makes: 1, src: '확인' });
  eq(back.fac['금속 가공 시설'].slots, 8);
  ok(!back.alter.x, '못 읽는 줄은 건너뜀');
  eq([durText(9000), durText(360), durText(90), durText(0)], ['2시간 30분', '6분', '1분 30초', '0초']);
  const fresh = emptyShop();
  eq(fillShop(fresh, back), true, '실행기에 없는 것만 시트에서 채움');
  eq(fresh.alter['상급 옷감+'].src, '확인');
  eq(fillShop(fresh, back), false);
  eq(cleanShop({ alter: { a: 1, b: { fac: 'x' } }, fac: null }), { alter: { b: { fac: 'x' } }, fac: {} });
}

// 가공은 재료로 되는 만큼만 넣고, 모자란 몫은 그 재료부터. 시설에서 곧 받을 양은 빼고 셈
{
  const SH = { alter: { '철괴(철 광석)': { inputs: [{ name: '철 광석', qty: 10 }], makes: 3, src: '확인', fac: '금속 가공 시설' }, 강철괴: { inputs: [{ name: '철괴', qty: 3 }], makes: 3, src: '확인', fac: '금속 가공 시설' } }, fac: {} };
  const rdS = { ...rd2, skills: [], completed: [], missions: [], works: [], uses: {},
    alter: [{ name: '철괴(광석)', ok: false, makes: 3, reason: 'not_enough_ingredient', missing: [{ name: '광석', req: 20, own: 0 }] },
      { name: '철괴(철 광석)', ok: true, makes: 3, reason: '', missing: [] }, { name: '강철괴', ok: true, makes: 3, reason: '', missing: [] }],
    bag: { ...rd2.bag, '철 광석': 25, 철괴: 4 } };
  const gS = [...rd.gather.filter((g) => g.name !== '철 광석'), { name: '철 광석', toolOk: true }];
  // 강철괴 9개 = 3번: 철괴 9개 필요(가방 4 → 1번만) → 강철괴 1번 + 모자란 철괴 5개 = 철괴(철 광석) 2번인데 철 광석 25개라 2번 → 다 됨
  const p1 = buildPlan({ read: rdS, settings: ST, need: [{ name: '강철괴', need: 9 }], gatherable: gS, now: 1000, shop: SH });
  eq(p1.lines.filter((l) => l.key === 'alter:강철괴').length, 1, '철괴 4개로는 강철괴 1번');
  eq(p1.lines.filter((l) => l.key === 'alter:철괴(철 광석)').length, 2, '모자란 철괴 5개 → 철괴(철 광석) 2번(철 광석 20개)');
  ok(!p1.lines.some((l) => l.verify), '확인된 재료라 확인용 아님');
  ok(!p1.lines.some((l) => l.key === 'gather:철 광석'), '철 광석은 넉넉');
  // 철 광석이 모자라면 되는 만큼 넣고 철 광석 채집
  const p2 = buildPlan({ read: { ...rdS, bag: { ...rdS.bag, '철 광석': 12 } }, settings: ST, need: [{ name: '강철괴', need: 9 }], gatherable: gS, now: 1000, shop: SH });
  eq(p2.lines.filter((l) => l.key === 'alter:철괴(철 광석)').length, 1, '철 광석 12개 → 1번');
  ok(p2.lines.some((l) => l.key === 'gather:철 광석' && l.step === 3), '모자란 철 광석은 채집');
  // 시설에서 받을 강철괴(가공 중 2건 = 6개)가 있으면 그만큼 덜 넣음
  const works = [{ name: '강철괴', facility: '금속 가공 시설', done: true, state: 'Completed', left: 0 }, { name: '강철괴', facility: '금속 가공 시설', done: false, state: 'InProgress', left: 60 }];
  // (금속 시설은 1분 뒤 다 끝나는 짧은 가공 → 그때 들러서 받고 넣음: 읽은 시각 1000, 지금 62000)
  const p3 = buildPlan({ read: { ...rdS, works, at: 1000 }, settings: ST, need: [{ name: '강철괴', need: 9 }], gatherable: gS, now: 62_000, shop: SH });
  eq(p3.lines.filter((l) => l.key === 'alter:강철괴').length, 1, '6개는 시설에서 받을 것 → 3개만 더(1번)');
  ok(!p3.lines.some((l) => l.key === 'alter:철괴(철 광석)'), '철괴는 가방 4개로 충분');
  const p4 = buildPlan({ read: { ...rdS, works: [...works, works[1]], at: 1000 }, settings: ST, need: [{ name: '강철괴', need: 9 }], gatherable: gS, now: 62_000, shop: SH });
  ok(!p4.lines.some((l) => l.kind === 'alter'), '받을 것으로 충분하면 안 넣음');
  // 가방엔 있는데 교환용 몫이면 안 넣음(레벨업은 따로 더 구함)
  const p5 = buildPlan({ read: { ...rdS, bag: { ...rdS.bag, 철괴: 3 } }, settings: ST, need: [{ name: '철괴', need: 3 }, { name: '강철괴', need: 3 }], gatherable: gS, now: 1000, shop: SH });
  ok(!p5.lines.some((l) => l.key === 'alter:강철괴'), '철괴 3개는 교환용이라 강철괴에 안 씀');
  ok(p5.lines.some((l) => l.key === 'alter:철괴(철 광석)'), '강철괴용 철괴를 따로 만듦');
  // 기본값(확인 전) 재료는 확인용 표시, 게임은 된다는데 알던 재료로는 안 되면 1번만 넣어 보고 확인
  const p6 = buildPlan({ read: { ...rdS, bag: { ...rdS.bag, 철괴: 0 } }, settings: ST, need: [{ name: '강철괴', need: 3 }], gatherable: gS, now: 1000, shop: emptyShop() });
  const v6 = p6.lines.filter((l) => l.key === 'alter:강철괴');
  eq([v6.length, v6[0] && v6[0].verify], [1, true], '철괴가 없는데 게임은 넣을 수 있다고 함 → 1번 넣어 확인');
  const p7 = buildPlan({ read: { ...rdS, bag: { ...rdS.bag, 철괴: 0 } }, settings: ST, need: [{ name: '강철괴', need: 3 }], gatherable: gS, now: 1000, shop: { alter: { 강철괴: { tried: 500 } }, fac: {} } });
  ok(!p7.lines.some((l) => l.key === 'alter:강철괴'), '방금 확인을 못 했으면 1시간은 안 넣음');
  // 재료 부족 가공: 필요한 횟수만큼의 재료(모자란 재료 × 횟수 − 가방)
  const p8 = buildPlan({ read: { ...rdS, alter: [{ name: '상급 목재', ok: false, makes: 1, reason: 'not_enough_ingredient', missing: [{ name: '통나무', req: 10, own: 5 }] }], bag: { ...rdS.bag, 통나무: 5 } },
    settings: ST, need: [{ name: '상급 목재', need: 2 }], gatherable: gS, now: 1000, shop: SH });
  ok(p8.lines.some((l) => l.key === 'gather:통나무' && l.text === '통나무 채집 (부족 15개)'), '2번 × 10 − 5 = 15개');
  // 사다 주세요도 공방표 재료로 내려감
  const SHB = { alter: { '상급 목재': { inputs: [{ name: '통나무', qty: 10 }, { name: '접착제', qty: 1 }], makes: 1, src: '확인' } }, fac: {} };
  const rdB = { ...rdS, alter: [{ name: '상급 목재', ok: true, makes: 1, reason: '', missing: [] }], bag: { ...rdS.bag, 접착제: 0 } };
  eq(buyList({ read: rdB, settings: { ...ST, laborRecipes: [...ST.laborRecipes, { name: '접착제', how: '직접', makes: 1, variant: null, inputs: [] }] }, week: [{ name: '상급 목재', need: 2 }], shop: SHB }),
    [{ name: '접착제', need: 2, bag: 0, buy: 2, for: ['상급 목재'] }], '넣을 수 있는 가공도 배운 재료로 셈');
}

// ---------- 사다 주세요(12번): 레벨업 재료 중 캘 수도 만들 수도 없는 것 ----------
{
  const GLV = { name: '사슬 갑옷 장갑S', variant: null, ok: false, reason: 'not_enough_ingredient', makes: 1, inputs: [{ name: '합금강괴', qty: 2 }, { name: '실', qty: 3 }, { name: '신비한 단추', qty: 1 }] };
  const SB = { ...ST, laborLevelFirst: '중갑 제작', laborRecipes: [...ST.laborRecipes, { name: '실', how: '직접', makes: 1, variant: null, inputs: [] }] };
  const rdBL = { bag: { 실: 4, '사슬 갑옷 장갑S': 5 }, cats: {}, skills: [{ name: '중갑 제작', level: 10, ratio: 0.2 }],
    alter: [{ name: '합금강괴', ok: true, makes: 3, reason: '', missing: [] }], craft: { '사슬 갑옷 장갑S': [GLV] } };
  const gB = [{ name: '감자', toolOk: true }];
  eq(buyList({ read: rdBL, settings: SB, week: [], gatherable: gB }), [{ name: '실', need: 9, bag: 4, buy: 5, for: ['중갑 제작 레벨업'] }],
    '레벨업 한 번(3개) 분량: 실 9(직접), 합금강괴는 가공이라 빠짐, 신비한 단추는 아직 몰라서 빠짐, 장갑이 가방에 있어도 셈');
  const SB3 = { ...SB, laborRecipes: [...SB.laborRecipes, { name: '신비한 단추', how: '직접', makes: 1, variant: null, inputs: [] }] };
  eq(buyList({ read: rdBL, settings: SB3, week: [], gatherable: gB }).find((r) => r.name === '신비한 단추'), { name: '신비한 단추', need: 3, bag: 0, buy: 3, for: ['중갑 제작 레벨업'] },
    '찾아보고 직접으로 적힌 뒤에는 사다 주세요');
  // 계획: 레벨업 재료인데 어디에도 없으면 levelUnknown(실행기가 찾아봄). 가공·채집 목록을 못 읽었으면 안 알림
  const rdLU = { ...rd2, skills: [{ name: '중갑 제작', level: 10, ratio: 0.2 }], missions: [], works: [], completed: [], uses: {},
    bag: { ...rd2.bag, 실: 99, 합금강괴: 99, '신비한 단추': 0 }, alter: [{ name: '합금강괴', ok: true, makes: 3, reason: '', missing: [] }], craft: { '사슬 갑옷 장갑S': [GLV] } };
  const pLU = buildPlan({ read: rdLU, settings: SB, need: [], gatherable: gB, now: 1000 });
  eq(pLU.levelUnknown, ['신비한 단추']);
  ok(pLU.notes.includes('신비한 단추: 만드는 방법을 몰라요(제작표)'));
  eq(buildPlan({ read: { ...rdLU, alter: [] }, settings: SB, need: [], gatherable: gB, now: 1000 }).levelUnknown, [], '가공 목록을 못 읽었으면 모름');
  eq(buildPlan({ read: rdLU, settings: SB, need: [], gatherable: null, now: 1000 }).levelUnknown, [], '채집 목록을 모르면 모름');
  eq(buildPlan({ read: rdLU, settings: SB3, need: [], gatherable: gB, now: 1000 }).levelUnknown, [], '직접으로 적혀 있으면 이미 앎');
  ok(buildPlan({ read: rdLU, settings: SB3, need: [], gatherable: gB, now: 1000 }).buy.includes('신비한 단추'));
  eq(buyList({ read: { ...rdBL, skills: [] }, settings: SB, week: [] , gatherable: gB }), [], '스킬을 모르면 레벨업 재료는 안 셈');
  // 교환에도 쓰면 한 줄로 합침(교환 먼저)
  const SB2 = { ...SB, laborRecipes: [...SB.laborRecipes, { name: '실 뭉치', how: '제작', makes: 1, variant: null, inputs: [{ name: '실', qty: 2 }] }] };
  eq(buyList({ read: rdBL, settings: SB2, week: [{ name: '실 뭉치', need: 1 }], gatherable: gB }).find((r) => r.name === '실'),
    { name: '실', need: 11, bag: 4, buy: 7, for: ['실 뭉치', '중갑 제작 레벨업'] });
}

// ---------- 레벨업(6번): 요리는 이번 주 교환 요리 중 모자란 것을 돌아가며, 레벨업 결과물이 가방에 너무 많으면 쉼, 먼저 할 스킬은 둘 다 ----------
{
  const SOUP = { name: '감자 수프', variant: null, ok: true, reason: '', makes: 1, inputs: [{ name: '감자', qty: 2 }] };
  const STEW = { name: '양파 스튜', variant: null, ok: true, reason: '', makes: 1, inputs: [{ name: '양파', qty: 2 }] };
  const ST6 = {
    ...ST, laborLevelFirst: '',
    laborRecipes: [...ST.laborRecipes, { name: '감자 수프', how: '요리', makes: 1, variant: null, inputs: [{ name: '감자', qty: 2 }] }, { name: '양파 스튜', how: '요리', makes: 1, variant: null, inputs: [{ name: '양파', qty: 2 }] }],
  };
  const rd6 = { ...rd2, skills: [{ name: '요리', level: 24, ratio: 0.1 }], missions: [], works: [], completed: [], uses: {}, alter: [],
    bag: { ...rd2.bag, 감자: 100, 양파: 100, 야채볶음: 66, '감자 수프': 1 }, craft: { 야채볶음: rd.craft.야채볶음, '감자 수프': [SOUP], '양파 스튜': [STEW] } };
  const WEEK = [{ name: '감자 수프', need: 4 }, { name: '양파 스튜', need: 8 }, { name: '야채볶음', need: 6 }];
  const lv = (p) => p.lines.filter((l) => l.levelUp).map((l) => l.text);
  // 12-18 새 우선순위: 요리·물약은 레벨업으로 안 만듦(목표로 오름). 레벨업 표에 요리 줄이 있어도 안 함
  const full = { ...rd6, bag: { ...rd6.bag, '감자 수프': 4, '양파 스튜': 8 } };
  eq(lv(buildPlan({ read: rd6, settings: ST6, need: [], week: WEEK, now: 1000 })), [], '요리 레벨업 없음');
  eq(lv(buildPlan({ read: { ...full, bag: { ...full.bag, 야채볶음: 0 } }, settings: ST6, need: [], week: WEEK, now: 1000 })), [], '표 요리도 레벨업으로 안 만듦');
  // 미션 '요리'도 교환 요리 먼저(미션이라 가방 개수는 안 봄)
  const MIS = [{ cycle: 'daily', title: '요리하기', desc: '요리 3회', cur: 0, goal: 3, done: false }];
  const pm = buildPlan({ read: { ...rd6, missions: MIS }, settings: ST6, need: [], week: WEEK, now: 1000 });
  eq(pm.lines.filter((l) => l.kind === 'craft').map((l) => [l.step, l.text]), [[2, '양파 스튜 3개 요리']], '미션 요리만(요리 레벨업 없음)');
  eq(buildPlan({ read: { ...full, missions: MIS }, settings: ST6, need: [], week: WEEK, now: 1000 }).lines.filter((l) => l.kind === 'craft').map((l) => l.text), ['야채볶음 3개 요리'], '교환 요리가 다 있으면 미션은 표 요리(가방 개수 상관없음)');
  // 레시피 읽기: 이번 주 교환 요리도
  ok(readTargets(ST6, [], rd6.skills, WEEK).craftNames.includes('양파 스튜'));
  ok(!readTargets(ST6, [], rd6.skills).craftNames.includes('양파 스튜'));
  // 요리가 아닌 레벨업 결과물(숏소드)도 가방에 너무 많으면 쉼
  const SW = { ...SWORD, ok: true, reason: '' };
  const rdS6 = { ...rd2, skills: [{ name: '대장 기술', level: 5, ratio: 0.1 }], missions: [], works: [], completed: [], uses: {}, alter: [], bag: { ...rd2.bag, 철괴: 30, 통나무: 50, 숏소드: 25 }, craft: { 숏소드: [SW] } };
  const pS6 = buildPlan({ read: rdS6, settings: { ...ST6, laborLevelFirst: '' }, need: [], now: 1000 });
  eq([lv(pS6), pS6.levelWhy], [[], ['대장 기술(숏소드): 가방에 25개라 쉼']]);
  eq(lv(buildPlan({ read: { ...rdS6, bag: { ...rdS6.bag, 숏소드: 20 } }, settings: ST6, need: [], now: 1000 })), ['숏소드 3개 제작 (레벨업: 대장 기술 Lv5)']);
  // 먼저 할 스킬은 둘 다(중갑은 합금강괴 가공, 경갑은 가죽 갑옷 장갑S 제작), 그 뒤 스킬(요리)은 안 함
  const GLOVE = { name: '가죽 갑옷 장갑S', variant: null, ok: true, reason: '', makes: 1, inputs: [{ name: '가죽', qty: 1 }] };
  const ARM3 = { ...ARMOR, inputs: [{ name: '합금강괴', qty: 2 }] };
  const rdP = { ...rd2, skills: [{ name: '요리', level: 3, ratio: 0.1 }, { name: '중갑 제작', level: 10, ratio: 0.2 }, { name: '경갑 제작', level: 12, ratio: 0.5 }],
    missions: [], works: [], completed: [], uses: {}, alter: [{ name: '합금강괴', ok: true, makes: 3, reason: '', missing: [] }],
    bag: { ...rd2.bag, 합금강괴: 0, 강철괴: 30, 가죽: 10 }, craft: { '사슬 갑옷 장갑S': [ARM3], '가죽 갑옷 장갑S': [GLOVE], 야채볶음: rd.craft.야채볶음 } };
  const SHP = { alter: { 합금강괴: { inputs: [{ name: '강철괴', qty: 3 }], makes: 3, src: '확인', fac: '금속 가공 시설' } }, fac: {} };
  const pP = buildPlan({ read: rdP, settings: ST, need: [], now: 1000, shop: SHP });
  ok(pP.lines.some((l) => l.key === 'alter:합금강괴' && l.step === STEP.level), '중갑: 합금강괴 가공');
  ok(pP.lines.some((l) => l.key === 'craft:가죽 갑옷 장갑S' && l.levelUp), '경갑: 가죽 갑옷 장갑S 제작(같은 묶음)');
  ok(!pP.lines.some((l) => l.key === 'craft:야채볶음'), '먼저 할 스킬이 줄을 넣었으면 요리는 안 함');
  eq(pP.levelFacs, ['금속 가공 시설']);
}

// ---------- 채집 목표·가방(19번): 채집은 모자란 양 + 여유만큼(배운 개당 시간으로 멈춤), 가방이 차면 레벨업 채집 쉼 ----------
{
  eq([gatherTarget(10), gatherTarget(1), gatherTarget(50), gatherTarget(80), gatherTarget(0)], [15, 6, 60, null, null], '모자란 양 + 20%(최소 5), 90개 넘으면 끝까지');
  const r1 = learnGatherRate(null, 100, 260);
  eq([r1.per, r1.travel, r1.n, r1.t], [2, 60, 1, 0], '많이 캔 결과로 개당 시간: (260 − 이동 60) / 100');
  const r2 = learnGatherRate(r1, 10, 140);
  eq([r2.per, r2.travel, r2.t], [2, 120, 1], '적게 캔 결과로 이동 시간: 140 − 10 × 2');
  eq(learnGatherRate(r2, 100, 420).per, 2.4, '지수 평균: 2 × 0.6 + 3 × 0.4');
  eq(learnGatherRate(r1, 0, 100), r1, '못 캤으면 그대로');
  eq(gatherDueAt(1000, 15, null), 1000 + (60 + 15 * 4 - STOP_LEAD_S) * 1000, '처음: 이동 60초 + 15 × 4초 − 멈춤이 닿는 5초(34번)');
  eq(gatherDueAt(1000, 15, r2), 1000 + (120 + 30 - STOP_LEAD_S) * 1000);
  eq(gatherDueAt(1000, null, r2), null);
  // 계획: 교환 부족 채집은 부족 + 여유. 채집 스킬 레벨업은 안 함(12-18: 사용자가 직접 올림)
  const gG = [...rd.gather.filter((g) => g.name !== '초파리'), { name: '초파리', toolOk: true }];
  const rdG = { ...rd2, skills: [{ name: '곤충 채집', level: 20, ratio: 0.1 }], missions: [], works: [], completed: [], alter: [], uses: {}, bagPct: 60 };
  const SG = { ...ST, laborBagMax: 85, laborLevelFirst: '' };
  const needG = [{ name: '감자', need: (rdG.bag.감자 || 0) + 10 }];
  const pG = buildPlan({ read: rdG, settings: SG, need: needG, gatherable: gG, now: 1000 });
  const potato = pG.lines.find((l) => l.key === 'gather:감자');
  eq([potato.text, potato.target], ['감자 채집 (부족 10개)', 15]);
  ok(!pG.lines.some((l) => l.key === 'gather:초파리'), '레벨업 표에 곤충 채집 줄이 있어도 채집 레벨업은 안 함');
  ok(!pG.spare || pG.spare.key !== 'gather:초파리', '방문 전 짧은 채집도 레벨업 채집은 아님');
  eq(potato.short, 10, '교환 부족 채집은 모자란 양을 같이(넘어지면 사다 주세요에 올릴 양)');
  eq(pG.bagFull, null);
  // 가방 85% 이상: 레벨업 채집은 쉬고 교환 부족분만, 알림용 bagFull
  const pF = buildPlan({ read: { ...rdG, bagPct: 88 }, settings: SG, need: needG, gatherable: gG, now: 1000 });
  ok(pF.lines.some((l) => l.key === 'gather:감자'), '교환 부족분은 캠');
  ok(!pF.lines.some((l) => l.key === 'gather:초파리'), '레벨업 채집은 쉼');
  eq(pF.bagFull, 88);
  ok(pF.notes.includes('가방 88%: 레벨업·기본 재료 채집은 쉬어요(가방 정리 필요)'));
  eq(pF.spare, null, '방문 전 짧은 레벨업 채집도 쉼');
  eq(buildPlan({ read: { ...rdG, bagPct: 88 }, settings: { ...SG, laborBagMax: 95 }, need: needG, gatherable: gG, now: 1000 }).bagFull, null, '기준은 설정');
  eq(buildPlan({ read: { ...rdG, bagPct: null }, settings: SG, need: needG, gatherable: gG, now: 1000 }).bagFull, null, '가방을 못 읽었으면 모름');
  const tb = toastForBag(88);
  eq([tb.title, tb.key, tb.repeatMs], ['가방 정리 필요', 'bag-full', 6 * 3_600_000]);
  ok(tb.body.includes('88%'));
  // 27번 나: 가방 때문에 할 일 없이 쉬는 동안엔 1시간마다(같은 key, 보낸 시각으로 셈)
  const tr = toastForBag(88, true);
  eq([tr.key, tr.repeatMs], ['bag-full', 3_600_000]);
  ok(tr.body.includes('쉬고 있어요'));
  const H = 3_600_000;
  const sent = { at: 0, until: 6 * H }; // 13:20 평소 알림(6시간)
  eq([toastDue(sent, 30 * 60_000, H), toastDue(sent, H, H), toastDue(sent, H, 6 * H)], [false, true, false], '쉬는 중엔 1시간 뒤 다시, 평소 알림은 6시간 그대로');
  eq([toastDue(null, 0, H), toastDue({ until: 5 * H }, 4 * H, H), toastDue({ until: 5 * H }, 5 * H, H)], [true, false, true], '예전 기록(at 없음)은 until − 간격');
  // 27번 가: 쉬는 이유
  eq(pF.bagLimit, 85);
  eq(restReason({ bagFull: 88, bagLimit: 85, levelWhy: ['곤충 채집(초파리): 가방'], notes: ['가방 88%: 레벨업·기본 재료 채집은 쉬어요(가방 정리 필요)', 'a', 'b', 'c', 'd'] }),
    '가방 88%(한도 85%)라 채집 쉬어요 · 레벨업 못 한 스킬: 곤충 채집(초파리): 가방 · 참고: a / b / c');
  eq(restReason({ bagFull: null, levelWhy: [], notes: [] }), '넣을 줄이 없어요(막힌 일·방문 시각만)');
  eq(restReason(pF).startsWith('가방 88%(한도 85%)라 채집 쉬어요'), true, '계획 그대로 넣어도 가방이 맨 앞');
}

// 28번 가: 팝업 중 커넥터 답은 한글이 보이게 한 줄로 기록
{
  eq(rawOf({ exitCode: 0, stdout: '{"status":"accepted","body":{"error":"blocked","kind":"\\ud31d\\uc5c5"}}' }), '종료 코드 0 · {"status":"accepted","body":{"error":"blocked","kind":"팝업"}}');
  eq(rawOf({ exitCode: 5, stdout: ' not\n json ' }), '종료 코드 5 · not json');
  eq(rawOf(null), '(호출 없음)');
  ok(rawOf({ exitCode: 0, stdout: 'x'.repeat(700) }).endsWith('x…'), '길면 600자에서 자름');
}

// ---------- 멈춰서 끝난 줄(16번): 방문 시각·퇴근으로 멈춘 건 막지 않음 ----------
{
  const res = (body) => classifyCall({ command: 'x execute_gathering', exitCode: 0, stdout: JSON.stringify({ status: 'accepted', body }) });
  const stoppedRes = res({ result: 'stopped', gained: 12, target: 100, message: 'stopped' });
  const canceled = res({ error: 'canceled', message: 'c', gained: 0, target: 100 });
  const done = res({ result: 'completed', gained: 100, target: 100 });
  const timeout = res({ error: 'timeout', message: 't', gained: 0, target: 100 });
  eq(stoppedRes.code, 'stopped');
  eq(stoppedBy(stoppedRes, { quitting: true }), 'quit', '12-16 17:52 퇴근으로 멈춘 진정초');
  eq(stoppedBy(canceled, { quitting: true }), 'quit');
  eq(stoppedBy(res({ result: 'stopped_by_user', gained: 0, target: 100 }), { quitting: true }), 'quit');
  eq(stoppedBy(stoppedRes, {}), null, '퇴근이 아니면 원래대로(중간에 끝남)');
  eq(stoppedBy(timeout, { quitting: true }), null, '9분 한도는 퇴근과 상관없음');
  eq(stoppedBy(done, { quitting: true }), null, '다 캤으면 그냥 성공');
  eq(stoppedBy(stoppedRes, { cut: true, quitting: true }), 'cut', '방문 시각 멈춤이 먼저');
  eq(stoppedBy(done, { cut: true }), 'cut');
  eq(stoppedBy(canceled, { cut: true }), 'cut');
  eq(stoppedBy(timeout, { cut: true }), null);
  eq(stoppedBy(null, { quitting: true }), null);
}

// ---------- 도구(5번): 채집 목록에서 도구 없음·고장인 채집을 하려 하면 계획이 알려 줌(실행기가 사다 주세요·알림) ----------
{
  eq(toolNameOf('초파리', ST), '곤충 채집 도구', '레벨업 표의 스킬 이름으로');
  eq(toolNameOf('농어', ST), '낚시 도구');
  eq(toolNameOf('철 광석', ST), '철 광석 채집 도구', '표에 없으면 채집물 이름으로');
  const t = toastForTool('곤충 채집 도구', '초파리');
  eq([t.title, t.key, t.repeatMs], ['곤충 채집 도구 필요', 'tool-곤충 채집 도구', 6 * 3_600_000]);
  ok(t.body.includes('초파리') && t.body.includes('앱에도 적었어요'));
  const gT = [...rd.gather.filter((g) => g.name !== '초파리'), { name: '초파리', toolOk: false }];
  const rdT = { ...rd2, skills: [{ name: '곤충 채집', level: 20, ratio: 0.1 }], missions: [], works: [], completed: [], alter: [], uses: {} };
  // 채집 레벨업은 안 하므로(12-18) 교환 부족분 채집으로 봄
  const STt = { ...ST, laborLevelFirst: '', laborRecipes: [...ST.laborRecipes, { name: '초파리', how: '채집', makes: 1, variant: null, inputs: [] }] };
  const pT = buildPlan({ read: rdT, settings: STt, need: [{ name: '초파리', need: 5 }], gatherable: gT, now: 1000 });
  eq(pT.tools, ['초파리'], '교환 채집인데 도구 없음');
  ok(pT.blocks.some((b) => b.key === 'gather:초파리' && b.reason === '도구 없음·고장'));
  ok(!pT.lines.some((l) => l.key === 'gather:초파리'));
  eq(buildPlan({ read: rdT, settings: STt, need: [{ name: '초파리', need: 5 }], gatherable: gT, now: 1000, blocked: { 'gather:초파리': { until: 9e12, reason: '도구 없음' } } }).tools, [], '이미 막혀 있으면 다시 안 알림');
  eq(buildPlan({ read: rdT, settings: { ...ST, laborLevelFirst: '' }, need: [], gatherable: gT, now: 1000 }).tools, [], '레벨업 표의 채집 줄로는 안 캐니 알림도 없음');
  // 교환 재료 채집도
  const gT2 = rd.gather.map((g) => (g.name === '통나무' ? { ...g, toolOk: false } : g));
  const pT2 = buildPlan({ read: { ...rd2, skills: [], missions: [] }, settings: ST, need: [{ name: '통나무', need: 999 }], gatherable: gT2, now: 1000 });
  eq(pT2.tools, ['통나무']);
  ok(pT2.blocks.some((b) => b.key === 'gather:통나무' && b.reason === '도구 없음·고장'));
  eq(buildPlan({ read: rdT, settings: ST, need: [], gatherable: rd.gather, now: 1000 }).tools, [], '도구가 있으면 없음');
}

// ---------- 앱 '지금 가공 중': 넣기·받기 바로 뒤의 상태를 게임을 안 읽고 셈(lib/workshop.mjs worksLater·worksAfter) ----------
function facilityNowTests() {
  const A = '옷감 가공 시설';
  const B = '금속 가공 시설';
  const w = (name, facility, state, left) => ({ name, facility, done: state === 'Completed', state, left });
  const sh = emptyShop();
  sh.alter['옷감'] = { fac: A, sec: 60 };
  const works = [w('옷감', A, 'Completed', 0), w('옷감', A, 'InProgress', 30), w('옷감', A, 'NotStarted', 60), w('옷감', A, 'NotStarted', 60), w('철괴', B, 'InProgress', 300)];
  const brief = (l) => l.map((x) => `${x.name}:${x.state[0]}${x.left ?? '?'}`);
  eq(brief(worksLater(works, 0)), ['옷감:C0', '옷감:I30', '옷감:N60', '옷감:N60', '철괴:I300']);
  eq(brief(worksLater(works, 50_000)), ['옷감:C0', '옷감:C0', '옷감:I40', '옷감:N60', '철괴:I250'], '시설마다 차례로 1건씩');
  eq(brief(worksLater(works, 3600_000)), ['옷감:C0', '옷감:C0', '옷감:C0', '옷감:C0', '철괴:C0']);
  // 받기: 그때까지 끝난 것만 빠지고 다른 시설은 그대로
  const c1 = worksAfter({ at: 0, works }, { kind: 'collect', name: A }, sh, 50_000);
  eq([c1.at, brief(c1.works)], [50_000, ['옷감:I40', '옷감:N60', '철괴:I250']]);
  // 넣기: 앞에 만드는 게 있으면 대기, 시설이 비었으면 바로 시작. 시간은 줄(sec) → 공방표 순
  const c2 = worksAfter(c1, { kind: 'alter', name: '옷감' }, sh, 60_000);
  eq(brief(c2.works), ['옷감:I30', '옷감:N60', '철괴:I240', '옷감:N60']);
  const c3 = worksAfter({ at: 0, works: [] }, { kind: 'alter', name: '철괴', fac: B, sec: 660 }, sh, 1000);
  eq(workshopRows(facilityTimes(c3.works, sh, { base: c3.at }), null).find((r) => r.fac === B),
    { fac: B, slots: 7, total: 1, done: 0, busy: '철괴', end: 661_000, visitAt: 661_000, queue: [{ name: '철괴', end: 661_000, sec: 660 }] }, '진행 막대: 시작~끝');
  // 시간을 모르는 것: 개수만 늘고 끝나는 시각은 안 보냄(0초로 쳐서 다 됐다고 하지 않음)
  const c4 = worksAfter({ at: 0, works: [] }, { kind: 'alter', name: '새 가공', fac: B }, sh, 1000);
  const r4 = workshopRows(facilityTimes(worksLater(c4.works, 99_000), sh, { base: 100_000 }), null).find((r) => r.fac === B);
  eq([r4.total, r4.done, r4.busy, r4.queue], [1, 0, '새 가공', []]);
  eq(worksAfter(null, { kind: 'collect', name: A }, sh, 1), null, '아직 안 읽었으면 그대로');
  eq(worksAfter(c4, { kind: 'alter', name: '모르는 것' }, sh, 2000), c4, '시설을 모르면 그대로');
  // 가공 중인 것의 전체 시간: 공방표, 남은 시간이 더 길면 그걸로
  eq(facilityTimes(works, sh, { base: 0 }).get(A).queue[0], { name: '옷감', end: 30_000, sec: 60 });
  eq(facilityTimes([w('옷감', A, 'InProgress', 90)], sh, { base: 0 }).get(A).queue[0].sec, 90);
  // 계산과 실제 읽은 것의 차이
  eq(worksGap({ at: 0, works }, { at: 50_000, works: worksLater(works, 47_000) }, sh), { count: 0, sec: 3 });
  // 빈 시간: 지난 확인 때 있던 것이 다 끝나고부터 이번 확인까지. 처음 부른 때부터 셈
  const e0 = idleAdd(null, null, 1000, sh, [A, B]);
  eq(e0, { from: 1000, at: 1000, ms: { [A]: 0, [B]: 0 } });
  const e1 = idleAdd(e0, { at: 1000, works: [] }, 61_000, sh, [A, B]);
  eq(e1.ms, { [A]: 60_000, [B]: 60_000 }, '비어 있으면 다 빈 시간');
  const bw = [{ name: '철괴', facility: B, done: false, state: 'InProgress', left: 30 }];
  const e2 = idleAdd(e1, { at: 61_000, works: bw }, 121_000, sh, [A, B]);
  eq([e2.ms[A], e2.ms[B], e2.from], [120_000, 90_000, 1000], '30초 돌고 30초 빔');
  eq(idleAdd(e2, { at: 121_000, works: [] }, 100_000, sh, [A, B]), e2, '지난 시각이면 그대로');
  eq(worksGap({ at: 0, works }, { at: 0, works: works.slice(1) }, sh).count, 1);
  // 캐는 동안 다시 읽기: 앱이 열려 있고 마지막 확인·시도가 3분 전일 때만
  const p = { now: 10 * 60_000, appActive: true, gatherAt: 9 * 60_000, readAt: 10 * 60_000 - PEEK_MS };
  eq([p, { ...p, appActive: false }, { ...p, gatherAt: NaN }, { ...p, gatherAt: p.now - 5000 }, { ...p, readAt: p.now - 60_000 }, { ...p, triedAt: p.now - 60_000 }].map(peekDue), [true, false, false, false, false, false]);
}

// ---------- 가공 시설 방문 규칙(lib/workshop.mjs facilityTimes·visitPlan, 계획의 받기·넣기) ----------
{
  const M = 60_000;
  const W = (name, facility, state, left) => ({ name, facility, done: state === 'Completed', state, left });
  const shF = { alter: {}, fac: { '식재료 가공 시설': { slots: 6, src: '가득' } } };
  const works = [
    // 금속: 짧은 가공(가공 중 1분 + 대기 2분 + 2분 = 5분 뒤 다 끝남) → 다 끝난 뒤 들름
    W('철괴(철 광석)', '금속 가공 시설', 'InProgress', 60), W('철괴(철 광석)', '금속 가공 시설', 'NotStarted', 120), W('강철괴', '금속 가공 시설', 'NotStarted', 120),
    // 옷감: 긴 가공(끝남 1 + 가공 중 4분 + 대기 2시간 30분) → 마지막 작업이 시작할 때(4분 뒤) 들러서 받고 다시 채움
    W('상급 옷감', '옷감 가공 시설', 'Completed', 0), W('상급 옷감', '옷감 가공 시설', 'InProgress', 240), W('상급 옷감+', '옷감 가공 시설', 'NotStarted', 9000),
    // 목재: 긴 가공 1건뿐, 끝난 것 없음 → 그 1건이 끝난 뒤
    W('최상급 목재', '목재 가공 시설', 'InProgress', 3600),
    // 가죽: 다 끝남(안 받음) → 지금
    W('가죽', '가죽 가공 시설', 'Completed', 0), W('가죽', '가죽 가공 시설', 'Completed', 0),
  ];
  const ft = facilityTimes(works, shF, { base: 0, now: 0 });
  const g = (f) => ft.get(f);
  eq([g('금속 가공 시설').visitAt, g('금속 가공 시설').end, g('금속 가공 시설').long, g('금속 가공 시설').total, g('금속 가공 시설').free], [5 * M, 5 * M, false, 3, 4], '짧은 가공: 다 끝난 뒤');
  eq(g('금속 가공 시설').busy, '철괴(철 광석)');
  eq([g('옷감 가공 시설').visitAt, g('옷감 가공 시설').long, g('옷감 가공 시설').latest], [4 * M, true, 4 * M + 9000_000 - M], '긴 가공: 마지막 작업이 시작할 때(늦어도 끝나기 1분 전)');
  eq([g('옷감 가공 시설').total, g('옷감 가공 시설').done, g('옷감 가공 시설').pending, g('옷감 가공 시설').free], [3, 1, 2, 4], '끝났는데 안 받은 것도 칸을 차지함');
  eq(g('목재 가공 시설').visitAt, 60 * M, '긴 가공 1건뿐이고 끝난 게 없으면 그 1건이 끝난 뒤');
  eq(g('가죽 가공 시설').visitAt, 0, '다 끝났으면 지금');
  eq([g('식재료 가공 시설').total, g('식재료 가공 시설').visitAt, g('식재료 가공 시설').slots, g('식재료 가공 시설').sure], [0, null, 6, true], '작업 없는 시설(공방표로 앎)은 넣을 게 있을 때만');
  eq(facilityTimes(works, null, { base: 0, now: 0, unitMs: 10 * 3600_000 }).get('옷감 가공 시설').visitAt, (240 + 9000) * 1000, '한 단위가 길면 짧은 가공으로 봄');
  eq(facilityTimes([W('a', 'F', 'InProgress', 60)], null, { base: 0, now: 0 }).get('F').slots, 7, '칸 수를 모르면 7');

  // 묶어서 들르기: 가장 이른 방문 시각부터 5분 안은 늦은 쪽 시각에 같이(이미 지난 건 지금부터)
  const one = (fac, visitAt, extra = {}) => [fac, { fac, visitAt, long: false, end: visitAt, latest: Math.max(visitAt, 0) + 5 * M, ...extra }];
  eq(visitPlan(new Map([one('A', 1 * M), one('B', 4 * M), one('C', 30 * M)]), 0), { group: ['A', 'B'], at: 4 * M, due: false, next: 4 * M }, '5분 안 → 늦은 쪽(4분) 시각에 같이');
  eq(visitPlan(new Map([one('A', -2 * M), one('B', 10 * M)]), 0), { group: ['A'], at: 0, due: true, next: 10 * M }, '지난 건 지금 들르고 다음 방문은 10분 뒤');
  eq(visitPlan(new Map([one('A', 0, { long: true, end: 3 * M, latest: 2 * M }), one('B', 4 * M)]), 0), { group: ['A'], at: 0, due: true, next: 4 * M }, '긴 가공은 끝나기 전에만 묶음');
  eq(visitPlan(new Map([one('A', 10_000)]), 0).due, true, '15초 안이면 지금');
  eq(visitPlan(new Map(), 0), { group: [], at: null, due: false, next: null });
  eq(visitPlan(ft, 0), { group: ['가죽 가공 시설', '옷감 가공 시설', '금속 가공 시설'], at: 5 * M, due: false, next: 5 * M }, '가죽(지금)·옷감(4분)·금속(5분)을 5분 뒤에 같이');
  eq(visitPlan(ft, 5 * M), { group: ['가죽 가공 시설', '옷감 가공 시설', '금속 가공 시설'], at: 5 * M, due: true, next: 60 * M }, '5분이 되면 들르고, 다음은 목재(60분)');
  const ft2 = facilityTimes(works.filter((w) => w.facility !== '금속 가공 시설'), shF, { base: 0, now: 0 });
  eq(visitPlan(ft2, 0), { group: ['가죽 가공 시설', '옷감 가공 시설'], at: 4 * M, due: false, next: 4 * M }, '가죽(지금)과 옷감(4분)을 4분 뒤에 같이');
  eq(workshopRows(ft, visitPlan(ft, 0)).find((r) => r.fac === '옷감 가공 시설'), { fac: '옷감 가공 시설', slots: 7, total: 3, done: 1, busy: '상급 옷감', end: (240 + 9000) * 1000, visitAt: 5 * M, queue: [{ name: '상급 옷감', end: 240_000 }, { name: '상급 옷감+', end: 9240_000, sec: 9000 }] }, '가공 순서대로 끝나는 시각');
  facilityNowTests();
  eq(workshopRows(ft, visitPlan(ft, 0)).find((r) => r.fac === '가죽 가공 시설').visitAt, 5 * M, '묶이면 묶음 시각');
  eq(workshopRows(ft, null).find((r) => r.fac === '식재료 가공 시설'), { fac: '식재료 가공 시설', slots: 6, total: 0, done: 0, busy: '', end: null, visitAt: null, queue: [] });

  // 계획: 방문 시각이 된 시설만 받기·넣기, 아니면 '다음 방문 HH:MM에 넣어요'
  const SHF = { alter: { '철괴(철 광석)': { inputs: [{ name: '철 광석', qty: 10 }], makes: 3, src: '확인', fac: '금속 가공 시설', sec: 120 } }, fac: {} };
  const wF = [W('철괴(철 광석)', '금속 가공 시설', 'Completed', 0), W('철괴(철 광석)', '금속 가공 시설', 'InProgress', 60), W('철괴(철 광석)', '금속 가공 시설', 'NotStarted', 120)];
  const rdF = { ...rd2, skills: [], missions: [], uses: {}, at: 0, works: wF, alter: [{ name: '철괴(철 광석)', ok: true, makes: 3, reason: '', missing: [] }], bag: { ...rd2.bag, '철 광석': 200, 철괴: 0 } };
  const pF = buildPlan({ read: rdF, settings: ST, need: [{ name: '철괴', need: 30 }], now: 0, shop: SHF });
  ok(!pF.lines.some((l) => l.kind === 'collect' || l.kind === 'alter'), '방문 전(3분 뒤 다 끝남)엔 받기·넣기 안 함');
  ok(pF.notes.includes(`철괴(철 광석): 금속 가공 시설 다음 방문 ${hm(3 * M)}에 넣어요`), '언제 넣는지 이유');
  eq([pF.visit.due, pF.visit.at], [false, 3 * M]);
  const pF2 = buildPlan({ read: rdF, settings: ST, need: [{ name: '철괴', need: 30 }], now: 3 * M, shop: SHF });
  eq(pF2.lines[0].key, 'collect:금속 가공 시설', '방문 시각: 받기 먼저');
  // 받을 양 9개(작업 3건 × 3) 빼고 21개 → 7번 원하지만 빈칸 = 7칸 − 가공 중·대기 2 + 확인용 1 = 6
  eq(pF2.lines.filter((l) => l.key === 'alter:철괴(철 광석)').length, 6, '받은 만큼(+칸 수 확인 1) 다시 채움');
  ok(pF2.lines.every((l) => l.kind !== 'alter' || l.fac === '금속 가공 시설'));
  // 작업이 없는 시설은 넣을 게 있으면 바로
  const pF3 = buildPlan({ read: { ...rdF, works: [] }, settings: ST, need: [{ name: '철괴', need: 9 }], now: 0, shop: SHF });
  eq(pF3.lines.filter((l) => l.key === 'alter:철괴(철 광석)').length, 3, '빈 시설은 지금 넣음');

  // 낮엔 긴 후반 재료를 레벨업 재료 시설에 안 넣음
  const SHL = { alter: { '상급 옷감+': { inputs: [{ name: '상급 옷감', qty: 3 }], makes: 1, src: '확인', fac: '옷감 가공 시설', sec: 9000 } }, fac: { '옷감 가공 시설': { lv: 1000 } } };
  const rdLt = { ...rd2, skills: [], missions: [], uses: {}, works: [], alter: [{ name: '상급 옷감+', ok: true, makes: 1, reason: '', missing: [] }], bag: { ...rd2.bag, '상급 옷감': 50 } };
  const STL = { ...ST, laborLate: [{ name: '상급 옷감+', target: 5 }] };
  const pLt = buildPlan({ read: rdLt, settings: STL, need: [], now: 2000, shop: SHL });
  ok(!pLt.lines.some((l) => l.kind === 'alter'), '2시간 30분 가공은 레벨업 재료 시설(옷감)에 안 넣음');
  ok(pLt.notes.includes('상급 옷감+: 긴 가공이라 낮엔 레벨업 재료 시설(옷감 가공 시설)에 안 넣어요'));
  const short = { ...SHL, alter: { '상급 옷감+': { ...SHL.alter['상급 옷감+'], sec: 360 } } };
  eq(buildPlan({ read: rdLt, settings: STL, need: [], now: 2000, shop: short }).lines.filter((l) => l.kind === 'alter').length, 5, '짧은 가공(6분)은 넣음');
  eq(buildPlan({ read: rdLt, settings: STL, need: [], now: 1000 + 25 * 3600_000, shop: SHL }).lines.filter((l) => l.kind === 'alter').length, 5, '레벨업 시설 표시가 하루 지나면 넣음');
  eq(levelFacsOf(SHL, 2000), ['옷감 가공 시설']);
  const noFac = { ...SHL, alter: { '상급 옷감+': { ...SHL.alter['상급 옷감+'], fac: '' } } };
  const pNoFac = buildPlan({ read: rdLt, settings: STL, need: [], now: 2000, shop: noFac });
  eq(pNoFac.lines.filter((l) => l.kind === 'alter').length, 0, '시설을 모르면 레벨업 재료 시설일 수 있어 낮엔 안 넣음(12-18 12:51 최상급 실크가 옷감 시설을 16:26까지 막음)');
  ok(pNoFac.notes.includes('상급 옷감+: 가공 시설을 몰라(레벨업 재료 시설일 수 있음) 낮엔 안 넣어요'), '이유');
  const noFacNoLv = { ...noFac, fac: {} };
  eq(buildPlan({ read: rdLt, settings: STL, need: [], now: 2000, shop: noFacNoLv }).lines.filter((l) => l.kind === 'alter').length, 1, '레벨업 재료 시설이 없으면 1번 넣어 보고 시설을 배움');
  // 가공 시간을 모르면(어림값도) 긴 것으로 봄: 같은 시설·등급에 짧은 가공(5분)이 있어 어림이 짧아도 안 넣음
  const estShop = { alter: { '상급 옷감+': { ...SHL.alter['상급 옷감+'], sec: 0 }, '상급 실크+': { inputs: [], makes: 1, src: '확인', fac: '옷감 가공 시설', sec: 300 } }, fac: SHL.fac };
  eq(estimateSec(estShop, '상급 옷감+') > 0, true, '어림값은 있음');
  const pEst = buildPlan({ read: rdLt, settings: STL, need: [], now: 2000, shop: estShop });
  eq(pEst.lines.filter((l) => l.kind === 'alter').length, 0, '어림값이 짧아도 시간을 모르면 긴 가공');
  ok(pEst.notes.includes('상급 옷감+: 가공 시간을 몰라 긴 가공으로 보고 낮엔 레벨업 재료 시설(옷감 가공 시설)에 안 넣어요'));
  const shM = emptyShop();
  eq([markLevelFacs(shM, ['금속 가공 시설'], 5), markLevelFacs(shM, ['금속 가공 시설'], 6), shM.fac['금속 가공 시설'].lv], [true, false, 5], '1시간 안엔 다시 안 적음');
  learnFull(shM, '금속 가공 시설', 8, 7);
  eq([shM.fac['금속 가공 시설'].slots, shM.fac['금속 가공 시설'].lv], [8, 5], '칸 수를 고쳐도 레벨업 표시는 남음');
  // 레벨업 재료 가공이 쓰는 시설을 계획이 알려 줌(실행기가 기억)
  const ARM2 = { name: '사슬 갑옷 장갑S', variant: null, ok: false, reason: 'not_enough_ingredient', makes: 1, inputs: [{ name: '합금강괴', qty: 2 }] };
  const pLv = buildPlan({ read: { ...rd2, skills: [{ name: '중갑 제작', level: 10, ratio: 0.2 }], missions: [], uses: {}, works: [], alter: [{ name: '합금강괴', ok: true, makes: 3, reason: '', missing: [] }], bag: { ...rd2.bag, 합금강괴: 0 }, craft: { '사슬 갑옷 장갑S': [ARM2] } },
    settings: ST, need: [], now: 1000, shop: { alter: { 합금강괴: { inputs: [{ name: '강철괴', qty: 3 }], makes: 3, src: '확인', fac: '금속 가공 시설' } }, fac: {} } });
  eq(pLv.levelFacs, ['금속 가공 시설']);
  ok(pLv.lines.some((l) => l.key === 'alter:합금강괴' && l.step === STEP.level), '④ 레벨업 재료 가공');

  // 받기 이름: 아직 가공 중인 이름·괄호 이름은 피하고, 최근 실패한 이름은 다른 걸로
  const cw = [W('철괴(철 광석)', 'F', 'Completed', 0), W('강철괴', 'F', 'Completed', 0), W('강철괴', 'F', 'InProgress', 30), W('합금강괴', 'F', 'Completed', 0)];
  eq(completedPicks(cw), [{ facility: 'F', name: '합금강괴' }], '가공 중이 아닌, 괄호 없는 이름');
  eq(completedPicks(cw, { F: '합금강괴' }), [{ facility: 'F', name: '철괴(철 광석)' }], '실패한 이름은 피함');
  eq(completedPicks([cw[0]], { F: '철괴(철 광석)' }), [{ facility: 'F', name: '철괴(철 광석)', again: true }], '다른 이름이 없으면 같은 이름으로 다시');

  // 실행할 줄: 다음 방문이 가까우면 그 전에 끝날 일만
  const G = (x) => ({ kind: 'gather', key: 'gather:' + x, name: x, text: x });
  const C = (x) => ({ kind: 'craft', key: 'craft:' + x, name: x, text: x });
  const AL = { kind: 'alter', key: 'alter:x' };
  const T = 1_000_000;
  const keysOf = (ls) => ls.map((l) => l.key + (l.cutAt ? '@' + (l.cutAt - T) / M : ''));
  eq(keysOf(execLines([AL, G('a'), C('c'), G('b')], { now: T, nextAt: T + 30 * M })), ['alter:x', 'gather:a', 'craft:c'], '방문이 멀면 그대로(2개)');
  eq(keysOf(execLines([AL, G('a'), C('c'), G('b')], { now: T, nextAt: T + 12 * M })), ['alter:x', 'craft:c', 'gather:a'], '12분 뒤 방문: 요리 먼저, 채집 1번(9분 안에 끝나서 안 멈춤)');
  eq(keysOf(execLines([AL, G('a'), C('c')], { now: T, nextAt: T + 6 * M })), ['alter:x', 'craft:c', 'gather:a@6'], '6분 뒤 방문: 채집은 방문 시각에 멈춤');
  eq(keysOf(execLines([AL, G('a')], { now: T, nextAt: T + 2 * M })), ['alter:x'], '3분 안이면 채집 안 함');
  eq(keysOf(execLines([AL, C('c')], { now: T, nextAt: T + 6 * M, spare: G('lv') })), ['alter:x', 'craft:c', 'gather:lv@6'], '채집 줄이 없으면 짧은 레벨업 채집');
  eq(keysOf(execLines([AL, C('c')], { now: T, nextAt: null, spare: G('lv') })), ['alter:x', 'craft:c'], '방문이 없으면 그대로');
  // 자동 낚시(12-18 12:52·13:03): 방문 시각에 맞춰 기다리고, 방문이 3분 안이면 안 켬(낚시 멈춤만 하고 방문)
  const F = { kind: 'fish', key: 'gather:농어', name: '농어', text: '농어 자동 낚시' };
  const STP = { kind: 'stop', key: 'stop' };
  eq(keysOf(execLines([AL, F], { now: T, nextAt: T + 30 * M })), ['alter:x', 'gather:농어@30'], '방문이 멀어도 낚시는 방문 시각까지');
  eq(keysOf(execLines([AL, F], { now: T, nextAt: T + 7 * M })), ['alter:x', 'gather:농어@7'], '7분 뒤 방문: 그때까지만 낚시');
  eq(keysOf(execLines([AL, F], { now: T, nextAt: T + 2.5 * M })), ['alter:x'], '12:52처럼 방문 2분 반 전이면 낚시 안 켬');
  eq(keysOf(execLines([STP, F], { now: T, nextAt: T + 40_000 })), ['stop'], '13:03처럼 방문 40초 전: 낚시 멈춤만(다시 안 켬)');
  eq(keysOf(execLines([AL, G('a'), F], { now: T, nextAt: T + 12 * M })), ['alter:x', 'gather:a'], '방문 전 채집을 하면 낚시는 안 켬');
  eq(keysOf(execLines([AL, C('c'), F], { now: T, nextAt: T + 4 * M })), ['alter:x', 'craft:c'], '제작 뒤 남은 시간(2분 반)이 짧으면 낚시 안 켬');
  eq(keysOf(execLines([AL, F], { now: T, nextAt: null })), ['alter:x', 'gather:농어'], '방문이 없으면 설정한 시간만큼');
  eq(MIN_GATHER_MS, 3 * M);
  eq(fishWaitUntil(T, 10, null), T + 10 * M, '방문 없으면 낚시 시간 10분');
  eq(fishWaitUntil(T, 10, T + 4 * M), T + 4 * M + 5000, '방문이 먼저면 방문 시각 + 5초');
  eq(fishWaitUntil(T, 10, T + 30 * M), T + 10 * M, '방문이 낚시 시간보다 늦으면 낚시 시간');
  eq(fishWaitUntil(T, 0, null), T + 10 * M, '설정이 없으면 10분');

  // 가공 재료 확인용 가방 읽기
  eq(bagOfCall({ exitCode: 0, stdout: JSON.stringify([{ DisplayName: '철괴', Count: 3, Location: 'Inventory' }]) }), sumItems([{ DisplayName: '철괴', Count: 3, Location: 'Inventory' }]).bag);
  eq(bagOfCall({ exitCode: 5, stdout: '' }), null);
  ok(ITEMS_CMD === planReadCommands()[0].cmd, '묶음 끝 가방 읽기와 같은 명령');
}

// 결과 분류: 노동 전체 멈춤은 팝업·로그아웃·가방 가득 참(+정령의 날개)뿐
eq(classifyCall({ exitCode: 0, stdout: '{"result":"accepted"}' }).outcome, 'ok');
eq(classifyCall({ exitCode: 5, stdout: '' }).reason, '로그아웃·게임 꺼짐');
eq(classifyCall({ exitCode: 0, stdout: '{"status":"blocked","error":"continuous_run_limit"}' }).reason, '1시간 팝업');
eq(classifyCall({ exitCode: 1, stdout: '{"error":"overweight"}' }).reason, '가방 가득 참');
eq(classifyCall({ exitCode: 1, stdout: '{"error":"insufficient_living_skill_level"}' }).outcome, 'block');
eq(classifyCall({ exitCode: 1, stdout: '{"error":"tool_broken"}' }).reason, '도구 고장');
eq(classifyCall({ exitCode: 1, stdout: '{"error":"queue_full"}' }).outcome, 'skip');
eq(classifyCall({ exitCode: 1, stdout: '{"error":"not_enough_ingredient"}' }).outcome, 'block', '재료 부족은 잠깐 쉼');
eq(classifyCall({ exitCode: 1, stdout: '{"error":"not_enough_currency"}' }).outcome, 'stop');
eq(classifyCall({ denied: true }).outcome, 'skip');
eq(blockText('insufficient_living_skill_level', { how: '요리' }), '요리 레벨 부족');

// 감독관 팝업 풀림: 읽기 성공은 증거가 아니고, 행동 명령이 성공(또는 실제로 시작)했을 때만
const pcl = (cmd, stdout, extra = {}) => ({ command: CLI + ' ' + cmd, exitCode: 0, stdout, ...extra });
const POP = '{"status":"blocked","error":"continuous_run_limit"}';
eq(actionCleared([pcl('get_items', '{"items":[]}'), pcl('get_altering_works', '{"works":[]}')]), -1, '읽기만 성공하면 안 풀림');
eq(actionCleared([pcl('get_items', '{}'), pcl('execute_gathering base64:eA==', POP)]), -1, '행동 명령이 팝업에 막힘');
eq(actionCleared([pcl('get_items', '{}'), pcl('execute_gathering base64:eA==', '{"status":"accepted","body":{"result":"completed","gained":100}}')]), 1, '채집 성공');
eq(actionCleared([pcl('execute_altering base64:eA==', '{"status":"accepted","body":{"result":"started"}}')]), 0, '가공 넣기 성공');
eq(actionCleared([pcl('complete_altering_work base64:eA==', '{"status":"accepted","body":{"result":"completed"}}')]), 0, '받기 성공');
eq(actionCleared([pcl('execute_gathering base64:eA==', '{"status":"accepted","body":{"error":"interrupted_by_attack","gained":3}}')]), 0, '공격받아 넘어짐 = 실제로 시작함');
eq(actionCleared([pcl('execute_altering base64:eA==', '{"status":"rejected","body":{"error":"not_enough_ingredient"}}')]), -1, '시작 전 거절은 증거 아님');
eq(actionCleared([pcl('execute_crafting base64:eA==', '{"status":"accepted","body":{"result":"completed"}}', { denied: true })]), -1, '실행 안 된 호출');
eq(actionCleared([pcl('stop_action', '{"status":"accepted"}')]), -1, '멈추기는 행동 명령이 아님');
eq(actionCleared([pcl('execute_gathering base64:eA==', '{"status":"accepted","body":{"result":"completed"}}', { exitCode: 5 })]), -1, '끊김');
eq(actionCleared(null), -1);
// 9분 한도(timeout): 얼마나 캤는지
eq(gainedOf({ stdout: '{"status":"accepted","body":{"error":"timeout","message":"x","gained":12,"target":100}}' }), 12);
eq(gainedOf({ stdout: '{"status":"accepted","body":{"error":"timeout","message":"x","gained":0,"target":100}}' }), 0);
eq(gainedOf({ stdout: '{"status":"accepted","body":{"error":"timeout","message":"x"}}' }), null, '낚시 등은 gained 없음');
eq(gainedOf({ stdout: 'not json' }), null);
eq(gainedOf(null), null);
eq(classifyCall({ exitCode: 0, stdout: '{"status":"accepted","body":{"error":"timeout","gained":0}}' }).code, 'timeout');
eq(blockText('timeout'), '9분 안에 못 끝냄');
eq(classifyCall({ exitCode: 0, stdout: '{"status":"accepted","body":{"result":"stopped","gained":0,"target":100}}' }).code, 'stopped', '중간에 끝남');
eq(gainedOf({ stdout: '{"status":"accepted","body":{"result":"stopped","gained":7,"target":100}}' }), 7);
eq(blockText('stopped'), '중간에 끝남');
eq(blockText('queue_full'), '가공 대기열 가득');
eq(messageOf({ stdout: JSON.stringify({ status: 'rejected', body: { error: 'not_completed_yet', message: '아직  가공 중\n이에요' } }) }), '아직 가공 중 이에요');
eq(messageOf({ stdout: '{"error":"x","message":"top"}' }), 'top');
eq(messageOf({ stdout: '{"status":"accepted","body":{"result":"completed"}}' }), '');
eq(messageOf({ stdout: 'not json' }), '');
eq(messageOf(null), '');
eq(messageOf({ stdout: JSON.stringify({ body: { message: 'ㄱ'.repeat(200) } }) }).length, 80);
// 커넥터 사용 시간: 겹친 건 한 번만, since 이전은 안 셈
eq(usageOf([{ startedAt: 100, endedAt: 110 }, { startedAt: 105, endedAt: 120 }, { startedAt: 130, endedAt: 140 }]), 30);
eq(usageOf([{ startedAt: 100, endedAt: 110 }, { startedAt: 105, endedAt: 120 }], 115), 5);
eq(usageOf([{ startedAt: 100, endedAt: 110, denied: true }, { startedAt: 100 }, null]), 0);
eq(blockText('insufficient_living_skill_level', { skill: '대장 기술' }), '대장 기술 레벨 부족');
eq(blockText('not_found'), '레시피 없음');
const mc = matchCalls([{ cmd: 'a' }, { cmd: 'a' }, { cmd: 'b' }], [{ command: 'a', exitCode: 0 }, { command: 'b', exitCode: 1 }]);
eq(mc.map((x) => (x.call ? x.call.exitCode : null)), [0, null, 1], '같은 명령은 순서대로 짝');
// 공격받아 넘어지면 같은 명령을 다시 → 한 줄로 묶고 마지막 결과를 씀
const ATK = '{"status":"accepted","body":{"error":"interrupted_by_attack","gained":2,"target":100}}';
const DONE = '{"status":"accepted","body":{"result":"completed","gained":100,"target":100}}';
const mc2 = matchCalls([{ cmd: 'egg' }, { cmd: 'log' }], [
  { command: 'egg', exitCode: 0, stdout: ATK }, { command: 'egg', exitCode: 0, stdout: DONE }, { command: 'log', exitCode: 0, stdout: DONE },
]);
eq(mc2.map((x) => x.tries), [2, 1], '다시 한 횟수');
eq(classifyCall(mc2[0].call).outcome, 'ok', '두 번째에 성공');
const mc3 = matchCalls([{ cmd: 'a' }, { cmd: 'a' }], [{ command: 'a', exitCode: 0, stdout: DONE }, { command: 'a', exitCode: 0, stdout: DONE }]);
eq(mc3.map((x) => x.tries), [1, 1], '공격이 아니면 같은 명령은 다음 줄 것');
eq(classifyCall({ exitCode: 0, stdout: ATK }).code, 'interrupted_by_attack');
eq(blockText('interrupted_by_attack'), '공격받아 넘어짐');
// 넘어진 채집은 다음 묶음에서 오래 걸리는 일 중 맨 앞(받기·가공 넣기 바로 뒤)
const rf = [{ key: 'collect:a', kind: 'collect' }, { key: 'alter:b', kind: 'alter' }, { key: 'craft:c', kind: 'craft' }, { key: 'gather:egg', kind: 'gather' }];
eq(retryFirst(rf, 'gather:egg').map((l) => l.key), ['collect:a', 'alter:b', 'gather:egg', 'craft:c']);
eq(retryFirst(rf, 'gather:none'), rf, '계획에 없으면 그대로');
eq(retryFirst(rf, null), rf);
eq(retryFirst([{ key: 'collect:a', kind: 'collect' }, { key: 'gather:egg', kind: 'gather' }], 'gather:egg').map((l) => l.key), ['collect:a', 'gather:egg']);
ok(execLines(retryFirst([...rf, { key: 'gather:x', kind: 'gather' }], 'gather:egg')).some((l) => l.key === 'gather:egg'), '이번 묶음 실행 줄에 들어감');

// 제작표 만들기
const lk = recipeLookupCommands(['농어', '야채볶음', '상급 목재', '호박 수프']);
eq(lk.length, 12);
const lkOut = {
  'g:농어': { items: [{ DisplayName: '농어', ToolOk: true }] },
  'c:야채볶음': { items: [{ DisplayName: '야채볶음', Craftable: true, ProducedPerCraft: 1, Ingredients: [{ DisplayName: '감자', Required: 8, Owned: 1 }] }] },
  'a:상급 목재': { items: [{ DisplayName: '상급 목재', Alterable: false, ProducedPerWork: 1, Reason: 'not_enough_ingredient', MissingIngredients: [{ DisplayName: '목재', Required: 10, Owned: 0 }] }] },
};
const lkCalls = lk.map((x) => ({ command: x.cmd, exitCode: 0, stdout: esc(lkOut[x.key] || { items: [] }) }));
const rec = recipesFromLookup(['농어', '야채볶음', '상급 목재', '호박 수프'], lk, lkCalls, {});
eq(rec.rows, [
  { name: '농어', how: '낚시', makes: 1, variant: null, inputs: [] },
  { name: '야채볶음', how: '요리', makes: 1, variant: null, inputs: [{ name: '감자', qty: 8 }] },
  { name: '상급 목재', how: '가공', makes: 1, variant: null, inputs: [{ name: '목재', qty: 10 }] },
  { name: '호박 수프', how: '직접', makes: 1, variant: null, inputs: [] },
]);
eq(rec.next, ['감자', '목재']);
eq(recipesFromLookup(['x'], recipeLookupCommands(['x']), []).failed, ['x'], '못 읽으면 다음에');
eq(defaultLate(rd).map((x) => x.name), ['상급 목재', '특급 목재']);
eq(defaultBase([{ name: '통나무', how: '채집' }, { name: '농어', how: '낚시' }]), [{ name: '통나무', min: 20, max: 40 }]);
const tg = readTargets(ST, NEED, rd.skills);
ok(tg.craftNames.includes('야채볶음'));
eq(tg.useNames, ['야채볶음', '호박 수프', '통나무', '수수께끼']);

// 게임 PC Windows 알림 규칙
eq(toastForConnector('정상', '팝업').title, '감독관 등장: 팝업 확인 필요');
ok(/\[눌렀어요\]/.test(toastForConnector('정상', '팝업').body), '팝업 알림에 [눌렀어요] 안내');
eq(toastForResult({ id: 'a', kind: '팝업확인' }, '실패', '실패: 오류').title, '팝업 확인 실패');
eq(toastForConnector('팝업', '팝업'), null, '같은 상태면 안 알림');
eq(toastForConnector('팝업', '정상'), null);
eq(toastForConnector('알 수 없음', '로그아웃').key, 'conn-로그아웃');
eq(toastForResult({ id: 'a', kind: '수거' }, '완료', '완료: 받음'), null, '완료는 안 알림');
eq(toastForResult({ id: 'a', kind: '수거' }, '실패', '실패: 게임이 꺼져 있어요.').title, '가공품 수거 실패');
eq(toastForResult({ id: 'a', kind: '채집', text: '통나무 100개 캐와' }, '실패', '실패: 막힘').title, '통나무 100개 캐와 실패');
eq(toastForResult({ id: 'a', kind: '자유' }, '실패', '거절: 마비노기와 상관없는 요청이에요.'), null, '거절은 안 알림');
eq(toastForResult({ id: 'a', kind: '점호' }, '실패', '실패: 팝업 확인 필요'), null, '연결 상태 알림과 겹치면 안 알림');
eq(toastForResult({ id: 'L1', kind: '노동' }, '완료', '완료: 더 할 게 없어요 · 묶음 3개'), { title: '노동 끝', body: '완료: 더 할 게 없어요 · 묶음 3개', key: 'labor-L1', repeatMs: 3 * 3_600_000 });
eq(toastForResult({ id: 'N1', kind: '야근' }, '완료', '완료: 야근 걸었어요').title, '야근 걸기 끝');

// ---------- 15번: 먼저 할 스킬 칸 예약, 낮엔 긴 교환 가공을 레벨업 시설에 안 넣음, 야근 ----------
{
  const KST = (d, h, m = 0) => Date.UTC(2026, 11, d, h - 9, m); // 2026-12-d h:m 한국시간
  eq(weekEndsAt(KST(16, 12)), KST(21, 6), '수요일 → 다음 월요일 06:00');
  eq(weekEndsAt(KST(21, 5, 59)), KST(21, 6), '월요일 05:59는 아직 지난주');
  eq(weekEndsAt(KST(21, 6)), KST(28, 6));
  eq([nextKstAt(KST(16, 23), '08:00'), nextKstAt(KST(17, 7), '08:00'), nextKstAt(KST(17, 8), '08:00')], [KST(17, 8), KST(17, 8), KST(18, 8)]);
  const W = (name, facility, state, left) => ({ name, facility, done: state === 'Completed', state, left });

  // 먼저 할 스킬(중갑) 레벨업 재료(합금강괴) 몫으로 금속 시설 칸을 비워 두고, 그 가공을 먼저 넣음
  const SHP = {
    alter: {
      합금강괴: { inputs: [{ name: '강철괴', qty: 3 }], makes: 1, src: '확인', fac: '금속 가공 시설', sec: 3000 },
      '철괴(철 광석)': { inputs: [{ name: '철 광석', qty: 10 }], makes: 3, src: '확인', fac: '금속 가공 시설', sec: 30 },
    },
    fac: { '금속 가공 시설': { slots: 7, src: '가득' } },
  };
  const ARM = { name: '사슬 갑옷 장갑S', variant: null, ok: false, reason: 'not_enough_ingredient', makes: 1, inputs: [{ name: '합금강괴', qty: 2 }, { name: '가죽', qty: 1 }] };
  const rdP = {
    ...rd2, skills: [{ name: '중갑 제작', level: 10, ratio: 0.1 }], missions: [], completed: [], works: [], uses: {}, at: KST(16, 12),
    alter: [{ name: '합금강괴', ok: true, makes: 1, reason: '', missing: [] }, { name: '철괴(철 광석)', ok: true, makes: 3, reason: '', missing: [] }],
    craft: { '사슬 갑옷 장갑S': [ARM] }, bag: { ...rd2.bag, 합금강괴: 0, 가죽: 10, 강철괴: 30, '철 광석': 500, 철괴: 0 },
  };
  const needP = [{ name: '철괴', need: 30 }];
  const pP = buildPlan({ read: rdP, settings: ST, need: needP, now: KST(16, 12), shop: SHP });
  const alters = pP.lines.filter((l) => l.kind === 'alter');
  // 12-18 새 순서: 레벨업(제작)이 교환보다 먼저 칸을 쓰고 교환은 남은 칸(짧은 철괴 30초가 긴 합금강괴 50분보다 먼저: 17번)
  eq(alters.map((l) => l.name), ['철괴(철 광석)', ...Array(6).fill('합금강괴')], '중갑 재료(장갑 3개 몫) 6칸, 교환은 남은 1칸');
  ok(alters.slice(1).every((l) => l.pri), '먼저 할 스킬 재료 표시');
  // 먼저 할 스킬이 없어도 레벨업이 교환보다 먼저(표시만 없음)
  const pN0 = buildPlan({ read: rdP, settings: { ...ST, laborLevelFirst: '없음' }, need: needP, now: KST(16, 12), shop: SHP });
  eq(pN0.lines.filter((l) => l.kind === 'alter').map((l) => [l.name, !!l.pri]), [['철괴(철 광석)', false], ...Array(6).fill(['합금강괴', false])]);
  // 비워 둘 칸은 실제로 넣을 만큼만(합금강괴 1번이면 1칸)
  const rdP1 = { ...rdP, bag: { ...rdP.bag, 강철괴: 3 } };
  eq(buildPlan({ read: rdP1, settings: ST, need: needP, now: KST(16, 12), shop: SHP }).lines.filter((l) => l.kind === 'alter').map((l) => l.name),
    [...Array(6).fill('철괴(철 광석)'), '합금강괴'], '강철괴가 3개뿐이면 1칸만 비워 둠');
  // 남은 칸이 먼저 할 스킬 몫뿐이면 이유
  const rdP2 = { ...rdP, works: Array(5).fill(0).map(() => W('철괴(철 광석)', '금속 가공 시설', 'NotStarted', 30)) };
  const pP2 = buildPlan({ read: rdP2, settings: ST, need: [{ name: '철괴', need: 60 }], now: KST(16, 12) + 200_000, shop: SHP });
  ok(pP2.notes.includes('철괴(철 광석): 가공 자리 없음(금속 가공 시설 7칸)'), '레벨업이 남은 2칸을 먼저 써서 교환은 자리 없음');
  eq(pP2.lines.filter((l) => l.kind === 'alter').map((l) => l.name), ['합금강괴', '합금강괴']);

  // 낮: 긴 교환 가공(2시간 30분)은 레벨업 재료 시설(옷감)에 안 넣고 야근으로, 주간 마감 24시간 안이면 넣음
  const SHT = {
    alter: {
      '상급 옷감+': { inputs: [{ name: '상급 옷감', qty: 3 }], makes: 1, src: '확인', fac: '옷감 가공 시설', sec: 9000 },
      '상급 옷감': { inputs: [{ name: '옷감', qty: 2 }], makes: 1, src: '확인', fac: '옷감 가공 시설', sec: 3000 },
      '철괴(철 광석)': { inputs: [{ name: '철 광석', qty: 10 }], makes: 3, src: '확인', fac: '금속 가공 시설', sec: 30 },
    },
    fac: { '옷감 가공 시설': { lv: KST(16, 11) }, '금속 가공 시설': { slots: 7, src: '가득' } },
  };
  const rdT = {
    ...rd2, skills: [], missions: [], completed: [], works: [], uses: {}, at: KST(16, 12),
    alter: ['상급 옷감+', '상급 옷감', '철괴(철 광석)'].map((name) => ({ name, ok: true, makes: 1, reason: '', missing: [] })),
    bag: { ...rd2.bag, '상급 옷감+': 0, '상급 옷감': 50, 옷감: 100, '철 광석': 500, 철괴: 0 },
  };
  const needT = [{ name: '상급 옷감+', need: 2 }];
  const pT = buildPlan({ read: rdT, settings: ST, need: needT, now: KST(16, 12), shop: SHT });
  ok(!pT.lines.some((l) => l.kind === 'alter'), '낮엔 안 넣음');
  ok(pT.notes.includes('상급 옷감+: 긴 가공(150분)이라 낮엔 레벨업 재료 시설(옷감 가공 시설)에 안 넣고 야근 때 넣어요'));
  const tue = { ...SHT, fac: { ...SHT.fac, '옷감 가공 시설': { lv: KST(20, 11) } } };
  eq(buildPlan({ read: { ...rdT, at: KST(20, 12) }, settings: ST, need: needT, now: KST(20, 12), shop: tue }).lines.filter((l) => l.kind === 'alter').length, 2, '일요일 낮(마감 18시간 전)엔 넣음');
  const notLv = { ...SHT, fac: { ...SHT.fac, '옷감 가공 시설': {} } };
  eq(buildPlan({ read: rdT, settings: ST, need: needT, now: KST(16, 12), shop: notLv }).lines.filter((l) => l.kind === 'alter').length, 2, '레벨업 시설이 아니면 그대로 넣음');
  eq(buildPlan({ read: rdT, settings: ST, need: needT, now: KST(16, 12), shop: SHT, mode: '준비' }).lines.filter((l) => l.kind === 'alter').length, 2, '교환 준비는 그대로 넣음');

  // 야근(23:00): 받기는 모든 시설, 긴 가공만 기상 08:00까지 끝나는 만큼(시설은 하나씩 차례로)
  const night = KST(16, 23);
  const rdN = { ...rdT, at: night, works: [W('철괴(철 광석)', '금속 가공 시설', 'Completed', 0), W('철괴(철 광석)', '금속 가공 시설', 'InProgress', 600)] };
  const needN = [{ name: '상급 옷감+', need: 5 }, { name: '철괴', need: 30 }];
  const pN = buildPlan({ read: rdN, settings: ST, need: needN, now: night, shop: SHT, mode: '야근' });
  eq(pN.wakeAt, KST(17, 8));
  eq(pN.lines.map((l) => l.text), [
    '금속 가공 시설 가공품 받기',
    '상급 옷감+ 가공 넣기 (야근: 01:30 끝)', '상급 옷감+ 가공 넣기 (야근: 04:00 끝)', '상급 옷감+ 가공 넣기 (야근: 06:30 끝)',
  ], '방문 시각 전이어도 받고, 2시간 30분 × 3 = 06:30(4번째는 09:00이라 안 넣음)');
  ok(pN.notes.includes('철괴(철 광석): 짧은 가공이라 낮에 넣어요'), '짧은 교환 가공은 낮에');
  ok(!pN.lines.some((l) => ['gather', 'craft', 'fish'].includes(l.kind)), '밤엔 채집·제작 안 함');
  // 시설에 가공 중인 게 있으면 그게 끝난 뒤부터 셈(01:00 + 2시간 30분 × 2 = 06:00)
  const rdN2 = { ...rdN, works: [W('상급 옷감', '옷감 가공 시설', 'InProgress', 7200)] };
  eq(buildPlan({ read: rdN2, settings: ST, need: needN, now: night, shop: SHT, mode: '야근' }).lines.filter((l) => l.kind === 'alter').length, 2);
  // 재료(상급 옷감)가 없으면 그 재료의 긴 가공(50분)을 넣음
  const rdN3 = { ...rdN, works: [], bag: { ...rdN.bag, '상급 옷감': 0 } };
  const pN3 = buildPlan({ read: rdN3, settings: ST, need: [{ name: '상급 옷감+', need: 2 }], now: night, shop: SHT, mode: '야근' });
  eq(pN3.lines.filter((l) => l.kind === 'alter').map((l) => l.name), Array(6).fill('상급 옷감'), '상급 옷감+ 2번에 드는 상급 옷감 6개');
  // 가공 시간을 모르면 밤엔 안 넣음
  const noSec = { ...SHT, alter: { ...SHT.alter, '상급 옷감+': { ...SHT.alter['상급 옷감+'], sec: 0 } } };
  ok(buildPlan({ read: rdN, settings: ST, need: needN, now: night, shop: noSec, mode: '야근' }).notes.includes('상급 옷감+: 가공 시간을 몰라 밤엔 안 넣어요'));
  // 실행기가 켠 자동 낚시만 멈춤(낚시 중이 아니면 stop 줄 없음)
  eq(pN.lines.filter((l) => l.kind === 'stop').length, 0);
  eq(buildPlan({ read: rdN, settings: ST, need: needN, now: night, shop: SHT, mode: '야근', fishing: '농어' }).lines[0].kind, 'stop');
}

// ---------- 17번: 짧은 가공 먼저, 긴 사슬 단계는 앞 단계가 다 모인 뒤, 모르는 가공 시간은 등급으로 어림 ----------
{
  const KST = (d, h, m = 0) => Date.UTC(2026, 11, d, h - 9, m);
  const now = KST(16, 12);
  // 모르는 가공 시간 어림: 정해 둔 값(상급 실크 48분) → 같은 등급의 확인된 시간 가운데 값
  const shE = {
    alter: {
      '철괴(철 광석)': { sec: 30 }, 강철괴: { sec: 300 }, 합금강괴: { sec: 3000 },
      '상급 옷감': { sec: 3000 }, '상급 옷감+': { sec: 9000 }, '목재+': { sec: 360 },
    },
    fac: {},
  };
  eq([gradeOf('상급 옷감+'), gradeOf('실크'), gradeOf('철괴(철 광석)'), gradeOf('최상급 목재')], ['상급|+', '|', '|', '최상급|']);
  eq(estimateSec(shE, '실크'), 300, '실크는 기본 등급(철괴·강철괴·합금강괴 가운데 값 5분) → 짧은 가공');
  eq(estimateSec(shE, '상급 실크'), 2880, '상급 실크는 가공 조사로 48분');
  eq(estimateSec(shE, '상급 가죽'), 3000, '같은 등급(상급 옷감)');
  eq(estimateSec(shE, '최상급 목재'), 0, '같은 등급이 없으면 모름');
  eq(estimateSec({ alter: { ...shE.alter, 실크: { sec: 120 } }, fac: {} }, '실크'), 120, '배운 값은 그대로(어림은 alterKnown에 없을 때만)');

  // 짧은 앞 단계(강철괴 5분)를 넣는 방문엔 같은 금속 시설에 긴 단계(합금강괴 50분)를 안 넣음 → 재료가 다 모인 다음 방문에 필요한 만큼
  const SH7 = {
    alter: {
      합금강괴: { inputs: [{ name: '강철괴', qty: 3 }], makes: 1, src: '확인', fac: '금속 가공 시설', sec: 3000 },
      강철괴: { inputs: [{ name: '철괴', qty: 3 }], makes: 3, src: '확인', fac: '금속 가공 시설', sec: 300 },
    },
    fac: { '금속 가공 시설': { slots: 7, src: '가득' } },
  };
  const ARM7 = { name: '사슬 갑옷 장갑S', variant: null, ok: false, reason: 'not_enough_ingredient', makes: 1, inputs: [{ name: '합금강괴', qty: 2 }, { name: '가죽', qty: 1 }] };
  const rd7 = {
    ...rd2, skills: [{ name: '중갑 제작', level: 10, ratio: 0.1 }], missions: [], completed: [], works: [], uses: {}, at: now,
    alter: [{ name: '합금강괴', ok: true, makes: 1, reason: '', missing: [] }, { name: '강철괴', ok: true, makes: 3, reason: '', missing: [] }],
    craft: { '사슬 갑옷 장갑S': [ARM7] }, bag: { ...rd2.bag, 합금강괴: 0, 가죽: 10, 강철괴: 3, 철괴: 60 },
  };
  const S7 = { ...ST, laborLevel: [{ skill: '중갑 제작', how: '제작', name: '사슬 갑옷 장갑S', variant: null, count: 1 }] };
  const p7 = buildPlan({ read: rd7, settings: S7, need: [], now, shop: SH7 });
  eq(p7.lines.filter((l) => l.kind === 'alter').map((l) => l.name), ['강철괴'], '합금강괴 2개에 강철괴 6개: 모자란 3개(1번)만 짧게 먼저');
  ok(p7.notes.includes('합금강괴: 금속 가공 시설에 짧은 앞 단계를 먼저 넣고, 긴 가공은 재료가 다 모인 다음 방문에 넣어요'));
  const p7b = buildPlan({ read: { ...rd7, bag: { ...rd7.bag, 강철괴: 6 } }, settings: S7, need: [], now, shop: SH7 });
  eq(p7b.lines.filter((l) => l.kind === 'alter').map((l) => l.name), ['합금강괴', '합금강괴'], '다 모이면 필요한 2번만');
  // 앞 단계가 다른 시설이거나 채집이면 되는 만큼 지금 넣음(지금과 같음)
  const SH7o = { ...SH7, alter: { ...SH7.alter, 강철괴: { ...SH7.alter.강철괴, fac: '다른 시설' } } };
  eq(buildPlan({ read: rd7, settings: S7, need: [], now, shop: SH7o }).lines.filter((l) => l.kind === 'alter').map((l) => l.name), ['강철괴', '합금강괴']);

  // 실크(시간 모름, 같은 등급 어림 5분): 12-18부터 시간을 모르면 어림이 짧아도 긴 것으로 봐서 낮엔 레벨업 재료 시설(옷감)에 안 넣음
  const SHS = { alter: { ...shE.alter, '상급 옷감': { sec: 3000, fac: '옷감 가공 시설' }, 실크: { inputs: [{ name: '양털', qty: 5 }], makes: 1, src: '확인', fac: '옷감 가공 시설' } }, fac: { '옷감 가공 시설': { lv: now - 1000 } } };
  const rdS7 = { ...rd2, skills: [], missions: [], completed: [], works: [], uses: {}, at: now, alter: [{ name: '실크', ok: true, makes: 1, reason: '', missing: [] }], bag: { ...rd2.bag, 양털: 100, 실크: 0 } };
  const pS7 = buildPlan({ read: rdS7, settings: { ...ST, laborLate: [{ name: '실크', target: 2 }] }, need: [], now, shop: SHS });
  eq(pS7.lines.filter((l) => l.kind === 'alter').length, 0, '어림 5분이어도 시간을 모르면 레벨업 시설엔 안 넣음');
  ok(pS7.notes.includes('실크: 가공 시간을 몰라 긴 가공으로 보고 낮엔 레벨업 재료 시설(옷감 가공 시설)에 안 넣어요'));
  // 실제로 배운 시간(5분)이면 넣음
  const SHS5 = { ...SHS, alter: { ...SHS.alter, 실크: { ...SHS.alter.실크, sec: 300 } } };
  eq(buildPlan({ read: rdS7, settings: { ...ST, laborLate: [{ name: '실크', target: 2 }] }, need: [], now, shop: SHS5 }).lines.filter((l) => l.kind === 'alter').length, 2, '배운 시간 5분이면 넣음');
}

// ---------- 18번: 먼저 할 스킬이 가공 자리로 막히면 그 사슬 맨 아래 채집 재료부터(다른 스킬 레벨업은 그다음) ----------
{
  const now = Date.UTC(2026, 11, 16, 3);
  const SH8 = {
    alter: {
      합금강괴: { inputs: [{ name: '강철괴', qty: 3 }], makes: 1, src: '확인', fac: '금속 가공 시설', sec: 3000 },
      강철괴: { inputs: [{ name: '철괴', qty: 3 }], makes: 3, src: '확인', fac: '금속 가공 시설', sec: 300 },
      '철괴(철 광석)': { inputs: [{ name: '철 광석', qty: 10 }], makes: 3, src: '확인', fac: '금속 가공 시설', sec: 30 },
    },
    fac: { '금속 가공 시설': { slots: 7, src: '가득' } },
  };
  // 금속 시설이 가득 차서 게임이 금속 가공을 모두 queue_full로 돌려줌
  const full = (name, makes) => ({ name, ok: false, makes, reason: 'queue_full', missing: [] });
  const ARM8 = { name: '사슬 갑옷 장갑S', variant: null, ok: false, reason: 'not_enough_ingredient', makes: 1, inputs: [{ name: '합금강괴', qty: 2 }, { name: '가죽', qty: 1 }] };
  const g8 = [...rd.gather.filter((g) => g.name !== '철 광석' && g.name !== '초파리'), { name: '철 광석', toolOk: true }, { name: '초파리', toolOk: true }];
  const rd8 = {
    ...rd2, skills: [{ name: '중갑 제작', level: 10, ratio: 0.1 }, { name: '곤충 채집', level: 3, ratio: 0.1 }], missions: [], completed: [], works: [], uses: {}, at: now, bagPct: 50,
    alter: [full('합금강괴', 1), full('강철괴', 3), full('철괴(철 광석)', 3)],
    craft: { '사슬 갑옷 장갑S': [ARM8] }, bag: { ...rd2.bag, 합금강괴: 0, 가죽: 10, 강철괴: 3, 철괴: 0, '철 광석': 5 },
  };
  const S8 = { ...ST, laborBagMax: 85, laborBase: [], laborLevel: [
    { skill: '중갑 제작', how: '제작', name: '사슬 갑옷 장갑S', variant: null, count: 1 },
    { skill: '곤충 채집', how: '채집', name: '초파리', variant: null, count: 1 },
  ] };
  const p8 = buildPlan({ read: rd8, settings: S8, need: [], now, shop: SH8, gatherable: g8 });
  const ore = p8.lines.find((l) => l.key === 'gather:철 광석');
  ok(ore, '합금강괴 ← 강철괴 ← 철괴 ← 철 광석: 모자란 철 광석부터 캠');
  eq([ore.skill, ore.target], ['중갑 제작', 10], '철괴 1번에 철 광석 10개 − 가방 5 = 5개 모자람 → 목표 10개(19번 여유)');
  ok(!p8.lines.some((l) => l.key === 'gather:초파리'), '긴 일 빈자리여도 채집 스킬 레벨업은 안 함(12-18)');
  ok(!p8.lines.some((l) => l.kind === 'alter' || l.kind === 'craft'), '가공·제작 줄은 안 넣음(자리 없음)');
  ok(p8.notes.includes('중갑 제작: 가공 자리가 없어 그 재료(철 광석)부터 캐요'));
  // 사슬 재료가 다 있으면 캘 게 없음(채집 스킬 레벨업으로 채우지 않음)
  const p8b = buildPlan({ read: { ...rd8, bag: { ...rd8.bag, '철 광석': 500 } }, settings: S8, need: [], now, shop: SH8, gatherable: g8 });
  ok(!p8b.lines.some((l) => l.key === 'gather:철 광석'));
  ok(!p8b.lines.some((l) => l.key === 'gather:초파리'), '재료가 다 있어도 채집 레벨업은 안 함');
  // 가방이 차면(19번) 사슬 채집도 쉼
  ok(!buildPlan({ read: { ...rd8, bagPct: 90 }, settings: S8, need: [], now, shop: SH8, gatherable: g8 }).lines.some((l) => l.kind === 'gather'));
}

// ---------- 번호 명령(mbny): 정해진 일을 한 응답에 몰아 부르기 ----------
eq(sizeClass(CLI + ' get_items'), 'get_items');
eq(sizeClass(CLI + ' get_items ' + B('{"name":"통나무"}')), 'get_items+');
eq(sizeClass('이상한 명령 a b'), 'etc');
eq(guessSize(CLI + ' get_items'), 130_000, '처음 보는 가방 전체는 크게');
eq(guessSize(CLI + ' get_items', { get_items: 50_000 }), 65_000, '본 크기 + 30%');
eq(guessSize(CLI + ' get_currencies', { get_currencies: 100 }), 2_000, '아주 작아도 2000');
const rdc = planReadCommands({ withGather: true, withMissions: true, craftNames: ['야채볶음'], useNames: ['목재'] }).map((x) => x.cmd);
const grp = packGroups(rdc);
eq(grp.flat(), rdc.map((_, i) => i), '순서 그대로 빠짐없이');
eq(grp[0], [0], '가방 전체(get_items)는 혼자');
ok(grp.every((g) => g.length === 1 || g.reduce((a, i) => a + guessSize(rdc[i]), 0) <= BUNDLE_LIMIT), '묶음마다 한도 안');
ok(grp.length < rdc.length, '작은 것은 묶음');
eq(packGroups([]), []);
const sp = exactSpec({ lines: ['L1', 'L2'], reads: rdc });
eq(sp.commands, ['L1', 'L2', ...rdc]);
eq(sp.order.slice(0, 2), [{ name: '1', idx: [0] }, { name: '2', idx: [1] }], '실행 줄은 하나씩');
ok(sp.order.slice(2).every((o, j) => o.name === 'r' + (j + 1)), '읽기는 r1, r2…');
eq(sp.order.slice(2).flatMap((o) => o.idx), rdc.map((_, i) => i + 2));
ok(/^[a-z0-9]{12}$/.test(sp.policy.nonce) && sp.policy.once === true);
ok(exactSpec({ reads: ['a'] }).policy.nonce !== exactSpec({ reads: ['a'] }).policy.nonce, '작업마다 새 nonce');
const prm = exactPrompt(sp.order);
ok(prm.includes('한 응답') && prm.split('\n').filter((l) => ALIAS_RE.test(l)).length === sp.order.length, '번호만 적음');
ok(!prm.includes(CLI), '긴 명령은 안 보여 줌');
ok(exactPrompt(sp.order, { oneShot: false }).includes('하나씩'));
eq(aliasOf('mbny 2', sp.policy), { name: '2', idx: [1] });
eq(aliasOf(' mbny r1 ', sp.policy).name, 'r1');
eq(aliasOf('mbny 9', sp.policy), null);
eq(aliasOf('mbny 1; ls', sp.policy), null);
eq(aliasOf('mbny 1', { mode: 'exact', commands: ['x'] }), null, '번호 없는 정책');
// 결과 나누기: 명령마다 끝 표시 '@@MBNY <nonce> <번호> <종료코드>@@'
const nz = 'abc123def456';
const btxt = `{"a":1}\n@@MBNY ${nz} 2 0@@\n{"error":"x"}\n@@MBNY ${nz} 3 1@@\n{"cut`;
eq(splitBundle(btxt, nz), [{ i: 2, exitCode: 0, stdout: '{"a":1}' }, { i: 3, exitCode: 1, stdout: '{"error":"x"}' }], '표시가 없는(잘린) 끝은 빠짐');
eq(splitBundle(btxt, 'zzzzzz999999'), [], '다른 nonce는 무시');
eq(splitBundle(btxt, 'a b'), [], '이상한 nonce');
eq(splitBundle(`@@MBNY ${nz} 0 5@@`, nz), [{ i: 0, exitCode: 5, stdout: '' }], '출력 없이 로그아웃(5)');
const pol2 = { mode: 'exact', commands: ['c0', 'c1', 'c2', 'c3'], aliases: { r1: [2, 3] }, nonce: nz };
eq(aliasCalls({ name: 'r1', idx: [2, 3] }, pol2, { text: btxt, startedAt: 1, endedAt: 9 }).map((c) => [c.command, c.ok, c.exitCode, c.stdout, c.denied]),
  [['c2', true, 0, '{"a":1}', false], ['c3', false, 1, '{"error":"x"}', false]]);
eq(aliasCalls({ name: '1', idx: [0] }, pol2, { text: btxt, startedAt: 1, endedAt: 9 }), [], '다른 번호의 표시는 안 씀');
// max-turns 1 작업은 '한도까지 했음'이 정상 끝
eq(resultIsError({ type: 'result', subtype: 'error_max_turns', is_error: true }, 1), false);
eq(resultIsError({ type: 'result', subtype: 'error_max_turns', is_error: true }, 0), true);
eq(resultIsError({ type: 'result', subtype: 'success', is_error: false }, 0), false);
eq(resultIsError({ type: 'result', subtype: 'error_during_execution', is_error: true }, 1), true);
// 감시 훅: 번호 → 정해진 명령 + 끝 표시(셸 내장 echo만), 번호마다 한 번만
const ad = fs.mkdtempSync(path.join(os.tmpdir(), 'mobinoye-alias-'));
const apol = path.join(ad, 'policy.json');
const asp = exactSpec({ lines: [CLI + ' stop_action'], reads: [list[1].cmd, list[2].cmd] });
fs.writeFileSync(apol, JSON.stringify(asp.policy));
const ag = (command) => {
  const p = spawnSync(process.execPath, [path.join(root, 'runner', 'guard.cjs'), apol], { input: JSON.stringify({ tool_name: 'Bash', tool_input: { command } }), encoding: 'utf8' });
  if (p.status !== 0) return { code: p.status };
  const h = JSON.parse(p.stdout).hookSpecificOutput;
  return { d: h.permissionDecision, cmd: h.updatedInput && h.updatedInput.command, why: h.permissionDecisionReason };
};
const n1 = asp.policy.nonce;
eq(ag('mbny 1'), { d: 'allow', cmd: `${CLI} stop_action; echo "@@MBNY ${n1} 0 $?@@"`, why: '허용된 커넥터 명령' });
eq(ag('mbny r1').cmd, `${list[1].cmd}; echo "@@MBNY ${n1} 1 $?@@"; ${list[2].cmd}; echo "@@MBNY ${n1} 2 $?@@"`, '읽기는 셸 한 번에 이어서');
eq(ag('mbny 1').d, 'deny', '같은 번호 두 번째는 거절');
ok(/한 번만/.test(ag('mbny r1').why));
for (const bad of ['mbny 2', 'mbny 1; ls', 'mbny  1', 'MBNY 1', 'mbny r1 && ls', 'mbny ../x', list[1].cmd + '; ls']) eq(ag(bad).d, 'deny', bad);
eq(ag(list[1].cmd).d, 'deny', '번호 명령 작업에서는 긴 명령을 직접 못 씀(번호마다 한 번만 지키려고)');
const decA = (pol, command, once = () => true) => decide({ tool_name: 'Bash', tool_input: { command } }, pol, { once }).ok;
eq(decA({ ...asp.policy, nonce: undefined }, 'mbny 1'), false, 'nonce 없음');
eq(decA({ ...asp.policy, nonce: 'A B' }, 'mbny 1'), false, '이상한 nonce');
eq(decA({ mode: 'exact', commands: ['echo $(id)'], aliases: { 1: [0] }, nonce: 'abcdef123456' }, 'mbny 1'), false, '셸 특수문자가 든 명령은 안 바꿈');
eq(decA({ mode: 'exact', commands: ['a'], aliases: { 1: [5] }, nonce: 'abcdef123456' }, 'mbny 1'), false, '없는 명령을 가리킴');
eq(decA({ ...asp.policy, once: false }, 'mbny 1', () => false), true, 'once가 아니면 몇 번이든');
eq(decide({ tool_name: 'Bash', tool_input: { command: 'mbny 1' } }, asp.policy).ok, false, '한 번만인지 확인 못 하면 거절');
eq(decide({ tool_name: 'Bash', tool_input: { command: 'mbny 1', run_in_background: true } }, asp.policy, { once: () => true }).ok, false, '백그라운드 거절');
fs.rmSync(ad, { recursive: true, force: true });

// 요리인지: 가방 분류가 있으면 그것으로, 없으면 끝말(설탕·가죽은 재료)
eq([isFood('야채볶음'), isFood('호박 수프'), isFood('설탕'), isFood('상급 생가죽'), isFood('상급 가죽')], [true, true, false, false, false]);
eq(isFood('글리니스 수제 케이크', { '글리니스 수제 케이크': 'Ingredient' }), false, '분류가 재료면 재료');
eq(isFood('농어 매운탕', { '농어 매운탕': 'Food' }), true);
eq(isFood('특제 기력 보충 라임 주스', { '특제 기력 보충 라임 주스': 'QuickSlot' }), false);

// 사다 주세요: 이번 주 남은 교환 기준, 직접 구할 재료만(요리·채집 재료는 빼고), 살 개수 = 필요 − 가방
{
  const R = (name, how, inputs = [], makes = 1) => ({ name, how, makes, variant: null, inputs: inputs.map(([n2, q]) => ({ name: n2, qty: q })) });
  const BS = { laborRecipes: [
    R('크림소스 스테이크', '요리', [['고기', 10], ['생크림', 2], ['마늘', 2], ['후추', 3]]),
    R('가든 샐러드', '요리', [['양배추', 8], ['파스닙', 10], ['셀러리', 2], ['마요네즈', 4], ['허브', 10]]),
    R('마요네즈', '가공', [['달걀', 10], ['식용유', 2]], 3),
    R('고기', '직접'), R('마늘', '직접'), R('후추', '직접'), R('셀러리', '직접'), R('식용유', '직접'), R('연금술 부스러기', '직접'), R('야채볶음', '직접'),
    R('사과 수플레', '요리', [['사과', 8], ['설탕', 4]]), R('설탕', '직접'),
  ] };
  const bread = { bag: { 고기: 4, 셀러리: 2, '가든 샐러드': 1, 마요네즈: 3, '연금술 부스러기': 33745 }, alter: [], craft: {}, cats: {} };
  const bg = ['양배추', '파스닙', '허브', '달걀'].map((name) => ({ name, toolOk: true }));
  const week = [{ name: '크림소스 스테이크', need: 1 }, { name: '가든 샐러드', need: 4 }, { name: '연금술 부스러기', need: 15 }, { name: '야채볶음', need: 2 }];
  const bl = buyList({ read: bread, settings: BS, week, gatherable: bg });
  eq(bl, [
    { name: '고기', need: 10, bag: 4, buy: 6, for: ['크림소스 스테이크'] },
    { name: '마늘', need: 2, bag: 0, buy: 2, for: ['크림소스 스테이크'] },
    { name: '후추', need: 3, bag: 0, buy: 3, for: ['크림소스 스테이크'] },
    { name: '셀러리', need: 6, bag: 2, buy: 4, for: ['가든 샐러드'] },
    { name: '식용유', need: 6, bag: 0, buy: 6, for: ['가든 샐러드'] },
    { name: '연금술 부스러기', need: 15, bag: 33745, buy: 0, for: ['교환'] },
  ], '샐러드 3개(가방 1) → 셀러리 6, 마요네즈 12 − 가방 3 = 9 → 가공 3번 → 식용유 6, 채집·직접 요리(야채볶음)는 빠짐');
  // 가공 재료가 제작표에 없으면 가공 목록의 모자란 재료로
  const BS2 = { laborRecipes: BS.laborRecipes.map((r) => (r.name === '마요네즈' ? R('마요네즈', '가공') : r)) };
  const bl2 = buyList({ read: { ...bread, alter: [{ name: '마요네즈', ok: false, makes: 3, reason: '', missing: [{ name: '식용유', req: 2, own: 0 }] }] }, settings: BS2, week, gatherable: bg });
  eq(bl2.find((r) => r.name === '식용유').need, 6);
  eq(buyList({ read: { ...bread, alter: [{ name: '마요네즈', ok: true, makes: 3, reason: '', missing: [] }] }, settings: BS2, week, gatherable: bg }).some((r) => r.name === '식용유'), false, '넣을 수 있는 가공은 재료를 몰라서 셈하지 않음');
  eq(buyList({ read: bread, settings: BS, week: [], gatherable: bg }), []);
  eq(buyList({ read: bread, settings: BS, week: [{ name: '사과 수플레', need: 2 }], gatherable: [...bg, { name: '사과', toolOk: true }] }),
    [{ name: '설탕', need: 8, bag: 0, buy: 8, for: ['사과 수플레'] }], '설탕은 끝말이 탕이어도 재료(사다 주세요)');
  // 다듬기: 처음부터 넉넉한 건 빼고, 모자랐다가 들어온 건 하루 동안 자동 체크로 남김
  const T0 = 1_000_000_000;
  const k1 = keepBuy(bl, {}, T0);
  eq(k1.rows.map((r) => r.name), ['고기', '마늘', '후추', '셀러리', '식용유'], '연금술 부스러기는 처음부터 있어서 안 보임');
  const fresh = refreshBuyBag(k1.rows, { 셀러리: 6, '식용 유': 1, 양파: 3 }, ['셀러리', '식용유', '고기']);
  eq(fresh.map((r) => [r.name, r.bag, r.buy]), [['고기', 0, 10], ['마늘', 0, 2], ['후추', 0, 3], ['셀러리', 6, 0], ['식용유', 1, 5]], '점호로 읽은 이름만 고침(없으면 0)');
  const k2 = keepBuy(fresh, k1.short, T0 + 60 * 60_000);
  eq(k2.rows.find((r) => r.name === '셀러리').buy, 0, '가방에 들어온 셀러리는 자동 체크로 남음');
  const k3 = keepBuy(fresh, k2.short, T0 + BUY_KEEP_MS + 1);
  eq(k3.rows.some((r) => r.name === '셀러리'), false, '하루 지나면 빠짐');
  ok(!('셀러리' in k3.short));
  eq(refreshBuyBag(fresh, null, ['셀러리']), fresh, '가방을 못 읽으면 그대로');
}

// ---------- 20번: 노동 작업분 = 실행기 명령이 바꾼 양(쉬는 시간·팝업 대기에 직접 한 교환·구매는 안 섞임) ----------
{
  const ok1 = (body) => esc({ status: 'accepted', body });
  const C = (line, stdout, ex = {}) => ({ command: line.cmd, ok: true, denied: false, exitCode: 0, stdout, ...ex });
  const alter = (name) => ({ kind: 'alter', name, cmd: connectorCmd('execute_altering', { displayName: name }) });
  const shop = emptyShop();
  // 경갑 레벨업 가공: 가죽 1번 넣을 때 생가죽 2개(가방 차이로 배운 재료)
  shop.alter['가죽'] = { inputs: [{ name: '생가죽', qty: 2 }], makes: 1, tried: 2, fac: '가죽 가공 시설', sec: 600, src: '가방 차이로 확인' };
  const hideAlter = alter('가죽');
  const glove = { kind: 'craft', name: '가죽 갑옷 장갑S', variant: null, count: 3, cmd: connectorCmd('execute_crafting', { displayName: '가죽 갑옷 장갑S', craftCount: 3 }) };
  const craft = { '가죽 갑옷 장갑S': [{ name: '가죽 갑옷 장갑S', variant: null, ok: true, makes: 1, inputs: [{ name: '가죽', qty: 4 }, { name: '생가죽', qty: 1 }] }] };
  const read = { key: 'items', cmd: ITEMS_CMD };
  let w = workChange([
    C(read, '{"items":[]}'),
    C(hideAlter, ok1({ result: 'queued' })),
    C(hideAlter, ok1({ result: 'queued' })),
    C(glove, ok1({ result: 'completed', craftCount: 3, rewards: [{ DisplayName: '가죽 갑옷 장갑S', Count: 3 }] })),
  ], [hideAlter, hideAlter, glove], { shop, craft });
  eq(w.items, { 생가죽: -7, 가죽: -12, '가죽 갑옷 장갑S': 3 }, '경갑 레벨업 가공·제작이 쓴 생가죽(2×2 + 1×3)은 실행기 작업분(a)으로 빠짐');
  eq([w.gold, w.unknown], [0, []]);

  // 받기(rewards + criticalRewards, 모양이 달라도), 채집(캔 만큼만, 멈춰도·넘어져도), 거절·막힌 줄·읽기는 안 셈
  const collect = { kind: 'collect', name: '가죽 가공 시설', pick: '가죽', cmd: connectorCmd('complete_altering_work', { displayName: '가죽' }) };
  const logs = { kind: 'gather', name: '통나무', cmd: connectorCmd('execute_gathering', { displayName: '통나무' }) };
  const blocked = alter('상급 옷감');
  w = workChange([
    C(collect, ok1({ collected: 2, rewards: [{ Name: '가죽', Amount: 2 }], criticalRewards: { 가죽: 1 } })),
    C(logs, ok1({ result: 'completed', gained: 12 })),
    C(logs, esc({ status: 'accepted', body: { error: 'interrupted_by_attack', gained: 3 } })),
    C(logs, '', { denied: true }),
    C(blocked, esc({ status: 'accepted', body: { error: 'not_enough_ingredient', message: 'x' } })),
  ], [collect, logs, blocked], { shop });
  eq(w.items, { 가죽: 3, 통나무: 15 });

  // 골드: 결과의 cost만(정령의 날개 같은 다른 재화는 안 셈), 재료를 모르는 가공은 따로 알림
  const unk = alter('모르는 가공품');
  w = workChange([
    C(hideAlter, ok1({ result: 'queued', cost: { currency: '골드', spent: 500, remaining: 1000 } })),
    C(unk, ok1({ result: 'queued', cost: { currency: '정령의 날개', spent: 1 } })),
  ], [hideAlter, unk], { shop });
  eq([w.items, w.gold, w.unknown], [{ 생가죽: -2 }, -500, ['모르는 가공품']]);
  eq(goldCost({ cost: 300 }), 300);
  eq(goldCost({}), 0);
  eq(rewardItems([{ DisplayName: '가죽', Quantity: 2 }, { name: '실' }, null]), [{ name: '가죽', qty: 2 }, { name: '실', qty: 1 }], '개수가 없으면 1개');
  eq(rewardItems({ 가죽: 2, x: '?' }), [{ name: '가죽', qty: 2 }]);
  eq(workChange([], [], {}), { items: {}, gold: 0, unknown: [] });

  // 미션·성장 가이드: 노동도 15분마다 같이 읽어 서버가 바로 판정
  const ml = planReadCommands({ withMissions: true });
  const md = parseRead(ml, [
    { command: ml.find((x) => x.key === 'daily').cmd, exitCode: 0, stdout: esc([{ Title: '꼬르륵', CurrentCount: 2, GoalCount: 2, IsCompleted: true }]) },
    { command: ml.find((x) => x.key === 'weekly').cmd, exitCode: 0, stdout: esc({ error: 'loading' }) },
    { command: ml.find((x) => x.key === 'growth').cmd, exitCode: 0, stdout: esc({ Contents: [{ Target: '어비스', DayType: 'Weekly', IsUnlocked: true, IsCompleted: false, RemainingCount: 3 }] }) },
  ]);
  eq(md.missionsOk, { daily: true, weekly: false }, '못 읽은 주간 미션은 판정에 안 보냄');
  eq(md.growth, [{ target: '어비스', dayType: 'Weekly', unlocked: true, done: false, remaining: 3 }], '점호와 같은 모양');
  eq(parseRead(planReadCommands({ withMissions: false }), []).growth, null);

  // 야근 중 팝업: 이번 묶음 계획에서 못 넣은 가공을 시설별로
  const np = { lines: [
    { kind: 'alter', name: '상급 옷감+', fac: '옷감 가공 시설' }, { kind: 'alter', name: '상급 옷감+', fac: '옷감 가공 시설' },
    { kind: 'alter', name: '철괴', fac: '금속 가공 시설' }, { kind: 'collect', name: '옷감 가공 시설' }, { kind: 'alter', name: '목재' },
  ] };
  eq(nightLeft(np, { '상급 옷감+': 1 }), ['옷감 가공 시설(상급 옷감+ 1건)', '금속 가공 시설(철괴 1건)', '시설 모름(목재 1건)']);
  eq(nightLeft(np, { '상급 옷감+': 2, 철괴: 1, 목재: 1 }), [], '다 넣었으면 없음');
  eq(nightLeft(null, {}), [], '계획 전에 막혔으면 모름');
}

// ---------- 22번: 같은 이름 가공 (가~라) ----------
{
  const A = (name, ok, makes, reason = '', missing = []) => ({ name, ok, makes, reason: ok ? '' : reason, missing });
  const FAC = 'insufficient_facility_level';
  const LACK = 'not_enough_ingredient';
  const FULL = 'queue_full';
  const iron = { ...rd2, alter: [], works: [], bag: { ...rd2.bag, '철 광석': 100 } };
  const late = (name) => ({ ...ST, laborLate: [{ name, target: 5 }] });
  const planOf = (alter, opts = {}) => buildPlan({ read: { ...iron, alter }, settings: late(opts.name || '철괴'), need: [], now: 1000, ...opts });

  // 가) 12-17 실제 원인: 이름이 딱 '철괴'인 대량 레시피(×50, 시설 레벨 부족)가 '철괴(철 광석)'보다 먼저 골라졌다
  const p1 = planOf([A('철괴(광석)', false, 3, LACK, [{ name: '광석', req: 20, own: 0 }]), A('철괴(철 광석)', true, 3), A('철괴', false, 50, FAC)]);
  ok(p1.lines.some((l) => l.key === 'alter:철괴(철 광석)'), '철괴: 넣을 수 있는 철괴(철 광석)으로');
  ok(!p1.lines.some((l) => l.key === 'alter:철괴'), '시설 레벨 부족 철괴는 안 넣음');
  eq(p1.blocks, [], '하나라도 되면 막지 않음');
  ok(!p1.lines.find((l) => l.key === 'alter:철괴(철 광석)').same, '이름이 하나뿐이면 같은 이름 확인 없음');

  // 라) 33번(12-18): 같은 이름을 이름으로 넣으면 게임은 목록의 첫 항목을 넣는다. 첫 번째 시설 레벨 부족이면 둘째가 되어도 안 넣음
  const p2 = planOf([A('철괴', false, 50, FAC), A('철괴', true, 3)]);
  ok(!p2.lines.some((l) => l.key === 'alter:철괴'), '첫 항목이 시설 레벨 부족이면 안 넣음');
  eq(p2.blocks, [{ key: 'alter:철괴', reason: '시설 레벨 부족' }], '이번 묶음에서만 뺌');
  // 첫 항목이 되면 넣음(처음 한 번은 확인용 1번, 첫 항목의 만드는 수)
  const p2r = planOf([A('철괴', true, 3), A('철괴', false, 50, FAC)]);
  const l2 = p2r.lines.filter((l) => l.key === 'alter:철괴');
  eq([l2.length, l2[0].verify, l2[0].same, l2[0].makes], [1, true, '3,50', 3], '같은 이름: 확인용 1번, 첫 항목의 만드는 수');
  eq(p2r.blocks, []);
  // 확인한 뒤(같은 모양)에는 확인 없이 여러 번
  const shopOk = { alter: { 철괴: { inputs: [{ name: '철 광석', qty: 10 }], makes: 3, src: '확인', fac: '금속 가공 시설', same: { sig: '3,50', tried: '3,50', went: '철 광석 −10' } } }, fac: {} };
  const l2b = planOf([A('철괴', true, 3), A('철괴', false, 50, FAC)], { shop: shopOk }).lines.filter((l) => l.key === 'alter:철괴');
  ok(l2b.length > 1 && !l2b[0].verify, '확인한 뒤에는 여러 번(확인 없이)');
  // 모양이 바뀌면(레시피가 또 생김) 다시 확인
  const l2c = planOf([A('철괴', true, 3), A('철괴', false, 50, FAC), A('철괴', true, 9)], { shop: shopOk }).lines.filter((l) => l.key === 'alter:철괴');
  eq([l2c.length, l2c[0].verify, l2c[0].same], [1, true, '3,50,9'], '같은 이름 모양이 바뀌면 다시 확인');

  // 라) 둘 다 안 됨 → 이번 묶음에서만 뺌(계획의 blocks, 실행기는 시간으로 막지 않음)
  const p3 = planOf([A('철괴', false, 50, FAC), A('철괴', false, 3, 'insufficient_skill_level')]);
  ok(!p3.lines.some((l) => l.key === 'alter:철괴'));
  eq(p3.blocks, [{ key: 'alter:철괴', reason: '시설 레벨 부족' }], '목록만 보고 안 됨 → 계획의 blocks(이번 묶음만)');

  // 라) 해 보고 실패(커넥터로 못 넣음) → 06:00까지 안 함, 목록에서 시설 레벨 부족이 사라지면 바로 다시
  const now = Date.UTC(2026, 11, 17, 9, 0); // 18:00 KST
  const bl = blockFor({ kind: 'alter', name: '철괴', same: '50,3' }, FAC, { now, hours: 3 * 3_600_000 });
  eq([bl.until, bl.reason, bl.same, bl.alert], [nextKstAt(now, '06:00'), '커넥터로 못 넣음(같은 이름 레시피)', '50,3', true]);
  eq(new Date(bl.until + 9 * 3_600_000).toISOString().slice(0, 16), '2026-12-18T06:00', '다음 날 06:00');
  const blocked = { 'alter:철괴': { until: bl.until, name: '철괴', reason: bl.reason, same: '50,3' } };
  const p4 = buildPlan({ read: { ...iron, alter: [A('철괴', false, 50, FAC), A('철괴', true, 3)] }, settings: late('철괴'), need: [], now, blocked });
  ok(!p4.lines.some((l) => l.key === 'alter:철괴') && !p4.unblocks.length, '목록에 시설 레벨 부족이 그대로면 06:00까지 안 함');
  const p5 = buildPlan({ read: { ...iron, alter: [A('철괴', true, 50), A('철괴', true, 3)] }, settings: late('철괴'), need: [], now, blocked });
  eq(p5.unblocks, ['alter:철괴'], '시설 레벨 부족이 사라지면 바로 풂');
  const l5 = p5.lines.filter((l) => l.key === 'alter:철괴');
  eq([l5.length, l5[0].verify], [1, true], '풀린 뒤 첫 번은 다시 확인(어느 레시피가 들어갈지 또 모름)');
  // 다) 실제 실패: 같은 이름이 아닌 시설 레벨 부족은 30분 + 알림, 다른 막힘은 설정 시간
  const b30 = blockFor({ kind: 'alter', name: '합금강괴' }, FAC, { now, hours: 3 * 3_600_000 });
  eq([b30.until - now, b30.reason, b30.alert, b30.same], [FAC_BLOCK_MS, '시설 레벨 부족', true, undefined]);
  eq(FAC_BLOCK_MS, 30 * 60_000);
  const bh = blockFor({ kind: 'craft', name: '장갑' }, 'insufficient_skill_level', { now, hours: 3 * 3_600_000 });
  eq([bh.until - now, bh.alert], [3 * 3_600_000, undefined]);
  ok(/직접 넣거나 .*레벨을 올려/.test(toastForAlterBlock('철괴', '금속 가공 시설', true).body), '커넥터로 못 넣음 알림');
  ok(/30분 뒤/.test(toastForAlterBlock('합금강괴', '', false).body));

  // 4) 12-17 가공 목록의 같은 이름 16종(모양 그대로): 계획·공방표·제작표가 모두 첫 항목(이름으로 넣으면 들어가는 것, 33번)으로 셈.
  //    pickAlter(가장 좋은 것 고르기)는 이름이 다른 것끼리(철괴(철 광석)·철괴(광석))만 씀
  const SAME = {
    강철괴: [A('강철괴', false, 3, LACK, [{ name: '철괴', req: 3, own: 0 }]), A('강철괴', false, 50, FAC)],
    은합금괴: [A('은합금괴', false, 3, LACK, [{ name: '특수강괴', req: 5, own: 0 }]), A('은합금괴', true, 3)],
    운철괴: [A('운철괴', true, 3), A('운철괴', false, 3, FAC)],
    목재: [A('목재', true, 3), A('목재', false, 50, FAC)],
    '목재+': [A('목재+', true, 3), A('목재+', false, 50, FAC)],
    '최상급 목재': [A('최상급 목재', false, 3, LACK, [{ name: '상급 목재+', req: 5, own: 3 }]), A('최상급 목재', true, 3)],
    '최상급 목재+': [A('최상급 목재+', false, 3, LACK, [{ name: '최상급 목재', req: 5, own: 1 }, { name: '최상급 통나무+', req: 20, own: 0 }]), A('최상급 목재+', false, 3, FAC)],
    옷감: [A('옷감', false, 3, FULL), A('옷감', false, 50, FAC)],
    실크: [A('실크', false, 2, FULL), A('실크', false, 34, FAC)],
    '옷감+': [A('옷감+', false, 3, FULL), A('옷감+', false, 50, FAC)],
    '최상급 옷감': [A('최상급 옷감', false, 3, FULL), A('최상급 옷감', false, 3, FULL)],
    '최상급 옷감+': [A('최상급 옷감+', false, 3, FULL), A('최상급 옷감+', false, 3, FAC)],
    가죽: [A('가죽', true, 3), A('가죽', false, 50, FAC)],
    '가죽+': [A('가죽+', false, 3, LACK, [{ name: '가죽', req: 3, own: 0 }]), A('가죽+', false, 50, FAC)],
    '최상급 가죽': [A('최상급 가죽', false, 3, LACK, [{ name: '상급 가죽+', req: 5, own: 0 }, { name: '타닌 가루', req: 16, own: 5 }]), A('최상급 가죽', false, 3, LACK, [{ name: '타닌 가루', req: 16, own: 5 }])],
    '최상급 가죽+': [A('최상급 가죽+', false, 3, LACK, [{ name: '최상급 가죽', req: 5, own: 0 }, { name: '타닌 가루', req: 20, own: 5 }]), A('최상급 가죽+', false, 3, FAC)],
  };
  const all = Object.values(SAME).flat();
  for (const [name, group] of Object.entries(SAME)) {
    const best = nameAlter(group);
    const rank = alterRank(best);
    eq(best, group[0], name + ': 첫 항목');
    eq(alterRank(pickAlter(group)), Math.min(...group.map(alterRank)), name + ': pickAlter는 가장 좋은 순서(됨 → 재료 부족·자리 없음 → 그 밖)');
    eq(sameSig(group), group.map((a) => a.makes).join(','), name + ': 같은 이름 모양');
    // 계획(가공 목록 전체가 있을 때도)
    const p = buildPlan({ read: { ...iron, alter: all, bag: { ...iron.bag, 철괴: 100, '상급 목재+': 3, '최상급 목재': 1, 가죽: 0, '타닌 가루': 5 } }, settings: late(name), need: [], now: 1000 });
    const ls = p.lines.filter((l) => l.key === 'alter:' + name);
    if (rank === 0) eq([ls.length, ls[0].verify, ls[0].same], [1, true, sameSig(group)], name + ': 첫 항목이 되면 넣음(처음은 확인용 1번)');
    else eq(ls.length, 0, name + ': 첫 항목이 안 되면 안 넣음(둘째가 되어도)');
    eq(p.blocks.some((b) => b.key === 'alter:' + name), rank === 2, name + ': 막는 건 첫 항목이 재료·자리 말고 다른 이유로 안 될 때만(이번 묶음만)');
    // 공방표 배우기(learnRead)도 첫 항목: 재료 부족일 때만 그 모자란 재료를 배움
    const sh = emptyShop();
    learnRead(sh, { alter: group, works: [] }, 1);
    eq(sh.alter[name].same.sig, sameSig(group), name + ': 같은 이름 기록');
    eq(sh.alter[name].same.list, sameText(group), name + ': 됨·이유·모자란 재료로 구분');
    const k = alterKnown(sh, name);
    if (best.reason === LACK) eq(k.inputs, best.missing.map((m) => ({ name: m.name, qty: m.req })), name + ': 고른 것의 모자란 재료');
    else ok(!k.inputs.length || k.src === '기본값', name + ': 고른 것이 재료 부족이 아니면 재료를 안 배움');
  }
  // 제작표 찾기(recipesFromLookup)도 같은 순서
  const lk = recipeLookupCommands(['은합금괴']);
  const lkCalls = [{ command: lk.find((x) => x.key === 'a:은합금괴').cmd, exitCode: 0, stdout: esc({ items: [
    { DisplayName: '은합금괴', Alterable: false, ProducedPerWork: 50, Reason: FAC, MissingIngredients: [] },
    { DisplayName: '은합금괴', Alterable: false, ProducedPerWork: 3, Reason: LACK, MissingIngredients: [{ DisplayName: '특수강괴', Required: 5, Owned: 0 }] },
  ] }) }];
  eq(recipesFromLookup(['은합금괴'], lk, lkCalls).rows[0], { name: '은합금괴', how: '가공', makes: 50, variant: null, inputs: [] }, '제작표도 첫 항목(이름으로 넣으면 들어가는 것, 33번)');

  // 2) 이름으로 넣었을 때 실제로 들어간 레시피(가방 차이) → 공방표
  const sh = emptyShop();
  learnRead(sh, { alter: SAME.목재, works: [] }, 1);
  eq(shopRows(sh, [{ kind: '같은 이름', name: '목재' }]), [], '재료를 모르면 공방표 줄 없음');
  learnDiff(sh, '목재', { 통나무: 30, 우유: 5 }, { 통나무: 20, 우유: 5 }, { makes: 3, same: '3,50', now: 2 });
  eq([sh.alter.목재.same.went, sh.alter.목재.same.tried], ['통나무 −10', '3,50'], '들어간 레시피 = 가방 차이');
  const row = shopRows(sh, [{ kind: '같은 이름', name: '목재' }])[0];
  eq(row, { kind: '가공 재료', name: '목재', value: '통나무 10 → 3개 · 가방 차이로 확인 · 같은 이름 2개(됨 ×3 / 시설 레벨 부족 ×50) · 이름으로 넣으니 통나무 −10' });
  eq(shopFromRows([row]).alter.목재, { inputs: [{ name: '통나무', qty: 10 }], makes: 3, src: '확인' }, '덧붙인 글이 있어도 시트에서 다시 읽힘');
  // 실패 기록은 다시 확인되면 지워짐
  sh.alter.목재.same = { ...sh.alter.목재.same, tried: '', fail: '이름으로 넣으면 시설 레벨 부족 레시피(커넥터로 못 넣음)' };
  ok(shopRows(sh, [{ kind: '가공 재료', name: '목재' }])[0].value.endsWith('이름으로 넣으면 시설 레벨 부족 레시피(커넥터로 못 넣음)'));
  learnDiff(sh, '목재', { 통나무: 30 }, { 통나무: 20 }, { makes: 3, same: '3,50', now: 3 });
  eq([sh.alter.목재.same.fail, sh.alter.목재.same.went], [undefined, '통나무 −10']);
  // 같은 이름이 하나로 돌아오면 기록을 지움
  learnRead(sh, { alter: [A('목재', true, 3)], works: [] }, 4);
  eq(sh.alter.목재.same, undefined);
}

// ---------- 20번: 채집 작업분 = 채집 바로 앞뒤 가방 차이 ----------
{
  const G = (name) => ({ key: 'gather:' + name, kind: 'gather', name, text: name + ' 채집', cmd: connectorCmd('execute_gathering', { displayName: name }) });
  const AL = { key: 'alter:목재', kind: 'alter', name: '목재', text: '목재 가공 넣기', cmd: connectorCmd('execute_altering', { displayName: '목재' }) };
  const R = (t) => ({ key: 'read:items:' + t, kind: 'read', cmd: ITEMS_CMD, text: 'x' });
  const shape = (run) => run.map((l) => (l.kind === 'read' ? (l.cmd === GOLD_CMD ? 'g' : 'R') : l.kind === 'gather' ? 'G' : l.kind[0]));
  eq(shape(withBagReads([AL, G('나무'), G('달걀'), AL])), ['a', 'g', 'R', 'G', 'g', 'R', 'G', 'g', 'R', 'a'], '이어진 채집은 사이 읽기(골드·가방)를 같이 씀');
  eq(shape(withBagReads([R('전'), AL, R('후'), G('나무')])), ['R', 'a', 'R', 'g', 'G', 'g', 'R'], '가공 재료 확인의 뒤 읽기를 채집 앞 읽기로 씀(골드만 더함)');
  eq(shape(withBagReads([G('나무'), R('전'), AL, R('후')])), ['g', 'R', 'G', 'g', 'R', 'a', 'R'], '채집 뒤 가방 읽기가 가공 재료 확인의 앞 읽기(가공 바로 앞)');
  eq(shape(withBagReads([AL])), ['a'], '채집이 없으면 그대로');
  eq(shape(withBagReads([AL, G('나무')], ITEMS_CMD, null)), ['a', 'R', 'G', 'R'], '골드 명령이 없으면 가방만');
  const rr = withBagReads([G('a'), G('b')]).filter((l) => l.kind === 'read');
  ok(rr.every((l) => (l.cmd === ITEMS_CMD && l.key.startsWith('read:items:g')) || (l.cmd === GOLD_CMD && l.key.startsWith('read:gold:g'))));
  eq(new Set(rr.map((l) => l.key)).size, rr.length, '읽기 줄 key는 모두 다름');

  const ok1 = (body) => esc({ status: 'accepted', body });
  const call = (cmd, stdout, ex = {}) => ({ command: cmd, ok: true, denied: false, exitCode: 0, stdout, ...ex });
  const bag = (o) => esc(Object.entries(o).map(([DisplayName, Count]) => ({ DisplayName, Count, Location: 'inventory' })));
  const tree = G('나무');
  // 같은 자리에서 같이 나온 것(나무 진액)도 실행기 몫. 줄어든 것(먹은 음식)은 안 셈
  let w = workChange([
    call(ITEMS_CMD, bag({ 통나무: 10, '나무 진액': 2, 빵: 3 })),
    call(tree.cmd, ok1({ result: 'completed', gained: 20 })),
    call(ITEMS_CMD, bag({ 통나무: 30, '나무 진액': 5, 빵: 2 })),
  ], [tree], { shop: emptyShop() });
  eq(w.items, { 통나무: 20, '나무 진액': 3 }, '채집 = 앞뒤 가방 차이 중 늘어난 것');
  // 앞뒤 읽기가 없으면(퇴근으로 끊김 등) 그 이름만(gained)
  w = workChange([call(ITEMS_CMD, bag({ 통나무: 10 })), call(tree.cmd, ok1({ result: 'stopped', gained: 7 }))], [tree], { shop: emptyShop() });
  eq(w.items, { 나무: 7 }, '뒤 읽기가 없으면 gained');
  w = workChange([call(tree.cmd, ok1({ result: 'completed', gained: 4 })), call(ITEMS_CMD, bag({ 통나무: 10 }))], [tree], { shop: emptyShop() });
  eq(w.items, { 나무: 4 }, '앞 읽기가 없으면 gained');
  w = workChange([call(ITEMS_CMD, '{"error":"loading"}', { exitCode: 0 }), call(tree.cmd, ok1({ gained: 2 })), call(ITEMS_CMD, bag({ 통나무: 1 }))], [tree], { shop: emptyShop() });
  eq(w.items, { 나무: 2 }, '못 읽은 가방이면 gained');
  // 이어진 채집 둘: 가운데 읽기를 같이 씀
  const egg = G('달걀');
  w = workChange([
    call(ITEMS_CMD, bag({ 통나무: 0, 달걀: 1 })),
    call(tree.cmd, ok1({ gained: 5 })),
    call(ITEMS_CMD, bag({ 통나무: 5, 달걀: 1 })),
    call(egg.cmd, ok1({ gained: 3 })),
    call(ITEMS_CMD, bag({ 통나무: 5, 달걀: 4, 깃털: 2 })),
  ], [tree, egg], { shop: emptyShop() });
  eq(w.items, { 통나무: 5, 달걀: 3, 깃털: 2 });

  // 시즌3 럭키 채집·골드(12-18): 덤으로 나온 물건은 가방 차이로, 골드는 바로 앞뒤 골드 읽기 차이로 셈
  const cur = (g) => esc([{ DisplayName: 'M캐시', Amount: 5 }, { DisplayName: '골드', Amount: g }]);
  eq(goldOfCall(call(GOLD_CMD, cur(867243))), 867243);
  eq(goldOfCall(call(GOLD_CMD, '{"status":"blocked","error":"continuous_run_limit"}')), null, '팝업 답은 못 읽은 것');
  eq(goldOfCall(call(GOLD_CMD, esc([{ DisplayName: '데카', Amount: 1 }]))), null, '골드가 없으면 null');
  w = workChange([
    call(GOLD_CMD, cur(1000)), call(ITEMS_CMD, bag({ 통나무: 10 })),
    call(tree.cmd, ok1({ result: 'completed', gained: 20 })),
    call(GOLD_CMD, cur(1750)), call(ITEMS_CMD, bag({ 통나무: 32, '특급 통나무': 1 })),
  ], [tree], { shop: emptyShop() });
  eq([w.items, w.gold], [{ 통나무: 22, '특급 통나무': 1 }, 750], '럭키 채집: 덤 물건 + 골드 +750');
  w = workChange([
    call(GOLD_CMD, cur(1000)), call(ITEMS_CMD, bag({ 통나무: 0 })), call(tree.cmd, ok1({ gained: 5 })),
    call(GOLD_CMD, cur(1100)), call(ITEMS_CMD, bag({ 통나무: 5 })), call(egg.cmd, ok1({ gained: 3 })),
    call(GOLD_CMD, cur(1100)), call(ITEMS_CMD, bag({ 통나무: 5, 달걀: 3 })),
  ], [tree, egg], { shop: emptyShop() });
  eq(w.gold, 100, '이어진 채집: 가운데 골드 읽기를 같이 씀');
  w = workChange([call(GOLD_CMD, cur(1000)), call(ITEMS_CMD, bag({})), call(tree.cmd, ok1({ gained: 1 })), call(GOLD_CMD, cur(400)), call(ITEMS_CMD, bag({ 통나무: 1 }))], [tree], { shop: emptyShop() });
  eq(w.gold, 0, '채집 중 줄어든 골드(직접 산 것)는 안 셈');
  w = workChange([call(GOLD_CMD, '{"error":"x"}'), call(ITEMS_CMD, bag({})), call(tree.cmd, ok1({ gained: 1 })), call(GOLD_CMD, cur(400)), call(ITEMS_CMD, bag({ 통나무: 1 }))], [tree], { shop: emptyShop() });
  eq([w.gold, w.items], [0, { 통나무: 1 }], '골드를 못 읽으면 골드는 안 셈(가방 차이는 그대로)');
  w = workChange([call(GOLD_CMD, cur(1000)), call(tree.cmd, ok1({ gained: 1 })), call(GOLD_CMD, cur(1300))], [tree], { shop: emptyShop() });
  eq([w.gold, w.items], [300, { 나무: 1 }], '가방 읽기가 없어도 골드는 셈');
}

// ---------- 13번: 미리 켜 둔 Claude에게 'mbny r1' 한 줄이 명령이라는 걸 밝힘 ----------
{
  const one = exactPrompt([{ name: 'r1', idx: [0] }]);
  ok(one.includes("'mbny 번호' 한 줄이 그대로 실행할 Bash 명령 하나예요"), '번호 한 줄이 명령이라고 밝힘');
  ok(one.includes('줄이 하나뿐이어도 바로 실행하세요'));
  ok(one.trimEnd().endsWith('mbny r1'), '명령 줄은 맨 끝');
}

// ---------- 14번: stop_action 결과 읽기(12-17 'Stop confirmed…' 21번을 못 알아봄) ----------
{
  const C = (stdout, exitCode = 0) => ({ command: STOP_COMMANDS[0], stdout, exitCode });
  eq(stopOutcome(C('{"message":"Stop confirmed; no stoppable action remains."}')), 'accepted', '오늘 실제 결과: 멈춤 확인');
  eq(stopOutcome(C('{"status":"accepted","body":{"message":"Stop requested."}}')), 'accepted', '설명대로 accepted');
  eq(stopOutcome(C('{"status":"rejected","body":{"error":"invalid_state","message":"No stoppable action."}}')), 'none', 'invalid_state는 이미 멈춰 있음');
  eq(stopOutcome(C('{"status":"rejected","body":{"error":"timeout","message":"x"}}')), 'error', 'timeout은 못 알아봄');
  eq(stopOutcome(C('{"message":"Stop confirmed; no stoppable action remains."}', 1)), 'error', '종료 코드가 0이 아니면 못 알아봄');
  eq(stopOutcome(C('{"pipe":"disconnected","reason":"game_off"}', 5)), 'error');
  eq(stopOutcome(C('')), 'error', '빈 출력');
  eq(stopOutcome(null), 'error', '호출 없음');
  eq(stopOutcome({ ...C('{"message":"Stop confirmed"}'), denied: true }), 'error', '거절된 호출');
  // 못 알아본 것만 get_activity로: 게임의 멈춤 버튼(Mode.MainButtonState = Stop)·자동 진행이 있으면 아직 멈출 행동이 있음
  const A = (v, exitCode = 0) => ({ command: ACTIVITY_CMD, stdout: JSON.stringify(v), exitCode });
  eq(ACTIVITY_CMD, connectorCmd('get_activity'));
  eq(activityStoppable(A({ status: 'ok', body: { Mode: { MainButtonState: 'Hide' }, autoPlay: { IsAutoPlaying: false } } })), false, '멈춤 버튼 없음 → 이미 멈춰 있음');
  eq(activityStoppable(A({ Mode: { MainButtonState: 'Compass' } })), false);
  eq(activityStoppable(A({ Mode: { MainButtonState: 'Stop' } })), true, '멈춤 버튼이 보이면 아직 하는 중');
  eq(activityStoppable(A({ mode: { mainButtonState: 'Interaction' }, AutoPlay: { isAutoPlaying: true } })), true, '자동 진행 중(이름 대소문자 무관)');
  eq(activityStoppable(A({ Mode: {} })), null, '버튼 상태가 없으면 못 읽음');
  eq(activityStoppable(A({ Mode: { MainButtonState: 'Hide' } }, 5)), null, '연결 끊김은 못 읽음');
  eq(activityStoppable({ command: ACTIVITY_CMD, stdout: 'not json', exitCode: 0 }), null);
  eq(activityStoppable(null), null);
}

// ---------- 23번: 레벨업 재료가 막힌 시설에도 낮에 긴 가공을 안 넣음 + 같은 시설로 시간 어림 ----------
{
  const KST = (d, h, m = 0) => Date.UTC(2026, 11, d, h - 9, m);
  const now = KST(17, 14, 51);
  const MF = '금속 가공 시설';
  const SH = {
    alter: {
      합금강괴: { inputs: [{ name: '강철괴', qty: 3 }], makes: 3, src: '확인', fac: MF, sec: 3000 },
      강철괴: { inputs: [{ name: '석탄', qty: 4 }, { name: '철괴', qty: 3 }], makes: 3, src: '확인', fac: MF, sec: 300 },
      '철괴(철 광석)': { inputs: [{ name: '철 광석', qty: 10 }], makes: 3, src: '확인', fac: MF, sec: 30 },
      특수강괴: { inputs: [{ name: '합금강괴', qty: 4 }], makes: 3, src: '확인', fac: MF, sec: 9000 },
      운철괴: { inputs: [{ name: '은합금괴', qty: 5 }], makes: 3, src: '확인', fac: MF, sec: 14400 },
      은합금괴: { inputs: [{ name: '석탄', qty: 16 }, { name: '은 광석', qty: 20 }], makes: 3, src: '확인', fac: MF },
      마요네즈: { sec: 45, fac: '식재료 가공 시설' }, 생크림: { sec: 1500, fac: '식재료 가공 시설' }, 목재: { sec: 45, fac: '목재 가공 시설' },
    },
    fac: { [MF]: { slots: 7 } }, // lv 없음: 어제 철괴를 넣은 지 24시간이 지남(12-17 14:51과 같음)
  };
  // 시간 어림: 같은 시설의 같은 등급(철괴 30초·강철괴 5분·합금강괴 50분·특수강괴 2시간 30분·운철괴 4시간) → 50분
  eq(estimateSec(SH, '은합금괴'), 3000, '금속 시설 기준 50분(예전엔 요리·목재까지 섞어 10분 안팎)');
  eq(estimateSec({ alter: { ...SH.alter, 은합금괴: { inputs: [] } }, fac: {} }, '은합금괴'), 1500, '시설을 모르면 같은 등급 전부(8개 중 짝수면 긴 쪽: 생크림 25분)');
  const ARM = { name: '사슬 갑옷 장갑S', variant: null, ok: false, reason: 'not_enough_ingredient', makes: 1, inputs: [{ name: '합금강괴', qty: 2 }, { name: '가죽', qty: 1 }] };
  const rdB = {
    ...rd2, skills: [{ name: '중갑 제작', level: 19, ratio: 0.2 }], missions: [], completed: [], works: [], uses: {}, at: now,
    alter: [
      { name: '합금강괴', ok: false, makes: 3, reason: 'not_enough_ingredient', missing: [{ name: '강철괴', req: 3, own: 0 }] },
      { name: '강철괴', ok: false, makes: 3, reason: 'not_enough_ingredient', missing: [{ name: '철괴', req: 3, own: 0 }] },
      { name: '철괴', ok: false, makes: 50, reason: 'insufficient_facility_level', missing: [] },
      { name: '철괴(철 광석)', ok: true, makes: 3, reason: '', missing: [] },
      { name: '은합금괴', ok: true, makes: 3, reason: '', missing: [] },
    ],
    craft: { '사슬 갑옷 장갑S': [ARM] }, bag: { ...rd2.bag, 합금강괴: 0, 강철괴: 0, 철괴: 0, 가죽: 10, '철 광석': 200, 석탄: 100, '은 광석': 100, 은합금괴: 0 },
  };
  const SB = { ...ST, laborLevel: [{ skill: '중갑 제작', how: '제작', name: '사슬 갑옷 장갑S', variant: null, count: 1 }], laborLevelFirst: '중갑 제작', laborLate: [{ name: '은합금괴', target: 6 }] };
  const blockedB = { 'alter:철괴(철 광석)': { until: now + 3 * 3600_000, reason: '시설 레벨 부족' } };
  const pB = buildPlan({ read: rdB, settings: SB, need: [], now, shop: SH, blocked: blockedB });
  ok(!pB.lines.some((l) => l.kind === 'alter' && l.name === '은합금괴'), '철괴가 막혀도 금속 시설은 레벨업 재료 시설 → 낮에 은합금괴(어림 50분) 안 넣음');
  ok(pB.levelFacs.includes(MF), '막힌 레벨업 재료의 시설도 레벨업 재료 시설');
  ok(!pB.lines.some((l) => l.kind === 'alter' && /^철괴/.test(l.name)), '철괴는 막혀서 안 넣음');
  ok((pB.blocks || []).some((b) => /^alter:철괴/.test(b.key)) || pB.notes.some((x) => /^철괴.*막혀서 쉬는 중$/.test(x)), '철괴는 막힘으로 남음');
  ok(pB.notes.includes(`은합금괴: 가공 시간을 몰라 긴 가공으로 보고 낮엔 레벨업 재료 시설(${MF})에 안 넣어요`), '이유 남김(어림 50분이어도 시간 모름)');
  // 레벨업 재료 가공 자체가 막혀서(쉬는 중) 사슬에 다른 금속 가공이 없을 때도 금속 시설은 레벨업 재료 시설(시간을 아는 긴 은합금괴도 안 넣음)
  const SD = { ...SB, laborLevel: [{ skill: '중갑 제작', how: '가공', name: '철괴', variant: null, count: 1 }] };
  const rdD = { ...rdB, alter: rdB.alter.filter((x) => x.name !== '철괴'), craft: {} };
  const SHD = { ...SH, alter: { ...SH.alter, 은합금괴: { ...SH.alter.은합금괴, sec: 11400 } } };
  const pD = buildPlan({ read: rdD, settings: SD, need: [], now, shop: SHD, blocked: blockedB });
  ok(pD.notes.includes('철괴(철 광석): 막혀서 쉬는 중'));
  ok(pD.levelFacs.includes(MF) && !pD.lines.some((l) => l.kind === 'alter' && l.name === '은합금괴'), '막힌 레벨업 재료의 시설에도 낮에 긴 가공 안 넣음');
  ok(buildPlan({ read: rdD, settings: { ...SD, laborLevel: [] }, need: [], now, shop: SHD, blocked: blockedB }).lines.some((l) => l.kind === 'alter' && l.name === '은합금괴'), '레벨업 재료 시설이 아니면 넣음');
  // 점검 7번(확인): 레벨업 재료가 막혀 비어 있는 시설에도 짧은 가공(20분 안)은 넣음. 긴 가공(은합금괴)은 낮엔 안 넣음
  const SHq = { ...SHD, alter: { ...SHD.alter, 청동괴: { inputs: [{ name: '구리 광석', qty: 10 }], makes: 3, src: '확인', fac: MF, sec: 600 } } };
  const rdQ = { ...rdD, alter: [...rdD.alter, { name: '청동괴', ok: true, makes: 3, reason: '', missing: [] }], bag: { ...rdD.bag, '구리 광석': 100, 청동괴: 0 } };
  const pQ = buildPlan({ read: rdQ, settings: { ...SD, laborLate: [{ name: '은합금괴', target: 6 }, { name: '청동괴', target: 6 }] }, need: [], now, shop: SHq, blocked: blockedB });
  ok(pQ.levelFacs.includes(MF), '금속 시설은 레벨업 재료 시설');
  eq(pQ.lines.filter((l) => l.kind === 'alter').map((l) => l.name), ['청동괴', '청동괴'], '짧은 후반 가공(10분)은 채우고, 긴 은합금괴는 안 넣음');
  // 레벨업 사슬이 금속 시설을 안 쓰면(다른 시설) 은합금괴는 그대로 넣음
  const SHo = { ...SH, alter: { ...SH.alter, '철괴(철 광석)': { ...SH.alter['철괴(철 광석)'], fac: '다른 시설' }, 강철괴: { ...SH.alter.강철괴, fac: '다른 시설' }, 합금강괴: { ...SH.alter.합금강괴, fac: '다른 시설' } } };
  ok(buildPlan({ read: rdB, settings: SB, need: [], now, shop: SHo, blocked: blockedB }).lines.some((l) => l.kind === 'alter' && l.name === '은합금괴'), '레벨업 재료 시설이 아니면 넣음');
  // 야근이면 넣음(기상까지 끝나는 만큼)
  const pN = buildPlan({ read: { ...rdB, at: KST(17, 23) }, settings: SB, need: [], now: KST(17, 23), shop: { ...SH, alter: { ...SH.alter, 은합금괴: { ...SH.alter.은합금괴, sec: 11400 } } }, blocked: blockedB, mode: '야근' });
  ok(pN.lines.some((l) => l.kind === 'alter' && l.name === '은합금괴'), '야근엔 넣음');
}

// ---------- 24번: 레벨업 레시피는 스킬 순서대로 전부 봄(천옷 제작 전투복 장갑S '재료를 몰라요(제작표)') ----------
{
  const SK17 = [
    ['일상 채집', 22, 0.11], ['나무 베기', 33, 0.44], ['광석 캐기', 31, 0.44], ['약초 채집', 31, 0.11], ['양털 깎기', 32, 0], ['추수', 27, 0.22],
    ['호미질', 23, 0.24], ['곤충 채집', 21, 0.17], ['낚시', 31, 0.18], ['대장 기술', 19, 0.04], ['목공', 19, 0.53], ['매직 크래프트', 19, 0.44],
    ['중갑 제작', 19, 0.27], ['경갑 제작', 19, 0.25], ['천옷 제작', 19, 0.88], ['물약 조제', 25, 0.54], ['요리', 25, 0.1], ['핸디크래프트', 22, 0.02],
    ['연금술', 10, 0], ['아르바이트', 23, 0.41],
  ].map(([name, level, ratio]) => ({ name, level, ratio }));
  const t = readTargets({}, [], SK17).craftNames;
  ok(t.includes('전투복 장갑S'), '12-17 스킬: 천옷 제작은 6번째라 예전(먼저 할 2개 + 낮은 3개)엔 빠졌음');
  eq(t.slice(0, 6), ['사슬 갑옷 장갑S', '가죽 갑옷 장갑S', '숏소드', '크리스탈 스태프S', '라이트 크로스보우S', '전투복 장갑S'], '스킬 순서대로(먼저 할 스킬 → 레벨 낮은 순)');
  ok(planReadCommands({ craftNames: t }).some((x) => x.key === 'craft:전투복 장갑S'), '한 번 읽기(12개)에 들어감');
}

// ---------- 채집 시간 배우기: 실행기가 멈춘 결과로는 이동 시간을 안 배움(12-17 초파리 이동 186→243초) ----------
{
  // 12-17 실제: 초파리 목표 30개 어림 멈춤 2개 194초 → 예전엔 이동 186초
  const a = learnGatherRate(null, 2, 194, { cut: 'target', target: 30 });
  eq([a.travel, a.per, a.slack], [60, 4, 112], '이동은 그대로, 목표의 80%도 못 캤으니 여유 +28개 × 4초');
  eq(gatherDueAt(0, 30, a), (60 + 112 + 120 - STOP_LEAD_S) * 1000, '다음 어림 = 이동 + 여유 + 목표 × 개당 − 5초');
  // 우유: 목표 9개에 0개(어림 멈춤) → 여유만 늘림(예전엔 0개라 아무것도 안 배워 계속 0개)
  const milk = { per: 4.91, travel: 60, n: 1, t: 0 };
  eq(learnGatherRate(milk, 0, 104, { cut: 'target', target: 9 }).slack, 44, '0개도 여유를 늘림');
  eq(learnGatherRate(milk, 0, 104), milk, '끝까지 갔는데 0개면 그대로');
  // 방문 시각·퇴근·게임에서 멈춤: 30개 미만이면 아무것도 안 배움
  const sj = { per: 1.97, travel: 60, n: 6, t: 0 };
  eq(learnGatherRate(sj, 14, 137, { cut: 'visit', target: 30 }), sj, '방문 시각 멈춤 14개(12-17 18:55 진정초 이동 109초)');
  eq(learnGatherRate(sj, 10, 80, { cut: 'other' }), sj, '퇴근 등');
  // 30개 이상이면 멈춘 결과라도 개당 시간만(이동 + 여유를 뺀 시간으로)
  const b = learnGatherRate({ per: 8, travel: 60, slack: 100, n: 2, t: 0 }, 44, 476, { cut: 'target', target: 30 });
  eq([b.travel, b.slack, b.per], [60, -7, 7.67], '(476 − 60 − 100) / 44 = 7.18 → 8 × 0.6 + 7.18 × 0.4, 목표의 130% 넘게 캐서 여유도 100 − 14 × 7.67(34번)');
  // 목표보다 크게 넘침(30개 미만): 여유를 줄임, 0 아래로는 안 감
  eq(learnGatherRate({ per: 4, travel: 60, slack: 50, n: 1, t: 0 }, 10, 150, { cut: 'target', target: 6 }).slack, 34, '10 − 6 = 4개 × 4초');
  eq(learnGatherRate({ per: 4, travel: 60, slack: 10, n: 1, t: 0 }, 20, 150, { cut: 'target', target: 6 }).slack, -36, '34번: 0 아래로도(이동 60초의 60%까지)');
  ok(!('slack' in learnGatherRate({ per: 4, travel: 60, slack: 16, n: 1, t: 0 }, 10, 150, { cut: 'target', target: 6 })), '0이 되면 뺌');
  eq(learnGatherRate({ per: 4, travel: 60, slack: 290, n: 1, t: 0 }, 0, 400, { cut: 'target', target: 20 }).slack, GATHER_SLACK_MAX, '여유는 5분까지');
  // 목표의 80~130%면 그대로
  const c = { per: 4, travel: 60, n: 1, t: 0 };
  eq(learnGatherRate(c, 25, 200, { cut: 'target', target: 30 }), c);
  // 끝까지 갔는데 30개 미만: 9분 한도 근처면 느린 채집(개당 시간), 짧으면 이동 시간(예전과 같음)
  const slow = learnGatherRate({ per: 4, travel: 60, n: 1, t: 0 }, 20, 541);
  eq([slow.travel, slow.per], [60, Math.round((4 * 0.6 + ((541 - 60) / 20) * 0.4) * 100) / 100], '9분에 20개 = 느린 채집');
  eq(learnGatherRate({ per: 4, travel: 60, n: 1, t: 0 }, 10, 140).travel, 100, '짧게 끝까지 간 결과는 이동 시간');
  // 12-17 초파리 순서 그대로: 예전 규칙은 이동 243초, 새 규칙은 이동 60초 그대로
  const seq = [[2, 194, 'target'], [38, 544, null], [34, 487, 'target'], [44, 476, 'target'], [34, 444, 'target'], [22, 442, 'target'], [24, 470, 'target'], [30, 494, 'target']];
  let r = null;
  for (const [g, sec, cut] of seq) r = learnGatherRate(r, g, sec, { cut, target: 30 });
  eq(r.travel, 60, '이동 시간은 안 늘어남');
  ok(r.slack > 0 && r.per > 0, '모자랐던 것은 여유와 개당 시간으로');
}

// ---------- 25번: 채집 중 공격받아 넘어짐 → 그 채집물만 1시간 쉼, 하루 2번째면 다음 06:00까지 ----------
{
  const KST = (d, h, m = 0) => Date.UTC(2026, 11, d, h - 9, m);
  const a = fallBlock(null, KST(17, 11, 26));
  eq([a.n, a.allDay, a.until, a.reason], [1, false, KST(17, 11, 26) + FALL_REST_MS, '공격받아 넘어짐'], '처음: 1시간 쉼(바로 다시 안 함)');
  eq(a.rec, { day: KST(18, 6), n: 1 });
  const b = fallBlock(a.rec, KST(17, 12, 52));
  eq([b.n, b.allDay, b.until, b.reason], [2, true, KST(18, 6), '공격받아 넘어짐(오늘 2번)'], '하루 2번째: 다음 06:00까지');
  eq(FALL_DAY_MAX, 2);
  eq(fallBlock(b.rec, KST(18, 6, 30)).n, 1, '06:00이 지나면 0부터');
  eq(fallBlock(b.rec, KST(18, 5, 59)).allDay, true, '06:00 전이면 같은 날');
  eq(fallBlock(null, KST(17, 11), 2).allDay, true, 'Claude가 한 응답에서 두 번 넘어졌으면 2번으로 셈');
  // 12-17 실제 6번(11:26·11:30·12:52·13:03·17:39·17:50) → 새 규칙이면 11:26(1시간 쉼) · 12:52(내일까지) 2번만
  let rec = null;
  let until = 0;
  const fell = [];
  for (const t of [[11, 26], [11, 30], [12, 52], [13, 3], [17, 39], [17, 50]].map(([h, m]) => KST(17, h, m))) {
    if (t < until) continue; // 쉬는 중이면 안 감
    const f = fallBlock(rec, t);
    rec = f.rec;
    until = f.until;
    fell.push(f.n);
  }
  eq(fell, [1, 2], '오늘 6번 → 2번');
  const t = toastForFall('달걀', 2, 35);
  eq(t.title, '달걀: 오늘 2번 넘어져서 내일 06:00까지 쉬어요');
  ok(t.body.includes('모자란 35개') && t.key === 'fall-달걀');
  ok(!toastForFall('달걀', 2, 0).body.includes('사다 주세요'), '레벨업 재료면 사다 주세요 말은 안 함');
}

// 29번 나무 진액(후반 재료 사슬 채집): 다음 2건 몫만 + 여유, 같은 재료는 연달아 2묶음까지.
// 긴 일 빈자리(12-18 새 순서): ① 목표 재료 채집 → ② 제작 레벨업 재료 채집 → ③ 기본 재료 최소 아래. 채집 레벨업·후반 재료 채집으로는 안 채움
{
  const now = Date.UTC(2026, 11, 17, 5);
  const WF = '목재 가공 시설';
  const SHW = { alter: { '상급 목재': { inputs: [{ name: '나무 진액', qty: 8 }, { name: '목재+', qty: 3 }, { name: '상급 통나무', qty: 15 }], makes: 3, src: '확인', fac: WF, sec: 3000 } }, fac: { [WF]: { slots: 7, src: '가득' } } };
  const gW = ['나무 진액', '초파리', '진정초', '감자', '양파'].map((name) => ({ name, toolOk: true }));
  const rdW = {
    ...rd2, skills: [], works: [], uses: {}, craft: {}, missions: [], completed: [], bagPct: 50,
    alter: [{ name: '상급 목재', ok: false, makes: 3, reason: 'not_enough_ingredient', missing: [{ name: '나무 진액', req: 8, own: 0 }] }],
    bag: { '나무 진액': 0, '목재+': 100, '상급 통나무': 100, '상급 목재': 0 },
  };
  const SW = { ...ST, laborBagMax: 85, laborBase: [], laborLevel: [], laborLate: [{ name: '상급 목재', target: 20 }] };
  const gathers = (p) => p.lines.filter((l) => l.kind === 'gather').map((l) => [l.name, l.target, !!l.fill]);
  // 가) 상급 목재 20개 = 7건 → 예전엔 나무 진액 56개(+여유 12). 이제 다음 2건 몫 16개 + 여유 5
  const pW = buildPlan({ read: rdW, settings: SW, need: [], now, shop: SHW, gatherable: gW });
  eq(gathers(pW), [['나무 진액', 21, false]], '후반 재료 사슬 채집은 다음 2건 몫 + 여유');
  eq(pW.lines.find((l) => l.kind === 'gather').step, STEP.late);
  // 가방에 2건 몫이 있으면 더 구하지 않고 2건 넣음. 빈자리를 후반 재료 채집으로 채우지 않음(12-18)
  const pW2 = buildPlan({ read: { ...rdW, alter: [{ name: '상급 목재', ok: true, makes: 3, reason: '', missing: [] }], bag: { ...rdW.bag, '나무 진액': 16 } }, settings: SW, need: [], now, shop: SHW, gatherable: gW });
  eq(pW2.lines.filter((l) => l.key === 'alter:상급 목재').length, 2, '가방 나무 진액 16개로 2건');
  eq(gathers(pW2), [], '필요한 만큼 있으면 더 안 캠');
  // 나) 두 묶음 연달아 캤으면 빠짐. 레벨업 표에 채집 줄이 있어도 채집 레벨업으로 안 채움
  const SW2 = { ...SW, laborLevelFirst: '', laborLevel: [
    { skill: '곤충 채집', how: '채집', name: '초파리', variant: null, count: 1 },
    { skill: '약초 채집', how: '채집', name: '진정초', variant: null, count: 1 },
  ] };
  const rdW3 = { ...rdW, skills: [{ name: '약초 채집', level: 30, ratio: 0.5 }, { name: '곤충 채집', level: 21, ratio: 0.1 }] };
  const pW3 = buildPlan({ read: rdW3, settings: SW2, need: [], now, shop: SHW, gatherable: gW, gatherLog: [['나무 진액'], ['나무 진액']] });
  eq(gathers(pW3), [], '채집 레벨업 없음(12-18: 사용자가 직접 올림)');
  ok(pW3.notes.includes('나무 진액: 두 묶음 연달아 캐서 이번엔 다른 일'));
  const pW3b = buildPlan({ read: rdW, settings: SW, need: [], now, shop: SHW, gatherable: gW, gatherLog: [['나무 진액'], ['나무 진액']] });
  eq(gathers(pW3b), [], '연달아 캤으면 다른 할 일이 없어도 후반 재료 채집으로 안 채움');
  const pW3c = buildPlan({ read: { ...rdW3, skills: [rdW3.skills[1]] }, settings: SW2, need: [], now, shop: SHW, gatherable: gW });
  eq(gathers(pW3c), [['나무 진액', 21, false]], '후반 재료 채집만(채집 레벨업 없음)');
  // ② 기본 재료 둘이 최소 아래면 둘째는 빈자리로
  const SW3 = { ...SW, laborLate: [], laborBase: [{ name: '감자', min: 20, max: 40 }, { name: '양파', min: 20, max: 40 }] };
  const pW4 = buildPlan({ read: { ...rdW, alter: [], bag: { 감자: 5, 양파: 8 } }, settings: SW3, need: [], now, shop: SHW, gatherable: gW });
  eq(gathers(pW4).map((g) => [g[0], g[2]]), [['감자', false], ['양파', true]], '기본 재료 빈자리(②)');
  // 가방이 차면 빈자리도 안 채움
  eq(gathers(buildPlan({ read: { ...rdW3, bagPct: 90 }, settings: SW2, need: [], now, shop: SHW, gatherable: gW })), [], '가방 85% 넘으면 채집 없음');
}

// ---------- 12-18 목표(계속 만들 것)·새 우선순위: 목표 → 제작 레벨업 → 미션·교환, 사슬 아래부터 ----------
{
  const now = Date.UTC(2026, 11, 18, 3); // 금 12:00 KST
  const GOAL = '상급 산성 마법 유탄';
  const PART = '상급 마법 유탄 부품';
  const C = (name, variant, ok, inputs, reason = ok ? '' : 'not_enough_ingredient', makes = 1) => ({ name, variant, ok, reason, makes, inputs });
  const partGa = C(PART, 0, true, [{ name: '마나석', qty: 3 }, { name: '철괴', qty: 1 }]);
  const partNa = C(PART, 1, true, [{ name: '황야의 마나석', qty: 2 }, { name: '철괴', qty: 1 }]);
  const top = C(GOAL, null, false, [{ name: PART, qty: 2 }, { name: '산성 용액', qty: 1 }]);
  const RC = [
    ...ST.laborRecipes,
    { name: '마나석', how: '직접', makes: 1, variant: null, inputs: [] },
    { name: '황야의 마나석', how: '직접', makes: 1, variant: null, inputs: [] },
    { name: '철괴', how: '직접', makes: 1, variant: null, inputs: [] },
  ];
  const STG = { ...ST, laborBase: [], laborLate: [], laborLevel: [], laborLevelFirst: '', laborRecipes: RC, laborTargets: [{ name: GOAL, keep: 15 }] };
  const rdG = {
    ...rd2, skills: [], missions: [], works: [], completed: [], uses: {}, at: now, bagPct: 50,
    alter: [{ name: '산성 용액', ok: true, makes: 1, reason: '', missing: [] }],
    craft: { [GOAL]: [top], [PART]: [partGa, partNa] },
    bag: { [GOAL]: 3, [PART]: 0, 마나석: 30, '황야의 마나석': 10, 철괴: 20, '산성 용액': 5 },
  };
  eq(targetsOf({}), [], '설정이 없으면 목표 없음');
  eq(targetsOf({ laborTargets: [{ name: 'a', keep: 0 }, { name: 'b', keep: 3 }, null] }), [{ name: 'b', keep: 3 }], '유지 수 0은 안 만듦');
  const STR = { ...STG, laborRecipes: [...RC, { name: GOAL, how: '제작', makes: 1, variant: null, inputs: top.inputs }] };
  eq(readTargets(STR, [], []).craftNames.slice(0, 2), [GOAL, PART], '목표 사슬(제작표로 내려감)의 레시피를 레벨업보다 먼저 읽음');
  ok(readTargets(STG, [], []).craftNames.includes(GOAL), '제작표에 없는 목표도 읽음(실행기가 제작표 찾기로 사슬을 배움)');
  // 가) 부품이 없으면 부품부터(사슬 아래부터). 같은 이름 부품은 나(황야의 마나석) 먼저(variant로 보냄)
  const pG = buildPlan({ read: rdG, settings: STG, need: [], now });
  const part = pG.lines.find((l) => l.key === 'craft:' + PART);
  ok(part, '목표 재료(부품)부터 제작');
  eq([part.step, part.variant, part.goal], [STEP.target, 1, GOAL], '목표 단계, 나 레시피, 어느 목표 재료인지');
  eq(JSON.parse(dec(part.cmd)), { displayName: PART, variant: 1, craftCount: 2 }, '부품 2개(목표 1번 몫)');
  ok(part.text.includes('목표 재료: ' + GOAL) && part.text.includes('레시피 1: 황야의 마나석·철괴'), '왜·어느 레시피인지 줄에 보임');
  ok(!pG.lines.some((l) => l.key === 'craft:' + GOAL), '부품이 없으니 목표 제작은 다음 묶음');
  eq(planText({ lines: [part] }).slice(0, 1), '★', '목표 줄 표시');
  // 나) 황야의 마나석이 모자라면(직접 구할 것) 가 레시피로
  const pGa = buildPlan({ read: { ...rdG, bag: { ...rdG.bag, '황야의 마나석': 1 } }, settings: STG, need: [], now });
  eq(pGa.lines.find((l) => l.key === 'craft:' + PART).variant, 0, '황야가 모자라면 가(마나석)');
  // 제작표에 번호를 적어 두면 그 레시피
  const STv = { ...STG, laborRecipes: [...RC, { name: PART, how: '제작', makes: 1, variant: 0, inputs: partGa.inputs }] };
  eq(buildPlan({ read: rdG, settings: STv, need: [], now }).lines.find((l) => l.key === 'craft:' + PART).variant, 0, '제작표 번호(이름#0)가 먼저');
  // 다) 부품이 있으면 목표 제작: 지금 재료로 되는 만큼(부품 6개 → 3번), 줄에 '목표: 가방 n/유지 수'
  const rdG2 = { ...rdG, bag: { ...rdG.bag, [PART]: 6 }, craft: { ...rdG.craft, [GOAL]: [{ ...top, ok: true, reason: '' }] } };
  const g2 = buildPlan({ read: rdG2, settings: STG, need: [], now }).lines.find((l) => l.key === 'craft:' + GOAL);
  eq([g2.count, g2.text], [3, `${GOAL} 3개 제작 (목표: 가방 3/15)`]);
  // 라) 유지 수만큼 있으면 안 만듦
  ok(!buildPlan({ read: { ...rdG2, bag: { ...rdG2.bag, [GOAL]: 15 } }, settings: STG, need: [], now }).lines.some((l) => l.step === STEP.target), '유지 수면 목표 줄 없음');
  // 마) 맨 위 제작이 시설 레벨로 막혔으면 재료만 1번 만들 만큼(부품 2개) 준비
  const pB = buildPlan({ read: { ...rdG, craft: { ...rdG.craft, [GOAL]: [{ ...top, reason: 'insufficient_facility_level' }] } }, settings: STG, need: [], now });
  eq(pB.lines.filter((l) => l.step === STEP.target).map((l) => [l.key, l.count]), [['craft:' + PART, 2]], '재료 1번 몫만');
  ok(pB.notes.some((x) => x.startsWith(GOAL + ': ') && x.includes('재료만 1번 만들 만큼')), '이유');
  ok(!buildPlan({ read: { ...rdG, bag: { ...rdG.bag, [PART]: 2 }, craft: { ...rdG.craft, [GOAL]: [{ ...top, reason: 'insufficient_facility_level' }] } }, settings: STG, need: [], now }).lines.some((l) => l.step === STEP.target), '1번 몫이 있으면 더 안 만듦');
  // 바) 목표가 레벨업보다 먼저(같은 제작 줄끼리 순서), 레벨업은 제작 스킬 6개만
  const ARMg = { name: '사슬 갑옷 장갑S', variant: null, ok: true, reason: '', makes: 1, inputs: [{ name: '가죽', qty: 1 }] };
  const STL = { ...STG, laborLevel: [{ skill: '중갑 제작', how: '제작', name: '사슬 갑옷 장갑S', variant: null, count: 1 }, { skill: '나무 베기', how: '채집', name: '통나무', variant: null, count: 1 }] };
  const rdL2 = { ...rdG2, skills: [{ name: '나무 베기', level: 3, ratio: 0.1 }, { name: '중갑 제작', level: 10, ratio: 0.1 }], craft: { ...rdG2.craft, '사슬 갑옷 장갑S': [ARMg] }, bag: { ...rdG2.bag, 가죽: 10 } };
  const pL = buildPlan({ read: rdL2, settings: STL, need: [], now, gatherable: [{ name: '통나무', toolOk: true }] });
  eq(pL.lines.filter((l) => l.kind === 'craft').map((l) => l.name), [GOAL, '사슬 갑옷 장갑S'], '목표 → 레벨업');
  ok(!pL.lines.some((l) => l.key === 'gather:통나무' && l.levelUp), '채집 스킬(나무 베기) 레벨업은 안 함');
  // 사) 교환 부족분은 목표·레벨업 다음. 주간 교환 몫(weekly)은 주간 마감 24시간 전부터
  const W = [{ name: '통나무', need: 30, weekly: 25 }];
  const gl = [{ name: '통나무', toolOk: true }];
  const pW = buildPlan({ read: { ...rdG2, bag: { ...rdG2.bag, 통나무: 5 } }, settings: STG, need: W, now, gatherable: gl });
  ok(!pW.lines.some((l) => l.key === 'gather:통나무'), '일일 몫(5)은 있고 주간 몫은 아직');
  ok(pW.notes.includes('통나무: 주간 교환 몫은 마감 24시간 전부터 구해요'));
  const sun = Date.UTC(2026, 11, 20, 3); // 일 12:00 KST, 마감(월 06:00)까지 18시간
  ok(buildPlan({ read: { ...rdG2, at: sun, bag: { ...rdG2.bag, 통나무: 5 } }, settings: STG, need: W, now: sun, gatherable: gl }).lines.some((l) => l.key === 'gather:통나무' && l.step === STEP.trade), '마감 24시간 안이면 주간 몫도');
  ok(buildPlan({ read: { ...rdG2, bag: { ...rdG2.bag, 통나무: 5 } }, settings: STG, need: W, mode: '준비', now, gatherable: gl }).lines.some((l) => l.key === 'gather:통나무'), '교환 준비는 다');
  ok(buildPlan({ read: { ...rdG2, bag: { ...rdG2.bag, 통나무: 0 } }, settings: STG, need: W, now, gatherable: gl }).lines.some((l) => l.key === 'gather:통나무'), '일일 몫이 모자라면 캠');
  // 아) 목표 재료 가공: 시설에 먼저(비워 둔 칸도 씀), 정렬도 레벨업 재료 가공보다 앞
  const SHA = { alter: { '산성 용액': { inputs: [{ name: '독초', qty: 5 }], makes: 1, src: '확인', fac: '약품 가공 시설', sec: 60 } }, fac: { '약품 가공 시설': { slots: 7, src: '가득' } } };
  const rdA = { ...rdG2, bag: { ...rdG2.bag, '산성 용액': 0, 독초: 100 } };
  const pA = buildPlan({ read: rdA, settings: STG, need: [], now, shop: SHA, gatherable: [{ name: '독초', toolOk: true }] });
  const acid = pA.lines.filter((l) => l.key === 'alter:산성 용액');
  ok(acid.length >= 1 && acid.every((l) => l.step === STEP.target && l.text.includes('목표 재료: ' + GOAL)), '목표 재료 가공 넣기');
  eq(pA.goalFacs, ['약품 가공 시설'], '목표 재료 시설');
  // 목표 재료 시설엔 낮에 긴 후반 재료 가공을 안 넣음(문구도 목표 재료 시설)
  const SHL = { alter: { ...SHA.alter, '긴 약': { inputs: [{ name: '독초', qty: 1 }], makes: 1, src: '확인', fac: '약품 가공 시설', sec: 9000 } }, fac: SHA.fac };
  const pLL = buildPlan({ read: { ...rdA, alter: [...rdA.alter, { name: '긴 약', ok: true, makes: 1, reason: '', missing: [] }] }, settings: { ...STG, laborLate: [{ name: '긴 약', target: 3 }] }, need: [], now, shop: SHL, gatherable: [{ name: '독초', toolOk: true }] });
  ok(!pLL.lines.some((l) => l.key === 'alter:긴 약'), '긴 가공은 목표 재료 시설에 안 넣음');
  ok(pLL.notes.includes('긴 약: 긴 가공이라 낮엔 목표 재료 시설(약품 가공 시설)에 안 넣어요'));
  // 자) 재료 채집: 독초가 모자라면 캠(목표 재료), 시설이 가득이면 ⑦ 빈자리로 다음 TARGET_AHEAD번 몫을 캠
  const rdC = { ...rdA, bag: { ...rdA.bag, 독초: 0 } };
  const pC = buildPlan({ read: rdC, settings: STG, need: [], now, shop: SHA, gatherable: [{ name: '독초', toolOk: true }] });
  const herb = pC.lines.find((l) => l.key === 'gather:독초');
  ok(herb && herb.step === STEP.target && !herb.fill, '목표 재료 채집');
  const busy = Array.from({ length: 7 }, () => ({ name: '다른 약', facility: '약품 가공 시설', done: false, state: 'InProgress', left: 3000 }));
  // 독초가 1번 몫(5)은 있어 본 계획은 캘 게 없음 → ⑦이 다음 2번 몫(10 − 5)을 캠
  const pF = buildPlan({ read: { ...rdC, works: busy, bag: { ...rdC.bag, '산성 용액': 0, 독초: 5 } }, settings: { ...STG, laborTargets: [{ name: GOAL, keep: 30 }] }, need: [], now, shop: SHA, gatherable: [{ name: '독초', toolOk: true }] });
  const fill = pF.lines.find((l) => l.key === 'gather:독초');
  ok(fill && fill.fill, '시설이 가득이면 ⑦ 빈자리로 목표 재료 채집');
  ok(fill && fill.target >= 5, '다음 2번 몫(독초 5 × 2) − 가방 5 + 여유');
  ok(pF.notes.includes('산성 용액: 가공 자리 없음(약품 가공 시설 7칸)'), '본 계획은 자리가 없어 못 넣음');
  // 차) 끝난 목표 재료 가공은 방문 시각 전이어도 받음
  const SHV = { ...SHA, fac: { '약품 가공 시설': { slots: 7, src: '가득', lv: now - 60_000 } } };
  const doneW = [{ name: '산성 용액', facility: '약품 가공 시설', done: true, state: 'Completed', left: 0 }, { name: '산성 용액', facility: '약품 가공 시설', done: false, state: 'InProgress', left: 3000 }];
  const pV = buildPlan({ read: { ...rdA, works: doneW }, settings: STG, need: [], now, shop: SHV });
  const col = pV.lines.find((l) => l.kind === 'collect');
  ok(col && col.name === '약품 가공 시설', '목표 재료 받기');
  // 카) 연금술 부스러기를 쓰는 목표인데 5000개 아래면 알림용 scrapLow(교환용 몫은 먼저 남김)
  const topS = C(GOAL, null, true, [{ name: '연금술 부스러기', qty: 10 }]);
  const STS = { ...STG, laborRecipes: [...RC, { name: '연금술 부스러기', how: '직접', makes: 1, variant: null, inputs: [] }] };
  const pS = buildPlan({ read: { ...rdG, craft: { [GOAL]: [topS] }, bag: { ...rdG.bag, '연금술 부스러기': 120 } }, settings: STS, need: [{ name: '연금술 부스러기', need: 100 }], now });
  eq(pS.scrapLow, 120, '5000 아래');
  eq(SCRAP_LOW, 5000);
  eq(pS.lines.find((l) => l.key === 'craft:' + GOAL).count, 2, '교환용 100개를 남기고 20개로 2번');
  eq(buildPlan({ read: { ...rdG, craft: { [GOAL]: [topS] }, bag: { ...rdG.bag, '연금술 부스러기': 6000 } }, settings: STS, need: [], now }).scrapLow, null);
  // 타) 밤(야근)·교환 준비엔 목표 안 함
  ok(!buildPlan({ read: rdG, settings: STG, need: [], now, mode: '준비' }).lines.some((l) => l.step === STEP.target));
}

// ---------- 33번: 같은 이름 요리·제작은 variant로(커넥터가 variant 없으면 ambiguous_recipe로 거절) ----------
{
  const P = (variant, ok, inputs) => ({ name: '부품', variant, ok, reason: ok ? '' : 'not_enough_ingredient', makes: 1, inputs });
  const rdV = { ...rd2, skills: [], missions: [], works: [], completed: [], uses: {}, alter: [], craft: { 부품: [P(0, true, [{ name: '감자', qty: 1 }]), P(1, true, [{ name: '양파', qty: 1 }])] }, bag: { ...rd2.bag, 감자: 50, 양파: 50 } };
  const STV = { ...ST, laborBase: [], laborLate: [], laborRecipes: [...ST.laborRecipes, { name: '부품', how: '제작', makes: 1, variant: null, inputs: [] }] };
  const l = buildPlan({ read: rdV, settings: STV, need: [{ name: '부품', need: 3 }], now: 1000 }).lines.find((x) => x.key === 'craft:부품');
  eq(JSON.parse(dec(l.cmd)).variant, 0, '같은 이름이면 늘 variant를 붙임(되는 것 중 첫째)');
  const l1 = buildPlan({ read: { ...rdV, craft: { 부품: [P(0, false, [{ name: '감자', qty: 1 }]), P(1, true, [{ name: '양파', qty: 1 }])] }, bag: { ...rdV.bag, 감자: 0 } }, settings: STV, need: [{ name: '부품', need: 3 }], now: 1000 }).lines.find((x) => x.key === 'craft:부품');
  eq(JSON.parse(dec(l1.cmd)).variant, 1, '되는 레시피로');
}

// ---------- 34번: 멈춤이 안 먹으면 다시 보내기, 늘 넘치는 채집은 어림을 줄임 ----------
{
  eq([STOP_LEAD_S, STOP_RETRY_MAX, GATHER_SLACK_NEG], [5, 2, 0.6]);
  ok(stopAgain({ still: true, busy: true, popup: false, tries: 0 }), '20초 뒤에도 채집 호출이 안 끝났고 멈출 행동 있음 → 다시');
  ok(!stopAgain({ still: true, busy: false, tries: 0 }), '멈출 행동 없음');
  ok(!stopAgain({ still: true, busy: null, tries: 0 }), '못 읽음');
  ok(!stopAgain({ still: false, busy: true, tries: 0 }), '호출이 끝났으면');
  ok(!stopAgain({ still: true, busy: true, popup: true, tries: 0 }), '팝업 표시가 있으면 안 보냄');
  ok(stopAgain({ still: true, busy: true, tries: 1 }) && !stopAgain({ still: true, busy: true, tries: 2 }), '최대 2번');
  // 12-18 진정초(이동 109초, 개당 3초): 목표 30개에 46·46·38개 → 여유가 0 아래로 줄고 이동의 60%에서 멈춤
  let r = { per: 3, travel: 109, n: 3, t: 1 };
  r = learnGatherRate(r, 46, 270, { cut: 'target', target: 30 });
  eq([r.per, r.slack], [3.2, -51], '개당 3 × 0.6 + 3.5 × 0.4 = 3.2초, 여유 −(46 − 30) × 3.2초');
  r = learnGatherRate(r, 46, 230, { cut: 'target', target: 30 });
  eq(r.slack, -65, '한도: 이동 109초의 60%');
  eq(gatherDueAt(0, 30, r), Math.round((109 - 65 + 30 * r.per - 5) * 1000), '어림 = 이동 + 여유(음수) + 목표 × 개당 − 5초');
  eq(gatherDueAt(0, 1, { per: 1, travel: 10, slack: -6 }), 10_000, '시작에서 최소 10초');
  eq(learnGatherRate({ per: 3, travel: 109, slack: -40, n: 3, t: 1 }, 10, 200, { cut: 'target', target: 30 }).slack, 20, '모자라면 다시 늘림(−40 + 20 × 3)');
}

// ---------- 35번: 켜지 않은 자동 낚시 멈춤 — 낚시 중 기억 ----------
{
  eq(fishingAfter('농어', [{ kind: 'stop', ok: false, error: 'invalid_state' }]), null, '이미 멈춰 있었으면 지움');
  eq(fishingAfter('농어', [{ kind: 'stop', ok: true }]), null, '멈춤 성공');
  eq(fishingAfter('농어', [{ kind: 'stop', ok: false, error: 'timeout' }]), '농어', '못 알아본 실패는 그대로(다음 묶음에 다시 멈춤)');
  eq(fishingAfter('농어', [{ kind: 'collect', ok: true }]), null, '다른 행동이 성공하면 낚시는 끊김');
  eq(fishingAfter('농어', [{ kind: 'gather', ok: false, error: 'queue_full' }]), '농어', '실패한 행동은 안 셈');
  eq(fishingAfter(null, [{ kind: 'collect', ok: true }, { kind: 'fish', name: '송어', ok: true }]), '송어', '낚시 성공이면 그 낚시');
  eq(fishingAfter('농어', [{ kind: 'stop', ok: true }, { kind: 'fish', name: '송어', ok: false, error: 'tool_broken' }]), null);
  eq(fishingAfter('농어', []), '농어', '아무것도 안 했으면 그대로');
}

// ---------- 36번: 로딩 화면·다른 창에 막힘은 감독관 팝업과 다르게(잠깐 뒤 다시), 야근 팝업 알림 ----------
{
  const LIMIT = '{"error":"blocked","kind":"continuous_run_limit","message":"The AI agent has been running for the allowed limit"}';
  const LOAD = '{"error":"blocked","kind":"loading","message":"A blocking UI is covering the screen, so the action cannot continue."}';
  const MODAL = '{"status":"accepted","body":{"error":"blocked","kind":"unknown_modal","message":"A blocking UI is covering the screen","gained":12,"target":100}}';
  const OK = '{"status":"accepted","body":{"result":"completed"}}';
  eq([popupKind(LIMIT), popupKind(LOAD), popupKind(MODAL), popupKind(OK), popupKind('{"error":"blocked"}')], ['continuous_run_limit', 'loading', 'unknown_modal', '', 'blocked']);
  ok(isPopup(LOAD) && isPopup(MODAL), '막힘인 건 같음(그 줄에서 멈춤)');
  eq(screenBlock([{ stdout: OK }, { stdout: LOAD }]), 'loading', '12-19 05:53 야근');
  eq(screenBlock([{ stdout: MODAL }]), 'unknown_modal', '12-19 04:06 야근');
  eq(screenBlock([{ stdout: LOAD }, { stdout: LIMIT }]), '', '감독관 팝업이 섞이면 팝업 대기');
  eq(screenBlock([{ stdout: '{"error":"blocked"}' }]), '', '종류를 모르면 팝업 대기');
  eq(screenBlock([{ stdout: LOAD, denied: true }]), '', '실행 안 된 호출은 안 셈');
  eq([screenBlock([{ stdout: OK }]), screenBlock([]), screenBlock(null)], ['', '', '']);
  eq([SCREEN_RETRY_MS[0], SCREEN_RETRY_MS.length, SCREEN_RETRY_MS.reduce((a, b) => a + b, 0)], [20_000, 6, 320_000], '20초부터, 다 합쳐 5분 남짓');
  ok(/야근을 이어서 걸어요/.test(toastForConnector('정상', '팝업', true).body) && !/노동/.test(toastForConnector('정상', '팝업', true).body), '야근 중이면 알림 글도 야근');
  ok(/노동은 기다렸다가/.test(toastForConnector('정상', '팝업').body));
}

// ---------- 37번: 채집에 드는 소모품(빈 병) → 사다 주세요, 사 오면 바로 다시 ----------
{
  eq([consumableOf('우유'), consumableOf('물이 든 병'), consumableOf('통나무')], ['빈 병', '빈 병', '']);
  eq(consumableOf('우유', { 우유: { name: '유리병' } }), '유리병', '게임 답에서 배운 이름이 먼저');
  eq(consumableOf('우유', { 우유: { name: '', msg: 'x' } }), '빈 병', '이름을 못 찾았으면 표');
  eq(consumableFromMessage("Required consumable '빈 병' is missing to gather '우유'.", '우유'), '빈 병');
  eq(consumableFromMessage("Cannot gather '우유': required item [빈 병] ran out.", '우유'), '빈 병', '채집물 이름은 건너뜀');
  eq([consumableFromMessage('The required item is missing.', '우유'), consumableFromMessage('', '우유')], ['', '']);
  // 목표 리소토 5개(가방 0): 물에 불린 쌀 1·치즈 1씩 → 물에 불린 쌀 5개 = 1번(물이 든 병 6), 치즈 5개 = 2번(우유 12)
  const RIS = { name: '리소토', variant: null, ok: false, reason: 'not_enough_ingredient', makes: 1, inputs: [{ name: '물에 불린 쌀', qty: 1 }, { name: '치즈', qty: 1 }, { name: '완두콩', qty: 8 }] };
  const SC = { ...ST, laborTargets: [{ name: '리소토', keep: 5 }], laborRecipes: [
    { name: '리소토', how: '요리', makes: 1, variant: null, inputs: [{ name: '물에 불린 쌀', qty: 1 }, { name: '치즈', qty: 1 }, { name: '완두콩', qty: 8 }] },
    { name: '물에 불린 쌀', how: '가공', makes: 1, variant: null, inputs: [] }, { name: '치즈', how: '가공', makes: 1, variant: null, inputs: [] },
    { name: '우유', how: '채집', makes: 1, variant: null, inputs: [] }, { name: '물이 든 병', how: '채집', makes: 1, variant: null, inputs: [] },
    { name: '쌀', how: '채집', makes: 1, variant: null, inputs: [] }, { name: '완두콩', how: '직접', makes: 1, variant: null, inputs: [] }] };
  const SHC = { alter: { '물에 불린 쌀': { inputs: [{ name: '물이 든 병', qty: 6 }, { name: '쌀', qty: 30 }], makes: 5, src: '확인' }, 치즈: { inputs: [{ name: '소금', qty: 1 }, { name: '우유', qty: 6 }], makes: 3, src: '확인' } }, fac: {} };
  const rdC = { bag: { 쌀: 100, 소금: 50 }, cats: {}, skills: [], works: [], craft: { 리소토: [RIS] },
    alter: [{ name: '물에 불린 쌀', ok: true, makes: 5, reason: '', missing: [] }, { name: '치즈', ok: true, makes: 3, reason: '', missing: [] }] };
  eq(buyList({ read: rdC, settings: SC, shop: SHC }), [{ name: '빈 병', need: 18, bag: 0, buy: 18, for: ['리소토'] }], '물이 든 병 6 + 우유 12. 완두콩(직접)은 목표 몫이라 안 올림');
  eq(buyList({ read: { ...rdC, bag: { ...rdC.bag, '빈 병': 10, 우유: 2, '물이 든 병': 33 } }, settings: SC, shop: SHC }), [{ name: '빈 병', need: 10, bag: 10, buy: 0, for: ['리소토'] }], '가방의 우유·물을 먼저 쓰고, 빈 병이 있으면 그만큼 뺌');
  eq(buyList({ read: { ...rdC, bag: { ...rdC.bag, 리소토: 5 } }, settings: SC, shop: SHC }), [], '목표가 차 있으면 없음');
  eq(buyList({ read: rdC, settings: { ...SC, laborTargets: [] }, week: [{ name: '리소토', need: 2 }], shop: SHC }).map((r) => [r.name, r.need]), [['빈 병', 12], ['완두콩', 16]], '교환이면 직접 재료도 같이(물 6 + 우유 6)');
  // 맨 위가 레벨로 막힌 목표는 재료 1번 몫만
  eq(buyList({ read: { ...rdC, craft: { 리소토: [{ ...RIS, reason: 'insufficient_facility_level' }] } }, settings: SC, shop: SHC })[0].need, 12, '물에 불린 쌀 1 → 물 6, 치즈 1 → 우유 6');
  // 지금 막힌 채집(미션): 다른 데서 안 셌을 때만 더함
  eq(buyList({ read: rdC, settings: { ...SC, laborTargets: [] }, stuck: [{ name: '물이 든 병', qty: 3, why: '미션' }] }), [{ name: '빈 병', need: 3, bag: 0, buy: 3, for: ['미션'] }]);
  eq(buyList({ read: rdC, settings: SC, shop: SHC, stuck: [{ name: '물이 든 병', qty: 3, why: '미션' }] })[0].need, 18, '목표에서 이미 셈');
  // 막힘: 소모품이 막힐 때보다 늘었으면 바로 풂
  const rdM = { ...rd2, skills: [], missions: [], works: [], completed: [], uses: {}, bag: { '빈 병': 0 } };
  const gC = [{ name: '우유', toolOk: true }];
  const SM = { ...ST, laborBase: [], laborLate: [], laborRecipes: [{ name: '우유', how: '채집', makes: 1, variant: null, inputs: [] }] };
  const bk = { 'gather:우유': { until: 9e12, name: '우유', reason: CONSUMABLE_REASON, use: '빈 병', had: 0 } };
  const plan = (bag, blocked = bk) => buildPlan({ read: { ...rdM, bag }, settings: SM, need: [{ name: '우유', need: 20 }], gatherable: gC, now: 1000, blocked });
  ok(!plan({}).lines.some((l) => l.key === 'gather:우유') && !plan({}).unblocks.length, '빈 병이 없으면 쉼');
  const pU = plan({ '빈 병': 20 });
  ok(pU.lines.some((l) => l.key === 'gather:우유'), '사 왔으면 바로 다시');
  eq(pU.unblocks, ['gather:우유']);
  ok(!plan({ '빈 병': 5 }, { 'gather:우유': { ...bk['gather:우유'], had: 5 } }).unblocks.length, '막힐 때 개수 그대로면(이름이 틀렸을 수 있음) 안 풂');
}

// ---------- 노동 방식 '아랫단계'(12-19 16:30 두 번째 블록, lib/rawplan.mjs): 시설 4곳을 첫 단계 가공으로 늘 채움 ----------
{
  const MINS = 60_000;
  const ALL = { 목재: '통나무', '철괴(철 광석)': '철 광석', 실크: '거미줄', 옷감: '양털', 가죽: '생가죽' };
  const rcp = (name, raw, own, qty, makes, o = {}) => ({ name, ok: own >= qty, makes, reason: own >= qty ? '' : 'not_enough_ingredient', missing: own >= qty ? [] : [{ name: raw, req: qty, own }], ...o });
  const LOCK = { ok: false, reason: 'insufficient_facility_level', missing: [] };
  const G = ['통나무', '철 광석', '거미줄', '양털', '광석', '우유'].map((name) => ({ name, toolOk: true }));
  const SEC = { 목재: 45, '철괴(철 광석)': 30, 철괴: 450, 실크: 90, 옷감: 60, 가죽: 60 };
  const entry = (l, big) => ({ inputs: [{ name: l.raw, qty: big ? 150 : 10 }], makes: big ? 50 : l.makes, src: '확인', fac: l.fac, sec: SEC[big ? l.big.alter : l.alter], ...(l.alter === l.big.alter ? { same: { sig: l.makes + ',' + l.big.makes, tried: l.makes + ',' + l.big.makes, big: 'no', bigAt: 0 } } : {}) });
  const mkShop = () => ({ alter: { ...Object.fromEntries(RAW_LINES.map((l) => [l.alter, entry(l, false)])), 철괴: entry(RAW_LINES[1], true) },
    fac: Object.fromEntries(RAW_FACS.map((x) => [x, { slots: 8, src: '가득', at: 1 }])) });
  const SH = mkShop();
  // 가공 목록: 작은 것 + 큰 것(철괴는 열림, 목재는 woodOpen일 때만, 나머지는 시설 레벨 부족)
  let woodOpen = false;
  const list = (bag) => [...Object.entries(ALL).map(([nm, raw]) => rcp(nm, raw, bag[raw] || 0, 10, nm === '실크' ? 2 : 3)),
    rcp('철괴', '철 광석', bag['철 광석'] || 0, 150, 50), rcp('목재', '통나무', bag.통나무 || 0, 150, 50, woodOpen ? {} : LOCK),
    rcp('실크', '거미줄', 0, 150, 34, LOCK), rcp('옷감', '양털', 0, 150, 50, LOCK), rcp('가죽', '생가죽', 0, 150, 50, LOCK),
    { name: '상급 목재', ok: true, makes: 1, reason: '', missing: [] }, { name: '강철괴', ok: true, makes: 1, reason: '', missing: [] }];
  const R = (bag = {}, o = {}) => ({ ok: true, at: 0, bag, items: bag, works: [], bagPct: 40, skills: [], missions: [], completed: [], uses: {}, craft: {}, cats: {}, alter: list(bag), ...o });
  const P = (read, o = {}) => buildRawPlan({ read, settings: { laborBagMax: 85 }, now: 0, gatherable: G, shop: SH, ...o });
  const cnt = (p, kind) => p.lines.filter((l) => l.kind === kind).reduce((m, l) => ({ ...m, [l.name]: (m[l.name] || 0) + 1 }), {});
  const W = (name, fac, k, o = {}) => Array.from({ length: k }, (_, i) => ({ name, facility: fac + ' 가공 시설', done: false, state: i ? 'NotStarted' : 'InProgress', left: SEC[name] || 60, ...o }));
  const FULL = [...W('목재', '목재', 8), ...W('철괴', '금속', 8), ...W('옷감', '옷감', 8)];

  eq([rawMode(null), rawMode({}), rawMode({ laborPlan: '아랫단계' }), rawMode({ laborPlan: '전체' })], [true, true, true, false], '설정이 없으면 아랫단계');
  eq(['alter:목재', 'alter:철괴', 'gather:통나무', 'collect:금속 가공 시설', 'alter:강철괴', 'gather:우유', 'gather:생가죽'].map((k) => rawKey(k)), [true, true, true, true, false, false, false]);
  const goalSet = { laborTargets: [{ name: '리소토', keep: 5 }, { name: '유탄', keep: 0 }], laborRecipes: [{ name: '리소토', how: '요리', inputs: [{ name: '치즈', qty: 1 }] }, { name: '유탄', how: '제작', inputs: [{ name: '이끼', qty: 1 }] }] };
  eq(['craft:리소토', 'alter:치즈', 'craft:유탄', 'gather:이끼'].map((k) => rawKey(k, goalSet)), [true, true, false, false], '켜 둔 목표 사슬의 막힘만');

  // 레시피 고르기: 이름이 다른 큰 묶음(철괴)은 바로, 이름이 같으면(목재) 시험해서 확인한 뒤에만, 시설 레벨이 모자라면 작은 것
  woodOpen = true;
  const rec = (i, shop = SH, bag = {}, o = {}) => recipeOf(RAW_LINES[i], list(bag), shop, { now: 0, ...o });
  eq([rec(1).alter, rec(1).qty, rec(1).makes, rec(1).sec], ['철괴', 150, 50, 450]);
  eq([rec(1, SH, {}, { isBlocked: (k) => k === 'alter:철괴' }).alter, rec(1, SH, {}, { isBlocked: (k) => k === 'alter:철괴' }).qty], ['철괴(철 광석)', 10], '큰 묶음이 막히면 작은 것');
  eq([rec(0).qty, rec(0).bigTry, rec(2).qty, rec(2).bigWhy], [10, null, 10, '시설 레벨 부족'], '작은 것이 들어간다고 확인했으면 안 시험');
  const shNew = mkShop();
  delete shNew.alter.목재.same.big;
  eq(rec(0, shNew).bigTry, { qty: 150, makes: 50 }, '확인 전이면 시험');
  eq(rec(0, SH, {}, { now: 8 * 86_400_000 }).bigTry, null, '목재는 사람이 넣으니 7일이 지나도 다시 시험 안 함');
  eq([rec(0).hand, rec(0, shNew).hand, rec(1).hand || null], [{ qty: 150, makes: 50, sec: 675 }, null, null], '못 고른다고 확인한 목재만 사람이 넣음');
  const tryP = P(R({ 통나무: 185 }), { shop: shNew });
  const tryL = tryP.lines.filter((l) => l.name === '목재');
  eq([tryL.length, tryL[0].verify, tryL[0].bigTry, tryL[0].same, !!tryL[1].verify], [4, true, { qty: 150, makes: 50 }, '3,50', false], '큰 것이 들어가도 나머지가 모자라지 않게 1 + 3번');
  ok(!P(R({ 통나무: 100 }), { shop: shNew }).lines.some((l) => l.bigTry), '150개가 안 되면 시험 안 함');
  eq([learnBig(shNew, tryL[0], 10, 5), shNew.alter.목재.same.big, rec(0, shNew).qty], ['no', 'no', 10]);
  eq([learnBig(shNew, tryL[0], 150, 5), rec(0, shNew).qty, rec(0, shNew).makes, rec(0, shNew).big], ['yes', 150, 50, true]);
  eq(learnBig(shNew, { name: '목재' }, 150), '', '시험 줄이 아니면 안 배움');
  woodOpen = false;
  eq(rec(0).hand, null, '50개짜리가 안 열렸으면 예전처럼 작은 묶음');

  // 넣기: 시설마다 빈칸만큼 한 번에. 생가죽은 남기지 않고 전부, 윗단계·제작 없음
  const p1 = P(R({ 통나무: 85, '철 광석': 320, 생가죽: 43 }));
  eq(cnt(p1, 'alter'), { 목재: 8, 철괴: 2, 가죽: 4 }, '철 광석 320 → 50개짜리 2번, 생가죽 43 → 4번');
  ok(p1.lines.some((l) => l.text === '철괴 50개짜리 가공 넣기'));
  ok(p1.lines.every((l) => ['collect', 'alter', 'gather', 'stop'].includes(l.kind)), '제작·요리·낚시 없음');
  ok(!cnt(P(R({ 생가죽: 5 })), 'gather')['생가죽'], '생가죽은 캐지 않음');
  eq(cnt(P(R({ '철 광석': 149 })), 'alter'), {}, '50개짜리는 150개가 모여야');
  eq(cnt(P(R({ 통나무: 200 })), 'alter'), { 목재: 8 }, '칸 수(8)만큼');
  // 칸 수를 확인 안 했거나 확인한 지 하루가 지났으면 1칸 더 넣어 봄
  eq(cnt(P(R({ 통나무: 200 }), { now: 25 * 3_600_000 }), 'alter'), { 목재: 9 });
  eq(cnt(P(R({ 통나무: 200 }), { shop: { ...SH, fac: {} } }), 'alter'), { 목재: 8 }, '모르면 7칸 + 1');
  // 실크·옷감은 칸을 반씩, 모자라면 있는 것으로 채움
  const RUN = { works: [...W('목재', '목재', 8), ...W('철괴', '금속', 8)] };
  eq(cnt(P(R({ 거미줄: 100, 양털: 100 }, RUN)), 'alter'), { 실크: 4, 옷감: 4 });
  eq(cnt(P(R({ 거미줄: 20, 양털: 100 }, RUN)), 'alter'), { 실크: 2, 옷감: 6 });
  eq(cnt(P(R({ 거미줄: 100, 양털: 10 }, RUN)), 'alter'), { 실크: 7, 옷감: 1 });

  // 도는 중인 시설: 넣을 게 GO_RUN_MS어치는 돼야 가고, 곧 비면 조금이라도 감. 끝난 게 있으면 먼저 받음(받은 칸까지 씀)
  const long4 = [{ name: '상급 목재', facility: '목재 가공 시설', done: false, state: 'InProgress', left: 3000 }];
  eq([GO_RUN_MS, cnt(P(R({ 통나무: 30 }, { works: long4 })), 'alter'), cnt(P(R({ 통나무: 40 }, { works: long4 })), 'alter')], [180_000, {}, { 목재: 4 }]);
  eq(cnt(P(R({ 통나무: 10 }, { works: W('목재', '목재', 3) })), 'alter'), { 목재: 1 });
  const dn = P(R({ 통나무: 100 }, { works: [...W('목재', '목재', 3), ...W('목재', '목재', 2, { done: true, state: 'Completed', left: 0 })] }));
  eq([dn.lines[0].key, cnt(dn, 'alter')], ['collect:목재 가공 시설', { 목재: 5 }]);
  // 시설 하나를 끝내고(받기 + 넣기) 다음 시설로
  const two = P(R({ 통나무: 100, 양털: 100 }, { works: [...W('철괴', '금속', 8), ...W('목재', '목재', 1, { done: true, state: 'Completed' }), ...W('옷감', '옷감', 1, { done: true, state: 'Completed' })] }));
  eq(two.lines.filter((l) => l.kind !== 'gather').map((l) => l.fac || l.name).filter((f, i, x) => f !== x[i - 1]), ['목재 가공 시설', '옷감 가공 시설']);
  // 재료를 확인한 적 없으면 첫 번째만 확인용, 낚시 중이었으면 먼저 멈춤
  eq(P(R({ '철 광석': 30 }), { shop: null }).lines.filter((l) => l.kind === 'alter').map((l) => !!l.verify), [true, false, false]);
  eq(P(R({}), { fishing: '농어' }).lines[0].kind, 'stop');

  // 캐기: 먼저 비는 시설의 원재료부터, 한 번 가면 이어서 캠(이동 줄이기). 채우는 중엔 끊지 않음
  const g1 = P(R({}, { works: [...W('목재', '목재', 8), ...W('옷감', '옷감', 8)] }));
  eq([Object.keys(cnt(g1, 'gather'))[0], g1.noCut, g1.free], ['철 광석', true, false], '빈 금속 시설부터');
  ok(cnt(g1, 'gather')['철 광석'] >= 2, '50개짜리 하나(150개)는 넘게 이어서');
  const g2 = P(R({}, { works: [...W('철괴', '금속', 8), ...W('옷감', '옷감', 8)] }));
  eq(Object.keys(cnt(g2, 'gather'))[0], '통나무', '빈 목재 시설부터');
  const same = g2.lines.filter((l) => l.kind === 'gather').map((l) => l.name);
  eq(same, [...same].sort((x, y) => same.indexOf(x) - same.indexOf(y)), '같은 자리 채집은 붙여서');
  // 순서: 목재·철괴 > 옷감·실크 > 가죽(12-19 18:05). 빈 시설이 제일 급함
  const busy = { works: [{ name: '상급 목재', facility: '목재 가공 시설', done: false, state: 'InProgress', left: 3000 }, ...W('철괴', '금속', 8)] };
  const dig = (p) => p.lines.filter((l) => l.kind === 'gather').map((l) => l.name);
  ok(dig(P(R({}))).every((x) => ['통나무', '철 광석'].includes(x)), '두 시설이 비었으면 옷감 원재료는 안 캠');
  eq(dig(P(R({}, { works: W('옷감', '옷감', 8) })))[0], '통나무', '둘 다 비면 빨리 캐는 통나무부터');
  eq(dig(P(R({}, { works: W('철괴', '금속', 1) })))[0], '통나무', '빈 목재가 곧 빌 금속(7분 30초)보다 먼저');
  eq(dig(P(R({}, { works: W('목재', '목재', 8) })))[0], '철 광석', '빈 금속이 도는 목재보다 먼저');
  eq(dig(P(R({ 양털: 100 }, { works: W('철괴', '금속', 8) }))), ['통나무'], '금속만 돌아도 목재가 비었으면 통나무만, 넣을 만큼 캐면 바로 넣으러 감');
  eq(dig(P(R({}, busy)))[0], '양털', '두 시설이 오래 돌면 옷감 차례');
  ok(!dig(P(R({}, { works: [...W('목재', '목재', 3), ...W('철괴', '금속', 8)] }))).includes('양털'), '목재가 곧 비면(2분 15초) 옷감보다 먼저');
  const pHold = P(R({ 양털: 100, 거미줄: 100, 생가죽: 43, '철 광석': 160 }));
  eq([cnt(pHold, 'alter'), pHold.notes.filter((x) => /목재·철괴 시설부터/.test(x)).length], [{ 철괴: 1 }, 2], '목재가 비었으면 옷감·가죽은 넣지도 않음');
  eq(P(R({ 양털: 100, '철 광석': 320, 통나무: 90 })).lines.filter((l) => l.kind === 'alter').map((l) => l.fac).filter((x, i, a) => x !== a[i - 1]).at(-1), '옷감 가공 시설', '넣는 순서도 목재·철괴 먼저');
  ok(!P(R({}, { works: W('옷감', '옷감', 2, { done: true, state: 'Completed', left: 0 }) })).lines.some((l) => l.kind === 'collect'), '급할 땐 옷감 받으러도 안 감');
  // 한 묶음은 짧게: 캐는 시간 5분 안(1.2배까지), 옷감은 거미줄과 번갈아
  for (const p of [P(R({})), P(R({}, busy)), P(R({}, { works: FULL }))]) ok(dig(p).length <= 3, '한 묶음에 채집은 조금만');
  ok(dig(P(R({}, { works: FULL }), { rates: { 양털: { per: 1.74, travel: 60 } } })).every((x) => x !== '양털'), '양털을 캐는 동안 목재(6분)가 비면 안 캠');
  eq(dig(P(R({}, { works: FULL }))).filter((x) => x === '양털').length, 1, '이어 캐도 목재가 비기 전까지만');
  eq(dig(P(R({}, busy), { gatherLog: [['통나무'], ['철 광석'], ['양털'], ['통나무']] }))[0], '거미줄');
  ok(P(R({}, busy), { gatherLog: [['양털'], ['철 광석'], ['통나무'], ['통나무'], ['통나무']] }).lines.find((l) => l.name === '거미줄').target > 0);
  eq(dig(P(R({}, busy), { gatherLog: [['통나무'], ['철 광석'], ['통나무'], ['통나무']] }))[0], '양털', '양털도 안 캤으면 빠른 양털부터');
  // 목재 50개짜리 시험 전: 150개가 모일 때까지 작은 것으로 쓰지 않고 통나무부터 캠. 시험할 만큼 모이면 넣음
  const shTry = mkShop();
  delete shTry.alter.목재.same.big;
  woodOpen = true;
  const h1 = P(R({ '철 광석': 0 }), { shop: shTry });
  eq([dig(h1), cnt(h1, 'alter')], [['통나무', '통나무'], {}], '첫 묶음에 통나무 200개');
  const h2 = P(R({ 통나무: 106 }), { shop: shTry });
  eq([cnt(h2, 'alter'), dig(h2)[0]], [{}, '통나무'], '106개면(잘렸을 때) 쓰지 않고 마저 캠');
  eq([P(R({ 통나무: 200 }), { shop: shTry }).lines[0].bigTry, P(R({ 통나무: 106 }), { shop: shTry, popupAt: 5 * MINS }).lines[0].name], [{ qty: 150, makes: 50 }, '목재'], '팝업 직전에는 작은 것이라도 넣음');
  eq(cnt(P(R({ 통나무: 106 }, { bagPct: 90 }), { shop: shTry }), 'alter'), { 목재: 8 }, '가방이 차서 못 캐면 작은 것으로');

  // 목재 50개짜리는 커넥터로 못 고름 → 사람이 넣음(12-19 19:30): 작은 묶음은 안 넣고 통나무만 빈 칸 수 × 150개 캐 둠
  {
    const WF = '목재 가공 시설';
    const big = (k, left = 675) => Array.from({ length: k }, (_, i) => ({ name: '목재', facility: WF, done: false, state: i ? 'NotStarted' : 'InProgress', left: i ? 675 : left }));
    const metal = W('철괴', '금속', 8);
    const run = { works: [...big(3), ...metal] };
    const a = P(R({ 통나무: 463 }, { works: metal }));
    eq([cnt(a, 'alter'), a.hand], [{}, [{ fac: WF, name: '목재', makes: 50, qty: 150, raw: '통나무', have: 463, more: true }]], '작은 묶음은 안 넣음');
    eq(dig(a), ['통나무', '통나무'], '빈 8칸 × 150 = 1,200개까지 더 캠');
    eq(dig(P(R({}, { works: metal }))), ['통나무', '통나무'], '1건 몫(150개)이 모이면 바로 알리러');
    eq(dig(P(R({}, {})))[0], '철 광석', '둘 다 비면 실행기가 넣을 수 있는 철괴부터');
    // 직접 넣은 것은 그대로 두고 남은 빈 칸 몫만: 3건이 돌면 5칸 × 150
    eq([P(R({ 통나무: 750, '철 광석': 1200 }, run)).hand[0].more, P(R({ 통나무: 740, '철 광석': 1200 }, run)).hand[0].more], [false, true], '빈 칸 몫이 모이면 그만 캠');
    ok(P(R({ 통나무: 750 }, run)).lines.every((l) => !(l.kind === 'alter' && l.fac === WF)));
    const mine = P(R({ 통나무: 0, '철 광석': 900 }, { works: [...big(2), { name: '강철괴', facility: '금속 가공 시설', done: false, state: 'InProgress', left: 740 }, ...W('철괴', '금속', 5, { state: 'NotStarted' })] }));
    eq([cnt(mine, 'alter'), mine.lines.some((l) => l.kind === 'stop')], [{ 철괴: 2 }, false], '직접 넣은 강철괴는 두고 빈 2칸만');
    // 통나무가 있으면 목재가 비어 있어도 옷감을 안 붙잡음, 1건 몫도 없으면 통나무부터
    eq(cnt(P(R({ 통나무: 160, 양털: 100 }, { works: metal })), 'alter'), { 옷감: 8 });
    eq(cnt(P(R({ 통나무: 100, 양털: 100 }, { works: metal })), 'alter'), {});
    eq(dig(P(R({ 통나무: 1200 }, { works: metal })))[0], '양털', '다 캐 뒀으면 옷감 차례');
    // 가방 80%부터는 1건 몫만(철 광석 자리), 85%면 안 캠
    eq([dig(P(R({ 통나무: 160 }, { works: metal, bagPct: 81 }))).includes('통나무'), dig(P(R({ 통나무: 60 }, { works: metal, bagPct: 81 })))[0], dig(P(R({}, { works: metal, bagPct: 85 })))], [false, '통나무', []]);
    // 다 빈 채로 15분: 그때만 작은 묶음으로 칸의 반(4칸)
    const at = (min) => P(R({ 통나무: 463 }, { works: metal, at: 20 * MINS }), { now: 20 * MINS, emptyAt: { [WF]: (20 - min) * MINS } });
    eq([cnt(at(14), 'alter'), cnt(at(15), 'alter')], [{}, { 목재: 4 }]);
    eq([at(15).lines[0].text, at(15).hand[0].have], ['목재 가공 넣기', 423], '작은 묶음 4번에 쓴 통나무는 뺌');
    eq(cnt(P(R({ 통나무: 463 }, { works: [...big(1, 30), ...metal], at: 20 * MINS }), { now: 20 * MINS, emptyAt: { [WF]: 1 } }), 'alter'), {}, '하나라도 돌면 안 넣음');
    const wake = P(R({ 통나무: 1200, '철 광석': 1200, 양털: 200, 거미줄: 200 }, { works: [...metal, ...W('옷감', '옷감', 8, { left: 900 })], at: 20 * MINS }), { now: 20 * MINS, emptyAt: { [WF]: 8 * MINS } });
    eq([wake.free, wake.visit.at], [true, 23 * MINS], '남는 시간에도 15분이 되는 때 돌아옴');
    // 끝난 것은 받아서 칸을 비워 둠(2건 넘게 모이거나 도는 게 없을 때)
    const fin = (k) => W('목재', '목재', k, { done: true, state: 'Completed', left: 0 });
    const got = (w) => P(R({ 통나무: 900 }, { works: [...w, ...metal] })).lines.some((l) => l.kind === 'collect' && l.name === WF);
    eq([got([...fin(1), ...big(2)]), got([...fin(2), ...big(2)]), got(fin(1))], [false, true, true]);
    // 작은 묶음이 막혀 쉬는 중이어도 통나무는 캠, 야근에는 목재 작은 묶음·통나무 없음
    eq(dig(P(R({}, { works: metal }), { blocked: { 'alter:목재': { until: 9, reason: '막힘' } } }))[0], '통나무');
    const nt = P(R({ 통나무: 300 }, { works: metal }), { mode: '야근', quickDone: false });
    eq([cnt(nt, 'alter'), dig(nt).includes('통나무')], [{}, false]);

    // 지금 몇 건 넣을 수 있는지: 빈 칸과 통나무 중 적은 쪽, 시간이 지나 끝난 칸도 빈 칸으로
    const hand = { fac: WF, name: '목재', makes: 50, qty: 150, raw: '통나무', have: 463, more: true };
    const cur = (works) => ({ at: 0, works });
    eq(handNow(hand, cur([]), SH, { now: 0 }), { name: '목재', makes: 50, n: 3, raw: '통나무', have: 463, free: 8, due: true });
    eq(handText(handNow(hand, cur([]), SH, { now: 0 })), '목재 50개짜리 3개 넣어 주세요(통나무 충분)');
    const h = (have, works, o = {}, more = true) => handNow({ ...hand, have, more }, cur(works), SH, { now: 0, ...o });
    eq([h(149, []), h(900, big(8)), h(463, null)], [null, null, { name: '목재', makes: 50, n: 3, raw: '통나무', have: 463, free: 8, due: true }]);
    eq([h(160, []).due, h(160, [], {}, false).due, h(160, [], { wait: true }).due], [false, true, true], '1건뿐이고 더 캐는 중이면 조금 기다렸다가 알림');
    eq([h(463, big(5)).due, h(463, big(5), { now: 47 * MINS }).due, h(700, big(4)).due], [false, true, true], '곧 비거나(10분) 4건 넘게 넣을 수 있으면 알림');
    eq(h(1200, big(5), { now: 12 * MINS }).free, 4, '12분 뒤엔 1건이 끝나 4칸');
    const t = toastForHand(handNow(hand, cur([]), SH, { now: 0 }));
    eq([t.title, t.body, t.repeatMs, toastForHand(h(463, []), true).repeatMs], ['목재 50개짜리 넣기', '목재 50개짜리 3개 넣어 주세요(통나무 충분) · 빈 칸 8개', 30 * MINS, 180 * MINS]);

    // 다 비기 시작한 시각: 지난번 가공이 끝난 때부터, 도는 게 있으면 지움
    const e1 = emptySince({}, cur(big(1, 60)), { at: 5 * MINS, works: [] }, SH, [WF]);
    eq(e1, { [WF]: 1 * MINS });
    eq(emptySince(e1, { at: 5 * MINS, works: [] }, { at: 9 * MINS, works: [] }, SH, [WF]), { [WF]: 1 * MINS }, '그대로 둠');
    eq([emptySince(e1, null, { at: 9 * MINS, works: big(1) }, SH, [WF]), emptySince(null, null, { at: 9 * MINS, works: [] }, SH, [WF])], [{}, { [WF]: 9 * MINS }]);
    // 시설 레벨이 올라 큰 묶음이 열리면 기록용 글도 새로(확인한 결과는 그대로)
    const sl = { alter: { 목재: { same: { sig: '3,50', n: 2, list: '됨 ×3 / 시설 레벨 부족 ×50', at: 1, big: 'no', tried: '3,50' } } }, fac: {} };
    const two3 = (o) => [{ name: '목재', ok: true, makes: 3, reason: '', missing: [] }, { name: '목재', ok: true, makes: 50, reason: '', missing: [], ...o }];
    eq([learnRead(sl, { alter: two3({}), works: [] }, 5).map((c) => c.kind), sl.alter.목재.same.list, sl.alter.목재.same.big], [['같은 이름'], '됨 ×3 / 됨 ×50', 'no']);
    eq(learnRead(sl, { alter: two3({ ok: false, reason: 'not_enough_ingredient', missing: [{ name: '통나무', req: 150, own: 44 }] }), works: [] }, 6), [], '재료가 있고 없고는 안 남김');
  }
  woodOpen = false;
  // 철괴 50개짜리에 같이 드는 석탄: 없으면 캐고(원재료와 같은 급함), 못 캐면 작은 레시피로
  const shCoal = mkShop();
  shCoal.alter.철괴.inputs.push({ name: '석탄', qty: 5 });
  const GC = [...G, { name: '석탄', toolOk: true }];
  const c1 = P(R({ '철 광석': 250 }, { works: W('목재', '목재', 8) }), { shop: shCoal, gatherable: GC });
  eq([cnt(c1, 'alter'), dig(c1), c1.lines.find((l) => l.name === '석탄').text], [{}, ['석탄'], '석탄 채집 (철괴용)'], '철 광석이 있으면 석탄만 캐고 바로 넣으러 감');
  eq(dig(P(R({ '철 광석': 20 }, { works: W('목재', '목재', 8) }), { shop: shCoal, gatherable: GC })).slice(0, 2), ['석탄', '철 광석'], '철 광석도 모자라면 이어서 캠');
  eq(cnt(P(R({ '철 광석': 450, 석탄: 11 }), { shop: shCoal, gatherable: GC }), 'alter'), { 철괴: 2 }, '석탄 11개 → 2번');
  ok(!dig(P(R({ '철 광석': 250, 석탄: 40 }, busy), { shop: shCoal, gatherable: GC })).includes('석탄'));
  const c2 = P(R({ '철 광석': 250 }), { shop: shCoal });
  eq([cnt(c2, 'alter'), c2.notes.some((x) => /석탄이\(가\) 없어서 작은 것으로/.test(x))], [{ '철괴(철 광석)': 8 }, true]);
  // 곧 빌 칸의 원재료까지 가방에 있으면 더 안 캐고 남는 시간(free). 돌아올 시각 = 다 끝나기 1분 전이나 5분어치 빌 때
  const ready = P(R({ 통나무: 90, '철 광석': 450, 양털: 60, 거미줄: 60 }, { works: FULL }));
  eq([ready.lines.length, ready.free, ready.noCut, ready.visit.at], [0, true, false, 5 * MINS], '목재 8칸(6분)이 다 끝나기 1분 전');
  ok(!P(R({ 통나무: 90, '철 광석': 100, 양털: 60, 거미줄: 60 }, { works: FULL })).free, '8분 안에 빌 금속 칸의 광석이 모자라면 캠');

  // 도구 없음·목록에 없음·막힘이면 건너뛰고 다음 줄
  const noTool = P(R({}), { gatherable: G.map((g) => (g.name === '철 광석' ? { ...g, toolOk: false } : g)) });
  eq([noTool.tools, cnt(noTool, 'gather')['철 광석']], [['철 광석'], undefined]);
  ok(P(R({}), { gatherable: G.filter((g) => g.name !== '양털') }).notes.includes('양털: 채집 목록에 없어요'));
  ok(!cnt(P(R({}), { blocked: { 'gather:철 광석': { until: 9, reason: '막힘' } } }), 'gather')['철 광석']);
  // 가공이 막힌 줄(시설 레벨 등)은 넣지도 캐지도 않고 알림
  const pb = P(R({ 통나무: 50 }, { alter: Object.entries(ALL).map(([nm, raw]) => rcp(nm, raw, 0, 10, 3, nm === '목재' ? LOCK : {})) }));
  eq([cnt(pb, 'alter'), cnt(pb, 'gather')['통나무'], pb.blocks.map((b) => b.key)], [{}, undefined, ['alter:목재']]);
  ok(P(R({}, { alter: [] })).notes.some((x) => /가공 목록에 없어요/.test(x)), '목록에 없는 줄은 알림');

  // 가방 85%: 캐지 않고 받기·넣기만(남는 시간 일은 함). 개수 상한은 없음
  const full = P(R({ 통나무: 35, 목재: 99999 }, { bagPct: 85 }));
  eq([full.bagFull, cnt(full, 'gather'), cnt(full, 'alter'), full.free], [85, {}, { 목재: 3 }, true]);
  eq(P(R({ 목재: 99999 }, { bagPct: 84 })).bagFull, null);

  // 팝업 전: 35분 안이면 목재·철괴 더 채우기가 옷감보다 먼저, 10분 안이면 금방 끝나는 것도 8칸 가득(거미줄은 안 캠)
  const half = [...W('철괴', '금속', 3), ...W('목재', '목재', 2), ...W('옷감', '옷감', 8)];
  eq(Object.keys(cnt(P(R({}, { works: half }), { popupAt: 59 * MINS }), 'gather'))[0], '통나무', '아직 멀면 먼저 비는 목재');
  const long3 = { works: [busy.works[0], ...W('철괴', '금속', 3)] };
  eq([59, 30].map((m) => dig(P(R({}, long3), { popupAt: m * MINS }))[0]), ['양털', '철 광석'], '팝업이 가까우면 철괴를 더 채우는 게 옷감보다 먼저');
  const pp = P(R({}, { works: half }), { popupAt: 9 * MINS });
  eq([pp.prep, Object.keys(cnt(pp, 'gather')).includes('거미줄'), Object.keys(cnt(pp, 'gather'))[0]], [true, false, '통나무']);

  // 야근: 오래 도는 철괴 칸을 먼저 다 채우고, 마지막에 짧은 것을 한 번 가득 → 넣으면 끝
  const N = (read, o = {}) => P(read, { mode: '야근', ...o });
  const n1 = N(R({ 통나무: 100, 양털: 20 }, { works: W('철괴', '금속', 2) }));
  eq([cnt(n1, 'alter'), Object.keys(cnt(n1, 'gather')), n1.nightDone, n1.free], [{ 목재: 8, 옷감: 2 }, ['철 광석'], false, false]);
  const n2 = N(R({ '철 광석': 150 }, { works: W('철괴', '금속', 7) }), { batch: 3, gatherLog: [['철 광석', '철 광석']] });
  eq([cnt(n2, 'alter'), Object.keys(cnt(n2, 'gather')).sort(), n2.nightDone], [{ 철괴: 1 }, ['양털', '통나무'], false]);
  eq([n1.quick, n2.quick], [false, true], '마지막 묶음 표시 → 다음 묶음은 넣고 끝');
  const n3 = N(R({ 통나무: 106, 양털: 100 }, { works: W('철괴', '금속', 7) }), { batch: 4, quickDone: true });
  eq([cnt(n3, 'alter'), cnt(n3, 'gather'), n3.nightDone], [{ 목재: 8, 옷감: 8 }, {}, true]);
  eq(n3.fill.map((f) => f.used), [8, 7, 8, 0]);
  ok(N(R({}), { nightMs: 71 * MINS }).nightDone, '70분이 넘으면 그만 캠');
  ok(N(R({}, { bagPct: 90 })).nightDone, '가방이 차면 있는 것만');
  const dw = [{ name: '치즈', facility: '식재료 가공 시설', done: true, state: 'Completed', left: 0 }];
  const dwN = (batch) => N(R({}, { works: dw }), { batch }).lines.filter((l) => l.kind === 'collect').length;
  eq([dwN(0), dwN(1)], [1, 0], '다른 시설의 끝난 것은 야근 처음 한 번만 받음');

  // 야근 긴 가공(12-19 저녁): 윗단계 긴 가공으로 기상(08:00)까지. 낮엔 안 넣음
  {
    const T23 = Date.UTC(2026, 11, 19, 14, 0); // 23:00 KST
    const HM = (t) => new Date(t + 9 * 3_600_000).toISOString().slice(11, 16);
    const sh = mkShop();
    for (const f of Object.values(sh.fac)) f.at = T23;
    const metal = '금속 가공 시설';
    const I = (o) => Object.entries(o).map(([name, qty]) => ({ name, qty }));
    Object.assign(sh.alter, {
      강철괴: { inputs: I({ 석탄: 4, 철괴: 3 }), makes: 3, src: '확인', fac: metal, sec: 300 },
      합금강괴: { inputs: I({ 강철괴: 3, '동 광석': 15, 석탄: 8 }), makes: 3, src: '확인', fac: metal, sec: 3000 },
      운철괴: { inputs: I({ 석탄: 20, '운철 광석': 20, 은합금괴: 5 }), makes: 3, src: '확인', fac: metal, sec: 14_400 },
      '상급 가죽': { inputs: I({ '상급 생가죽': 15 }), makes: 3, src: '확인', fac: '가죽 가공 시설', sec: 3000 },
      '상급 목재': { inputs: I({ '상급 통나무': 15 }), makes: 3, src: '모자란 재료', fac: '목재 가공 시설', sec: 3000 },
    });
    const up = (bag) => ['강철괴', '합금강괴', '운철괴', '상급 가죽', '상급 목재'].map((nm) => {
      const miss = sh.alter[nm].inputs.filter((i) => (bag[i.name] || 0) < i.qty).map((i) => ({ name: i.name, req: i.qty, own: bag[i.name] || 0 }));
      return { name: nm, ok: !miss.length, makes: 3, reason: miss.length ? 'not_enough_ingredient' : '', missing: miss };
    });
    const GL = [...G, ...['석탄', '동 광석', '운철 광석', '상급 통나무'].map((name) => ({ name, toolOk: true }))];
    const late = { laborBagMax: 85, laborLate: ['합금강괴', '운철괴', '상급 가죽', '상급 목재'].map((name) => ({ name, target: 20 })) };
    const RL = (bag, o = {}) => ({ ...R(bag, o), at: T23, alter: [...list(bag).filter((a) => !['상급 목재', '강철괴'].includes(a.name)), ...up(bag)], ...o });
    const NL = (bag, o = {}, ro = {}) => buildRawPlan({ read: RL(bag, ro), settings: late, mode: '야근', now: T23, gatherable: GL, shop: sh, batch: 1, rates: { 석탄: { per: 0.7, travel: 60 }, '동 광석': { per: 1.2, travel: 60 } }, ...o });
    const longOf = (p, fac = metal) => (p.longs.find((x) => x.fac === fac) || { planned: [] }).planned;
    const rich = { 강철괴: 40, '동 광석': 300, 석탄: 300, '운철 광석': 20, 은합금괴: 16 };

    // 8칸에 50분짜리만으로는 기상까지 못 채우니 긴 것 하나만 섞고, 나머지는 낮은 단계. 기상을 넘기지 않음
    const a1 = NL(rich);
    eq(longOf(a1), ['운철괴', ...Array(6).fill('합금강괴')]);
    eq([cnt(a1, 'alter'), HM(a1.longs[0].end), a1.longs[0].waiting], [{ 운철괴: 1, 합금강괴: 6 }, '08:00', 0]);
    eq(a1.lines.filter((l) => l.kind === 'alter').map((l) => l.text).slice(0, 2), ['운철괴 가공 넣기 (야근 긴 가공)', '합금강괴 가공 넣기 (야근 긴 가공)']);
    // 낮에는 윗단계를 안 넣음
    const day = buildRawPlan({ read: RL(rich), settings: late, now: T23, gatherable: GL, shop: sh, batch: 1 });
    eq([cnt(day, 'alter'), day.longs], [{}, []], '낮엔 긴 가공 없음');
    // 후반 재료 설정에 없으면 안 넣음
    eq(NL(rich, { settings: { laborBagMax: 85 } }).longs, []);
    // 교환에 남겨 둘 은합금괴는 안 씀
    eq(longOf(NL(rich, { need: [{ name: '은합금괴', need: 14 }] })), Array(8).fill('합금강괴'));
    // 기상이 가까우면 그때까지 끝나는 만큼만
    const T6 = T23 + 7 * 3_600_000;
    eq(longOf(NL(rich, { now: T6 }, { at: T6 })), ['합금강괴', '합금강괴'], '06:00이면 2건(07:40까지)');

    // 재료가 모자라면 캐서: 모자란 개수만큼, 아랫단계 원재료보다 먼저. 그동안 긴 가공은 있는 만큼만
    const a2 = NL({ 강철괴: 40, '동 광석': 20, 석탄: 20 });
    eq([longOf(a2).length, cnt(a2, 'alter'), a2.nightDone, a2.noCut], [8, { 합금강괴: 1 }, false, true]);
    eq(a2.lines.filter((l) => l.kind === 'gather').map((l) => l.name), ['석탄', '동 광석'], '석탄 44, 동 광석 100');
    ok(a2.lines.filter((l) => l.kind === 'gather').every((l) => /야근 긴 가공 재료/.test(l.text)));
    // 도구가 없거나 막힌 재료면 있는 것만, 알림
    const noCu = NL({ 강철괴: 40, '동 광석': 20, 석탄: 20 }, { gatherable: GL.map((g) => (g.name === '동 광석' ? { ...g, toolOk: false } : g)) });
    eq([longOf(noCu), noCu.tools], [['합금강괴'], ['동 광석']]);

    // 앞 단계(강철괴)가 없으면 필요한 만큼만 먼저 넣고, 긴 가공은 그게 끝난 뒤에
    const a3 = NL({ 철괴: 99, '동 광석': 300, 석탄: 300 });
    eq([longOf(a3), a3.longs[0].feeds, cnt(a3, 'alter')], [Array(8).fill('합금강괴'), [{ name: '강철괴', works: 8 }], { 강철괴: 8 }]);
    const run8 = Array.from({ length: 8 }, (_, i) => ({ name: '강철괴', facility: metal, done: false, state: i ? 'NotStarted' : 'InProgress', left: 300 }));
    const a4 = NL({ '동 광석': 300, 석탄: 300 }, { quickDone: true }, { works: run8 });
    eq([cnt(a4, 'alter'), a4.lines.length, a4.nightDone, (a4.nightWaitAt - T23) / MINS], [{}, 0, false, 40], '다 될 때까지 기다림');
    const a5 = NL({ '동 광석': 300, 석탄: 300 }, { quickDone: true }, { works: run8.map((w) => ({ ...w, done: true, state: 'Completed', left: 0 })) });
    eq([a5.lines[0].key, cnt(a5, 'alter'), a5.nightDone], ['collect:' + metal, { 합금강괴: 8 }, true], '받고 바로 넣음');
    // 70분이 넘으면 앞 단계·캐기 없이 있는 것만
    const a6 = NL({ 강철괴: 6, 철괴: 99, '동 광석': 300, 석탄: 300 }, { nightMs: 71 * MINS });
    eq([cnt(a6, 'alter'), a6.nightDone], [{ 합금강괴: 2 }, true]);

    // 캘 수 없는 재료(상급 생가죽)는 있는 만큼, 확인 안 한 레시피(상급 목재)는 안 넣음. 그 시설은 아랫단계로
    const a7 = NL({ '상급 생가죽': 16, '상급 통나무': 99, 통나무: 80 }, { quickDone: true });
    eq([longOf(a7, '가죽 가공 시설'), longOf(a7, '목재 가공 시설'), cnt(a7, 'alter')], [['상급 가죽'], [], { '상급 가죽': 1, 목재: 8 }]);
  }

  // 남는 시간: 설정의 목표만(요리·약품). 아랫단계 시설·교환·미션·레벨업은 안 하고, 시설로 돌아올 시각에 끊음
  const sp = { laborTargets: [{ name: '리소토', keep: 5 }, { name: '유탄', keep: 0 }], laborBase: [{ name: '밀', min: 100, max: 200 }], laborLate: [{ name: '상급 목재', target: 999 }],
    laborRecipes: [{ name: '리소토', how: '요리', makes: 1, inputs: [{ name: '양파', qty: 6 }, { name: '소금', qty: 1 }] }, { name: '유탄', how: '제작', makes: 1, inputs: [{ name: '이끼', qty: 1 }] }, { name: '양파', how: '채집' }, { name: '이끼', how: '채집' }] };
  const G2 = [...G, ...['양파', '이끼', '밀'].map((name) => ({ name, toolOk: true }))];
  const sread = R({ 통나무: 90, '철 광석': 450, 양털: 60, 거미줄: 60, 소금: 9 }, { works: FULL, skills: [{ name: '요리', level: 1 }, { name: '대장 기술', level: 1 }], missions: [{ cycle: 'daily', title: '채집', desc: '채집 하기', cur: 0, goal: 3, done: false }] });
  const raw0 = P(sread, { settings: sp, gatherable: G2 });
  const spare = buildSparePlan(raw0, { read: sread, settings: sp, blocked: {}, now: 0, gatherable: G2, shop: SH, gatherLog: [] });
  eq([raw0.free, spare.spareTime, spare.lines.map((l) => l.key), spare.visit.at], [true, true, ['gather:양파'], 5 * MINS]);
  eq(execLines(spare.lines, { now: 0, nextAt: spare.visit.at }).map((l) => [l.key, l.cutAt]), [['gather:양파', 5 * MINS]], '돌아올 시각에 끊음');
  const sread2 = { ...sread, bag: { ...sread.bag, 양파: 60 } };
  const spare2 = buildSparePlan(P(sread2, { settings: sp, gatherable: G2 }), { read: sread2, settings: sp, blocked: {}, now: 0, gatherable: G2, shop: SH, gatherLog: [] });
  eq(spare2.lines.map((l) => l.key)[0], 'craft:리소토');
  ok(!spare2.lines.some((l) => /유탄|이끼|상급 목재|밀/.test(l.text)), '끈 목표·기본 재료·후반 재료는 안 함');
  ok(BATCH_MS <= 5 * MINS, '묶음은 짧게');

  // 칸 수: 가공 목록의 '자리 없음'이면 지금 작업 수 = 칸 수, 넣을 수 있다고 나오면 적어도 작업 수 + 1칸
  const qf = (name) => ({ name, ok: false, makes: 3, reason: 'queue_full', missing: [] });
  const ok3 = (name) => ({ name, ok: true, makes: 3, reason: '', missing: [] });
  const sh2 = mkShop();
  sh2.fac['목재 가공 시설'] = { slots: 7, src: '가득', at: 0 };
  learnRead(sh2, { works: W('목재', '목재', 7), alter: [ok3('목재')] }, 1000);
  eq([sh2.fac['목재 가공 시설'].slots, sh2.fac['목재 가공 시설'].src], [8, '본 것'], '7개가 찼는데 더 넣을 수 있으면 8칸 이상');
  learnRead(sh2, { works: W('목재', '목재', 8), alter: [qf('목재')] }, 2000);
  eq(sh2.fac['목재 가공 시설'], { slots: 8, src: '가득', at: 2000 });
  learnRead(sh2, { works: W('목재', '목재', 8), alter: [qf('목재')] }, 3000);
  eq(sh2.fac['목재 가공 시설'].at, 3000, '다시 확인한 때를 남김');

  // 가공템 개수: 오늘 늘어난 수는 늘어난 만큼만 더함(쓴 것은 안 뺌), 06:00에 0부터
  const T0 = Date.UTC(2026, 11, 19, 8, 0); // 17:00 KST
  const s1 = stockNext(null, { 목재: 10, 철괴: 5 }, { now: T0, bagPct: 41 });
  eq([s1.total.목재, s1.today.목재, s1.bagPct], [10, 0, 41], '처음 읽은 건 안 셈');
  const s2 = stockNext(s1, { 목재: 22, 철괴: 1 }, { now: T0 + 1000 });
  const s3 = stockNext(s2, { 목재: 20, 철괴: 4 }, { now: T0 + 2000, bagPct: 50 });
  eq([s3.today.목재, s3.today.철괴, s2.bagPct, s3.bagPct], [12, 3, 41, 50]);
  const s4 = stockNext(s3, { 목재: 26, 철괴: 4 }, { now: Date.UTC(2026, 11, 19, 21, 1) }); // 12-20 06:01 KST
  eq([s4.today.목재, s4.today.철괴], [6, 0], '새 게임일');
  eq(stockMade(s1, s3), '목재 +12, 철괴 +3');
  eq([stockMade(s3, s4), stockMade(null, s1), stockMade(s1, s1)], ['목재 +6', '', '']);
  const v = stockView(s3, { '채집용 낫': { items: ['거미줄', '밀'] }, 낚싯대: { items: ['농어'] } }, T0 + 3000);
  eq([v.items.map((i) => i.name), v.items[0], v.notes], [RAW_PRODUCTS, { name: '목재', qty: 20, today: 12 }, ['거미줄: 도구가 없어서 못 캐요(채집용 낫 필요)']]);
  eq(stockView(s3, {}, Date.UTC(2026, 11, 19, 21, 1)).items[0].today, 0, '06:00이 지나면 다시 0');
  eq(stockView(null), null);
  eq(stockView(s3, { '거미줄 채집 도구': { items: ['거미줄'] } }, T0).notes, ['거미줄: 도구가 없어서 못 캐요'], '도구 이름을 모르면 괄호 없이');
  eq(tally(['목재 넣기', '목재 넣기', '받기', '목재 넣기']), ['목재 넣기×3', '받기']);
}

console.log(`실행기 테스트: 확인 ${n}개 모두 통과`);
