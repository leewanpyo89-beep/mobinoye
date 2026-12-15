// 실행기 기록: %LOCALAPPDATA%\Mobinoye\logs\runner-YYYY-MM-DD.log (한국시간 날짜)
// 서버 주소·토큰은 기록에 남기지 않는다(가려서 씀).
import fs from 'node:fs';
import path from 'node:path';
import { LOG_DIR } from './config.mjs';

let secrets = [];

export function setSecrets(list) {
  secrets = list.filter((s) => typeof s === 'string' && s.length >= 8);
}

export function mask(text) {
  let s = String(text);
  for (const v of secrets) s = s.split(v).join('***');
  return s.replace(/https:\/\/script\.google(?:usercontent)?\.com\/[^\s"']*/g, 'https://script.google.com/***');
}

function kstParts(ms = Date.now()) {
  const d = new Date(ms + 9 * 3600000);
  const p = (n) => String(n).padStart(2, '0');
  return { day: `${d.getUTCFullYear()}-${p(d.getUTCMonth() + 1)}-${p(d.getUTCDate())}`, time: `${p(d.getUTCHours())}:${p(d.getUTCMinutes())}:${p(d.getUTCSeconds())}` };
}

export function log(...args) {
  const { day, time } = kstParts();
  const line = `${time} ${mask(args.map((a) => (typeof a === 'string' ? a : JSON.stringify(a))).join(' '))}`;
  try {
    fs.mkdirSync(LOG_DIR, { recursive: true });
    fs.appendFileSync(path.join(LOG_DIR, `runner-${day}.log`), line + '\n');
  } catch {
    /* 기록 실패는 무시 */
  }
  if (process.stdout.isTTY || process.env.MOBINOYE_RUNNER_ECHO) console.log(line);
}

/** 30일 지난 실행기 기록 파일만 지운다(runner-YYYY-MM-DD.log 이름만). */
export function pruneLogs(keepDays = 30) {
  try {
    const cutoff = kstParts(Date.now() - keepDays * 86400000).day;
    for (const f of fs.readdirSync(LOG_DIR)) {
      const m = /^runner-(\d{4}-\d{2}-\d{2})\.log$/.exec(f);
      if (m && m[1] < cutoff) fs.unlinkSync(path.join(LOG_DIR, f));
    }
  } catch {
    /* 무시 */
  }
}
