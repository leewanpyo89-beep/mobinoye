// 헤드리스 Claude 감시 훅 (PreToolUse)
// 실행: node guard.cjs <허용목록.json>
// 허용 목록에 글자 그대로 있는 Bash 명령(커넥터 명령)만 통과시키고, 나머지 도구·명령은 모두 거절한다.
// 훅이 망가지면(파일 없음·오류) Claude Code 권한 모드(dontAsk)가 모든 도구를 거절한다(실행기는 허용 규칙을 따로 주지 않음).
'use strict';
const fs = require('fs');

let raw = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (d) => (raw += d));
process.stdin.on('end', () => {
  try {
    const ev = JSON.parse(raw);
    const allow = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
    const list = Array.isArray(allow.commands) ? allow.commands : [];
    const tool = ev.tool_name;
    const cmd = tool === 'Bash' && ev.tool_input && typeof ev.tool_input.command === 'string' ? ev.tool_input.command.trim() : null;
    const ok = cmd !== null && list.indexOf(cmd) >= 0;
    process.stdout.write(JSON.stringify({
      hookSpecificOutput: {
        hookEventName: 'PreToolUse',
        permissionDecision: ok ? 'allow' : 'deny',
        permissionDecisionReason: ok
          ? '허용된 커넥터 명령'
          : '이 작업에서 허용되지 않은 명령이에요. 지시문에 적힌 커넥터 명령을 글자 그대로만 실행할 수 있어요.',
      },
    }));
    process.exit(0);
  } catch (e) {
    process.stderr.write('감시 훅 오류라서 거절해요: ' + (e && e.message));
    process.exit(2);
  }
});
