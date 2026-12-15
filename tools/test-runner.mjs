// 실행기(runner/) 오프라인 테스트: 점호 명령 목록·결과 해석·감시 훅
// 실행: node tools/test-runner.mjs   (게임·Claude·인터넷 필요 없음)
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { itemQueries, prepNames, rollCallCommands, buildRollCall, isPopup, sumItems } from '../runner/lib/rollcall.mjs';
import { CLI } from '../runner/lib/config.mjs';
import { POLICY, STOP_COMMANDS, connectorFromCalls, laborPrompt, parseSnapshot, prepRows, preparedText, snapshotCommands, summaryOf, tagLines } from '../runner/lib/jobs.mjs';
import { decide } from '../runner/guard.cjs';
import { toastForConnector, toastForResult } from '../runner/lib/toast.mjs';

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
let lp = laborPrompt(1, [], { rows: prepRows(prep, sn2.bag), manualCook: ['야채볶음'] });
ok(lp.includes('① 미션에 필요한 작업 ② 생활 스킬 레벨업 ③ 남는 시간에 교환 준비물'), '노동 순서');
ok(lp.includes('- 야채볶음: 필요 2 · 가방 1 · 부족 1 (직접 요리 필요로 표시됨)'));
ok(lp.includes('교환용 몫'), '교환 몫은 다른 데 안 씀');
ok(!/85|창고 정리/.test(lp), '가방 85% 규칙 없음');
lp = laborPrompt(2, ['묶음 1: 요리'], { mode: '준비', rows: [{ name: '통나무', need: 10, bag: 10, short: 0 }] });
ok(lp.startsWith('[모비노예 교환 준비 · 묶음 2]'));
ok(lp.includes('부족한 게 없어요'));
ok(laborPrompt(1, [], {}).includes('가방 개수를 못 읽었어요'));
eq(tagLines('대기: 5\n직접요리: 사과 수플레', '대기'), ['5']);
eq(toastForResult({ kind: '준비', id: 'x' }, '완료', '끝').title, '교환 준비 끝');
eq(parseSnapshot(snapList, snapCalls.slice(0, 2)), null, '하나라도 못 읽으면 null');
eq(parseSnapshot(snapList, [snapCalls[0], { ...snapCalls[1], exitCode: 1 }, snapCalls[2]]), null);

// 게임 PC Windows 알림 규칙
eq(toastForConnector('정상', '팝업').title, '감독관 등장: 팝업 확인 필요');
eq(toastForConnector('팝업', '팝업'), null, '같은 상태면 안 알림');
eq(toastForConnector('팝업', '정상'), null);
eq(toastForConnector('알 수 없음', '로그아웃').key, 'conn-로그아웃');
eq(toastForResult({ id: 'a', kind: '수거' }, '완료', '완료: 받음'), null, '완료는 안 알림');
eq(toastForResult({ id: 'a', kind: '수거' }, '실패', '실패: 게임이 꺼져 있어요.').title, '가공품 수거 실패');
eq(toastForResult({ id: 'a', kind: '채집', text: '통나무 100개 캐와' }, '실패', '실패: 막힘').title, '통나무 100개 캐와 실패');
eq(toastForResult({ id: 'a', kind: '자유' }, '실패', '거절: 마비노기와 상관없는 요청이에요.'), null, '거절은 안 알림');
eq(toastForResult({ id: 'a', kind: '점호' }, '실패', '실패: 팝업 확인 필요'), null, '연결 상태 알림과 겹치면 안 알림');
eq(toastForResult({ id: 'L1', kind: '노동' }, '완료', '완료: 더 할 게 없어요 · 묶음 3개'), { title: '노동 끝', body: '완료: 더 할 게 없어요 · 묶음 3개', key: 'labor-L1', repeatMs: 3 * 3_600_000 });

console.log(`실행기 테스트: 확인 ${n}개 모두 통과`);
