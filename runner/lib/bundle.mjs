// 번호 명령(mbny): 정해진 작업(점호·읽기·노동 실행·멈추기)을 빠르게.
// - Claude는 긴 커넥터 명령을 옮겨 적지 않고 'mbny 3'처럼 번호만 부른다(옮겨 적기 실수 없음, 글자 적음).
// - 감시 훅(guard.cjs)이 번호를 실행기가 정한 명령으로 바꿔 실행한다. 읽기는 여러 명령을 한 번호에 묶어 셸 한 번에.
// - 명령마다 끝 표시 '@@MBNY <nonce> <번호> <종료코드>@@'를 남기고, 실행기가 그걸로 결과를 명령별로 나눈다.
// - Claude는 한 응답에서 번호를 모두 부르고(--max-turns 1) 결과는 다시 읽지 않는다(결과는 실행기가 직접 읽음).
import { randomUUID } from 'node:crypto';

export const ALIAS_RE = /^mbny ([a-z0-9]{1,8})$/;
/** 한 묶음의 예상 출력 상한(글자). Claude Code Bash 출력 한도(BASH_MAX_OUTPUT_LENGTH 150000) 안쪽으로 */
export const BUNDLE_LIMIT = 100_000;

/** 출력 크기 종류: 커넥터 명령 이름 + 본문 유무('get_items' / 'get_items+') */
export function sizeClass(cmd) {
  const m = /^\S+\s+([a-z_]+)(\s+\S+)?$/.exec(String(cmd || '').trim());
  if (!m) return 'etc';
  return m[1] + (m[2] ? '+' : '');
}

// 처음 보는 명령의 예상 출력 크기(글자). 실제로 본 크기를 실행기가 기억하면 그걸(여유 30%) 쓴다.
const SIZE_GUESS = {
  get_items: 130_000,
  'get_items+': 15_000,
  get_inventory: 60_000,
  get_alterable_items: 25_000,
  'get_alterable_items+': 10_000,
  get_craftable_items: 120_000,
  'get_craftable_items+': 30_000,
  get_gatherable_items: 15_000,
  'get_gatherable_items+': 8_000,
};

export function guessSize(cmd, learned = {}) {
  const k = sizeClass(cmd);
  const l = learned && Number.isFinite(learned[k]) && learned[k] > 0 ? learned[k] : 0;
  if (l) return Math.max(2_000, Math.ceil(l * 1.3));
  return SIZE_GUESS[k] || 8_000;
}

/** 명령들을 차례대로 묶음으로 나누기: 묶음마다 예상 출력이 limit를 넘지 않게(큰 것은 혼자). → [[번호...], ...] */
export function packGroups(cmds, learned = {}, limit = BUNDLE_LIMIT) {
  const groups = [];
  let cur = [];
  let size = 0;
  cmds.forEach((cmd, i) => {
    const s = guessSize(cmd, learned);
    if (cur.length && size + s > limit) {
      groups.push(cur);
      cur = [];
      size = 0;
    }
    cur.push(i);
    size += s;
  });
  if (cur.length) groups.push(cur);
  return groups;
}

/**
 * 실행 계획 만들기.
 * lines: 하나씩 실행할 명령(번호 1..L, 노동 실행 줄), reads: 묶어 읽을 명령(번호 r1..).
 * 돌려줌: { commands, order: [{ name, idx }], policy: { mode:'exact', commands, aliases, nonce, once } } (once: 번호마다 한 번만)
 */
export function exactSpec({ lines = [], reads = [], learned = {} } = {}) {
  const commands = [...lines, ...reads];
  const order = lines.map((_, i) => ({ name: String(i + 1), idx: [i] }));
  packGroups(reads, learned).forEach((g, j) => order.push({ name: 'r' + (j + 1), idx: g.map((k) => lines.length + k) }));
  const nonce = randomUUID().replace(/-/g, '').slice(0, 12);
  const aliases = {};
  for (const o of order) aliases[o.name] = o.idx;
  return { commands, order, policy: { mode: 'exact', commands, aliases, nonce, once: true } };
}

/**
 * 지시문. oneShot: 한 응답에서 모두 호출(기본) / 아니면 하나씩(되돌리기용)
 * 13번: 미리 켜 둔 Claude가 가끔 'mbny r1' 한 줄만 있는 지시를 "명령 목록이 빠졌다"며 아무것도 안 불렀다(12-16 4번, 12-17 1번,
 * 모두 읽기만 하는 점호·재료 읽기). 지시는 빠짐없이 갔다(--replay-user-messages로 확인) → 'mbny 번호'가 그 자체로 실행할
 * 명령이라는 걸 지시문에 밝힌다.
 */
export function exactPrompt(order, { oneShot = true } = {}) {
  return [
    '[모비노예] 아래 Bash 명령을 위에서부터 순서대로 실행하세요. 명령은 글자 그대로 쓰고, 다른 명령이나 설명은 쓰지 마세요.',
    `- 'mbny 번호' 한 줄이 그대로 실행할 Bash 명령 하나예요(이 PC의 커넥터 명령). 목록은 이게 전부이고 빠진 것이 없어요. 줄이 하나뿐이어도 바로 실행하세요.`,
    oneShot
      ? '- 결과를 기다리지 말고, 이 응답 하나에서 모든 명령을 한꺼번에 호출하세요(Bash 도구 호출 여러 개를 한 응답에).'
      : '- 한 번에 하나씩 호출하고, 결과가 실패여도 다음 명령으로 넘어가세요. 다 끝나면 "끝"만 답하세요.',
    '',
    ...order.map((o) => 'mbny ' + o.name),
  ].join('\n');
}

/** 'mbny <이름>' → { name, idx } (정책에 없는 이름이면 null) */
export function aliasOf(command, policy) {
  const m = ALIAS_RE.exec(String(command || '').trim());
  if (!m || !policy || !policy.aliases || typeof policy.aliases !== 'object') return null;
  if (!Object.prototype.hasOwnProperty.call(policy.aliases, m[1])) return null;
  const idx = policy.aliases[m[1]];
  return Array.isArray(idx) ? { name: m[1], idx } : null;
}

/** 묶음 결과 나누기: 끝 표시 앞까지가 그 명령의 결과. 표시가 없는 명령(잘림·멈춤)은 빠진다 → [{ i, exitCode, stdout }] */
export function splitBundle(text, nonce) {
  const out = [];
  if (typeof text !== 'string' || typeof nonce !== 'string' || !/^[a-z0-9]{6,32}$/.test(nonce)) return out;
  const re = new RegExp('@@MBNY ' + nonce + ' (\\d+) (\\d+)@@', 'g');
  let last = 0;
  for (const m of text.matchAll(re)) {
    out.push({ i: Number(m[1]), exitCode: Number(m[2]), stdout: text.slice(last, m.index).trim() });
    last = m.index + m[0].length;
  }
  return out;
}

/** 번호 명령 하나의 결과 → 명령별 call 목록(하나씩 부른 것과 같은 모양) */
export function aliasCalls(alias, policy, { text, startedAt, endedAt }) {
  return splitBundle(text, policy && policy.nonce)
    .filter((p) => alias.idx.includes(p.i))
    .map((p) => ({
      command: policy.commands[p.i],
      ok: p.exitCode === 0,
      denied: false,
      exitCode: p.exitCode,
      stdout: p.stdout,
      startedAt,
      endedAt,
    }));
}
