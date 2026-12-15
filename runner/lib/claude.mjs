// 헤드리스 Claude Code 한 번 실행하기
// - 도구는 Bash 하나, 그것도 감시 훅(guard.cjs)이 허용 목록의 커넥터 명령만 통과시킨다.
// - 권한 모드 dontAsk + 허용 규칙 없음: 훅이 '허용'이라고 한 것만 실행되고, 훅이 망가지면 전부 거절된다.
// - 사용자·프로젝트 설정 파일, MCP 서버, claude.ai 커넥터, 슬래시 명령은 쓰지 않는다(--restricted 등).
// - 실행기의 비밀값(MOBINOYE_*)과 Claude Code 내부 환경변수는 자식에게 넘기지 않는다.
// - 커넥터 결과는 스트림(stream-json)에서 명령별로 원문 그대로 모은다. 판정은 서버가 한다.
import fs from 'node:fs';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { CLAUDE_EXE, GIT_BASH, GUARD_JS, JOB_DIR, NODE_EXE, WORK_DIR } from './config.mjs';

const SYSTEM =
  '당신은 집 PC의 모비노예 실행기가 부른 도우미예요. 마비노기 모바일 커넥터 명령만 실행할 수 있고, ' +
  '그 밖의 요청(파일 읽기·수정·삭제, 다른 프로그램 실행, 인터넷 접속)은 하지 않아요. 답은 한국어로 짧게.';

function childEnv() {
  const env = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (/^(CLAUDE|ANTHROPIC|MOBINOYE)/i.test(k)) continue;
    env[k] = v;
  }
  Object.assign(env, {
    ENABLE_CLAUDEAI_MCP_SERVERS: 'false',
    CLAUDE_CODE_DISABLE_BACKGROUND_TASKS: '1',
    BASH_DEFAULT_TIMEOUT_MS: '660000',
    BASH_MAX_TIMEOUT_MS: '660000',
    BASH_MAX_OUTPUT_LENGTH: '150000',
    CLAUDE_CODE_GIT_BASH_PATH: GIT_BASH,
  });
  return env;
}

function killTree(pid) {
  try {
    spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true });
  } catch {
    /* 무시 */
  }
}

/** tool_result 내용 → 글자 */
function resultText(c) {
  if (typeof c.content === 'string') return c.content;
  if (Array.isArray(c.content)) return c.content.map((x) => (x && typeof x.text === 'string' ? x.text : '')).join('');
  return '';
}

/**
 * opts: { model, prompt, commands: string[], timeoutMs, onCall(call) }
 * 결과: { calls: [{ command, ok, denied, exitCode, stdout }], text, isError, timedOut, exitCode, denials, costUsd, ms }
 */
export function runClaude({ model, prompt, commands, timeoutMs = 240_000, onCall }) {
  fs.mkdirSync(WORK_DIR, { recursive: true });
  fs.mkdirSync(JOB_DIR, { recursive: true });
  const allowFile = path.join(JOB_DIR, 'allow.json');
  const settingsFile = path.join(JOB_DIR, 'settings.json');
  fs.writeFileSync(allowFile, JSON.stringify({ commands }));
  fs.writeFileSync(settingsFile, JSON.stringify({
    hooks: {
      PreToolUse: [{ matcher: '*', hooks: [{ type: 'command', command: `"${NODE_EXE}" "${GUARD_JS}" "${allowFile}"`, timeout: 20 }] }],
    },
  }));

  const args = [
    '-p', '--model', model,
    '--restricted', '--tools', 'Bash', '--strict-mcp-config',
    '--permission-mode', 'dontAsk', '--permission-prompts', 'none',
    '--settings', settingsFile,
    '--output-format', 'stream-json', '--verbose',
    '--no-session-persistence', '--disable-slash-commands',
    '--append-system-prompt', SYSTEM,
  ];

  return new Promise((resolve) => {
    const started = Date.now();
    const out = { calls: [], text: '', isError: true, timedOut: false, exitCode: null, denials: [], costUsd: 0, ms: 0, stderr: '' };
    const pending = new Map(); // tool_use_id → command
    let p;
    try {
      p = spawn(CLAUDE_EXE, args, { cwd: WORK_DIR, env: childEnv(), shell: false, windowsHide: true });
    } catch (e) {
      out.stderr = String(e && e.message);
      resolve(out);
      return;
    }
    const timer = setTimeout(() => {
      out.timedOut = true;
      killTree(p.pid);
    }, timeoutMs);

    let buf = '';
    const onLine = (line) => {
      if (!line.trim()) return;
      let m;
      try {
        m = JSON.parse(line);
      } catch {
        return;
      }
      if (m.type === 'assistant' && m.message && Array.isArray(m.message.content)) {
        for (const c of m.message.content) {
          if (c.type === 'tool_use') pending.set(c.id, c.input && typeof c.input.command === 'string' ? c.input.command.trim() : '');
          if (c.type === 'text' && c.text) out.text += c.text;
        }
      } else if (m.type === 'user' && m.message && Array.isArray(m.message.content)) {
        for (const c of m.message.content) {
          if (c.type !== 'tool_result') continue;
          const command = pending.has(c.tool_use_id) ? pending.get(c.tool_use_id) : '';
          const text = resultText(c);
          const full = m.tool_use_result && typeof m.tool_use_result === 'object' && typeof m.tool_use_result.stdout === 'string'
            ? m.tool_use_result.stdout : null;
          const denied = c.is_error === true && /^(PreToolUse:\S+ hook error|Permission to use)/.test(text.trim());
          const ec = /Exit code (\d+)/.exec(text);
          const call = {
            command,
            ok: c.is_error !== true,
            denied,
            exitCode: c.is_error ? (ec ? Number(ec[1]) : null) : 0,
            stdout: full !== null ? full : (c.is_error ? text.replace(/^Exit code \d+\s*/, '') : text),
          };
          out.calls.push(call);
          if (onCall) {
            try { onCall(call); } catch { /* 무시 */ }
          }
        }
      } else if (m.type === 'result') {
        out.isError = m.is_error === true || m.subtype !== 'success';
        out.costUsd = typeof m.total_cost_usd === 'number' ? m.total_cost_usd : 0;
        out.denials = Array.isArray(m.permission_denials)
          ? m.permission_denials.map((d) => (d && d.tool_input && d.tool_input.command) || (d && d.tool_name) || '?')
          : [];
        if (typeof m.result === 'string' && m.result) out.text = m.result;
      }
    };
    p.stdout.setEncoding('utf8');
    p.stdout.on('data', (d) => {
      buf += d;
      let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        onLine(buf.slice(0, i));
        buf = buf.slice(i + 1);
      }
    });
    p.stderr.setEncoding('utf8');
    p.stderr.on('data', (d) => {
      if (out.stderr.length < 2000) out.stderr += d;
    });
    p.on('error', (e) => {
      out.stderr += String(e && e.message);
    });
    p.on('close', (code) => {
      clearTimeout(timer);
      if (buf) onLine(buf);
      out.exitCode = code;
      out.ms = Date.now() - started;
      resolve(out);
    });
    p.stdin.end(prompt);
  });
}
