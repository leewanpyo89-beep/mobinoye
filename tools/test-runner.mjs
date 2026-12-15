// 실행기(runner/) 오프라인 테스트: 점호 명령 목록·결과 해석·감시 훅
// 실행: node tools/test-runner.mjs   (게임·Claude·인터넷 필요 없음)
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { itemQueries, rollCallCommands, buildRollCall, isPopup } from '../runner/lib/rollcall.mjs';
import { CLI } from '../runner/lib/config.mjs';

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
eq(guard('"글자"').d, 'deny', '모양이 다르면 거절');
fs.rmSync(dir, { recursive: true, force: true });

console.log(`실행기 테스트: 확인 ${n}개 모두 통과`);
