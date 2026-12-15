// 헤드리스 Claude 훅 (PostToolUse, Bash): 커넥터 결과의 \uXXXX를 한글로 풀어 Claude에게 덧붙여 준다.
// Read 도구 없이도 한글 결과(미션 이름, 아이템 이름 등)를 읽을 수 있게 하려는 것. 실패해도 원래 결과는 그대로.
'use strict';
let raw = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (d) => (raw += d));
process.stdin.on('end', () => {
  try {
    const ev = JSON.parse(raw);
    const r = ev.tool_response;
    const out = typeof r === 'string' ? r : r && typeof r.stdout === 'string' ? r.stdout : '';
    if (/\\u[0-9a-fA-F]{4}/.test(out)) {
      const decoded = out.replace(/\\u([0-9a-fA-F]{4})/g, (_, h) => String.fromCharCode(parseInt(h, 16)));
      process.stdout.write(JSON.stringify({
        hookSpecificOutput: { hookEventName: 'PostToolUse', additionalContext: '위 커넥터 결과를 한글로 푼 내용:\n' + decoded.slice(0, 20000) },
      }));
    }
  } catch {
    /* 무시 */
  }
  process.exit(0);
});
