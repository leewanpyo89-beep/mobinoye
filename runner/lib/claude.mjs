// 헤드리스 Claude Code 한 번 실행하기
// - 도구는 Bash 하나, 그것도 감시 훅(guard.cjs)이 정책에 맞는 커넥터 명령만 통과시킨다.
// - 권한 모드 dontAsk + 허용 규칙 없음: 훅이 '허용'이라고 한 것만 실행되고, 훅이 망가지면 전부 거절된다.
// - 사용자·프로젝트 설정 파일, MCP 서버, claude.ai 커넥터, 슬래시 명령은 쓰지 않는다(--restricted 등).
// - 실행기의 비밀값(MOBINOYE_*)과 Claude Code 내부 환경변수는 자식에게 넘기지 않는다.
// - 커넥터 결과는 스트림(stream-json)에서 명령별로 원문 그대로 모은다.
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import { CLAUDE_EXE, GIT_BASH, GUARD_JS, JOB_DIR, NODE_EXE, POST_JS, WORK_DIR } from './config.mjs';

export const BASE_SYSTEM =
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
 * Claude 실행 시작.
 * opts: { model, prompt, policy: {mode:'exact',commands}|{mode:'pattern',cli,allow}, decode(한글 풀기 훅), system(덧붙일 지시),
 *         timeoutMs, onCall(call), onText(text) }
 * 돌려줌: { done: Promise<결과>, kill(), stopAfterCurrentCall(), inflight() }
 * 결과: { calls: [{ command, ok, denied, exitCode, stdout, startedAt, endedAt }], text, isError, timedOut, killed, exitCode, denials, costUsd, ms, stderr }
 */
export function startClaude({ model, prompt, policy, decode = false, system = '', timeoutMs = 240_000, onCall, onText }) {
  fs.mkdirSync(WORK_DIR, { recursive: true });
  fs.mkdirSync(JOB_DIR, { recursive: true });
  const tag = randomUUID().slice(0, 8);
  const policyFile = path.join(JOB_DIR, `policy-${tag}.json`);
  const settingsFile = path.join(JOB_DIR, `settings-${tag}.json`);
  fs.writeFileSync(policyFile, JSON.stringify(policy));
  const hooks = {
    PreToolUse: [{ matcher: '*', hooks: [{ type: 'command', command: `"${NODE_EXE}" "${GUARD_JS}" "${policyFile}"`, timeout: 20 }] }],
  };
  if (decode) hooks.PostToolUse = [{ matcher: 'Bash', hooks: [{ type: 'command', command: `"${NODE_EXE}" "${POST_JS}"`, timeout: 20 }] }];
  fs.writeFileSync(settingsFile, JSON.stringify({ hooks }));
  const cleanup = () => {
    for (const f of [policyFile, settingsFile]) {
      try {
        fs.unlinkSync(f);
      } catch {
        /* 무시 */
      }
    }
  };

  const args = [
    '-p', '--model', model,
    '--restricted', '--tools', 'Bash', '--strict-mcp-config',
    '--permission-mode', 'dontAsk', '--permission-prompts', 'none',
    '--settings', settingsFile,
    '--output-format', 'stream-json', '--verbose',
    '--no-session-persistence', '--disable-slash-commands',
    '--append-system-prompt', system ? BASE_SYSTEM + '\n\n' + system : BASE_SYSTEM,
  ];

  const out = { calls: [], text: '', isError: true, timedOut: false, killed: false, exitCode: null, denials: [], costUsd: 0, ms: 0, stderr: '' };
  const pending = new Map(); // tool_use_id → { command, startedAt }
  let stopAfter = false;
  let p = null;
  let resolveDone;
  const done = new Promise((r) => (resolveDone = r));
  const started = Date.now();

  const kill = () => {
    if (p && p.exitCode === null && !out.killed) {
      out.killed = true;
      killTree(p.pid);
    }
  };

  try {
    p = spawn(CLAUDE_EXE, args, { cwd: WORK_DIR, env: childEnv(), shell: false, windowsHide: true });
  } catch (e) {
    out.stderr = String(e && e.message);
    cleanup();
    resolveDone(out);
    return { done, kill() {}, stopAfterCurrentCall() {}, inflight: () => null };
  }
  const timer = setTimeout(() => {
    out.timedOut = true;
    kill();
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
        if (c.type === 'tool_use') {
          pending.set(c.id, { command: c.input && typeof c.input.command === 'string' ? c.input.command.trim() : '', startedAt: Date.now() });
        }
        if (c.type === 'text' && c.text) {
          out.text += (out.text ? '\n' : '') + c.text;
          if (onText) {
            try { onText(c.text); } catch { /* 무시 */ }
          }
        }
      }
    } else if (m.type === 'user' && m.message && Array.isArray(m.message.content)) {
      for (const c of m.message.content) {
        if (c.type !== 'tool_result') continue;
        const pend = pending.get(c.tool_use_id) || { command: '', startedAt: Date.now() };
        pending.delete(c.tool_use_id);
        const text = resultText(c);
        const tur = m.tool_use_result;
        const full = tur && typeof tur === 'object' && typeof tur.stdout === 'string' ? tur.stdout : null;
        const denied = c.is_error === true && /^(PreToolUse:\S+ hook error|Permission to use)/.test(text.trim());
        const ec = /Exit code (\d+)/.exec(text);
        const call = {
          command: pend.command,
          ok: c.is_error !== true,
          denied,
          exitCode: c.is_error ? (ec ? Number(ec[1]) : null) : 0,
          stdout: full !== null ? full : (c.is_error ? text.replace(/^Exit code \d+\s*/, '') : text),
          startedAt: pend.startedAt,
          endedAt: Date.now(),
        };
        out.calls.push(call);
        if (onCall) {
          try { onCall(call); } catch { /* 무시 */ }
        }
        if (stopAfter) kill();
      }
    } else if (m.type === 'result') {
      out.isError = m.is_error === true || m.subtype !== 'success';
      out.costUsd = typeof m.total_cost_usd === 'number' ? m.total_cost_usd : 0;
      out.denials = Array.isArray(m.permission_denials)
        ? m.permission_denials.map((d) => (d && d.tool_input && d.tool_input.command) || (d && d.tool_name) || '?')
        : [];
      if (typeof m.result === 'string' && m.result) out.final = m.result;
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
    cleanup();
    resolveDone(out);
  });
  p.stdin.end(prompt);

  return {
    done,
    kill,
    /** 지금 실행 중인 커넥터 명령이 끝나면 멈춤(없으면 바로 멈춤) */
    stopAfterCurrentCall() {
      stopAfter = true;
      if (pending.size === 0) kill();
    },
    /** 지금 실행 중인 커넥터 명령 { command, startedAt } (없으면 null) */
    inflight() {
      const v = [...pending.values()];
      return v.length ? v[v.length - 1] : null;
    },
  };
}

/** 예전 방식(한 번에 끝까지 기다림) */
export function runClaude(opts) {
  const commands = opts.commands;
  return startClaude({ ...opts, policy: opts.policy || { mode: 'exact', commands } }).done;
}
