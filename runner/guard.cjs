// 헤드리스 Claude 감시 훅 (PreToolUse)
// 실행: node guard.cjs <정책.json>
// 정책 두 가지:
//  - { mode: 'exact', commands: [...] }          점호·재료 읽기·멈추기: 목록과 글자 그대로 같은 Bash 명령만
//  - { mode: 'pattern', cli, allow: [...] }       노동·명령창·채집·수거: '<cli> <허용된 커넥터 명령> [본문]' 모양만
//    본문은 base64:..., '작은따옴표', "큰따옴표(특수문자 없음)", 특수문자 없는 한 단어만 받고,
//    실행할 명령은 항상 '<cli> <명령> base64:<본문>'으로 다시 써서 쉘이 본문을 해석할 틈을 없앤다.
// 그 밖의 도구·명령은 모두 거절. 훅이 망가지면(파일 없음·오류) 종료코드 2로 막고,
// 실행기는 허용 규칙을 따로 주지 않으므로 dontAsk 권한 모드가 나머지를 모두 거절한다.
'use strict';
const fs = require('fs');

const DENY = '이 작업에서 허용되지 않은 명령이에요. 커넥터 명령을 "<커넥터 경로> <명령> \'본문\'" 한 줄로만 실행할 수 있어요. 본문은 작은따옴표로 감싸 그대로 쓰면 자동으로 base64로 바뀌어요(직접 계산하지 마세요).';

function decide(ev, policy) {
  if (ev.tool_name !== 'Bash' || !ev.tool_input || typeof ev.tool_input.command !== 'string') return { ok: false };
  const cmd = ev.tool_input.command.trim();
  if (ev.tool_input.run_in_background === true) return { ok: false, why: '백그라운드 실행은 안 돼요.' };

  if (policy.mode === 'exact' || (!policy.mode && Array.isArray(policy.commands))) {
    return { ok: Array.isArray(policy.commands) && policy.commands.indexOf(cmd) >= 0 };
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
    const d = decide(ev, policy);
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
