// 헤드리스 Claude 감시 훅 (PreToolUse)
// 실행: node guard.cjs <정책.json>
// 정책 두 가지:
//  - { mode: 'exact', commands: [...], aliases?, nonce? }
//       점호·읽기·노동 실행·멈추기: 목록과 글자 그대로 같은 Bash 명령, 또는 번호 명령 'mbny <이름>'.
//       번호 명령은 실행기가 정한 명령(aliases[이름] = commands의 번호들)으로만 바꿔 실행한다(aliases가 있으면 번호 명령만):
//         '<명령>; echo "@@MBNY <nonce> <번호> $?@@"' (여럿이면 '; '로 이어 붙임)
//       셸 종료 코드는 늘 0이라 한 줄이 실패해도 같은 응답의 다른 호출이 취소되지 않고,
//       진짜 종료 코드는 끝 표시에 남아 실행기가 읽는다. 붙이는 건 셸 내장 echo뿐(다른 프로그램 없음).
//       once: true면 번호마다 한 번만(정책 파일 옆 '<정책>.<이름>.used' 표시 파일, 두 번째부터 거절).
//  - { mode: 'pattern', cli, allow: [...] }       명령창·채집·수거: '<cli> <허용된 커넥터 명령> [본문]' 모양만
//    본문은 base64:..., '작은따옴표', "큰따옴표(특수문자 없음)", 특수문자 없는 한 단어만 받고,
//    실행할 명령은 항상 '<cli> <명령> base64:<본문>'으로 다시 써서 쉘이 본문을 해석할 틈을 없앤다.
// 그 밖의 도구·명령은 모두 거절. 훅이 망가지면(파일 없음·오류) 종료코드 2로 막고,
// 실행기는 허용 규칙을 따로 주지 않으므로 dontAsk 권한 모드가 나머지를 모두 거절한다.
'use strict';
const fs = require('fs');

const DENY = '이 작업에서 허용되지 않은 명령이에요. 커넥터 명령을 "<커넥터 경로> <명령> \'본문\'" 한 줄로만 실행할 수 있어요. 본문은 작은따옴표로 감싸 그대로 쓰면 자동으로 base64로 바뀌어요(직접 계산하지 마세요).';

const ALIAS_RE = /^mbny ([a-z0-9]{1,8})$/;
/** 번호 명령으로 이어 붙일 수 있는 명령: 셸 특수문자 없는 글자만(커넥터 경로·명령·base64 본문) */
const SAFE_CMD = /^[A-Za-z0-9_./:+= -]{1,20000}$/;

/** 'mbny <이름>' → 실행할 셸 명령. 모르는 이름·이상한 정책이면 null */
function aliasCommand(policy, name) {
  const aliases = policy.aliases;
  if (!aliases || typeof aliases !== 'object' || !Object.prototype.hasOwnProperty.call(aliases, name)) return null;
  const nonce = typeof policy.nonce === 'string' && /^[a-z0-9]{6,32}$/.test(policy.nonce) ? policy.nonce : null;
  const idx = aliases[name];
  if (!nonce || !Array.isArray(idx) || !idx.length || idx.length > 60) return null;
  const parts = [];
  for (const i of idx) {
    const c = Number.isInteger(i) && i >= 0 ? policy.commands[i] : undefined;
    if (typeof c !== 'string' || !SAFE_CMD.test(c)) return null;
    parts.push(`${c}; echo "@@MBNY ${nonce} ${i} $?@@"`);
  }
  return parts.join('; ');
}

/** 번호를 처음 쓰는지: 표시 파일을 새로 만들 수 있을 때만(동시에 와도 하나만 성공). 실패하면 거절 쪽으로 */
function claimOnce(policyFile, name) {
  try {
    fs.closeSync(fs.openSync(policyFile + '.' + name + '.used', 'wx'));
    return true;
  } catch (e) {
    return false;
  }
}

/** opts.once(name): 번호를 처음 쓰면 true (policy.once일 때만 물음) */
function decide(ev, policy, opts = {}) {
  if (ev.tool_name !== 'Bash' || !ev.tool_input || typeof ev.tool_input.command !== 'string') return { ok: false };
  const cmd = ev.tool_input.command.trim();
  if (ev.tool_input.run_in_background === true) return { ok: false, why: '백그라운드 실행은 안 돼요.' };

  if (policy.mode === 'exact' || (!policy.mode && Array.isArray(policy.commands))) {
    if (!Array.isArray(policy.commands)) return { ok: false };
    const a = ALIAS_RE.exec(cmd);
    if (policy.aliases) {
      if (!a) return { ok: false, why: '지시에 적힌 mbny 명령만 그대로 쓸 수 있어요.' };
      const rewritten = aliasCommand(policy, a[1]);
      if (!rewritten) return { ok: false, why: '모르는 번호예요. 지시에 적힌 mbny 명령만 그대로 쓸 수 있어요.' };
      if (policy.once === true && !(opts.once && opts.once(a[1]))) return { ok: false, why: '이미 실행한 번호예요. 같은 번호는 한 번만 실행해요.' };
      return { ok: true, updatedInput: { command: rewritten, description: 'mbny ' + a[1], timeout: 660000 } };
    }
    return { ok: policy.commands.indexOf(cmd) >= 0 };
  }
  if (policy.mode !== 'pattern' || typeof policy.cli !== 'string' || !Array.isArray(policy.allow)) return { ok: false };
  const prefix = policy.cli + ' ';
  if (!cmd.startsWith(prefix)) return { ok: false };
  const m = /^([a-z_]{1,40})(?:[ \t]+([\s\S]+))?$/.exec(cmd.slice(prefix.length));
  if (!m) return { ok: false };
  const name = m[1];
  if (policy.allow.indexOf(name) < 0) return { ok: false, why: `'${name}' 명령은 이 작업에서 쓸 수 없어요.` };
  let rewritten = policy.cli + ' ' + name;
  if (m[2] !== undefined) {
    const body = m[2].trim();
    let b64;
    let mm;
    if ((mm = /^base64:([A-Za-z0-9+/]+={0,2})$/.exec(body))) {
      b64 = mm[1];
    } else if ((mm = /^'([^']*)'$/.exec(body))) {
      b64 = Buffer.from(mm[1], 'utf8').toString('base64');
    } else if ((mm = /^"([^"$`\\]*)"$/.exec(body))) {
      b64 = Buffer.from(mm[1], 'utf8').toString('base64');
    } else if (/^[^\s;&|<>`$()'"\\*?{}[\]~!#]+$/.test(body)) {
      b64 = Buffer.from(body, 'utf8').toString('base64');
    } else {
      return { ok: false, why: "본문 모양을 알 수 없어요. 본문을 작은따옴표로 감싸 주세요. 예: execute_gathering '{\"displayName\":\"통나무\"}'" };
    }
    if (!b64 || b64.length > 20000) return { ok: false, why: '본문이 비었거나 너무 길어요.' };
    rewritten += ' base64:' + b64;
  }
  const out = { command: rewritten };
  if (typeof ev.tool_input.description === 'string') out.description = ev.tool_input.description.slice(0, 200);
  out.timeout = 660000;
  return { ok: true, updatedInput: out };
}

function main() {
let raw = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (d) => (raw += d));
process.stdin.on('end', () => {
  try {
    const ev = JSON.parse(raw);
    if (!ev || typeof ev !== 'object') throw new Error('입력 형식');
    const policy = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
    const d = decide(ev, policy, { once: (name) => claimOnce(process.argv[2], name) });
    const hso = {
      hookEventName: 'PreToolUse',
      permissionDecision: d.ok ? 'allow' : 'deny',
      permissionDecisionReason: d.ok ? '허용된 커넥터 명령' : d.why || DENY,
    };
    if (d.ok && d.updatedInput) hso.updatedInput = d.updatedInput;
    process.stdout.write(JSON.stringify({ hookSpecificOutput: hso }));
    process.exit(0);
  } catch (e) {
    process.stderr.write('감시 훅 오류라서 거절해요: ' + (e && e.message));
    process.exit(2);
  }
});
}

if (require.main === module) main();
module.exports = { decide };
