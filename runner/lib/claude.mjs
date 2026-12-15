// 헤드리스 Claude Code 한 번 실행하기
// - 도구는 Bash 하나, 그것도 감시 훅(guard.cjs)이 정책에 맞는 커넥터 명령만 통과시킨다.
// - 권한 모드 dontAsk + 허용 규칙 없음: 훅이 '허용'이라고 한 것만 실행되고, 훅이 망가지면 전부 거절된다.
// - 사용자·프로젝트 설정 파일, MCP 서버, claude.ai 커넥터, 슬래시 명령은 쓰지 않는다(--restricted 등).
// - 실행기의 비밀값(MOBINOYE_*)과 Claude Code 내부 환경변수는 자식에게 넘기지 않는다.
// - 커넥터 결과는 스트림(stream-json)에서 명령별로 원문 그대로 모은다.
// - 번호 명령(mbny, bundle.mjs)은 실제 명령으로 바꿔 기록하고, 묶음 결과는 명령별로 나눈다.
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import { CLAUDE_EXE, GIT_BASH, GUARD_JS, JOB_DIR, NODE_EXE, POST_JS, WORK_DIR } from './config.mjs';
import { aliasCalls, aliasOf } from './bundle.mjs';

export const BASE_SYSTEM =
  '당신은 집 PC의 모비노예 실행기가 부른 도우미예요. 마비노기 모바일 커넥터 명령만 실행할 수 있고, ' +
  '그 밖의 요청(파일 읽기·수정·삭제, 다른 프로그램 실행, 인터넷 접속)은 하지 않아요. 답은 한국어로 짧게.';

/** quick 작업의 노력 수준(--effort). 모델이 안 받으면 ''로 */
const QUICK_EFFORT = 'low';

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

/** result 줄 → 오류인지. maxTurns를 준 작업은 '한도까지 했음(error_max_turns)'이 정상 끝 */
export function resultIsError(m, maxTurns) {
  if (maxTurns > 0 && m && m.subtype === 'error_max_turns') return false;
  return !m || m.is_error === true || m.subtype !== 'success';
}

/** 작업 파일(정책·설정) 만들기 */
function makeFiles(policy, { decode = false, quick = false } = {}) {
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
  // quick: 정해진 명령만 부르는 일이라 생각(thinking)을 끈다
  fs.writeFileSync(settingsFile, JSON.stringify(quick ? { hooks, alwaysThinkingEnabled: false } : { hooks }));
  const cleanup = () => {
    let marks = [];
    try {
      const base = path.basename(policyFile) + '.';
      marks = fs.readdirSync(JOB_DIR).filter((n) => n.startsWith(base) && n.endsWith('.used')).map((n) => path.join(JOB_DIR, n));
    } catch {
      /* 무시 */
    }
    for (const f of [policyFile, settingsFile, ...marks]) {
      try {
        fs.unlinkSync(f);
      } catch {
        /* 무시 */
      }
    }
  };
  return { policyFile, settingsFile, cleanup };
}

function claudeArgs({ model, settingsFile, system = '', maxTurns = 0, quick = false, streamInput = false }) {
  const args = [
    '-p', '--model', model,
    '--restricted', '--tools', 'Bash', '--strict-mcp-config',
    '--permission-mode', 'dontAsk', '--permission-prompts', 'none',
    '--settings', settingsFile,
    '--output-format', 'stream-json', '--verbose',
    '--no-session-persistence', '--disable-slash-commands',
    '--append-system-prompt', system ? BASE_SYSTEM + '\n\n' + system : BASE_SYSTEM,
  ];
  if (streamInput) args.push('--input-format', 'stream-json');
  if (maxTurns > 0) args.push('--max-turns', String(maxTurns));
  if (quick && QUICK_EFFORT) args.push('--effort', QUICK_EFFORT);
  return args;
}

// ---------- 미리 켜 둔 Claude ----------
// 정해진 작업(quick, maxTurns 1, 덧붙일 지시 없음)은 미리 켜 둔 Claude에 지시만 보내 켜는 시간(1.5~2초)을 아낀다.
// 미리 켜 둔 Claude는 입력(stream-json)을 기다리기만 하고, 정책 파일은 처음엔 '모두 거절'이다.
// 지시가 오면 그 작업의 정책을 쓰고 지시를 보낸다. 쓰고 나면 다음 것을 다시 켜 둔다(20분 지나면 새로).
const WARM_MAX_AGE_MS = 20 * 60_000;
let warm = null; // { p, model, files, born, out: [], err: '' }
let warmModel = '';
let warmFails = 0;
let warmTimer = null;

function spawnWarm() {
  if (!warmModel || warm || warmFails >= 3 || !fs.existsSync(CLAUDE_EXE)) return;
  let files;
  let p;
  try {
    files = makeFiles({ mode: 'exact', commands: [] }, { quick: true });
    p = spawn(CLAUDE_EXE, claudeArgs({ model: warmModel, settingsFile: files.settingsFile, maxTurns: 1, quick: true, streamInput: true }),
      { cwd: WORK_DIR, env: childEnv(), shell: false, windowsHide: true });
  } catch {
    if (files) files.cleanup();
    warmFails++;
    return;
  }
  const w = { p, model: warmModel, files, born: Date.now(), out: [], err: '' };
  p.stdout.setEncoding('utf8');
  p.stderr.setEncoding('utf8');
  p.stdout.on('data', (d) => w.out.push(d));
  p.stderr.on('data', (d) => {
    if (w.err.length < 2000) w.err += d;
  });
  p.on('error', () => {});
  p.on('close', () => {
    if (warm !== w) return; // 작업에 쓰는 중이면 그쪽에서 정리
    warm = null;
    files.cleanup();
    if (Date.now() - w.born < 15_000) warmFails++; // 켜자마자 꺼지면(로그인 문제 등) 몇 번 뒤 그만
    setTimeout(spawnWarm, 3_000);
  });
  warm = w;
  if (!warmTimer) {
    warmTimer = setInterval(() => {
      if (warm && Date.now() - warm.born > WARM_MAX_AGE_MS) {
        const old = warm;
        warm = null;
        killTree(old.p.pid);
        old.files.cleanup();
        spawnWarm();
      }
    }, 60_000);
    warmTimer.unref();
  }
}

/** 미리 켜 두기 시작(정해진 작업에 쓸 모델) */
export function warmUp(model) {
  if (warm && warm.model !== model) {
    const old = warm;
    warm = null;
    killTree(old.p.pid);
    old.files.cleanup();
  }
  warmModel = model;
  spawnWarm();
}

/** 실행기가 끝날 때 미리 켜 둔 Claude도 끈다 */
export function warmDown() {
  warmModel = '';
  if (warm) {
    const old = warm;
    warm = null;
    killTree(old.p.pid);
    old.files.cleanup();
  }
}

function takeWarm(model) {
  const w = warm;
  if (!w || w.model !== model || w.p.exitCode !== null || Date.now() - w.born > WARM_MAX_AGE_MS) return null;
  warm = null;
  setTimeout(spawnWarm, 100);
  w.p.stdout.removeAllListeners('data');
  w.p.stderr.removeAllListeners('data');
  w.p.removeAllListeners('close');
  return w;
}

/**
 * Claude 실행 시작.
 * opts: { model, prompt, policy: {mode:'exact',commands,aliases?,nonce?}|{mode:'pattern',cli,allow}, decode(한글 풀기 훅), system(덧붙일 지시),
 *         timeoutMs, maxTurns(1이면 Claude는 한 응답만: 도구를 실행하고 결과는 다시 안 읽음), quick(생각 끄기·노력 낮춤),
 *         onCall(call), onText(text) }
 * 돌려줌: { done: Promise<결과>, kill(), stopAfterCurrentCall(), inflight() }
 * 결과: { calls: [{ command, ok, denied, exitCode, stdout, startedAt, endedAt }], aliases: [부른 번호], text, isError, timedOut, killed,
 *         exitCode, denials, costUsd, ms, stderr, t: { spawn, init, firstTool, lastResult, result } }
 */
export function startClaude({ model, prompt, policy, decode = false, system = '', timeoutMs = 240_000, maxTurns = 0, quick = false, onCall, onText }) {
  const started = Date.now();
  const canWarm = quick && maxTurns === 1 && !decode && !system;
  const w = canWarm ? takeWarm(model) : null;
  let files;
  if (w) {
    files = w.files;
    fs.writeFileSync(files.policyFile, JSON.stringify(policy)); // 이 작업의 정책(훅이 명령마다 읽음)
  } else {
    files = makeFiles(policy, { decode, quick });
  }
  const cleanup = files.cleanup;
  const out = {
    calls: [], aliases: [], text: '', isError: true, timedOut: false, killed: false, exitCode: null, denials: [], costUsd: 0, ms: 0, stderr: '',
    warm: !!w, t: { spawn: started, init: 0, firstTool: 0, lastResult: 0, result: 0 },
  };
  const pending = new Map(); // tool_use_id → { command, alias, startedAt }
  let stopAfter = false;
  let p = null;
  let resolveDone;
  const done = new Promise((r) => (resolveDone = r));

  const kill = () => {
    if (p && p.exitCode === null && !out.killed) {
      out.killed = true;
      killTree(p.pid);
    }
  };

  try {
    p = w ? w.p : spawn(CLAUDE_EXE, claudeArgs({ model, settingsFile: files.settingsFile, system, maxTurns, quick }),
      { cwd: WORK_DIR, env: childEnv(), shell: false, windowsHide: true });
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
    if (m.type === 'system' && !out.t.init) out.t.init = Date.now();
    if (m.type === 'assistant' && m.message && Array.isArray(m.message.content)) {
      for (const c of m.message.content) {
        if (c.type === 'tool_use') {
          const raw = c.input && typeof c.input.command === 'string' ? c.input.command.trim() : '';
          const al = aliasOf(raw, policy);
          if (al) out.aliases.push(al.name);
          // 번호 명령은 실제 명령으로 보이게(묶음은 '묶음 r1')
          const command = al ? (al.idx.length === 1 ? policy.commands[al.idx[0]] : '묶음 ' + al.name) : raw;
          pending.set(c.id, { command, alias: al, startedAt: Date.now() });
          if (!out.t.firstTool) out.t.firstTool = Date.now();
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
        const pend = pending.get(c.tool_use_id) || { command: '', alias: null, startedAt: Date.now() };
        pending.delete(c.tool_use_id);
        const text = resultText(c);
        const tur = m.tool_use_result;
        const full = tur && typeof tur === 'object' && typeof tur.stdout === 'string' ? tur.stdout : null;
        const denied = c.is_error === true && /^(PreToolUse:\S+ hook error|Permission to use)/.test(text.trim());
        const ec = /Exit code (\d+)/.exec(text);
        const endedAt = Date.now();
        out.t.lastResult = endedAt;
        for (const v of pending.values()) if (v.startedAt < endedAt) v.startedAt = endedAt;
        const calls = pend.alias && !denied
          ? aliasCalls(pend.alias, policy, { text: full !== null ? full : text, startedAt: pend.startedAt, endedAt })
          : [{
            command: pend.command,
            ok: c.is_error !== true,
            denied,
            exitCode: c.is_error ? (ec ? Number(ec[1]) : null) : 0,
            stdout: full !== null ? full : (c.is_error ? text.replace(/^Exit code \d+\s*/, '') : text),
            startedAt: pend.startedAt,
            endedAt,
          }];
        for (const call of calls) {
          out.calls.push(call);
          if (onCall) {
            try { onCall(call); } catch { /* 무시 */ }
          }
        }
        if (stopAfter) kill();
      }
    } else if (m.type === 'result') {
      out.t.result = Date.now();
      // maxTurns를 준 작업은 '한도까지 했음(error_max_turns)'이 정상 끝
      out.maxTurnsHit = m.subtype === 'error_max_turns';
      out.isError = resultIsError(m, maxTurns);
      out.costUsd = typeof m.total_cost_usd === 'number' ? m.total_cost_usd : 0;
      out.denials = Array.isArray(m.permission_denials)
        ? m.permission_denials.map((d) => (d && d.tool_input && d.tool_input.command) || (d && d.tool_name) || '?')
        : [];
      if (typeof m.result === 'string' && m.result) out.final = m.result;
    }
  };
  const onData = (d) => {
    buf += d;
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      onLine(buf.slice(0, i));
      buf = buf.slice(i + 1);
    }
  };
  p.stdout.setEncoding('utf8');
  p.stderr.setEncoding('utf8');
  if (w) {
    for (const d of w.out) onData(d);
    out.stderr += w.err;
  }
  p.stdout.on('data', onData);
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
    if (canWarm) {
      if (!out.isError) warmFails = 0;
      setTimeout(spawnWarm, 200); // 다음 작업용으로 다시 켜 둠(이미 있으면 그대로)
    }
  });
  if (w) p.stdin.end(JSON.stringify({ type: 'user', message: { role: 'user', content: prompt } }) + '\n');
  else p.stdin.end(prompt);

  return {
    done,
    kill,
    /** 지금 실행 중인 커넥터 명령이 끝나면 멈춤(없으면 바로 멈춤) */
    stopAfterCurrentCall() {
      stopAfter = true;
      if (pending.size === 0) kill();
    },
    /** 지금 실행 중인 커넥터 명령 { command, startedAt } (없으면 null). 한 응답에 여럿이면 차례로 실행하므로 가장 먼저 부른 것 */
    inflight() {
      const v = [...pending.values()];
      return v.length ? v[0] : null;
    },
  };
}

/** 예전 방식(한 번에 끝까지 기다림) */
export function runClaude(opts) {
  const commands = opts.commands;
  return startClaude({ ...opts, policy: opts.policy || { mode: 'exact', commands } }).done;
}
