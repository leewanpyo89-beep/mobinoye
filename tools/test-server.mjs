// 서버(apps-script) 오프라인 테스트
// 가짜 SpreadsheetApp·LockService·PropertiesService·CacheService·ContentService·Utilities·Logger를 만들고
// apps-script/*.js를 node:vm 한 공간에 올려 doPost로 끝에서 끝까지 확인한다.
// 실행: node tools/test-server.mjs   (인터넷·Google 계정 필요 없음)
import vm from 'node:vm';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const srcDir = path.join(root, 'apps-script');
const srcFiles = fs.readdirSync(srcDir).filter((f) => f.endsWith('.js')).sort();
const sources = srcFiles.map((f) => ({ file: f, code: fs.readFileSync(path.join(srcDir, f), 'utf8') }));

// 한국시간 벽시계 → epoch ms
const kst = (s) => Date.parse(s + '+09:00');
const MIN = 60000;
const DAY = 86400000;
const SECRET = 'test-secret-' + 'x'.repeat(31); // 43자
const ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';

// ---------------------------------------------------------------------------
// 가짜 스프레드시트
// ---------------------------------------------------------------------------

const isEmpty = (v) => v === undefined || v === null || v === '';
const FORMULA_MARK = '#수식!';

/** 글자 형식('@')이 아닌 칸에 글자를 쓰면 실제 시트가 하는 자동 변환을 흉내 낸다. */
function autoConvert(v) {
  if (typeof v !== 'string') return v;
  let m;
  if ((m = v.match(/^(\d{1,2})\/(\d{1,2})$/))) return new Date(Date.UTC(2026, +m[1] - 1, +m[2]) - 9 * 3600000);
  if ((m = v.match(/^(\d{4})-(\d{2})-(\d{2})(?: (\d{2}):(\d{2})(?::(\d{2}))?)?$/))) {
    return new Date(Date.UTC(+m[1], +m[2] - 1, +m[3], +(m[4] || 0), +(m[5] || 0), +(m[6] || 0)) - 9 * 3600000);
  }
  if (/^-?\d+(\.\d+)?$/.test(v)) return Number(v);
  if (/^(true|false)$/i.test(v)) return v.toLowerCase() === 'true';
  return v;
}

class FakeRange {
  constructor(sh, r, c, nr, nc) {
    if (![r, c, nr, nc].every(Number.isInteger) || r < 1 || c < 1 || nr < 1 || nc < 1) {
      throw new Error(`잘못된 범위 (${r},${c},${nr},${nc})`);
    }
    if (r + nr - 1 > sh.maxRows || c + nc - 1 > sh.maxCols) {
      throw new Error(`범위가 시트 크기를 벗어났어요 (${sh.name} ${r},${c},${nr},${nc} / ${sh.maxRows}x${sh.maxCols})`);
    }
    Object.assign(this, { sh, r, c, nr, nc });
  }
  getNumRows() { return this.nr; }
  getNumColumns() { return this.nc; }
  getValues() {
    this.sh.ss.stats.reads++;
    this.sh.ss.stats.ops.push('R ' + this.sh.name); // 읽기·쓰기 순서(쓰기 뒤에 다시 읽는지 확인용)
    const out = [];
    for (let i = 0; i < this.nr; i++) {
      const row = [];
      for (let j = 0; j < this.nc; j++) {
        const v = this.sh.vals[this.r - 1 + i][this.c - 1 + j];
        row.push(isEmpty(v) ? '' : v instanceof Date ? new Date(v.getTime()) : v);
      }
      out.push(row);
    }
    return out;
  }
  getValue() { return this.getValues()[0][0]; }
  setValues(values) {
    if (!Array.isArray(values) || values.length !== this.nr || values.some((row) => !Array.isArray(row) || row.length !== this.nc)) {
      throw new Error('setValues 크기가 범위와 달라요');
    }
    this.sh.ss.stats.writes++;
    this.sh.ss.stats.ops.push('W ' + this.sh.name);
    for (let i = 0; i < this.nr; i++) {
      for (let j = 0; j < this.nc; j++) {
        let v = values[i][j];
        if (typeof v !== 'string') throw new Error(`서버는 글자만 써야 해요: ${typeof v} ${String(v)}`);
        const f = this.sh.fmts[this.r - 1 + i][this.c - 1 + j] || '';
        if (v.startsWith('=')) v = FORMULA_MARK + v; // 실제 시트에서는 수식이 됨
        else if (v.startsWith("'")) v = v.slice(1); // 작은따옴표 = 글자로 두라는 표시(시트가 떼어 냄)
        else if (f !== '@') v = autoConvert(v);
        this.sh.vals[this.r - 1 + i][this.c - 1 + j] = v;
      }
    }
    return this;
  }
  setValue(v) { return this.setValues([[v]]); }
  setNumberFormat(f) {
    for (let i = 0; i < this.nr; i++) for (let j = 0; j < this.nc; j++) this.sh.fmts[this.r - 1 + i][this.c - 1 + j] = f;
    return this;
  }
}

class FakeSheet {
  constructor(ss, name, rows = 1000, cols = 26) {
    this.ss = ss;
    this.name = name;
    this.maxRows = rows;
    this.maxCols = cols;
    this.frozen = 0;
    this.vals = Array.from({ length: rows }, () => []);
    this.fmts = Array.from({ length: rows }, () => []);
  }
  getName() { return this.name; }
  setName(n) {
    if (this.ss.sheets.some((s) => s !== this && s.name === n)) throw new Error('같은 이름의 시트가 있어요');
    this.name = n;
    return this;
  }
  getMaxRows() { return this.maxRows; }
  getMaxColumns() { return this.maxCols; }
  getLastRow() {
    for (let r = this.maxRows - 1; r >= 0; r--) if (this.vals[r].some((v) => !isEmpty(v))) return r + 1;
    return 0;
  }
  getLastColumn() {
    let m = 0;
    for (const row of this.vals) for (let c = row.length - 1; c >= m; c--) if (!isEmpty(row[c])) { m = c + 1; break; }
    return m;
  }
  /** getSheetValues(1, 1, -1, -1): 데이터가 있는 범위 값을 한 번에(-1은 마지막 줄·칸). 빈 탭이면 범위 오류 */
  getSheetValues(r, c, nr, nc) {
    if (nr === -1) nr = this.getLastRow() - r + 1;
    if (nc === -1) nc = this.getLastColumn() - c + 1;
    return new FakeRange(this, r, c, nr, nc).getValues();
  }
  /** 데이터가 있는 범위(A1부터 마지막 줄·칸까지). 빈 탭이면 A1 한 칸 */
  getDataRange() {
    return new FakeRange(this, 1, 1, Math.max(this.getLastRow(), 1), Math.max(this.getLastColumn(), 1));
  }
  getRange(a, b, c, d) {
    if (typeof a === 'string') {
      const m = a.match(/^([A-Z]+)(\d+)(?::([A-Z]+)(\d+))?$/);
      if (!m) throw new Error('A1 표기가 잘못됐어요: ' + a);
      const col = (s) => [...s].reduce((n, ch) => n * 26 + ch.charCodeAt(0) - 64, 0);
      const r1 = +m[2], c1 = col(m[1]);
      const r2 = m[4] ? +m[4] : r1, c2 = m[3] ? col(m[3]) : c1;
      return new FakeRange(this, r1, c1, r2 - r1 + 1, c2 - c1 + 1);
    }
    return new FakeRange(this, a, b, c ?? 1, d ?? 1);
  }
  insertRowsAfter(after, n) {
    if (after < 1 || after > this.maxRows) throw new Error('insertRowsAfter 위치가 잘못됐어요');
    this.vals.splice(after, 0, ...Array.from({ length: n }, () => []));
    this.fmts.splice(after, 0, ...Array.from({ length: n }, () => []));
    this.maxRows += n;
    return this;
  }
  insertColumnsAfter(after, n) {
    for (const rows of [this.vals, this.fmts]) for (const row of rows) if (row.length > after) row.splice(after, 0, ...new Array(n));
    this.maxCols += n;
    return this;
  }
  deleteRows(r, n) {
    if (r < 1 || n < 1 || r + n - 1 > this.maxRows) throw new Error('deleteRows 범위가 잘못됐어요');
    if (this.maxRows - n <= this.frozen) throw new Error('고정되지 않은 줄을 모두 지울 수는 없어요');
    this.vals.splice(r - 1, n);
    this.fmts.splice(r - 1, n);
    this.maxRows -= n;
    this.ss.stats.deletes++;
    return this;
  }
  deleteRow(r) { return this.deleteRows(r, 1); }
  setFrozenRows(n) { this.frozen = n; return this; }
  getFrozenRows() { return this.frozen; }
}

class FakeSpreadsheet {
  constructor() {
    this.stats = { reads: 0, writes: 0, deletes: 0, ops: [] };
    this.sheets = [new FakeSheet(this, '시트1')];
  }
  getSheetByName(n) { return this.sheets.find((s) => s.name === n) || null; }
  getSheets() { return this.sheets.slice(); }
  insertSheet(name) {
    if (typeof name !== 'string' || !name) throw new Error('시트 이름이 필요해요');
    if (this.getSheetByName(name)) throw new Error('이미 있는 시트예요: ' + name);
    const s = new FakeSheet(this, name);
    this.sheets.push(s);
    return s;
  }
}

// ---------------------------------------------------------------------------
// 가짜 서비스와 서버 올리기
// ---------------------------------------------------------------------------

function makeServer({ secret = SECRET, now = kst('2026-12-15T12:00:00') } = {}) {
  const clock = { now };
  const state = { ss: new FakeSpreadsheet(), props: new Map(), cache: new Map(), cacheCalls: 0, cachePutFail: false, lockBusy: false, lockHeld: false, lockTries: 0, logs: [] };
  if (secret !== null) state.props.set('SECRET_TOKEN', secret);

  const MimeType = { JSON: 'application/json', TEXT: 'text/plain' };
  const services = {
    SpreadsheetApp: { getActiveSpreadsheet: () => state.ss, flush: () => {} },
    LockService: {
      getScriptLock: () => ({
        tryLock() {
          state.lockTries++; // 잠금을 잡으려 한 횟수(잠금 밖에서 끝나야 하는 요청 확인용)
          if (state.lockBusy || state.lockHeld) return false;
          state.lockHeld = true;
          return true;
        },
        waitLock() { if (!this.tryLock()) throw new Error('잠금 시간 초과'); },
        releaseLock() { state.lockHeld = false; },
        hasLock() { return state.lockHeld; },
      }),
    },
    PropertiesService: {
      getScriptProperties: () => ({
        getProperty: (k) => (state.props.has(k) ? state.props.get(k) : null),
        setProperty(k, v) { state.props.set(k, String(v)); return this; },
        deleteProperty(k) { state.props.delete(k); return this; },
        getProperties: () => Object.fromEntries(state.props),
      }),
    },
    CacheService: {
      getScriptCache: () => ({
        get(k) {
          const e = state.cache.get(k);
          if (!e) return null;
          if (e.exp <= clock.now) { state.cache.delete(k); return null; }
          return e.v;
        },
        put(k, v, ttl = 600) {
          const sec = Math.min(Math.max(Number(ttl) || 600, 1), 21600);
          state.cache.set(k, { v: String(v), exp: clock.now + sec * 1000 });
        },
        remove(k) { state.cache.delete(k); },
        getAll(keys) {
          state.cacheCalls++;
          const out = {};
          for (const k of keys) { const v = this.get(k); if (v !== null) out[k] = v; }
          return out;
        },
        putAll(obj, ttl = 600) {
          state.cacheCalls++;
          if (state.cachePutFail) throw new Error('캐시 쓰기 실패(시험)');
          // 진짜 캐시는 UTF-8로 두므로 짝 잃은 서로게이트는 깨진다(이모지를 가르면 안 됨)
          for (const [k, v] of Object.entries(obj)) this.put(k, String(v).replace(/[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g, '\ufffd'), ttl);
        },
        removeAll(keys) { for (const k of keys) state.cache.delete(k); },
      }),
    },
    ContentService: {
      MimeType,
      createTextOutput: (s) => ({
        content: String(s),
        mime: null,
        setMimeType(m) { this.mime = m; return this; },
        getContent() { return this.content; },
        getMimeType() { return this.mime; },
      }),
    },
    Utilities: {
      getUuid: () => crypto.randomUUID(),
      base64Encode: (s) => Buffer.from(s).toString('base64'),
      base64EncodeWebSafe: (s) => Buffer.from(s).toString('base64url'),
      sleep: () => {},
    },
    Logger: { log: (...a) => { state.logs.push(a.map(String).join(' ')); } },
  };

  const ctx = vm.createContext({ ...services });
  for (const { file, code } of sources) vm.runInContext(code, ctx, { filename: file });
  ctx.now_ = () => clock.now; // 시계 바꿔 끼우기

  const send = (contents) => {
    const out = ctx.doPost(contents === undefined ? {} : { postData: { contents, type: 'text/plain' } });
    assert.equal(out.getMimeType(), MimeType.JSON, '응답은 JSON이어야 해요');
    return JSON.parse(out.getContent());
  };
  const call = (body) => send(JSON.stringify(body));
  const api = (action, args = {}) => {
    const res = call({ token: secret, action, ...args });
    if (action !== 'pairClaim' && secret) assert.ok(!JSON.stringify(res).includes(secret), '응답에 토큰이 들어가면 안 돼요');
    return res;
  };
  const setup = () => JSON.parse(JSON.stringify(ctx.setup()));

  // 시트 직접 보기·고치기(실행기·사람이 시트를 고친 상황 흉내)
  const sheet = (name) => state.ss.getSheetByName(name);
  const headers = (name) => {
    const sh = sheet(name);
    return sh.vals[0].slice(0, sh.getLastColumn()).map((v) => (isEmpty(v) ? '' : String(v)));
  };
  const rows = (name) => {
    const sh = sheet(name);
    const hs = headers(name);
    const out = [];
    for (let r = 2; r <= sh.getLastRow(); r++) {
      const o = { _row: r };
      hs.forEach((h, i) => { if (h) o[h] = sh.vals[r - 1][i]; });
      out.push(o);
    }
    return out;
  };
  const writeDirect = (name, r, obj) => {
    const sh = sheet(name);
    const hs = headers(name);
    for (const [k, v] of Object.entries(obj)) {
      const c = hs.indexOf(k);
      assert.ok(c >= 0, '머리글 없음 ' + k);
      sh.fmts[r - 1][c] = '@';
      sh.vals[r - 1][c] = v;
    }
    ctx.onEdit({ range: { getSheet: () => sh } }); // 사람이 시트에서 고치면 단순 트리거가 온다
  };
  const appendDirect = (name, obj) => {
    const r = Math.max(sheet(name).getLastRow(), 1) + 1;
    writeDirect(name, r, obj);
    return r;
  };

  return { ctx, state, clock, send, call, api, setup, sheet, headers, rows, writeDirect, appendDirect };
}

// ---------------------------------------------------------------------------
// 작은 테스트 틀
// ---------------------------------------------------------------------------

const tests = [];
let checks = 0;
const test = (name, fn) => tests.push({ name, fn });
const eq = (a, b, msg) => { checks++; assert.deepStrictEqual(a, b, msg || '값이 달라요'); };
const ok = (v, msg) => { checks++; assert.ok(v, msg || '참이어야 해요'); };
const err = (res, code, msg) => {
  checks++;
  assert.equal(res.ok, false, (msg || '') + ' → 실패여야 하는데 성공: ' + JSON.stringify(res).slice(0, 200));
  assert.equal(res.error, code, (msg || '') + ' → ' + JSON.stringify(res));
  assert.equal(typeof res.message, 'string');
  assert.ok(res.message.length > 0, '오류 메시지는 비면 안 돼요');
};
const good = (res, msg) => {
  checks++;
  assert.equal(res.ok, true, (msg || '') + ' → ' + JSON.stringify(res).slice(0, 300));
  return res;
};

/** setup까지 마친 서버 */
function ready(opts) {
  const s = makeServer(opts);
  s.setup();
  return s;
}
const itemsOf = (s) => good(s.api('dashboard')).items;
const byTitle = (s, title) => itemsOf(s).find((i) => i.title === title);

// ---------------------------------------------------------------------------
// 테스트
// ---------------------------------------------------------------------------

test('정적 검사: 금지 API·전역 이름·문법·매니페스트', () => {
  const all = sources.map((s) => s.code).join('\n');
  for (const bad of ['UrlFetchApp', 'MailApp', 'GmailApp', 'ScriptApp', 'DriveApp', 'openById', 'openByUrl', 'eval(', 'new Function']) {
    ok(!all.includes(bad), '쓰면 안 되는 것: ' + bad);
  }
  // ES2020 이후 문법(?. ??) 금지 — 주석·글자 밖에서만 잡히도록 간단히 검사
  for (const { file, code } of sources) {
    const stripped = code.replace(/\/\/.*$/gm, '').replace(/'(?:\\.|[^'\\])*'/g, "''").replace(/"(?:\\.|[^"\\])*"/g, '""');
    ok(!/\?\.(?!\d)/.test(stripped) && !/\?\?/.test(stripped), file + ': ?. / ?? 문법');
  }
  // 맨 위 함수: 공개는 doGet, doPost, setup뿐, 이름 겹침 없음
  const seen = new Map();
  for (const { file, code } of sources) {
    for (const m of code.matchAll(/^function\s+([A-Za-z0-9_$]+)\s*\(/gm)) {
      ok(!seen.has(m[1]), `함수 이름 겹침: ${m[1]} (${seen.get(m[1])}, ${file})`);
      seen.set(m[1], file);
      if (!m[1].endsWith('_')) ok(['doGet', 'doPost', 'setup', 'onEdit'].includes(m[1]), '공개 함수가 되면 안 됨: ' + m[1]);
    }
    for (const m of code.matchAll(/^(?:var|let|const)\s+([A-Za-z0-9_$]+)/gm)) {
      ok(!seen.has('var:' + m[1]), `전역 변수 겹침: ${m[1]}`);
      seen.set('var:' + m[1], file);
      ok(!/^(let|const)/.test(m[0]), `맨 위에는 var만(파일 순서 문제 방지): ${m[1]}`);
    }
  }
  for (const f of ['doGet', 'doPost', 'setup']) ok(seen.has(f), f + ' 있어야 함');
  const manifest = JSON.parse(fs.readFileSync(path.join(srcDir, 'appsscript.json'), 'utf8'));
  eq(manifest.timeZone, 'Asia/Seoul');
  eq(manifest.runtimeVersion, 'V8');
  eq(manifest.exceptionLogging, 'STACKDRIVER');
  eq(manifest.webapp, { executeAs: 'USER_DEPLOYING', access: 'ANYONE_ANONYMOUS' });
  eq(manifest.oauthScopes, ['https://www.googleapis.com/auth/spreadsheets.currentonly']);
  // Period.js는 그대로 (Node용 내보내기 가드가 vm에서 깨지지 않음)
  const s = makeServer();
  eq(typeof s.ctx.dayKey_, 'function');
  eq(s.ctx.dayKey_(kst('2026-12-15T05:59:59')), 'D2026-12-14');
});

test('doGet은 글자만', () => {
  const s = makeServer();
  const out = s.ctx.doGet();
  eq(out.getContent(), '모비노예 서버가 켜져 있어요');
  eq(out.getMimeType(), 'text/plain');
});

test('no_token_config: 스크립트 속성이 없으면 모든 요청 거절', () => {
  const s = makeServer({ secret: null });
  err(s.call({ token: 'x', action: 'dashboard' }), 'no_token_config');
  err(s.call({ action: 'pairClaim', code: 'ABCDEFGH' }), 'no_token_config');
  err(s.send('이건 JSON 아님'), 'no_token_config');
  s.state.props.set('SECRET_TOKEN', '   ');
  err(s.call({ token: '   ', action: 'dashboard' }), 'no_token_config', '공백뿐인 토큰');
});

test('forbidden: 토큰이 다르면 거절, 응답에 토큰 없음', () => {
  const s = ready();
  const cases = [SECRET.slice(0, -1) + 'y', SECRET.slice(0, 10), SECRET + 'z', '', undefined, 12345, null, ['x']];
  for (const token of cases) {
    const res = s.call({ token, action: 'dashboard' });
    err(res, 'forbidden', '토큰 ' + String(token).slice(0, 5));
    ok(!JSON.stringify(res).includes(SECRET));
  }
  good(s.api('dashboard'));
  // 토큰이 틀리면 쓰기도 안 됨
  err(s.call({ token: 'nope', action: 'command', id: 'abcdefgh-1', kind: '점호', text: '', source: '버튼' }), 'forbidden');
  eq(s.rows('명령').length, 0);
});

test('bad_request: 본문·action 형식', () => {
  const s = ready();
  err(s.send(undefined), 'bad_request', 'postData 없음');
  err(s.send(''), 'bad_request', '빈 본문');
  err(s.send('{oops'), 'bad_request', 'JSON 아님');
  err(s.send('[1,2]'), 'bad_request', '배열');
  err(s.send('x'.repeat(20001)), 'bad_request', '너무 큼');
  err(s.api('nope'), 'bad_request', '모르는 action');
  err(s.api('constructor'), 'bad_request', '프로토타입 이름');
  err(s.api('__proto__'), 'bad_request', '프로토타입 이름');
  err(s.call({ token: SECRET }), 'bad_request', 'action 없음');
  for (const a of ['runnerSync', 'runnerProgress', 'runnerResult', 'runnerEnqueueAuto']) err(s.api(a), 'bad_request', a + ' 인자 없음');
});

test('setup: 탭 9개·머리글·처음 항목 9개, 두 번 실행해도 그대로', () => {
  const s = makeServer();
  const first = s.setup();
  eq(first.renamedFirstSheet, true);
  eq(first.itemsSeeded, 9);
  eq(first.settingsAdded, 37);
  eq(first.pcKeysAdded, 22);
  eq(first.tokenSet, true);
  const names = s.state.ss.getSheets().map((x) => x.getName());
  eq(names, ['항목', '체크', 'PC상태', '명령', '재료', '기준값', '설정', '메모', '공방표']);
  eq(s.headers('항목'), ['id', '제목', '설명', '주기', '구분', '자동키', '순서', '삭제됨', '마을', '교환', '장소', '여는 날']);
  eq(s.headers('체크'), ['항목id', '기간키', '자동상태', '자동진행도', '자동메모', '자동시각', '직접상태', '직접시각']);
  eq(s.headers('PC상태'), ['키', '값']);
  eq(s.headers('명령'), ['id', '내용', '종류', '출처', '상태', '결과', '진행도', '만든시각', '시작시각', '끝난시각']);
  eq(s.headers('재료'), ['시각', '게임일', '통나무', '생가죽', '상급 생가죽', '상급 생가죽+', '골드', '가방무게', '가방최대', '가공완료', '명령id', '읽은시각', '가방목록']);
  eq(s.headers('기준값'), ['기준종류', '기간키', '종류', '시각', '통나무', '생가죽', '상급 생가죽', '상급 생가죽+', '골드', '명령id', '시작시각', '끝시각']);
  eq(s.headers('설정'), ['키', '값', '설명']);
  eq(s.headers('메모'), ['시각', '명령id', '내용', '사용']);
  eq(s.headers('공방표'), ['종류', '이름', '값', '시각']);
  for (const sh of s.state.ss.getSheets()) {
    eq(sh.getFrozenRows(), 1, sh.getName() + ' 머리글 고정');
    eq(sh.fmts[500][3], '@', sh.getName() + ' 전체 글자 형식');
  }
  const items = s.rows('항목');
  eq(items.length, 9);
  eq(items.map((r) => r['제목']), ['일일 미션', '트레이시 · 생가죽 교환', '트레이시 · 상급 생가죽 교환', '말콤 · 생가죽 구매',
    '코너 · 상급 생가죽+ 구매', '아르바이트', '주간 미션', '어비스', '레이드']);
  eq(items.map((r) => r['순서']), ['0', '1', '2', '3', '4', '5', '0', '1', '2']);
  eq(items.map((r) => r['자동키']), ['mission:daily', 'barter:tracy_hide', 'barter:tracy_fine', 'shop:malcolm_hide',
    'shop:connor_fineplus', '', 'mission:weekly', 'growth:abyss', 'growth:raid']);
  eq(items[5]['구분'], '직접');
  eq(new Set(items.map((r) => r.id)).size, 9);
  eq(s.rows('설정').length, 37);
  ok(s.rows('설정').every((r) => r['설명']), '설정 설명');
  eq(s.rows('설정').find((r) => r['키'] === 'popupLimitMin')['값'], '60');
  eq(s.rows('PC상태').map((r) => r['키']), ['마지막보고', '게임실행', '커넥터상태', '현재작업id', '진행도', '마지막점호',
    '마지막점호성공', '감독관확인까지분', '실행기시작', '실행기id', '마지막오류', '직접요리', '지금할일', '다음할일', '막힌일', '사다주세요', '샀어요', '공방', '공방시각', '노동상태', '가공템', '직접넣기']);
  eq(s.rows('설정').find((r) => r['키'] === 'laborRecipes')['값'], '[]', '목록 설정은 JSON 글자');

  // 두 번째 실행
  const second = s.setup();
  eq(second, { tabsCreated: [], renamedFirstSheet: false, itemsSeeded: 0, settingsAdded: 0, pcKeysAdded: 0, tokenSet: true });
  eq(s.state.ss.getSheets().length, 9);
  eq(s.rows('항목').length, 9);
  eq(s.rows('설정').length, 37);
  eq(s.rows('PC상태').length, 22);
  eq(s.headers('항목').length, 12);

  // 로그: 토큰은 '설정됨'만, 값은 절대 안 나옴
  ok(s.state.logs.some((l) => l.includes('SECRET_TOKEN: 설정됨')));
  ok(s.state.logs.every((l) => !l.includes(SECRET)));

  // 사용자가 지운 키·머리글은 다시 채움, 값은 안 건드림
  s.writeDirect('설정', 2, { '값': '7' }); // remoteName 값을 바꿔 둠
  const pcRow = s.rows('PC상태').find((r) => r['키'] === '마지막오류')._row;
  s.sheet('PC상태').deleteRows(pcRow, 1);
  s.sheet('항목').vals[0][7] = ''; // '삭제됨' 머리글 지움
  const third = s.setup();
  eq(third.pcKeysAdded, 1);
  eq(third.settingsAdded, 0);
  eq(s.headers('항목').includes('삭제됨'), true);
  eq(s.rows('설정')[0]['값'], '7');
});

test('setup: 토큰 없을 때 안내, 첫 시트에 내용이 있으면 이름을 안 바꿈', () => {
  const s = makeServer({ secret: null });
  s.state.ss.sheets[0].vals[0][0] = '내 메모';
  const sum = s.setup();
  eq(sum.renamedFirstSheet, false);
  eq(sum.tokenSet, false);
  eq(s.state.ss.getSheets().map((x) => x.getName())[0], '시트1');
  eq(s.state.ss.getSheets().length, 10);
  ok(s.state.logs.some((l) => l.includes('SECRET_TOKEN: 없음')));
});

test('dashboard: 모양과 기본값', () => {
  const s = ready();
  const d = good(s.api('dashboard'));
  eq(Object.keys(d).sort(), ['checks', 'commands', 'dayKey', 'items', 'materials', 'ms', 'nextDailyReset', 'nextWeeklyReset',
    'ok', 'pc', 'prep', 'serverNow', 'settings', 'weekKey']);
  ok(Number.isInteger(d.ms) && d.ms >= 0, 'ms: 서버 안에서 걸린 시간');
  eq(d.serverNow, s.clock.now);
  eq(d.dayKey, 'D2026-12-15');
  eq(d.weekKey, 'W2026-12-14');
  eq(d.nextDailyReset, kst('2026-12-16T06:00:00'));
  eq(d.nextWeeklyReset, kst('2026-12-21T06:00:00'));
  eq(d.items.length, 9);
  eq(Object.keys(d.items[0]).sort(), ['autoKey', 'cycle', 'desc', 'id', 'kind', 'opensOn', 'order', 'place', 'title', 'town', 'trades']);
  eq(d.items.map((i) => [i.cycle, i.order]), [['매일', 0], ['매일', 1], ['매일', 2], ['매일', 3], ['매일', 4], ['매일', 5],
    ['매주', 0], ['매주', 1], ['매주', 2]]);
  eq(typeof d.items[0].order, 'number');
  eq(d.checks, {});
  eq(d.commands, []);
  eq(d.materials, null);
  eq(d.pc, { lastReport: null, gameRunning: null, connector: '알 수 없음', currentCmdId: '', progress: '', lastRollCall: null,
    lastRollCallOk: null, popupMinutes: null, runnerStart: null, lastError: '', manualCook: [], planNow: '', planNext: '', blocked: [], buy: [], bought: [], workshop: [], workshopAt: null, labor: null, stock: null, handPut: [] });
  eq(d.settings, {
    remoteName: 'Chrome 원격 데스크톱', remoteUrl: 'https://remotedesktop.google.com/access', rollCallAlertHour: 22,
    popupLimitMin: 60, tracyHideLimit: 10, tracyHideLogs: 1, tracyFineLimit: 10, tracyFineLogs: 10, malcolmQty: 30,
    malcolmGold: 7500, connorQty: 30, connorGold: 18000, goldTolerance: 5000, nameLogs: '통나무', nameHide: '생가죽',
    nameFineHide: '상급 생가죽', nameFineHidePlus: '상급 생가죽+', modelRollCall: 'haiku', modelCollect: 'haiku',
    modelLabor: 'haiku', modelChat: 'sonnet', laborPlan: '아랫단계', homeTasks: '숨김', homeStore: '숨김', laborBlockHours: 3, laborLevelKeep: 20, laborBagMax: 85, laborLevelGather: 30, laborUnitMin: 20, laborFishMin: 10, laborLevelFirst: '중갑 제작, 경갑 제작',
    laborRecipes: [], laborBase: [], laborLate: [], laborLevel: [],
    laborTargets: [{ name: '최상급 치명타 비약', keep: 15 }, { name: '상급 산성 마법 유탄', keep: 0 }, { name: '파이크퍼치 필레 리소토', keep: 5 }],
    buyShops: [],
  });
});

test('dashboard: setup 전 빈 시트에서도 동작', () => {
  const s = makeServer();
  const d = good(s.api('dashboard'));
  eq(d.items, []);
  eq(d.settings.popupLimitMin, 60);
  eq(d.pc.connector, '알 수 없음');
  eq(s.state.ss.getSheets().length, 1, '읽기는 탭을 만들지 않음');
});

test('dashboard: 현재 기간 체크만, PC상태·재료 읽기', () => {
  const s = ready();
  const items = itemsOf(s);
  const [a, b] = items;
  const weekly = items.find((i) => i.cycle === '매주');
  s.appendDirect('체크', { '항목id': a.id, '기간키': 'D2026-12-14', '직접상태': '완료', '직접시각': '2026-12-14 10:00:00' });
  s.appendDirect('체크', { '항목id': b.id, '기간키': 'D2026-12-15', '자동상태': '검수 필요', '자동진행도': '3/5', '자동메모': '골드가 안 맞아요', '자동시각': '2026-12-15 11:00:00' });
  s.appendDirect('체크', { '항목id': weekly.id, '기간키': 'W2026-12-14', '직접상태': '완료', '직접시각': '2026-12-15 09:00:00' });
  s.appendDirect('체크', { '항목id': items[7].id, '기간키': 'W2026-12-07', '직접상태': '완료', '직접시각': '2026-12-10 09:00:00' });
  s.appendDirect('체크', { '항목id': items[2].id, '기간키': 'D2026-12-15' }); // 빈 상태 줄은 빠짐
  const d = good(s.api('dashboard'));
  eq(Object.keys(d.checks).sort(), [b.id, weekly.id].sort());
  eq(d.checks[b.id], { auto: { status: '검수 필요', progress: '3/5', memo: '골드가 안 맞아요', at: kst('2026-12-15T11:00:00') } });
  eq(d.checks[weekly.id], { manual: { status: '완료', at: kst('2026-12-15T09:00:00') } });

  const pcRow = (k) => s.rows('PC상태').find((r) => r['키'] === k)._row;
  s.writeDirect('PC상태', pcRow('마지막보고'), { '값': '2026-12-15 11:59:30' });
  s.writeDirect('PC상태', pcRow('게임실행'), { '값': 'true' });
  s.writeDirect('PC상태', pcRow('커넥터상태'), { '값': '로그아웃' });
  s.writeDirect('PC상태', pcRow('진행도'), { '값': '경갑 제작 12/30' });
  s.writeDirect('PC상태', pcRow('감독관확인까지분'), { '값': '12' });
  s.writeDirect('PC상태', pcRow('마지막점호성공'), { '값': '2026-12-15 11:00:00' });
  s.writeDirect('PC상태', pcRow('실행기id'), { '값': '비공개' });
  s.writeDirect('PC상태', pcRow('마지막오류'), { '값': '팝업 확인 필요' });
  s.appendDirect('재료', { '시각': '2026-12-15 10:00:00', '게임일': 'D2026-12-15', '통나무': '50', '골드': '1,000' });
  s.appendDirect('재료', { '시각': '2026-12-15 11:30:00', '게임일': 'D2026-12-15', '통나무': '120', '생가죽': '7', '상급 생가죽': '3',
    '상급 생가죽+': '1', '골드': '123456', '가방무게': '850', '가방최대': '1000', '가공완료': '2' });
  s.appendDirect('재료', { '시각': '2026-12-15 09:00:00', '게임일': 'D2026-12-15', '통나무': '10' });
  const d2 = good(s.api('dashboard'));
  eq(d2.pc, { lastReport: kst('2026-12-15T11:59:30'), gameRunning: true, connector: '로그아웃', currentCmdId: '',
    progress: '경갑 제작 12/30', lastRollCall: null, lastRollCallOk: kst('2026-12-15T11:00:00'), popupMinutes: 12,
    runnerStart: null, lastError: '팝업 확인 필요', manualCook: [], planNow: '', planNext: '', blocked: [], buy: [], bought: [], workshop: [], workshopAt: null, labor: null, stock: null, handPut: [] });
  eq(d2.materials, { at: kst('2026-12-15T11:30:00'), dayKey: 'D2026-12-15', logs: 120, hide: 7, fineHide: 3, fineHidePlus: 1,
    gold: 123456, bagWeight: 850, bagMax: 1000, alteringDone: 2, bagItems: null });
  s.writeDirect('PC상태', pcRow('게임실행'), { '값': 'FALSE' });
  s.writeDirect('PC상태', pcRow('커넥터상태'), { '값': '이상한 값' });
  const d3 = good(s.api('dashboard'));
  eq(d3.pc.gameRunning, false);
  eq(d3.pc.connector, '알 수 없음');
});

test('check: done / undo / approve / reject', () => {
  const s = ready();
  const items = itemsOf(s);
  const a = items[0];
  const pk = 'D2026-12-15';
  const c1 = good(s.api('check', { itemId: a.id, periodKey: pk, op: 'done' })).check;
  eq(c1, { manual: { status: '완료', at: s.clock.now } });
  // 자동 결과 없이 undo → manual 지움
  const c2 = good(s.api('check', { itemId: a.id, periodKey: pk, op: 'undo' })).check;
  eq(c2, {});
  eq(good(s.api('dashboard')).checks[a.id], undefined);
  // 아무 줄도 없을 때 undo → 줄을 만들지 않음
  const before = s.rows('체크').length;
  eq(good(s.api('check', { itemId: items[1].id, periodKey: pk, op: 'undo' })).check, {});
  eq(s.rows('체크').length, before);

  // 자동 결과가 완료일 때 undo → manual = 안 함
  const row = s.rows('체크').find((r) => r['항목id'] === a.id)._row;
  s.writeDirect('체크', row, { '자동상태': '완료', '자동진행도': '5/5', '자동메모': '', '자동시각': '2026-12-15 11:00:00' });
  s.clock.now += MIN;
  const c3 = good(s.api('check', { itemId: a.id, periodKey: pk, op: 'undo' })).check;
  eq(c3.manual, { status: '안 함', at: s.clock.now });
  eq(c3.auto.status, '완료');
  eq(c3.auto.progress, '5/5');
  // 다시 done → 완료
  eq(good(s.api('check', { itemId: a.id, periodKey: pk, op: 'done' })).check.manual.status, '완료');

  // approve: 자동 메모는 그대로
  const b = items[1];
  const rb = s.appendDirect('체크', { '항목id': b.id, '기간키': pk, '자동상태': '검수 필요', '자동진행도': '7/10', '자동메모': '횟수가 모자라요', '자동시각': '2026-12-15 11:10:00' });
  const c4 = good(s.api('check', { itemId: b.id, periodKey: pk, op: 'approve' })).check;
  eq(c4, { auto: { status: '검수 필요', progress: '7/10', memo: '횟수가 모자라요', at: kst('2026-12-15T11:10:00') }, manual: { status: '완료', at: s.clock.now } });
  eq(s.rows('체크').find((r) => r._row === rb)['자동메모'], '횟수가 모자라요');
  // reject → 안 함
  const c5 = good(s.api('check', { itemId: b.id, periodKey: pk, op: 'reject' })).check;
  eq(c5.manual.status, '안 함');
  eq(c5.auto.memo, '횟수가 모자라요');
  // undo(자동이 검수 필요) → manual 지움 → 다시 검수 필요로 보임
  const c6 = good(s.api('check', { itemId: b.id, periodKey: pk, op: 'undo' })).check;
  eq(c6.manual, undefined);
  eq(c6.auto.status, '검수 필요');

  // 매주 항목은 주 기간키
  const w = items.find((i) => i.cycle === '매주');
  good(s.api('check', { itemId: w.id, periodKey: 'W2026-12-14', op: 'done' }));
  err(s.api('check', { itemId: w.id, periodKey: 'D2026-12-15', op: 'done' }), 'stale_period', '매주 항목에 일 기간키');
  eq(good(s.api('dashboard')).checks[w.id].manual.status, '완료');

  // 인자 오류
  err(s.api('check', { itemId: a.id, periodKey: pk, op: 'toggle' }), 'bad_request');
  err(s.api('check', { itemId: a.id, periodKey: '2026-12-15', op: 'done' }), 'bad_request');
  err(s.api('check', { itemId: 'no-such-item', periodKey: pk, op: 'done' }), 'not_found');
  err(s.api('check', { itemId: 'bad id!', periodKey: pk, op: 'done' }), 'bad_request');
  good(s.api('itemDelete', { id: items[2].id }));
  err(s.api('check', { itemId: items[2].id, periodKey: pk, op: 'done' }), 'not_found', '삭제된 항목');
});

test('자동 결과가 써져도 직접 표시는 그대로(직접이 이김)', () => {
  const s = ready();
  const a = itemsOf(s)[1];
  const pk = 'D2026-12-15';
  good(s.api('check', { itemId: a.id, periodKey: pk, op: 'reject' }));
  const row = s.rows('체크').find((r) => r['항목id'] === a.id);
  const manualBefore = [row['직접상태'], row['직접시각']];
  // 실행기가 자동 칸만 씀(시트 직접 수정으로 흉내)
  s.writeDirect('체크', row._row, { '자동상태': '완료', '자동진행도': '10/10', '자동메모': '자동 확인', '자동시각': '2026-12-15 11:50:00' });
  const after = s.rows('체크').find((r) => r._row === row._row);
  eq([after['직접상태'], after['직접시각']], manualBefore);
  const c = good(s.api('dashboard')).checks[a.id];
  eq(c.manual.status, '안 함', '보이는 상태는 직접 표시');
  eq(c.auto.status, '완료');
  // 화면 조작은 자동 칸을 바꾸지 않음
  good(s.api('check', { itemId: a.id, periodKey: pk, op: 'approve' }));
  const after2 = s.rows('체크').find((r) => r._row === row._row);
  eq([after2['자동상태'], after2['자동진행도'], after2['자동메모'], after2['자동시각']], ['완료', '10/10', '자동 확인', '2026-12-15 11:50:00']);
  eq(after2['직접상태'], '완료');
});

test('stale_period와 초기화 뒤 10분 유예', () => {
  const s = ready({ now: kst('2026-12-15T06:05:00') });
  const items = itemsOf(s);
  const a = items[0];
  const w = items.find((i) => i.cycle === '매주');
  // 06:05: 직전 게임일 체크 받아줌
  good(s.api('check', { itemId: a.id, periodKey: 'D2026-12-14', op: 'done' }));
  eq(s.rows('체크').at(-1)['기간키'], 'D2026-12-14');
  eq(good(s.api('dashboard')).checks[a.id], undefined, '대시보드는 새 기간만');
  good(s.api('check', { itemId: a.id, periodKey: 'D2026-12-15', op: 'done' }));
  err(s.api('check', { itemId: a.id, periodKey: 'D2026-12-13', op: 'done' }), 'stale_period', '이틀 전');
  err(s.api('check', { itemId: a.id, periodKey: 'D2026-12-16', op: 'done' }), 'stale_period', '앞날');
  // 06:10 정각까지 받음, 06:10:01부터 거절
  s.clock.now = kst('2026-12-15T06:10:00');
  good(s.api('check', { itemId: a.id, periodKey: 'D2026-12-14', op: 'undo' }));
  s.clock.now = kst('2026-12-15T06:10:01');
  err(s.api('check', { itemId: a.id, periodKey: 'D2026-12-14', op: 'done' }), 'stale_period');
  // 05:59: 아직 전날이 현재 기간
  s.clock.now = kst('2026-12-15T05:59:00');
  good(s.api('check', { itemId: a.id, periodKey: 'D2026-12-14', op: 'done' }));
  err(s.api('check', { itemId: a.id, periodKey: 'D2026-12-15', op: 'done' }), 'stale_period');
  // 매주: 월 06:05에는 지난주 받음, 06:11에는 거절. 화요일 06:05에는 지난주 거절
  s.clock.now = kst('2026-12-21T06:05:00');
  good(s.api('check', { itemId: w.id, periodKey: 'W2026-12-14', op: 'done' }));
  good(s.api('check', { itemId: w.id, periodKey: 'W2026-12-21', op: 'done' }));
  s.clock.now = kst('2026-12-21T06:11:00');
  err(s.api('check', { itemId: w.id, periodKey: 'W2026-12-14', op: 'done' }), 'stale_period');
  s.clock.now = kst('2026-12-22T06:05:00');
  err(s.api('check', { itemId: w.id, periodKey: 'W2026-12-14', op: 'done' }), 'stale_period');
});

test('itemSave: 새 항목·같은 주기 수정·주기 변경', () => {
  const s = ready();
  const r1 = good(s.api('itemSave', { item: { title: '새 매일', desc: '설명', cycle: '매일', kind: '직접', autoKey: '' } })).item;
  eq(r1.order, 6);
  eq(r1.cycle, '매일');
  ok(/^[0-9a-f-]{36}$/.test(r1.id));
  let items = itemsOf(s);
  eq(items.map((i) => i.title).indexOf('새 매일'), 6, '매일 맨 끝(매주보다 앞)');
  const r2 = good(s.api('itemSave', { item: { title: '새 매주', desc: '', cycle: '매주', kind: '자동', autoKey: 'growth:raid' } })).item;
  eq(r2.order, 3);
  eq(itemsOf(s).at(-1).id, r2.id);

  // 같은 주기 수정 → 순서 유지
  const target = itemsOf(s)[2];
  const r3 = good(s.api('itemSave', { item: { id: target.id, title: '고친 제목', desc: '고친 설명', cycle: '매일', kind: '자동', autoKey: 'barter:tracy_fine' } })).item;
  eq(r3.order, target.order);
  eq(itemsOf(s)[2].title, '고친 제목');
  eq(s.rows('항목').length, 11, '줄이 늘지 않음');

  // 주기 변경 → 새 주기 맨 끝
  const moving = itemsOf(s)[1];
  const r4 = good(s.api('itemSave', { item: { id: moving.id, title: moving.title, desc: moving.desc, cycle: '매주', kind: '자동', autoKey: moving.autoKey } })).item;
  eq(r4.cycle, '매주');
  eq(r4.order, 4);
  items = itemsOf(s);
  eq(items.at(-1).id, moving.id);
  eq(items.filter((i) => i.cycle === '매일').length, 6);

  // 직접 항목은 자동키를 비움
  const r5 = good(s.api('itemSave', { item: { title: '손노동', cycle: '매일', kind: '직접', autoKey: 'mission:daily' } })).item;
  eq(r5.autoKey, '');
  eq(r5.desc, '');

  // 글자 정리: 앞뒤 공백·제어 문자
  const r6 = good(s.api('itemSave', { item: { title: '  탭\t있는\n제목  ', cycle: '매일', kind: '직접' } })).item;
  eq(r6.title, '탭 있는 제목');

  // 인자 오류
  const base = { title: 't', desc: '', cycle: '매일', kind: '직접', autoKey: '' };
  err(s.api('itemSave', {}), 'bad_request', 'item 없음');
  err(s.api('itemSave', { item: { ...base, title: '   ' } }), 'bad_request', '빈 제목');
  err(s.api('itemSave', { item: { ...base, title: 'x'.repeat(101) } }), 'bad_request', '긴 제목');
  err(s.api('itemSave', { item: { ...base, desc: 'x'.repeat(201) } }), 'bad_request', '긴 설명');
  err(s.api('itemSave', { item: { ...base, cycle: '매월' } }), 'bad_request', '주기');
  err(s.api('itemSave', { item: { ...base, kind: '반자동' } }), 'bad_request', '구분');
  err(s.api('itemSave', { item: { ...base, kind: '자동', autoKey: 'foo:bar' } }), 'bad_request', '자동키');
  err(s.api('itemSave', { item: { ...base, title: 5 } }), 'bad_request', '제목 숫자');
  err(s.api('itemSave', { item: { ...base, id: 'no-such-id' } }), 'not_found');
  err(s.api('itemSave', { item: { ...base, id: 'bad id!' } }), 'bad_request');
});

test('itemDelete / itemRestore: 숨겼다가 같은 자리로', () => {
  const s = ready();
  const before = itemsOf(s);
  const victim = before[3];
  good(s.api('itemDelete', { id: victim.id }));
  const mid = itemsOf(s);
  eq(mid.length, 8);
  ok(!mid.some((i) => i.id === victim.id));
  ok(s.rows('항목').find((r) => r.id === victim.id)['삭제됨'].startsWith('2026-12-15 12:00'));
  good(s.api('itemDelete', { id: victim.id }), '두 번 지워도 됨');
  // 지운 동안 새 항목은 삭제된 것보다도 뒤 순서
  const added = good(s.api('itemSave', { item: { title: '추가', cycle: '매일', kind: '직접' } })).item;
  eq(added.order, 6);
  const restored = good(s.api('itemRestore', { id: victim.id })).item;
  eq(restored.order, victim.order);
  const after = itemsOf(s);
  eq(after.slice(0, 6).map((i) => i.id), before.slice(0, 6).map((i) => i.id), '원래 자리');
  eq(after[6].id, added.id);
  eq(s.rows('항목').find((r) => r.id === victim.id)['삭제됨'], '');
  good(s.api('itemRestore', { id: victim.id }), '두 번 되돌려도 됨');
  err(s.api('itemDelete', { id: 'nope-nope' }), 'not_found');
  err(s.api('itemRestore', { id: 'nope-nope' }), 'not_found');
  err(s.api('itemDelete', {}), 'bad_request');
  // 삭제된 항목은 수정 불가
  good(s.api('itemDelete', { id: victim.id }));
  err(s.api('itemSave', { item: { id: victim.id, title: 'x', cycle: '매일', kind: '직접' } }), 'not_found');
});

test('itemReorder: 목록 순서대로, 없는 항목은 뒤로', () => {
  const s = ready();
  const items = itemsOf(s);
  const daily = items.filter((i) => i.cycle === '매일');
  const weekly = items.filter((i) => i.cycle === '매주');
  good(s.api('itemReorder', { cycle: '매일', ids: [daily[5].id, daily[0].id, weekly[0].id, 'unknown-id'] }));
  const after = itemsOf(s);
  eq(after.filter((i) => i.cycle === '매일').map((i) => i.id), [daily[5], daily[0], daily[1], daily[2], daily[3], daily[4]].map((i) => i.id));
  eq(after.filter((i) => i.cycle === '매일').map((i) => i.order), [0, 1, 2, 3, 4, 5]);
  eq(after.filter((i) => i.cycle === '매주').map((i) => [i.id, i.order]), weekly.map((i) => [i.id, i.order]), '다른 주기는 그대로');
  // 위/아래 한 칸 이동(화면 버튼과 같은 사용)
  const cur = after.filter((i) => i.cycle === '매주').map((i) => i.id);
  good(s.api('itemReorder', { cycle: '매주', ids: [cur[1], cur[0], cur[2]] }));
  eq(itemsOf(s).filter((i) => i.cycle === '매주').map((i) => i.id), [cur[1], cur[0], cur[2]]);
  err(s.api('itemReorder', { cycle: '매일', ids: 'x' }), 'bad_request');
  err(s.api('itemReorder', { cycle: '매월', ids: [] }), 'bad_request');
  err(s.api('itemReorder', { cycle: '매일', ids: [1, 2] }), 'bad_request');
});

test('command: id로 한 번만, 점호·수거는 대기 중이면 그걸 돌려줌, 500자', () => {
  const s = ready();
  const c1 = good(s.api('command', { id: 'cmd-0001', kind: '노동', text: '노동 시작', source: '버튼' })).command;
  eq(c1, { id: 'cmd-0001', text: '노동 시작', kind: '노동', source: '버튼', status: '대기', result: '', progress: '',
    createdAt: s.clock.now, startedAt: null, endedAt: null });
  const again = good(s.api('command', { id: 'cmd-0001', kind: '노동', text: '노동 시작', source: '버튼' })).command;
  eq(again, c1);
  eq(s.rows('명령').length, 1);
  // 노동은 대기 중이어도 따로 쌓임
  good(s.api('command', { id: 'cmd-0002', kind: '노동', text: '노동 시작', source: '버튼' }));
  eq(s.rows('명령').length, 2);
  // 점호 중복 방지
  s.clock.now += 1000;
  const p1 = good(s.api('command', { id: 'roll-0001', kind: '점호', text: '', source: '버튼' })).command;
  eq(p1.text, '점호', '빈 글이면 종류 이름');
  const p2 = good(s.api('command', { id: 'roll-0002', kind: '점호', text: '점호', source: '버튼' })).command;
  eq(p2.id, 'roll-0001');
  eq(s.rows('명령').length, 3);
  // 수거도 같음
  const g1 = good(s.api('command', { id: 'coll-0001', kind: '수거', text: '가공품 수거', source: '버튼' })).command;
  eq(good(s.api('command', { id: 'coll-0002', kind: '수거', text: '가공품 수거', source: '명령창' })).command.id, g1.id);
  // 점호를 취소하면 새 점호를 받음
  const cancelled = good(s.api('commandCancel', { id: 'roll-0001' })).command;
  eq(cancelled.status, '취소');
  eq(cancelled.endedAt, s.clock.now);
  eq(good(s.api('command', { id: 'roll-0003', kind: '점호', text: '', source: '버튼' })).command.id, 'roll-0003');
  // 진행 중인 점호는 막지 않음(대기만 막음)
  s.writeDirect('명령', s.rows('명령').find((r) => r.id === 'roll-0003')._row, { '상태': '진행' });
  eq(good(s.api('command', { id: 'roll-0004', kind: '점호', text: '', source: '자동' })).command.status, '대기');

  // 500자
  eq(good(s.api('command', { id: 'long-0001', kind: '자유', text: '가'.repeat(500), source: '명령창' })).command.text.length, 500);
  err(s.api('command', { id: 'long-0002', kind: '자유', text: '가'.repeat(501), source: '명령창' }), 'bad_request');
  eq(good(s.api('command', { id: 'nl-00001', kind: '자유', text: '  첫 줄\r\n둘째 줄  ', source: '명령창' })).command.text, '첫 줄\n둘째 줄');
  err(s.api('command', { id: 'empty-001', kind: '자유', text: '   ', source: '명령창' }), 'bad_request', '빈 자유 명령');
  err(s.api('command', { id: 'kind-0001', kind: '해킹', text: 'x', source: '명령창' }), 'bad_request');
  err(s.api('command', { id: 'src-00001', kind: '자유', text: 'x', source: '몰래' }), 'bad_request');
  err(s.api('command', { id: 'short', kind: '자유', text: 'x', source: '명령창' }), 'bad_request', '짧은 id');
  err(s.api('command', { id: 'bad id 123', kind: '자유', text: 'x', source: '명령창' }), 'bad_request');
  err(s.api('command', { id: 'num-00001', kind: '자유', text: 5, source: '명령창' }), 'bad_request');
  // [눌렀어요](팝업확인): 대기 중이면 하나만
  const k1 = good(s.api('command', { id: 'pop-00001', kind: '팝업확인', text: '', source: '버튼' })).command;
  eq([k1.kind, k1.text, k1.status], ['팝업확인', '팝업확인', '대기']);
  eq(good(s.api('command', { id: 'pop-00002', kind: '팝업확인', text: '팝업확인', source: '버튼' })).command.id, 'pop-00001');
});

test('commandCancel: 대기일 때만', () => {
  const s = ready();
  good(s.api('command', { id: 'cmd-1111', kind: '채집', text: '통나무 100개 캐와', source: '버튼' }));
  good(s.api('command', { id: 'cmd-2222', kind: '노동', text: '노동', source: '버튼' }));
  const row = s.rows('명령').find((r) => r.id === 'cmd-2222')._row;
  s.writeDirect('명령', row, { '상태': '진행', '시작시각': '2026-12-15 12:00:30', '진행도': '3/30' });
  const c = good(s.api('commandCancel', { id: 'cmd-2222' })).command;
  eq(c.status, '진행');
  eq(c.progress, '3/30');
  eq(c.startedAt, kst('2026-12-15T12:00:30'));
  eq(c.endedAt, null);
  eq(good(s.api('commandCancel', { id: 'cmd-1111' })).command.status, '취소');
  eq(good(s.api('commandCancel', { id: 'cmd-1111' })).command.status, '취소', '두 번째도 그대로');
  err(s.api('commandCancel', { id: 'cmd-9999' }), 'not_found');
  err(s.api('commandCancel', {}), 'bad_request');
});

test('dashboard.commands: 최근 30개, 만든시각 오름차순, 줄이 모자라면 늘림', () => {
  const s = ready();
  const sh = s.sheet('명령');
  sh.maxRows = 5; // 줄 수가 작은 시트에서도 붙이기 되는지
  sh.vals.length = 5;
  sh.fmts.length = 5;
  for (let i = 0; i < 35; i++) {
    s.clock.now += 1000;
    good(s.api('command', { id: 'many-' + String(i).padStart(4, '0'), kind: '자유', text: '명령 ' + i, source: '명령창' }));
  }
  const list = good(s.api('dashboard')).commands;
  eq(list.length, 30);
  eq(list[0].text, '명령 5');
  eq(list.at(-1).text, '명령 34');
  ok(list.every((c, i) => i === 0 || list[i - 1].createdAt <= c.createdAt));
  ok(sh.maxRows >= 36);
});

test('명령 7일 정리: 하루 한 번', () => {
  const s = ready({ now: kst('2026-12-15T12:00:00') });
  const t = (ms) => s.ctx.kstText_(ms);
  const now = s.clock.now;
  s.appendDirect('명령', { id: 'old-ended', '내용': 'a', '종류': '자유', '출처': '명령창', '상태': '완료', '만든시각': t(now - 10 * DAY), '끝난시각': t(now - 8 * DAY) });
  s.appendDirect('명령', { id: 'old-waiting', '내용': 'b', '종류': '자유', '출처': '명령창', '상태': '대기', '만든시각': t(now - 8 * DAY) });
  s.appendDirect('명령', { id: 'recent-end', '내용': 'c', '종류': '자유', '출처': '명령창', '상태': '완료', '만든시각': t(now - 10 * DAY), '끝난시각': t(now - 6 * DAY) });
  s.appendDirect('명령', { id: 'fresh', '내용': 'd', '종류': '자유', '출처': '명령창', '상태': '대기', '만든시각': t(now - DAY) });
  s.appendDirect('명령', { id: 'old-ended2', '내용': 'e', '종류': '자유', '출처': '명령창', '상태': '실패', '만든시각': t(now - 9 * DAY), '끝난시각': t(now - 7 * DAY - 1000) });
  s.appendDirect('명령', { id: 'edge-7d', '내용': 'f', '종류': '자유', '출처': '명령창', '상태': '완료', '만든시각': t(now - 7 * DAY), '끝난시각': t(now - 7 * DAY) });
  eq(s.state.props.get('CMD_CLEANUP_DAY'), undefined);
  good(s.api('dashboard'));
  eq(s.rows('명령').length, 6, 'dashboard는 지우지 않음');
  good(s.api('command', { id: 'new-0001', kind: '자유', text: '새 명령', source: '명령창' }));
  eq(s.rows('명령').map((r) => r.id), ['recent-end', 'fresh', 'edge-7d', 'new-0001']);
  eq(s.state.props.get('CMD_CLEANUP_DAY'), 'D2026-12-15');
  // 같은 게임일에는 다시 안 지움
  s.appendDirect('명령', { id: 'old-again', '내용': 'g', '종류': '자유', '출처': '명령창', '상태': '완료', '만든시각': t(now - 20 * DAY), '끝난시각': t(now - 20 * DAY) });
  good(s.api('command', { id: 'new-0002', kind: '자유', text: '또', source: '명령창' }));
  ok(s.rows('명령').some((r) => r.id === 'old-again'));
  // 다음 게임일(06:00 뒤)에 지움
  s.clock.now = kst('2026-12-16T06:00:01');
  good(s.api('command', { id: 'new-0003', kind: '자유', text: '다음 날', source: '명령창' }));
  ok(!s.rows('명령').some((r) => r.id === 'old-again'));
  ok(!s.rows('명령').some((r) => r.id === 'edge-7d'), '7일 넘음');
  eq(s.state.props.get('CMD_CLEANUP_DAY'), 'D2026-12-16');
});

test('명령 정리: 줄이 꽉 찬 시트에서 모두 지워도 오류 없음', () => {
  const s = ready();
  const t = (ms) => s.ctx.kstText_(ms);
  const sh = s.sheet('명령');
  s.appendDirect('명령', { id: 'old-1', '상태': '완료', '만든시각': t(s.clock.now - 30 * DAY) });
  s.appendDirect('명령', { id: 'old-2', '상태': '완료', '만든시각': t(s.clock.now - 30 * DAY) });
  sh.maxRows = 3;
  sh.vals.length = 3;
  sh.fmts.length = 3;
  good(s.api('command', { id: 'new-0001', kind: '자유', text: 'x', source: '명령창' }));
  eq(s.rows('명령').map((r) => r.id), ['new-0001']);
});

test('settingsSave: 아는 키만, 숫자 변환, https만', () => {
  const s = ready();
  const r = good(s.api('settingsSave', { settings: { popupLimitMin: '40', remoteName: '  원격 앱 ', malcolmGold: 8000.4, hacker: 'x', modelChat: 'opus' } })).settings;
  eq(r.popupLimitMin, 40);
  eq(r.remoteName, '원격 앱');
  eq(r.malcolmGold, 8000);
  eq(r.modelChat, 'opus');
  eq(r.rollCallAlertHour, 22, '안 보낸 키는 그대로');
  ok(!('hacker' in r));
  ok(!s.rows('설정').some((x) => x['키'] === 'hacker'), '모르는 키는 시트에도 안 씀');
  eq(s.rows('설정').find((x) => x['키'] === 'popupLimitMin')['값'], '40', '시트에는 글자로');
  eq(s.rows('설정').length, 37);
  eq(good(s.api('dashboard')).settings.popupLimitMin, 40);
  // 레벨업 먼저 할 스킬: 글자 그대로, 빈 글은 안 됨('없음'으로 끔)
  // 고르는 설정(노동 방식·첫 화면 칸): 정해진 값만
  eq(good(s.api('settingsSave', { settings: { laborPlan: '전체', homeTasks: '보임' } })).settings.laborPlan, '전체');
  eq(good(s.api('dashboard')).settings.homeTasks, '보임');
  const bad = s.api('settingsSave', { settings: { laborPlan: '윗단계' } });
  eq(bad.error, 'bad_request');
  ok(/노동 방식/.test(bad.message), bad.message);
  eq(good(s.api('settingsSave', { settings: { laborPlan: '아랫단계', homeTasks: '숨김' } })).settings.laborPlan, '아랫단계');
  eq(good(s.api('settingsSave', { settings: { laborLevelFirst: '경갑 제작' } })).settings.laborLevelFirst, '경갑 제작');
  eq(good(s.api('settingsSave', { settings: { laborLevelFirst: '없음' } })).settings.laborLevelFirst, '없음');
  eq(s.api('settingsSave', { settings: { laborLevelFirst: '' } }).error, 'bad_request');
  // 사다 주세요 상점표: 이름 | 상점 | 가격(골드), 상점이나 가격 하나는 있어야
  eq(good(s.api('settingsSave', { settings: { buyShops: [{ name: '셀러리', shop: '던바튼 식료품점', price: 120 }, { name: '생강', shop: '', price: 80 }, { name: '식용유', shop: '식료품점' }] } })).settings.buyShops,
    [{ name: '셀러리', shop: '던바튼 식료품점', price: 120 }, { name: '생강', shop: '', price: 80 }, { name: '식용유', shop: '식료품점', price: null }]);
  ok(/사다 주세요 상점표 1번째 줄/.test(s.api('settingsSave', { settings: { buyShops: [{ name: '셀러리' }] } }).message), '상점·가격 둘 다 없으면 안 됨');
  eq(s.api('settingsSave', { settings: { buyShops: [{ name: '셀러리', shop: 'x'.repeat(41) }] } }).error, 'bad_request');

  const okUrl = good(s.api('settingsSave', { settings: { remoteUrl: 'https://example.com/remote?a=1' } })).settings;
  eq(okUrl.remoteUrl, 'https://example.com/remote?a=1');
  for (const bad of ['http://example.com', 'javascript:alert(1)', 'HTTPS://EXAMPLE.COM', 'https://', 'https://a b', ' ', 'ftp://x']) {
    err(s.api('settingsSave', { settings: { remoteUrl: bad } }), 'bad_request', 'remoteUrl ' + bad);
  }
  eq(good(s.api('dashboard')).settings.remoteUrl, 'https://example.com/remote?a=1');

  // 하나라도 틀리면 아무것도 저장 안 함
  err(s.api('settingsSave', { settings: { popupLimitMin: 30, rollCallAlertHour: 24 } }), 'bad_request');
  eq(good(s.api('dashboard')).settings.popupLimitMin, 40);
  err(s.api('settingsSave', { settings: { tracyHideLimit: 'abc' } }), 'bad_request');
  err(s.api('settingsSave', { settings: { tracyHideLimit: '' } }), 'bad_request');
  err(s.api('settingsSave', { settings: { tracyHideLimit: -1 } }), 'bad_request');
  err(s.api('settingsSave', { settings: { remoteName: '' } }), 'bad_request');
  err(s.api('settingsSave', { settings: { modelLabor: 'sonnet; rm -rf /' } }), 'bad_request');
  err(s.api('settingsSave', { settings: 'x' }), 'bad_request');
  err(s.api('settingsSave', {}), 'bad_request');
  good(s.api('settingsSave', { settings: {} }), '빈 객체는 그대로');

  // 시트에서 키가 지워졌으면 저장 때 새 줄(설명 포함)
  const row = s.rows('설정').find((x) => x['키'] === 'connorQty')._row;
  s.sheet('설정').deleteRows(row, 1);
  eq(good(s.api('dashboard')).settings.connorQty, 30, '없는 키는 기본값');
  eq(good(s.api('settingsSave', { settings: { connorQty: 25 } })).settings.connorQty, 25);
  const added = s.rows('설정').find((x) => x['키'] === 'connorQty');
  eq(added['값'], '25');
  ok(added['설명'].length > 0);
  // 시트를 손으로 잘못 고치면 기본값
  s.writeDirect('설정', s.rows('설정').find((x) => x['키'] === 'popupLimitMin')._row, { '값': '많이' });
  s.writeDirect('설정', s.rows('설정').find((x) => x['키'] === 'remoteUrl')._row, { '값': 'http://insecure' });
  const d = good(s.api('dashboard')).settings;
  eq(d.popupLimitMin, 60);
  eq(d.remoteUrl, 'https://remotedesktop.google.com/access');
});

test('settingsSave: 노동 기준 목록(제작표·기본 재료·후반 재료·레벨업 표)', () => {
  const s = ready();
  const r = good(s.api('settingsSave', { settings: {
    laborRecipes: [
      { name: ' 야채볶음 ', how: '요리', makes: 1, inputs: [{ name: '감자', qty: 8 }, { name: '양파', qty: '3' }] },
      { name: '농어', how: '낚시' },
      { name: '라이트 크로스보우S', how: '제작', variant: 2, makes: 1, inputs: [] },
    ],
    laborBase: [{ name: '통나무', min: 20 }, { name: '양털', min: 10, max: 15 }],
    laborLate: [{ name: '특급 목재', target: 30 }],
    laborLevel: [{ skill: '요리', how: '요리', name: '야채볶음', count: 2 }],
  } })).settings;
  eq(r.laborRecipes, [
    { name: '야채볶음', how: '요리', makes: 1, variant: null, inputs: [{ name: '감자', qty: 8 }, { name: '양파', qty: 3 }] },
    { name: '농어', how: '낚시', makes: 1, variant: null, inputs: [] },
    { name: '라이트 크로스보우S', how: '제작', makes: 1, variant: 2, inputs: [] },
  ]);
  eq(r.laborBase, [{ name: '통나무', min: 20, max: 40 }, { name: '양털', min: 10, max: 15 }], '최대 기본값은 최소의 2배');
  eq(r.laborLate, [{ name: '특급 목재', target: 30 }]);
  eq(r.laborLevel, [{ skill: '요리', how: '요리', name: '야채볶음', variant: null, count: 2 }]);
  eq(good(s.api('dashboard')).settings.laborBase, r.laborBase, '시트에서 다시 읽어도 같음');
  ok(s.rows('설정').find((x) => x['키'] === 'laborBase')['값'].startsWith('[{'), '시트에는 JSON 글자');
  // JSON 글자로 보내도 됨
  eq(good(s.api('settingsSave', { settings: { laborLate: '[{"name":"상급 목재","target":5}]' } })).settings.laborLate, [{ name: '상급 목재', target: 5 }]);
  // 줄 번호를 알려 주는 한국어 안내
  eq(s.api('settingsSave', { settings: { laborRecipes: [{ name: 'a', how: '요리' }, { name: 'b', how: '굽기' }] } }).message,
    '교환 물품 제작표 2번째 줄: 방법은 요리/제작/가공/채집/낚시/직접 중 하나예요.');
  eq(s.api('settingsSave', { settings: { laborBase: [{ name: '통나무', min: 20, max: 10 }] } }).message, '기본 재료 보유량 1번째 줄: 최대는 최소보다 작을 수 없어요.');
  eq(s.api('settingsSave', { settings: { laborLate: [{ name: 'a', target: 1 }, { name: 'a', target: 2 }] } }).message, '후반 재료 목표 2번째 줄: a이(가) 두 번 있어요.');
  eq(s.api('settingsSave', { settings: { laborLevel: [{ skill: '요리', how: '직접', name: 'x' }] } }).message, '레벨업 표 1번째 줄: 방법은 요리/제작/가공/채집/낚시 중 하나예요.');
  err(s.api('settingsSave', { settings: { laborRecipes: [{ name: 'a', how: '요리', inputs: Array.from({ length: 11 }, () => ({ name: 'x', qty: 1 })) }] } }), 'bad_request');
  err(s.api('settingsSave', { settings: { laborBase: [{ name: 'x'.repeat(41), min: 1 }] } }), 'bad_request');
  err(s.api('settingsSave', { settings: { laborLevel: [{ skill: '요리', how: '요리', name: 'x', count: 21 }] } }), 'bad_request');
  // 잘못된 저장은 아무것도 안 바꿈
  eq(good(s.api('dashboard')).settings.laborLate, [{ name: '상급 목재', target: 5 }]);
  // 시트에 망가진 글자가 있으면 기본값
  s.writeDirect('설정', s.rows('설정').find((x) => x['키'] === 'laborLate')._row, { '값': '[{망가짐' });
  eq(good(s.api('dashboard')).settings.laborLate, []);
});

test('settingsSave: 목표(계속 만들 것)·유지 수', () => {
  const s = ready();
  const r = good(s.api('settingsSave', { settings: { laborTargets: [{ name: ' 리소토 ', keep: '7' }, { name: '비약', keep: 0 }] } })).settings;
  eq(r.laborTargets, [{ name: '리소토', keep: 7 }, { name: '비약', keep: 0 }], '0이면 안 만듦');
  eq(good(s.api('dashboard')).settings.laborTargets, r.laborTargets, '시트에서 다시 읽어도 같음');
  eq(s.api('settingsSave', { settings: { laborTargets: [{ name: 'a', keep: 1 }, { name: 'a', keep: 2 }] } }).message, '목표(계속 만들 것) 2번째 줄: a이(가) 두 번 있어요.');
  eq(s.api('settingsSave', { settings: { laborTargets: [{ name: 'a', keep: -1 }] } }).message, '목표(계속 만들 것) 1번째 줄 유지 수은(는) 0~100000 사이 정수예요.');
  err(s.api('settingsSave', { settings: { laborTargets: Array.from({ length: 11 }, (_, i) => ({ name: 'x' + i, keep: 1 })) } }), 'bad_request');
  eq(good(s.api('settingsSave', { settings: { laborTargets: [] } })).settings.laborTargets, [], '비우면 목표 없음');
});

test('settingsSave: 오류 안내는 한국어 이름으로(영어 키 없음), 상한도 검사', () => {
  const s = ready();
  const defs = JSON.parse(JSON.stringify(s.ctx.settingDefs_()));
  const keys = defs.map((d) => d.key);
  const before = JSON.stringify(good(s.api('dashboard')).settings);
  const noKey = (res, what) => {
    err(res, 'bad_request', what);
    for (const k of keys) ok(!res.message.includes(k), `${what}: 안내에 영어 키(${k})가 들어감 → ${res.message}`);
    ok(/[가-힣]/.test(res.message), what + ': 한국어 안내');
    ok(!/\n/.test(res.message), what + ': 한 줄');
  };
  for (const d of defs) {
    ok(typeof d.label === 'string' && /[가-힣]/.test(d.label) && !d.label.includes(d.key), d.key + ': 한국어 label 필요');
    const bad = (v, what) => {
      const res = s.api('settingsSave', { settings: { [d.key]: v } });
      noKey(res, `${d.key} ${what}`);
      ok(res.message.includes(d.label), `${d.key} ${what}: 안내에 '${d.label}'이 들어가야 함 → ${res.message}`);
      return res;
    };
    if (d.type === 'int') {
      bad('abc', '숫자 아님');
      bad('', '빈 값');
      bad(d.min - 1, '하한 아래');
      const over = bad(d.max + 1, '상한 위');
      ok(over.message.includes(d.min + '~' + d.max), d.key + ': 범위를 알려 줌 → ' + over.message);
      good(s.api('settingsSave', { settings: { [d.key]: d.max } }), d.key + ' 상한 값은 됨');
      good(s.api('settingsSave', { settings: { [d.key]: d.def } }));
    } else if (d.type === 'json') {
      bad('', '빈 값');
      bad('{', 'JSON 아님');
      bad({ a: 1 }, '목록 아님');
      bad(['배열'], '줄이 객체 아님');
      bad([{ name: '' }], '이름 빈 값');
      bad(Array.from({ length: d.max + 1 }, () => ({})), '너무 많음');
      good(s.api('settingsSave', { settings: { [d.key]: [] } }));
      good(s.api('settingsSave', { settings: { [d.key]: d.def } }));
    } else {
      bad('', '빈 값');
      bad('   ', '공백뿐');
      bad('x'.repeat(d.max + 1), '너무 긺');
      bad(['배열'], '글자 아님');
      if (d.type === 'url') bad('http://example.com', 'https 아님');
      if (d.type === 'model') bad('sonnet; rm -rf /', '모델 형식');
    }
  }
  eq(JSON.stringify(good(s.api('settingsSave', { settings: {} })).settings), before, '잘못된 저장 뒤에도 값은 그대로');
  // 리뷰에서 본 실제 토스트 문구
  eq(s.api('settingsSave', { settings: { remoteName: '' } }).message, '원격 화면 앱 이름 칸이 비어 있어요.');
  eq(s.api('settingsSave', { settings: { tracyHideLimit: 1001 } }).message, '트레이시 생가죽 하루 횟수 값은 0~1000 사이여야 해요.');
  eq(s.api('settingsSave', { settings: { remoteUrl: 'http://x' } }).message, '원격 화면 링크는 https://로 시작해야 해요.');
  noKey(s.api('settingsSave', { settings: 'x' }), 'settings 형식');
});

test('pairStart / pairClaim: 일회용, 5분, 토큰 없이', () => {
  const s = ready();
  const p = good(s.api('pairStart'));
  eq(p.code.length, 8);
  ok([...p.code].every((ch) => ALPHABET.includes(ch)));
  eq(p.expiresAt, s.clock.now + 300000);
  err(s.call({ action: 'pairStart' }), 'forbidden', 'pairStart는 토큰 필요');
  // 토큰 없이 받기
  const claim = good(s.call({ action: 'pairClaim', code: p.code }));
  eq(claim.token, SECRET);
  eq(Object.keys(claim).sort(), ['ms', 'ok', 'token']);
  err(s.call({ action: 'pairClaim', code: p.code }), 'not_found', '두 번째는 안 됨');
  // 소문자·공백·하이픈 섞여도 됨
  const p2 = good(s.api('pairStart'));
  eq(good(s.call({ action: 'pairClaim', code: ' ' + p2.code.slice(0, 4).toLowerCase() + '-' + p2.code.slice(4) + ' ' })).token, SECRET);
  // 만료
  const p3 = good(s.api('pairStart'));
  s.clock.now += 299000;
  const p4 = good(s.api('pairStart'));
  s.clock.now += 2000;
  err(s.call({ action: 'pairClaim', code: p3.code }), 'not_found', '5분 지남');
  eq(good(s.call({ action: 'pairClaim', code: p4.code })).token, SECRET, '아직 안 지난 코드');
  // 형식이 이상해도 실패로만
  err(s.call({ action: 'pairClaim' }), 'not_found');
  err(s.call({ action: 'pairClaim', code: 12345678 }), 'not_found');
  // 코드는 시트에 남지 않음
  ok(s.state.ss.getSheets().every((sh) => sh.vals.every((row) => row.every((v) => v !== p.code))));
  // 무작위성 대충 확인
  const many = new Set();
  for (let i = 0; i < 300; i++) many.add(good(s.api('pairStart')).code);
  ok(many.size >= 299, '코드가 거의 겹치지 않음');
  const counts = {};
  for (const c of many) for (const ch of c) counts[ch] = (counts[ch] || 0) + 1;
  eq(Object.keys(counts).length, 31, '31글자 모두 나옴');
});

test('pairClaim: 10분에 20번 넘게 틀리면 rate_limited', () => {
  const s = ready();
  const valid = good(s.api('pairStart')).code;
  const wrong = valid === 'AAAAAAAA' ? 'BBBBBBBB' : 'AAAAAAAA';
  for (let i = 1; i <= 20; i++) err(s.call({ action: 'pairClaim', code: wrong }), 'not_found', i + '번째 실패');
  err(s.call({ action: 'pairClaim', code: wrong }), 'rate_limited', '21번째');
  err(s.call({ action: 'pairClaim', code: valid }), 'rate_limited', '막힌 동안은 맞는 코드도 거절');
  // 10분 창이 지나면 풀림(코드는 5분이라 새로 발급)
  s.clock.now += 10 * MIN + 1000;
  const fresh = good(s.api('pairStart')).code;
  eq(good(s.call({ action: 'pairClaim', code: fresh })).token, SECRET);
  // 성공은 실패 횟수에 안 셈, 창 안에서 19번 실패 + 성공 + 1번 실패 → 아직 not_found
  for (let i = 0; i < 19; i++) err(s.call({ action: 'pairClaim', code: wrong }), 'not_found');
  const f2 = good(s.api('pairStart')).code;
  good(s.call({ action: 'pairClaim', code: f2 }));
  err(s.call({ action: 'pairClaim', code: wrong }), 'not_found', '20번째 실패');
  err(s.call({ action: 'pairClaim', code: wrong }), 'rate_limited', '21번째 실패');
});

test('pairClaim: rate_limited 상태에서는 잠금을 잡지 않음', () => {
  const s = ready();
  const valid = good(s.api('pairStart')).code;
  const wrong = valid === 'AAAAAAAA' ? 'BBBBBBBB' : 'AAAAAAAA';
  // 막히기 전에는 잠금 안에서 처리(코드 한 번만 쓰기·실패 횟수 세기)
  let before = s.state.lockTries;
  err(s.call({ action: 'pairClaim', code: wrong }), 'not_found', '1번째 실패');
  eq(s.state.lockTries, before + 1, '막히기 전에는 잠금을 잡음');
  for (let i = 2; i <= 20; i++) err(s.call({ action: 'pairClaim', code: wrong }), 'not_found', i + '번째 실패');
  err(s.call({ action: 'pairClaim', code: wrong }), 'rate_limited', '21번째(이때 막힘)');
  // 이미 막힌 뒤로는 잠금을 잡으려 하지도 않는다
  before = s.state.lockTries;
  for (let i = 0; i < 50; i++) err(s.call({ action: 'pairClaim', code: wrong }), 'rate_limited', '막힌 뒤 ' + i);
  err(s.call({ action: 'pairClaim', code: valid }), 'rate_limited', '맞는 코드도 거절');
  eq(s.state.lockTries, before, '막힌 동안 pairClaim은 잠금을 한 번도 안 잡음');
  eq(s.state.lockHeld, false);
  // 다른 요청이 잠금을 쥐고 있어도 busy가 아니라 rate_limited로 바로 끝남(기다리지 않음)
  s.state.lockBusy = true;
  err(s.call({ action: 'pairClaim', code: valid }), 'rate_limited', '잠금이 바빠도 바로 rate_limited');
  s.state.lockBusy = false;
  // 막힌 동안에도 토큰 있는 화면 쓰기는 그대로 됨
  good(s.api('command', { id: 'rate-0001', kind: '자유', text: 'x', source: '명령창' }));
  // 실패 기록이 망가져 있으면 막지 않음(잠금 안 검사로 넘어감)
  s.state.cache.set('pair_fail', { v: '망가진 값', exp: s.clock.now + 600000 });
  err(s.call({ action: 'pairClaim', code: wrong }), 'not_found', '망가진 기록은 새로 셈');
  // 10분이 지나면 다시 잠금 안에서 처리
  s.clock.now += 10 * MIN + 1000;
  const fresh = good(s.api('pairStart')).code;
  eq(good(s.call({ action: 'pairClaim', code: fresh })).token, SECRET);
});

test("'3/5'·날짜 모양 글자·수식 모양 글자도 글자 그대로 저장", () => {
  const s = ready();
  // 가짜 시트가 정말로 자동 변환을 흉내 내는지 먼저 확인(테스트가 의미 있는지)
  const probe = s.state.ss.insertSheet('검사');
  probe.getRange(1, 1, 1, 3).setValues([['3/5', '2026-12-15', '12']]);
  ok(probe.vals[0][0] instanceof Date && probe.vals[0][1] instanceof Date && probe.vals[0][2] === 12, '일반 형식이면 바뀜');

  const it = good(s.api('itemSave', { item: { title: '3/5', desc: '2026-12-15 10:00', cycle: '매일', kind: '직접' } })).item;
  eq([it.title, it.desc], ['3/5', '2026-12-15 10:00']);
  const raw = s.rows('항목').find((r) => r.id === it.id);
  eq([raw['제목'], raw['설명'], raw['순서']], ['3/5', '2026-12-15 10:00', '6'], '시트 칸도 글자');
  const back = byTitle(s, '3/5');
  eq(back.desc, '2026-12-15 10:00');
  const c = good(s.api('command', { id: 'text-0001', kind: '자유', text: '12', source: '명령창' })).command;
  eq(c.text, '12');
  eq(s.rows('명령').find((r) => r.id === 'text-0001')['내용'], '12');
  // 수식처럼 보이는 글자
  const f = good(s.api('itemSave', { item: { title: '=IMPORTDATA("https://x")', cycle: '매일', kind: '직접' } })).item;
  eq(f.title, '=IMPORTDATA("https://x")');
  eq(byTitle(s, '=IMPORTDATA("https://x")').id, f.id);
  ok(s.state.ss.getSheets().every((sh) => sh.vals.every((row) => row.every((v) => typeof v !== 'string' || !v.startsWith(FORMULA_MARK)))), '수식으로 들어간 칸 없음');
  // 자동진행도 '3/5'(실행기가 글자 형식으로 썼다고 가정)
  const a = itemsOf(s)[0];
  s.appendDirect('체크', { '항목id': a.id, '기간키': 'D2026-12-15', '자동상태': '검수 필요', '자동진행도': '3/5', '자동메모': '', '자동시각': '2026-12-15 11:00:00' });
  good(s.api('check', { itemId: a.id, periodKey: 'D2026-12-15', op: 'approve' }));
  eq(good(s.api('dashboard')).checks[a.id].auto.progress, '3/5');
  eq(s.rows('체크').find((r) => r['항목id'] === a.id)['자동진행도'], '3/5', '화면 조작 뒤에도 글자 그대로');
  // 모든 칸이 글자(서버가 쓴 칸)
  for (const name of ['항목', '체크', '명령', '설정', 'PC상태']) {
    ok(s.sheet(name).vals.every((row) => row.every((v) => v === undefined || typeof v === 'string')), name + ' 칸은 모두 글자');
  }
});

test('busy: 잠금을 못 잡으면 쓰기는 busy, 읽기는 됨. 오류 뒤에도 잠금이 풀림', () => {
  const s = ready();
  s.state.lockBusy = true;
  err(s.api('command', { id: 'busy-0001', kind: '자유', text: 'x', source: '명령창' }), 'busy');
  err(s.call({ action: 'pairClaim', code: 'ABCDEFGH' }), 'busy');
  good(s.api('dashboard'));
  s.state.lockBusy = false;
  err(s.api('itemDelete', { id: 'nope-nope' }), 'not_found');
  eq(s.state.lockHeld, false, '오류가 나도 잠금 해제');
  good(s.api('command', { id: 'busy-0002', kind: '자유', text: 'x', source: '명령창' }));
  eq(s.state.lockHeld, false);
});

test('server_error: 예외 내용·스택은 응답에 안 나감', () => {
  const s = ready();
  const leak = 'SHEETID' + 'Z'.repeat(30);
  s.ctx.listItems_ = () => { throw new Error('비밀 ' + leak + ' at line 3'); };
  const res = s.api('dashboard');
  err(res, 'server_error');
  ok(!JSON.stringify(res).includes(leak));
  ok(!JSON.stringify(res).includes('at line'));
  eq(Object.keys(res).sort(), ['error', 'message', 'ms', 'ok']);
  ok(s.state.logs.some((l) => l.includes('처리 중 예외')));
  ok(s.state.logs.every((l) => !l.includes(leak)), '실행 기록에서도 긴 ID 모양은 가림');
});

// ---------------------------------------------------------------------------
// 2단계: 실행기 요청·점호 판정
// ---------------------------------------------------------------------------

const RID = 'runner-aaaa1111';
const st = (o = {}) => ({ gameRunning: true, connector: '정상', currentCmdId: '', progress: '', popupMinutes: null, lastError: '', ...o });
const sync = (s, claim, status = {}, extra = {}) => good(s.api('runnerSync', { runnerId: RID, startedAt: kst('2026-12-15T08:00:00'), status: st(status), claim, ...extra }));
const addCmd = (s, id, kind, text = '') => good(s.api('command', { id, kind, text, source: '버튼' })).command;
const cmdRow = (s, id) => s.rows('명령').find((r) => r['id'] === id);
const pcVal = (s, k) => s.rows('PC상태').find((r) => r['키'] === k)['값'];
const autoOf = (s, title, key) => {
  const it = byTitle(s, title);
  const r = s.rows('체크').find((x) => x['항목id'] === it.id && x['기간키'] === key);
  return r ? { status: r['자동상태'], progress: r['자동진행도'], memo: r['자동메모'] } : null;
};
/** 점호 자료 만들기: 재료는 { logs, hide, fine, plus, gold } */
const rc = (at, m, extra = {}) => ({
  at,
  daily: [{ title: '에린에 돌아왔습니다', cur: 1, goal: 1, done: true }, { title: '오늘도 던전 한 바퀴', cur: 0, goal: 3, done: false }],
  weekly: [{ title: '베테랑 모험가', cur: 400, goal: 400, done: true }],
  growth: [{ target: '어비스', dayType: 'Weekly', unlocked: true, done: false, remaining: 3 },
    { target: '레이드', dayType: 'Weekly', unlocked: true, done: true, remaining: 0 }],
  items: m ? { '통나무': m.logs, '생가죽': m.hide, '상급 생가죽': m.fine, '상급 생가죽+': m.plus, '최상급 통나무': 18 } : null,
  gold: m ? m.gold : null,
  bag: { cur: 1680, max: 2070 },
  alteringDone: 2,
  ...extra,
});
const result = (s, id, rollCall, status = '완료') => good(s.api('runnerResult', { id, status, result: '점호 끝', rollCall }));
/** 어제 마지막 기록을 재료 탭에 넣어 둔다 */
const yesterday = (s, at, m) => s.appendDirect('재료', { '시각': at, '게임일': 'D2026-12-14', '통나무': String(m.logs), '생가죽': String(m.hide),
  '상급 생가죽': String(m.fine), '상급 생가죽+': String(m.plus), '골드': String(m.gold) });
const BASE = { logs: 500, hide: 0, fine: 11, plus: 20, gold: 4883084 };

test('runnerSync: 상태 기록, 놀 때만 다음 지시를 순서대로 가져감', () => {
  const s = ready();
  let r = sync(s, true);
  eq(r.command, null);
  eq(r.settings.modelRollCall, 'haiku');
  eq(pcVal(s, '마지막보고'), '2026-12-15 12:00:00');
  eq(pcVal(s, '게임실행'), 'true');
  eq(pcVal(s, '커넥터상태'), '정상');
  eq(pcVal(s, '실행기id'), RID);
  eq(pcVal(s, '실행기시작'), '2026-12-15 08:00:00');

  addCmd(s, 'cmd-labor-1', '노동', '경갑 30개');
  s.clock.now += 1000;
  addCmd(s, 'cmd-roll-01', '점호');
  s.clock.now += 1000;
  addCmd(s, 'cmd-free-01', '자유', '통나무 100개 캐와');
  s.clock.now += 1000;
  addCmd(s, 'cmd-home-01', '퇴근');
  // 바쁠 때(claim=false)는 안 가져감
  eq(sync(s, false, { currentCmdId: 'cmd-xxxx-1', progress: '경갑 3/30' }).command, null);
  eq(pcVal(s, '현재작업id'), 'cmd-xxxx-1');
  eq(pcVal(s, '진행도'), '경갑 3/30');
  // 퇴근이 들어오면서 대기 중이던 노동은 취소됨
  eq(cmdRow(s, 'cmd-labor-1')['상태'], '취소');
  eq(cmdRow(s, 'cmd-labor-1')['결과'], '퇴근으로 취소됐어요.');
  eq(sync(s, false).stopWaiting, true, '퇴근 대기 중');
  addCmd(s, 'cmd-labor-2', '노동');
  s.clock.now += 1000;
  addCmd(s, 'cmd-popk-01', '팝업확인'); // [눌렀어요]는 퇴근처럼 먼저(팝업 대기 중인 노동을 바로 이어가게)
  const order = [];
  for (let i = 0; i < 5; i++) {
    const c = sync(s, true).command;
    order.push(c.kind);
    eq(c.status, '진행');
    eq(pcVal(s, '현재작업id'), c.id);
    good(s.api('runnerResult', { id: c.id, status: '실패', result: '아직 준비 중이에요' }));
    eq(pcVal(s, '현재작업id'), '');
  }
  eq(order, ['퇴근', '팝업확인', '점호', '자유', '노동']);
  eq(sync(s, true).command, null);
  eq(sync(s, false).stopWaiting, false);
  eq(cmdRow(s, 'cmd-roll-01')['상태'], '실패');
  eq(cmdRow(s, 'cmd-roll-01')['결과'], '아직 준비 중이에요');
  ok(cmdRow(s, 'cmd-roll-01')['끝난시각']);
});

test('runnerSync: 결과 없이 다시 놀면 진행 중이던 지시는 실패 처리, 형식 검사', () => {
  const s = ready();
  addCmd(s, 'cmd-roll-01', '점호');
  eq(sync(s, true).command.id, 'cmd-roll-01');
  eq(sync(s, true).command, null);
  eq(cmdRow(s, 'cmd-roll-01')['상태'], '실패');
  ok(cmdRow(s, 'cmd-roll-01')['결과'].includes('결과를 보내지 못했어요'));
  // 늦게 온 결과는 상태를 안 바꿈
  good(s.api('runnerResult', { id: 'cmd-roll-01', status: '완료', result: '늦음' }));
  eq(cmdRow(s, 'cmd-roll-01')['상태'], '실패');
  err(s.api('runnerSync', { runnerId: 'x y', status: st(), claim: true }), 'bad_request');
  err(s.api('runnerSync', { status: st(), claim: true }), 'bad_request');
  err(s.api('runnerResult', { id: 'cmd-roll-01', status: '대기' }), 'bad_request');
  err(s.api('runnerResult', { id: 'cmd-roll-01', status: '완료', rollCall: 'x' }), 'bad_request');
  // 이상한 상태 값은 알 수 없음으로, 긴 글은 잘라서
  sync(s, false, { connector: '해킹', gameRunning: 'yes', lastError: 'e'.repeat(500), progress: 'p'.repeat(200) });
  eq(pcVal(s, '커넥터상태'), '알 수 없음');
  eq(pcVal(s, '게임실행'), '');
  eq(pcVal(s, '마지막오류').length, 200);
  eq(pcVal(s, '진행도').length, 60);
});

test('runnerSync: 노동은 holding으로 붙잡은 채 다른 지시를 먼저, 노동·명령창엔 메모를 줌', () => {
  const s = ready();
  good(s.api('runnerMemo', { id: 'cmd-labor-1', memos: ['경갑 장갑Z +298', '  ', '경갑 장갑Z +298', 'x'.repeat(300)] }));
  eq(s.rows('메모').map((r) => r['내용'].length), [11, 200]);
  addCmd(s, 'cmd-labor-1', '노동');
  const labor = sync(s, true);
  eq(labor.command.id, 'cmd-labor-1');
  eq(labor.memos, ['경갑 장갑Z +298', 'x'.repeat(200)]);
  addCmd(s, 'cmd-roll-01', '점호');
  // 노동을 붙잡은 채 다음 지시를 가져가면 노동은 그대로 진행
  const roll = sync(s, true, {}, { holding: ['cmd-labor-1'] });
  eq(roll.command.id, 'cmd-roll-01');
  eq(roll.memos, null);
  eq(cmdRow(s, 'cmd-labor-1')['상태'], '진행');
  result(s, 'cmd-roll-01', null);
  eq(sync(s, true, {}, { holding: ['cmd-labor-1'] }).command, null);
  eq(pcVal(s, '현재작업id'), 'cmd-labor-1');
  // 붙잡지 않으면 실패로 닫힘
  eq(sync(s, true).command, null);
  eq(cmdRow(s, 'cmd-labor-1')['상태'], '실패');
  // 사용 칸을 채운(합친) 메모는 다시 안 줌
  s.writeDirect('메모', 2, { '사용': '2026-12-16' });
  addCmd(s, 'cmd-free-01', '자유', '가방 무게 알려줘');
  eq(sync(s, true).memos, ['x'.repeat(200)]);
});

test('runnerWorkshop: 공방표 줄을 적고(같은 종류·이름은 고침) want면 전체를 돌려줌', () => {
  const s = ready();
  const empty = good(s.api('runnerWorkshop', { want: true }));
  eq([empty.saved, empty.rows], [0, []], '탭이 없어도 빈 표');
  const a = good(s.api('runnerWorkshop', { rows: [
    { kind: '가공 재료', name: '강철괴', value: '철괴 3 → 3개 · 기본값(확인 전)' },
    { kind: '가공 시설', name: '강철괴', value: '금속 가공 시설' },
    { kind: '시설 칸', name: '금속 가공 시설', value: '8칸' },
    { kind: '모르는 종류', name: 'x', value: 'y' },
    { kind: '가공 시간', name: '  ', value: '1초' },
    { kind: '가공 재료', name: '강철괴', value: '철괴 3 + 숯 1 → 3개 · 가방 차이로 확인' },
    'x',
  ] }));
  eq([a.saved, a.rows], [3, null], '같은 종류·이름은 마지막 값 하나, 이상한 줄은 버림');
  eq(s.rows('공방표').map((r) => [r['종류'], r['이름'], r['값']]), [
    ['가공 재료', '강철괴', '철괴 3 + 숯 1 → 3개 · 가방 차이로 확인'], ['가공 시설', '강철괴', '금속 가공 시설'], ['시설 칸', '금속 가공 시설', '8칸'],
  ]);
  ok(s.rows('공방표').every((r) => /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}/.test(r['시각'])), '시각');
  const b = good(s.api('runnerWorkshop', { rows: [{ kind: '시설 칸', name: '금속 가공 시설', value: '8칸' }, { kind: '시설 칸', name: '옷감 가공 시설', value: '7칸\n' }, { kind: '가공 시간', name: '상급 옷감+', value: 'x'.repeat(300) }], want: true }));
  eq(b.saved, 2, '같은 값은 안 씀');
  eq(s.rows('공방표').length, 5);
  eq(b.rows.map((r) => [r.kind, r.name, r.value.length]), [['가공 재료', '강철괴', 27], ['가공 시설', '강철괴', 8], ['시설 칸', '금속 가공 시설', 2], ['시설 칸', '옷감 가공 시설', 2], ['가공 시간', '상급 옷감+', 200]]);
  ok(typeof b.rows[0].at === 'string' && b.rows[0].at.length > 0);
  err(s.call({ token: 'wrong', action: 'runnerWorkshop', rows: [] }), 'forbidden');
});

test('runnerPoll: 대기 지시가 생겼는지만 가볍게 (퇴근 > 대기 > 없음)', () => {
  const s = ready();
  const poll = () => { const r = good(s.api('runnerPoll', {})); return { waiting: r.waiting, stopWaiting: r.stopWaiting }; };
  eq(poll(), { waiting: false, stopWaiting: false }, '캐시 없음 → 시트로 셈');
  addCmd(s, 'cmd-roll-01', '점호');
  eq(poll(), { waiting: true, stopWaiting: false });
  addCmd(s, 'cmd-stop-01', '퇴근');
  addCmd(s, 'cmd-coll-01', '수거');
  eq(poll(), { waiting: true, stopWaiting: true }, '퇴근 표시는 다른 지시로 안 내려감');
  eq(sync(s, true).command.id, 'cmd-stop-01');
  eq(poll(), { waiting: true, stopWaiting: false }, 'runnerSync가 시트로 다시 맞춤');
  result(s, 'cmd-stop-01', null);
  eq(sync(s, true).command.id, 'cmd-roll-01');
  result(s, 'cmd-roll-01', null);
  eq(sync(s, true).command.id, 'cmd-coll-01');
  eq(poll(), { waiting: false, stopWaiting: false });
});

test('runnerPoll appActive: 대시보드를 읽거나 지시를 넣으면 2분 동안 앱 열림', () => {
  const s = ready();
  const active = () => good(s.api('runnerPoll', {})).appActive;
  eq(active(), false, '처음엔 닫힘');
  good(s.api('dashboard'));
  eq(active(), true, '대시보드를 읽으면 열림');
  s.clock.now += 119_000;
  eq(active(), true, '2분 안');
  s.clock.now += 2_000;
  eq(active(), false, '2분 지나면 닫힘');
  addCmd(s, 'cmd-roll-09', '점호');
  eq(active(), true, '지시를 넣어도 열림');
});

test('runnerWork: 실행기 작업분 재료 차이를 기준값 탭에, 판정에서 뺌', () => {
  const s = ready();
  const snap = (logs, hide, gold) => ({ items: { '통나무': logs, '생가죽': hide, '상급 생가죽': 11, '상급 생가죽+': 20 }, gold });
  let w = good(s.api('runnerWork', { id: 'cmd-gath-01', kind: '채집', startedAt: kst('2026-12-15T11:00:00'), endedAt: kst('2026-12-15T11:20:00'), before: snap(500, 0, 1000), after: snap(600, 0, 1000) }));
  eq(w.recorded, true);
  eq(w.delta, { logs: 100, hide: 0, fine: 0, plus: 0, gold: 0 });
  const row = s.rows('기준값')[0];
  eq([row['기준종류'], row['기간키'], row['종류'], row['통나무'], row['골드'], row['명령id'], row['시작시각'], row['끝시각']],
    ['작업', 'D2026-12-15', '채집', '100', '0', 'cmd-gath-01', '2026-12-15 11:00:00', '2026-12-15 11:20:00']);
  // 차이가 없으면 안 남김, 한쪽이라도 못 읽었으면 안 남김
  eq(good(s.api('runnerWork', { id: 'cmd-gath-02', kind: '노동', before: snap(1, 1, 1), after: snap(1, 1, 1) })).recorded, false);
  eq(good(s.api('runnerWork', { id: 'cmd-gath-03', kind: '노동', before: snap(1, 1, 1), after: { items: null, gold: 5 } })).recorded, false);
  eq(s.rows('기준값').length, 1);
  // 어제 기록 500 → 지금 590: 채집 +100은 빼고 트레이시 생가죽 10회로 판정
  yesterday(s, '2026-12-14 23:00:00', BASE);
  good(s.api('runnerResult', { id: 'cmd-none-1', status: '완료', result: '', rollCall: rc(kst('2026-12-15T12:00:00'), { ...BASE, logs: 590, hide: 10 }) }));
  eq(autoOf(s, '트레이시 · 생가죽 교환', 'D2026-12-15').status, '완료');
});

test('runnerWork change·cur: 실행기 명령이 바꾼 양만 빼고, 묶음 끝 재료로 바로 판정', () => {
  const s = ready();
  yesterday(s, '2026-12-14 23:00:00', BASE);
  const now = s.clock.now;
  // 경갑 레벨업 가공이 생가죽 10개를 씀(실행기 작업분) + 직접 트레이시 생가죽 10회(+10)·말콤 30개(+30, −7,500)
  // → 가방 생가죽 0 + 40 − 10 = 30. 작업분 −10을 빼야 트레이시 10회·말콤으로 나뉜다.
  const cur = { items: { '통나무': 777, '생가죽': 30, '상급 생가죽': 11, '상급 생가죽+': 20 }, gold: BASE.gold - 7500 };
  const w = good(s.api('runnerWork', { id: 'cmd-labor-9', kind: '노동', startedAt: now - 600000, endedAt: now, change: { items: { '생가죽': -10, '가죽': 5 }, gold: 0 }, cur }));
  eq(w.recorded, true);
  eq(w.delta, { logs: 0, hide: -10, fine: 0, plus: 0, gold: 0 });
  ok(w.judged >= 4, String(w.judged));
  eq([autoOf(s, '트레이시 · 생가죽 교환', 'D2026-12-15').progress, autoOf(s, '말콤 · 생가죽 구매', 'D2026-12-15').status], ['10/10', '완료']);
  // 작업분이 없으면(실행기가 생가죽을 안 썼다고 보면) 같은 가방은 말콤 30 + 트레이시 0으로 보임
  const s2 = ready();
  yesterday(s2, '2026-12-14 23:00:00', BASE);
  const w2 = good(s2.api('runnerWork', { id: 'cmd-labor-9', kind: '노동', startedAt: now - 600000, endedAt: now, change: { items: { '가죽': 5 }, gold: 0 }, cur }));
  eq(w2.recorded, false, '판정 재료가 안 바뀌면 작업분 줄은 안 남김');
  eq(autoOf(s2, '트레이시 · 생가죽 교환', 'D2026-12-15').progress, '0/10');
  // 미션도 같이 오면 바로 판정, cur·missions가 없으면 판정 안 함
  const w3 = good(s2.api('runnerWork', { id: 'cmd-labor-9', kind: '노동', startedAt: now - 1000, endedAt: now, change: { items: {}, gold: 0 },
    missions: { daily: [{ title: 'A', cur: 1, goal: 1, done: true }], weekly: null, growth: null } }));
  ok(w3.judged >= 1, String(w3.judged));
  eq(autoOf(s2, '일일 미션', 'D2026-12-15'), { status: '완료', progress: '1/1', memo: '' });
  eq(good(s2.api('runnerWork', { id: 'cmd-labor-9', kind: '노동', change: { items: {}, gold: 0 } })).judged, 0);
});

test('미션: 초기화 뒤에도 지난 기간 목록 그대로면 판정 안 함(게임을 다시 켜야 새 미션)', () => {
  const s = ready();
  const old = [{ title: '에린에 돌아왔습니다', cur: 1, goal: 1, done: true }, { title: '꼬르륵', cur: 2, goal: 2, done: true }];
  const fresh = [{ title: '오늘도 던전 한 바퀴', cur: 0, goal: 3, done: false }, { title: '꼬르륵', cur: 0, goal: 2, done: false }];
  const roll = (iso, daily) => {
    s.clock.now = kst(iso);
    good(s.api('runnerResult', { id: 'cmd-none-1', status: '완료', result: '', rollCall: rc(kst(iso), null, { daily, weekly: null, growth: null }) }));
  };
  roll('2026-12-15T05:40:00', old); // 초기화 전: 어제 기간(D2026-12-14) 다 함
  eq(autoOf(s, '일일 미션', 'D2026-12-14').status, '완료');
  roll('2026-12-15T06:41:00', old); // 초기화 뒤인데 어제 목록 그대로 → 완료로 찍지 않음
  eq(autoOf(s, '일일 미션', 'D2026-12-15'), { status: '안 함', progress: '', memo: '초기화 전 미션이 그대로 보여요 · 게임을 다시 켜야 새 미션이 보여요' });
  roll('2026-12-15T08:42:00', old);
  eq(autoOf(s, '일일 미션', 'D2026-12-15').status, '안 함', '다시 켜기 전까지 계속');
  roll('2026-12-15T11:41:00', fresh); // 게임을 다시 켬: 새 목록
  eq(autoOf(s, '일일 미션', 'D2026-12-15').progress, '0/2');
  ok(pcVal(s, '일일미션서명').startsWith('D2026-12-15|'), pcVal(s, '일일미션서명'));
  roll('2026-12-15T20:00:00', fresh.map((m) => ({ ...m, cur: m.goal, done: true })));
  eq(autoOf(s, '일일 미션', 'D2026-12-15').status, '완료');
});

test('command: 노동이 켜져 있으면 [노동]·[교환]은 대기열에 안 넣고 바로 끝냄(실행기가 응답 중일 때만), wake는 한 번', () => {
  const s = ready();
  addCmd(s, 'cmd-labor-1', '노동');
  eq(sync(s, true).command.id, 'cmd-labor-1');
  s.clock.now += 60_000;
  const c = addCmd(s, 'cmd-labor-2', '노동');
  eq(c.status, '완료');
  eq(c.result, '이미 노동 중이에요. 쉬는 중이면 지금 바로 다시 봐요.');
  eq([c.startedAt, c.endedAt], [s.clock.now, s.clock.now]);
  const p = good(s.api('runnerPoll', {}));
  eq([p.waiting, p.wake], [false, true], '대기 표시 없이 깨우기만');
  eq(good(s.api('runnerPoll', {})).wake, false, '깨우기는 한 번만');
  const prep = addCmd(s, 'cmd-prep-01', '준비');
  eq(prep.status, '완료');
  ok(prep.result.startsWith('이미 노동 중이에요'));
  eq(good(s.api('runnerPoll', {})).wake, true);
  eq(cmdRow(s, 'cmd-labor-1')['상태'], '진행', '하던 노동은 그대로');
  eq(sync(s, true, {}, { holding: ['cmd-labor-1'] }).command, null, '실행기가 가져갈 것 없음');
  // 실행기가 3분 넘게 응답이 없으면 대기열에(다시 켜지면 새로 시작)
  s.clock.now += 3 * 60_000 + 1000;
  eq(addCmd(s, 'cmd-labor-3', '노동').status, '대기');
  eq(good(s.api('runnerPoll', {})).wake, false);

  // 교환 준비 중: [교환]은 바로 끝냄, [노동]은 실행기가 노동으로 바꿔야 해서 대기열에
  const s2 = ready();
  addCmd(s2, 'cmd-prep-01', '준비');
  sync(s2, true);
  eq(addCmd(s2, 'cmd-prep-02', '준비').result, '이미 교환 준비 중이에요. 쉬는 중이면 지금 바로 다시 봐요.');
  eq(addCmd(s2, 'cmd-labor-1', '노동').status, '대기');
  // 야근을 거는 중: 바로 끝내되 깨우지 않음
  const s3 = ready();
  addCmd(s3, 'cmd-night-1', '야근');
  sync(s3, true);
  const n = addCmd(s3, 'cmd-labor-1', '노동');
  eq([n.status, n.result], ['완료', '야근을 거는 중이에요. 끝난 뒤에 다시 눌러 주세요.']);
  eq(good(s3.api('runnerPoll', {})).wake, false);
  // 노동이 꺼져 있으면 그대로 대기
  const s4 = ready();
  sync(s4, false);
  eq(addCmd(s4, 'cmd-labor-1', '노동').status, '대기');
});

test('노동상태: runnerSync·runnerProgress가 보낸 실행·쉼·팝업을 dashboard pc.labor로(보낸 때만 바꿈, 틀리면 null)', () => {
  const s = ready();
  const pcOf = () => good(s.api('dashboard')).pc;
  eq(pcOf().labor, null);
  const until = kst('2026-12-15T12:30:00');
  sync(s, false, { labor: { mode: '노동', state: '쉼', until, why: '12:51 금속 가공 시설 들를 때까지\n' } });
  eq(pcOf().labor, { mode: '노동', state: '쉼', until, why: '12:51 금속 가공 시설 들를 때까지' });
  addCmd(s, 'cmd-labor-1', '노동');
  const c = sync(s, true).command;
  eq(pcOf().labor.state, '쉼', '보내지 않으면 그대로');
  good(s.api('runnerProgress', { id: c.id, progress: '초파리 채집', labor: { mode: '노동', state: '실행', until: null, why: '' }, planNow: '초파리 채집', planNext: '나무 진액 채집' }));
  let pc = pcOf();
  eq([pc.labor, pc.planNow, pc.planNext, pc.progress], [{ mode: '노동', state: '실행', until: null, why: '' }, '초파리 채집', '나무 진액 채집', '초파리 채집']);
  good(s.api('runnerProgress', { id: c.id, progress: '팝업 대기' }));
  pc = pcOf();
  eq([pc.labor.state, pc.planNow], ['실행', '초파리 채집'], '진행도만 보내면 나머지는 그대로');
  sync(s, false, { labor: { mode: '노동', state: '팝업', until: 'x', why: 3 } });
  eq(pcOf().labor, { mode: '노동', state: '팝업', until: null, why: '' });
  sync(s, false, { labor: { mode: '해킹', state: '실행' } });
  eq(pcOf().labor, null, '틀린 값은 null');
  sync(s, false, { labor: { mode: '야근', state: '실행', until: null, why: 'w'.repeat(100) } });
  eq(pcOf().labor.why.length, 60);
  sync(s, false, { labor: null });
  eq(pcOf().labor, null, '노동이 꺼지면 지움');
});

test('직접넣기: runnerSync가 보낸 큰 묶음을 dashboard pc.handPut으로(틀린 줄은 버리고, 빈 목록이면 지움)', () => {
  const s = ready();
  eq(good(s.api('dashboard')).pc.handPut, []);
  const row = { name: '목재', makes: 50, n: 3, raw: '통나무', have: 463, free: 7, due: true };
  sync(s, false, { handPut: [row, { ...row, n: 0 }, { name: '목재' }, '목재', { ...row, name: '옷감\n', have: -1, due: 'x' }] });
  eq(good(s.api('dashboard')).pc.handPut, [row, { ...row, name: '옷감', have: 0, due: false }]);
  sync(s, false, {});
  eq(good(s.api('dashboard')).pc.handPut.length, 2, '안 보내면 그대로');
  sync(s, false, { handPut: [] });
  eq(good(s.api('dashboard')).pc.handPut, []);
});

test('가공템: runnerSync가 보낸 개수·오늘 늘어난 수를 dashboard pc.stock으로(틀린 줄은 버리고, 안 보내면 그대로)', () => {
  const s = ready();
  eq(good(s.api('dashboard')).pc.stock, null);
  const at = kst('2026-12-15T12:00:00');
  sync(s, false, { stock: { at, bagPct: 41.4, items: [{ name: '목재', qty: 47, today: 12 }, { name: '', qty: 1 }, '철괴', { name: '철괴\n', qty: -3, today: 'x' }], notes: ['거미줄: 도구가 없어서 못 캐요', '', 3] } });
  const want = { at, bagPct: 41, items: [{ name: '목재', qty: 47, today: 12 }, { name: '철괴', qty: 0, today: 0 }], notes: ['거미줄: 도구가 없어서 못 캐요'] };
  eq(good(s.api('dashboard')).pc.stock, want);
  sync(s, false, {});
  eq(good(s.api('dashboard')).pc.stock, want, '안 보내면 그대로');
  sync(s, false, { stock: '이상한 값' });
  eq(good(s.api('dashboard')).pc.stock, want, '틀린 값이면 그대로');
});

test('runnerProgress / runnerEnqueueAuto', () => {
  const s = ready();
  addCmd(s, 'cmd-roll-01', '점호');
  const c = sync(s, true).command;
  good(s.api('runnerProgress', { id: c.id, progress: '읽는 중 3/8' }));
  eq(cmdRow(s, c.id)['진행도'], '읽는 중 3/8');
  eq(pcVal(s, '진행도'), '읽는 중 3/8');
  // 점호가 진행 중이면 자동 점호는 안 넣음
  eq(good(s.api('runnerEnqueueAuto', { id: 'auto-0001' })).added, false);
  result(s, c.id, null);
  const a = good(s.api('runnerEnqueueAuto', { id: 'auto-0002' }));
  eq(a.added, true);
  eq(a.command.source, '자동');
  eq(a.command.kind, '점호');
  eq(good(s.api('runnerEnqueueAuto', { id: 'auto-0003' })).added, false);
  eq(good(s.api('runnerEnqueueAuto', { id: 'auto-0002' })).command.id, 'auto-0002');
});

test('점호: 재료 기록·미션·성장 가이드, 직접 표시는 그대로', () => {
  const s = ready();
  yesterday(s, '2026-12-15 05:40:10', BASE);
  // 사람이 '안 함'으로 직접 표시해 둔 항목
  good(s.api('check', { itemId: byTitle(s, '레이드').id, periodKey: 'W2026-12-14', op: 'reject' }));
  addCmd(s, 'cmd-roll-01', '점호');
  const c = sync(s, true).command;
  const r = result(s, c.id, rc(kst('2026-12-15T11:59:40'), { ...BASE }));
  eq(r.applied.ok, true);
  eq(r.applied.baseline, '05:40 기록');
  eq(r.command.status, '완료');
  eq(pcVal(s, '마지막점호성공'), '2026-12-15 11:59:40');
  eq(pcVal(s, '마지막점호'), '2026-12-15 12:00:00');
  const mats = s.rows('재료');
  const last = mats[mats.length - 1];
  eq([last['시각'], last['게임일'], last['통나무'], last['상급 생가죽+'], last['골드'], last['가방무게'], last['가공완료'], last['명령id']],
    ['2026-12-15 11:59:40', 'D2026-12-15', '500', '20', '4883084', '1680', '2', 'cmd-roll-01']);
  eq(autoOf(s, '일일 미션', 'D2026-12-15'), { status: '안 함', progress: '1/2', memo: '남은 미션: 오늘도 던전 한 바퀴 0/3' });
  eq(autoOf(s, '주간 미션', 'W2026-12-14'), { status: '완료', progress: '1/1', memo: '' });
  eq(autoOf(s, '어비스', 'W2026-12-14'), { status: '안 함', progress: '남은 3회', memo: '' });
  eq(autoOf(s, '레이드', 'W2026-12-14').status, '완료');
  const d = good(s.api('dashboard'));
  const raid = d.checks[byTitle(s, '레이드').id];
  eq(raid.manual.status, '안 함', '직접 표시는 자동이 못 바꿈');
  eq(raid.auto.status, '완료');
  eq(d.materials.logs, 500);
  eq(d.pc.lastRollCallOk, kst('2026-12-15T11:59:40'));
  // 아무것도 안 바뀌었으면 교환·구매는 '안 함' 0/한도
  eq(autoOf(s, '트레이시 · 생가죽 교환', 'D2026-12-15').progress, '0/10');
  eq(autoOf(s, '말콤 · 생가죽 구매', 'D2026-12-15').status, '안 함');
  // 기준값 탭에 오늘 기준이 남음
  const b = s.rows('기준값');
  eq(b.length, 1);
  eq([b[0]['기준종류'], b[0]['기간키'], b[0]['종류'], b[0]['통나무']], ['하루', 'D2026-12-15', '05:40 기록', '500']);
});

test('점호 판정: 다 하면 완료, 일부는 진행도, 한도 초과·이상한 차이는 검수 필요', () => {
  const day = (m, opts = {}) => {
    const s = ready();
    yesterday(s, opts.baseAt || '2026-12-14 23:10:00', opts.base || BASE);
    if (opts.manual) good(s.api('check', { itemId: byTitle(s, opts.manual).id, periodKey: 'D2026-12-15', op: 'done' }));
    const r = good(s.api('runnerResult', { id: 'cmd-none-1', status: '완료', result: '', rollCall: rc(kst('2026-12-15T11:00:00'), m) }));
    const g = (t) => autoOf(s, t, 'D2026-12-15');
    return { s, r, hide: g('트레이시 · 생가죽 교환'), fine: g('트레이시 · 상급 생가죽 교환'), mal: g('말콤 · 생가죽 구매'), con: g('코너 · 상급 생가죽+ 구매') };
  };
  // 전부 다 함: 통나무 −(10×1 + 10×10)=−110, 생가죽 +10+30, 상급 +10, 상급+ +30, 골드 −25,500
  let x = day({ logs: 390, hide: 40, fine: 21, plus: 50, gold: BASE.gold - 25500 });
  eq(x.r.applied.baseline, '어제 마지막 확인');
  eq([x.hide.status, x.hide.progress], ['완료', '10/10']);
  eq([x.fine.status, x.fine.progress], ['완료', '10/10']);
  eq([x.mal.status, x.mal.progress], ['완료', '30/30']);
  eq([x.con.status, x.con.progress], ['완료', '30/30']);
  ok(x.mal.memo.includes('어제 마지막 확인'), x.mal.memo);
  // 골드가 허용 오차(5,000) 안에서 달라도 완료, 넘으면 검수 필요
  eq(day({ logs: 390, hide: 40, fine: 21, plus: 50, gold: BASE.gold - 25500 + 4000 }).mal.status, '완료');
  x = day({ logs: 390, hide: 40, fine: 21, plus: 50, gold: BASE.gold + 60000 });
  eq([x.mal.status, x.con.status], ['검수 필요', '검수 필요']);
  ok(x.mal.memo.includes('골드'), x.mal.memo);
  eq(x.hide.status, '완료', '골드는 트레이시와 무관');
  // 일부만: 트레이시 생가죽 4회, 상급 2회
  x = day({ logs: 500 - 4 - 20, hide: 4, fine: 13, plus: 20, gold: BASE.gold });
  eq([x.hide.status, x.hide.progress], ['안 함', '4/10']);
  eq([x.fine.status, x.fine.progress], ['안 함', '2/10']);
  eq([x.mal.status, x.con.status], ['안 함', '안 함']);
  // 통나무는 판정에 안 씀(노동이 캐고 씀): 늘어도 트레이시·말콤은 받은 생가죽으로
  x = day({ logs: 600, hide: 0, fine: 13, plus: 20, gold: BASE.gold });
  eq([x.hide.status, x.hide.progress], ['안 함', '0/10']);
  eq([x.mal.status, x.mal.progress], ['안 함', '0/30']);
  eq([x.fine.status, x.fine.progress], ['안 함', '2/10']);
  x = day({ logs: 777, hide: 40, fine: 21, plus: 50, gold: BASE.gold - 25500 });
  eq([x.hide.status, x.fine.status, x.mal.status, x.con.status], ['완료', '완료', '완료', '완료'], '통나무 차이와 상관없이 다 함');
  // 한도 초과
  x = day({ logs: 500 - 15, hide: 15, fine: 11, plus: 20, gold: BASE.gold });
  eq([x.hide.status, x.mal.status], ['검수 필요', '검수 필요'], '생가죽 15: 트레이시 한도(10) 넘고 말콤(30)도 아니고 골드도 그대로');
  ok(x.hide.memo.includes('나눌 수 없어요'), x.hide.memo);
  x = day({ logs: 500 - 120, hide: 0, fine: 23, plus: 20, gold: BASE.gold });
  eq(x.fine.status, '검수 필요');
  // 상급 생가죽이 줄었으면 상급만 검수 필요(생가죽·말콤은 따로 셈)
  x = day({ logs: 500, hide: 0, fine: 5, plus: 20, gold: BASE.gold });
  eq([x.fine.status, x.hide.status, x.mal.status], ['검수 필요', '안 함', '안 함']);
  eq(x.con.status, '안 함');
  // 생가죽이 줄었으면 트레이시 생가죽·말콤 둘 다 검수 필요
  x = day({ logs: 500, hide: 5, fine: 11, plus: 20, gold: BASE.gold }, { base: { ...BASE, hide: 10 } });
  eq([x.hide.status, x.mal.status], ['검수 필요', '검수 필요']);
  ok(x.hide.memo.includes('−5'), x.hide.memo);
  // 말콤을 다 샀으면 나머지가 트레이시: 생가죽 +33 = 말콤 30 + 트레이시 3
  x = day({ logs: 500, hide: 33, fine: 11, plus: 20, gold: BASE.gold - 7500 });
  eq([x.hide.status, x.hide.progress, x.mal.status], ['안 함', '3/10', '완료']);
  // 말콤 일부(20개): 생가죽 +25는 '트레이시 a + 30×m'로 안 나뉨 → 골드 −5,000 ÷ 개당 250 = 말콤 20개, 트레이시 5회
  x = day({ logs: 500, hide: 25, fine: 11, plus: 20, gold: BASE.gold - 5000 });
  eq([x.hide.status, x.hide.progress], ['안 함', '5/10']);
  eq([x.mal.status, x.mal.progress], ['안 함', '20/30']);
  ok(x.mal.memo.includes('골드') && x.mal.memo.includes('말콤 20개'), x.mal.memo);
  // 코너를 같이 샀으면 코너 몫(18,000)을 빼고 말콤 몫을 셈
  x = day({ logs: 500, hide: 25, fine: 11, plus: 50, gold: BASE.gold - 23000 });
  eq([x.con.status, x.mal.progress, x.hide.progress], ['완료', '20/30', '5/10']);
  // 골드로도 안 맞으면(트레이시가 한도를 넘음) 둘 다 검수 필요 + 이유
  x = day({ logs: 500, hide: 25, fine: 11, plus: 20, gold: BASE.gold - 2500 });
  eq([x.hide.status, x.mal.status], ['검수 필요', '검수 필요']);
  ok(x.mal.memo.includes('골드 −2,500'), x.mal.memo);
  // 생가죽 차이가 30이 아니면 말콤 검수 필요, 상급+가 30이 아니면 코너 검수 필요
  x = day({ logs: 500, hide: 12, fine: 11, plus: 25, gold: BASE.gold });
  eq([x.mal.status, x.con.status], ['검수 필요', '검수 필요']);
  // 직접 완료 표시는 자동 결과와 상관없이 그대로
  x = day({ logs: 600, hide: 15, fine: 11, plus: 20, gold: BASE.gold }, { manual: '트레이시 · 생가죽 교환' });
  const d = good(x.s.api('dashboard'));
  const it = byTitle(x.s, '트레이시 · 생가죽 교환');
  eq(d.checks[it.id].manual.status, '완료');
  eq(d.checks[it.id].auto.status, '검수 필요');
});

test('점호 판정: 기준값 고정·없을 때·완료는 안 내림·작업분 빼기·다음 날', () => {
  const s = ready();
  // 어제 기록이 없으면 검수 필요
  good(s.api('runnerResult', { id: 'cmd-none-1', status: '완료', result: '', rollCall: rc(kst('2026-12-15T07:00:00'), BASE) }));
  const hide1 = autoOf(s, '트레이시 · 생가죽 교환', 'D2026-12-15');
  eq(hide1.status, '검수 필요');
  ok(hide1.memo.includes('어제'), hide1.memo);
  eq(s.rows('기준값').length, 0);

  // 다음 게임일: 오늘(12-15) 기록 두 개 중 마지막(05:50)이 기준 → 05:40 기록
  s.appendDirect('재료', { '시각': '2026-12-16 05:50:00', '게임일': 'D2026-12-15', '통나무': '300', '생가죽': '0', '상급 생가죽': '0', '상급 생가죽+': '0', '골드': '1000000' });
  s.clock.now = kst('2026-12-16T09:00:00');
  good(s.api('runnerResult', { id: 'cmd-none-2', status: '완료', result: '', rollCall: rc(kst('2026-12-16T08:59:00'), { logs: 290, hide: 10, fine: 0, plus: 0, gold: 1000000 }) }));
  eq(autoOf(s, '트레이시 · 생가죽 교환', 'D2026-12-16'), { status: '완료', progress: '10/10', memo: '생가죽 +10 (기준: 05:40 기록 05:50)' });
  // 오늘 기준이 정해진 뒤에 어제 기록이 늦게 들어와도 기준은 그대로
  s.appendDirect('재료', { '시각': '2026-12-16 05:59:00', '게임일': 'D2026-12-15', '통나무': '1', '생가죽': '0', '상급 생가죽': '0', '상급 생가죽+': '0', '골드': '0' });
  // 완료 뒤 채집으로 통나무가 늘어도 완료는 그대로
  s.clock.now = kst('2026-12-16T10:00:00');
  good(s.api('runnerResult', { id: 'cmd-none-3', status: '완료', result: '', rollCall: rc(kst('2026-12-16T10:00:00'), { logs: 400, hide: 10, fine: 0, plus: 0, gold: 1000000 }) }));
  eq(autoOf(s, '트레이시 · 생가죽 교환', 'D2026-12-16').status, '완료');
  // 실행기 작업분(기준값 '작업' 줄)은 빼고 계산: 통나무 +100은 실행기가 캔 것
  s.appendDirect('기준값', { '기준종류': '작업', '기간키': 'D2026-12-16', '종류': '채집', '통나무': '110', '생가죽': '0', '상급 생가죽': '0', '상급 생가죽+': '0', '골드': '0' });
  good(s.api('runnerResult', { id: 'cmd-none-4', status: '완료', result: '', rollCall: rc(kst('2026-12-16T10:00:00'), { logs: 400, hide: 10, fine: 1, plus: 0, gold: 1000000 }) }));
  eq(autoOf(s, '트레이시 · 상급 생가죽 교환', 'D2026-12-16'), { status: '안 함', progress: '1/10', memo: '상급 생가죽 +1 (기준: 05:40 기록 05:50)' });
  eq(s.rows('기준값').filter((r) => r['기준종류'] === '하루').length, 1);
});

test('점호 판정: 일부만 읽혔을 때·시계가 틀린 PC·삭제된 항목', () => {
  const s = ready();
  yesterday(s, '2026-12-14 23:00:00', BASE);
  // 아이템을 못 읽었으면 교환·구매는 그대로 두고 미션만 반영
  const r = good(s.api('runnerResult', { id: 'cmd-none-1', status: '완료', result: '', rollCall: rc(kst('2026-12-15T11:00:00'), null) }));
  eq(r.applied.ok, true);
  eq(autoOf(s, '트레이시 · 생가죽 교환', 'D2026-12-15'), null);
  eq(autoOf(s, '일일 미션', 'D2026-12-15').progress, '1/2');
  // 미션 목록이 비면 건너뜀, PC 시계가 2시간 틀리면 서버 시각
  const s2 = ready();
  good(s2.api('itemDelete', { id: byTitle(s2, '어비스').id }));
  good(s2.api('runnerResult', { id: 'cmd-none-2', status: '완료', result: '', rollCall: rc(kst('2026-12-15T09:00:00'), null, { daily: [], weekly: 'x' }) }));
  eq(s2.rows('체크').filter((x) => x['기간키'] === 'D2026-12-15').length, 0);
  const raid = s2.rows('체크').find((x) => x['항목id'] === byTitle(s2, '레이드').id);
  eq(raid['자동시각'], '2026-12-15 12:00:00');
  ok(!s2.rows('체크').some((x) => x['자동상태'] && x['기간키'] === 'W2026-12-14' && x['자동진행도'] === '남은 3회'), '삭제된 어비스는 안 씀');
  // 하나도 못 읽었으면 ok=false, 마지막점호성공은 그대로
  const r3 = good(s2.api('runnerResult', { id: 'cmd-none-3', status: '실패', result: '실패', rollCall: { at: kst('2026-12-15T12:00:00') } }));
  eq(r3.applied.ok, false);
  eq(s2.rows('PC상태').find((x) => x['키'] === '마지막점호성공')['값'], '2026-12-15 12:00:00');
});

test('itemSave: 여는 날(시즌3 새 콘텐츠) 저장·유지·지우기·형식 검사', () => {
  const s = ready();
  const it = good(s.api('itemSave', { item: { title: '크라테아 레이드', desc: '', cycle: '매주', kind: '직접', autoKey: '', opensOn: '2026-12-21' } })).item;
  eq(it.opensOn, '2026-12-21');
  eq(s.rows('항목').find((r) => r['id'] === it.id)['여는 날'], '2026-12-21');
  eq(good(s.api('itemSave', { item: { title: '날짜 없음', cycle: '매일', kind: '직접' } })).item.opensOn, '', '안 보내면 빈칸');
  // 고칠 때 안 보내면(예전 화면) 그대로, 빈 글이면 지움
  eq(good(s.api('itemSave', { item: { id: it.id, title: '크라테아 레이드', cycle: '매주', kind: '직접' } })).item.opensOn, '2026-12-21');
  eq(good(s.api('itemSave', { item: { id: it.id, title: '크라테아 레이드', cycle: '매주', kind: '직접', opensOn: '' } })).item.opensOn, '');
  eq(good(s.api('itemSave', { item: { id: it.id, title: '크라테아 레이드', cycle: '매주', kind: '직접', opensOn: ' 2026-12-21 ' } })).item.opensOn, '2026-12-21', '앞뒤 공백은 지움');
  for (const v of ['2026-13-01', '2026-02-30', '12/21', '2026-12-21T06:00', 20261221]) {
    err(s.api('itemSave', { item: { title: 'x', cycle: '매일', kind: '직접', opensOn: v } }), 'bad_request', '여는 날 형식: ' + v);
  }
  // 시트에서 잘못 고쳤으면 열린 것으로 봄
  s.writeDirect('항목', s.rows('항목').findIndex((r) => r['id'] === it.id) + 2, { '여는 날': '다음 주' });
  eq(byTitle(s, '크라테아 레이드').opensOn, '');
});

test('itemSave: 마을·교환 정보 저장, 형식 검사, 트레이시·말콤·코너는 교환 칸을 비움', () => {
  const s = ready();
  const trades = [
    { options: [[{ name: '가든 샐러드', qty: 4 }]], gold: 0, times: 1 },
    { options: [[{ name: '사과 주스', qty: 1 }], [{ name: '연금술 부스러기', qty: 3 }]], gold: 0, times: 2 },
    { options: [], gold: 35000, times: 7 },
    { options: [], gold: null, times: 1 },
  ];
  const it = good(s.api('itemSave', { item: { title: '델렌', desc: '', cycle: '매주', kind: '직접', autoKey: '', town: ' 이멘마하 ', place: ' 잡화점 ', trades } })).item;
  const got = byTitle(s, '델렌');
  eq(got.town, '이멘마하');
  eq(got.place, '잡화점');
  eq(good(s.api('itemSave', { item: { title: '마을 없음', desc: '', cycle: '매일', kind: '직접', autoKey: '' } })).item.town, '', '새 항목은 빈칸');
  eq(got.trades, trades);
  eq(s.rows('항목').find((r) => r['id'] === it.id)['마을'], '이멘마하');
  // 마을·교환을 안 보내면(예전 화면) 그대로 둠
  good(s.api('itemSave', { item: { id: it.id, title: '델렌 고침', desc: '', cycle: '매주', kind: '직접', autoKey: '' } }));
  eq([byTitle(s, '델렌 고침').town, byTitle(s, '델렌 고침').place, byTitle(s, '델렌 고침').trades], ['이멘마하', '잡화점', trades]);
  // 고치면서 교환을 빼면 칸이 빔
  good(s.api('itemSave', { item: { id: it.id, title: '델렌', desc: '', cycle: '매주', kind: '직접', autoKey: '', town: '이멘마하', trades: [] } }));
  eq(byTitle(s, '델렌').trades, []);
  eq(s.rows('항목').find((r) => r['id'] === it.id)['교환'], '');
  // 형식 검사
  const bad = (t, m) => err(s.api('itemSave', { item: { title: 'x', desc: '', cycle: '매일', kind: '직접', autoKey: '', trades: t } }), 'bad_request', m);
  bad('문자', '배열 아님');
  bad([{ options: [[{ name: '', qty: 1 }]] }], '이름 빔');
  bad([{ options: [[{ name: 'a', qty: 0 }]] }], '개수 0');
  bad([{ options: [[{ name: 'a', qty: 1.5 }]] }], '소수');
  bad([{ options: [], gold: 0 }], '재료도 골드도 없음');
  bad([{ options: [[{ name: 'a', qty: 1 }]], times: 0 }], '횟수 0');
  bad(Array.from({ length: 11 }, () => ({ options: [], gold: 1 })), '10줄 넘음');
  err(s.api('itemSave', { item: { title: 'x', desc: '', cycle: '매일', kind: '직접', autoKey: '', town: 'x'.repeat(21) } }), 'bad_request', '마을 20자');
  err(s.api('itemSave', { item: { title: 'x', desc: '', cycle: '매일', kind: '직접', autoKey: '', place: 'x'.repeat(21) } }), 'bad_request', '장소 20자');
  // 시트에서 교환 칸을 잘못 고쳤으면 빈 목록
  s.writeDirect('항목', s.rows('항목').findIndex((r) => r['id'] === it.id) + 2, { '교환': '{깨짐' });
  eq(byTitle(s, '델렌').trades, []);
  // 트레이시(자동키 barter:)는 교환 칸을 저장하지 않음(설정 값을 씀)
  const tracy = byTitle(s, '트레이시 · 생가죽 교환');
  good(s.api('itemSave', { item: { id: tracy.id, title: tracy.title, desc: tracy.desc, cycle: '매일', kind: '자동', autoKey: tracy.autoKey, town: '두갈드아일', trades } }));
  eq(byTitle(s, '트레이시 · 생가죽 교환').trades, []);
  eq(byTitle(s, '트레이시 · 생가죽 교환').town, '두갈드아일');
});

test('prep: 필요 / 가방 / 부족, 항목별 준비됨·부족, 골드, 남은 횟수', () => {
  const s = ready();
  const save = (title, cycle, trades) => good(s.api('itemSave', { item: { title, desc: '', cycle, kind: '직접', autoKey: '', town: '', trades } })).item;
  const alvin = save('앨빈', '매주', [{ options: [[{ name: '야채볶음', qty: 2 }]], gold: 0, times: 1 }]);
  const lassar = save('라사', '매일', [{ options: [[{ name: '사과 주스', qty: 1 }], [{ name: '연금술 부스러기', qty: 3 }]], gold: 0, times: 1 }]);
  const fergus = save('퍼거스', '매일', [{ options: [[{ name: '강철괴', qty: 2 }]], gold: 0, times: 4 }]);
  const agnes = save('아그네스', '매주', [{ options: [], gold: 61500, times: 1 }]);
  const kilian = save('킬리안', '매주', [{ options: [], gold: null, times: 1 }]);
  // 아직 가방을 못 읽음: 필요 수만, 준비됨은 모름(null)
  let d = good(s.api('dashboard'));
  eq(d.prep.rows.find((r) => r.name === '야채볶음'), { name: '야채볶음', need: 2, bag: null, short: null, manualCook: false });
  eq(d.prep.items[alvin.id].ready, null);
  // 트레이시: 통나무 1×10 + 10×10 = 110 (매일이 먼저)
  eq(d.prep.rows.map((r) => [r.name, r.need]), [['통나무', 110], ['사과 주스', 1], ['강철괴', 8], ['야채볶음', 2]]);
  eq(d.prep.names, ['통나무', '사과 주스', '연금술 부스러기', '강철괴', '야채볶음']);
  // 말콤 7500 + 코너 18000 + 아그네스 61500, 킬리안은 가격 모름
  eq(d.prep.gold, { need: 87000, have: null, unknown: 1 });

  // 점호: 가방(창고 뺀 것) 개수
  const bagItems = { '통나무': 2, '연금술 부스러기': 33745, '강철괴': 2, '야채볶음': 5 };
  result(s, addCmd(s, 'cmd-roll-01', '점호') && sync(s, true).command.id, rc(kst('2026-12-15T11:00:00'), BASE, { bagItems }));
  eq(s.rows('재료').at(-1)['가방목록'], JSON.stringify(bagItems));
  d = good(s.api('dashboard'));
  eq(d.materials.bagItems, bagItems);
  const row = (n) => d.prep.rows.find((r) => r.name === n);
  eq(row('통나무'), { name: '통나무', need: 110, bag: 2, short: 108, manualCook: false });
  eq(row('강철괴').short, 6);
  ok(!row('사과 주스'), '부스러기로 되는 라사는 부스러기를 씀');
  eq(row('연금술 부스러기'), { name: '연금술 부스러기', need: 3, bag: 33745, short: 0, manualCook: false });
  eq(d.prep.items[lassar.id], { ready: true, short: [], goldShort: 0, goldUnknown: false });
  eq(d.prep.items[fergus.id], { ready: false, short: [{ name: '강철괴', qty: 6 }], goldShort: 0, goldUnknown: false });
  eq(d.prep.items[alvin.id].ready, true);
  eq(d.prep.items[agnes.id], { ready: true, short: [], goldShort: 0, goldUnknown: false }, '골드 4,883,084 있음');
  eq(d.prep.items[kilian.id].ready, null, '가격 모름');
  eq(d.prep.gold.have, 4883084);
  const tracy = byTitle(s, '트레이시 · 생가죽 교환');
  eq(d.prep.items[tracy.id].short, [{ name: '통나무', qty: 8 }], '가방 2개는 먼저 온 생가죽 교환에');

  // 완료한 항목은 빠짐, 트레이시는 자동 진행도만큼 줄어듦
  good(s.api('check', { itemId: alvin.id, periodKey: 'W2026-12-14', op: 'done' }));
  const fineT = byTitle(s, '트레이시 · 상급 생가죽 교환');
  const ckIdx = s.rows('체크').findIndex((x) => x['항목id'] === fineT.id && x['기간키'] === 'D2026-12-15');
  ok(ckIdx >= 0, '점호가 쓴 트레이시 줄');
  s.writeDirect('체크', ckIdx + 2, { '자동상태': '안 함', '자동진행도': '4/10' });
  d = good(s.api('dashboard'));
  ok(!d.prep.items[alvin.id], '완료한 앨빈은 없음');
  ok(!d.prep.rows.some((r) => r.name === '야채볶음'));
  eq(d.prep.rows.find((r) => r.name === '통나무').need, 10 + 60);

  // 직접 요리 표시: 실행기가 보낸 목록
  sync(s, false, { manualCook: ['야채볶음', '강철괴'] });
  d = good(s.api('dashboard'));
  eq(d.pc.manualCook, ['야채볶음', '강철괴']);
  eq(d.prep.rows.find((r) => r.name === '강철괴').manualCook, true);
  sync(s, false, {});
  eq(good(s.api('dashboard')).pc.manualCook, ['야채볶음', '강철괴'], '안 보내면 그대로');
  sync(s, false, { manualCook: [] });
  eq(good(s.api('dashboard')).pc.manualCook, []);

  // 노동 할 일: 지금 → 다음, 막힌 일
  sync(s, false, { planNow: '야채볶음 2개 요리', planNext: '통나무 채집\n(줄바꿈)', blocked: ['호박 스프 (요리 레벨 부족)', '', 3, 'x'.repeat(80)] });
  d = good(s.api('dashboard'));
  eq(d.pc.planNow, '야채볶음 2개 요리');
  eq(d.pc.planNext, '통나무 채집 (줄바꿈)', '줄바꿈은 띄어쓰기로');
  eq(d.pc.blocked, ['호박 스프 (요리 레벨 부족)', 'x'.repeat(60)]);
  sync(s, false, {});
  eq(good(s.api('dashboard')).pc.planNow, '야채볶음 2개 요리', '안 보내면 그대로');
  sync(s, false, { planNow: '', planNext: '', blocked: [] });
  d = good(s.api('dashboard'));
  eq([d.pc.planNow, d.pc.planNext, d.pc.blocked], ['', '', []]);

  // 사다 주세요: 실행기가 계산한 줄(이번 주 필요 − 가방) → PC상태, 틀린 줄은 버림, 살 개수는 서버가 다시 셈
  sync(s, false, { buy: [
    { name: '셀러리', need: 6, bag: 2, buy: 99, for: ['크림소스 스테이크', 3, 'x'.repeat(50)] },
    { name: '생강\n', need: 3, bag: 5, for: [] },
    { name: '', need: 1, bag: 0 }, { name: '식용유', need: 'a', bag: 0 }, '셀러리', { name: '셀러리', need: 1, bag: 0 },
  ] });
  d = good(s.api('dashboard'));
  eq(d.pc.buy, [
    { name: '셀러리', need: 6, bag: 2, buy: 4, for: ['크림소스 스테이크', 'x'.repeat(40)] },
    { name: '생강', need: 3, bag: 5, buy: 0, for: [] },
  ]);
  sync(s, false, {});
  eq(good(s.api('dashboard')).pc.buy.length, 2, '안 보내면 그대로');
  // [샀어요]: 이번 주에만, 다시 누르면 취소, 다음 주엔 사라짐
  eq(good(s.api('buyCheck', { name: '셀러리', done: true })).bought, ['셀러리']);
  eq(good(s.api('buyCheck', { name: '생강', done: true })).bought, ['셀러리', '생강']);
  eq(good(s.api('buyCheck', { name: '셀러리', done: false })).bought, ['생강']);
  eq(good(s.api('dashboard')).pc.bought, ['생강']);
  eq(s.api('buyCheck', { name: '', done: true }).error, 'bad_request');
  eq(s.api('buyCheck', { name: '생강', done: 'yes' }).error, 'bad_request');
  s.clock.now = kst('2026-12-22T07:00:00');
  eq(good(s.api('dashboard')).pc.bought, [], '다음 주에는 지난주 [샀어요]가 없음');
  s.clock.now = kst('2026-12-15T12:00:00');
  sync(s, false, { buy: [] });
  eq(good(s.api('dashboard')).pc.buy, []);

  // 공방(가공 시설 줄): 실행기가 계산한 시설별 상태 → PC상태 '공방', 틀린 줄은 버림
  const T = kst('2026-12-15T12:30:00');
  sync(s, false, { workshop: [
    { fac: '옷감 가공 시설', slots: 7, total: 3, done: 1, busy: '상급 옷감', end: T, visitAt: T - 60_000, queue: [{ name: '상급 옷감', end: T - 1 }, { name: 3, end: T }, { name: '옷감', end: 'x' }, '실크', { name: '상급 옷감\n', end: T }] },
    { fac: '금속 가공 시설\n', slots: 8.4, total: 0, done: 5, busy: 3, end: 'x', visitAt: -1 },
    { fac: '', slots: 7, total: 0, done: 0 }, { fac: '목재 가공 시설', slots: 'a', total: 0, done: 0 }, '옷감', { fac: '옷감 가공 시설', slots: 1, total: 1, done: 1 },
  ] });
  d = good(s.api('dashboard'));
  eq(d.pc.workshop, [
    { fac: '옷감 가공 시설', slots: 7, total: 3, done: 1, busy: '상급 옷감', end: T, visitAt: T - 60_000, queue: [{ name: '상급 옷감', end: T - 1 }, { name: '상급 옷감', end: T }] },
    { fac: '금속 가공 시설', slots: 8, total: 0, done: 0, busy: '', end: null, visitAt: null, queue: [] },
  ]);
  sync(s, false, {});
  eq(good(s.api('dashboard')).pc.workshop.length, 2, '안 보내면 그대로');
  sync(s, false, { workshop: Array.from({ length: 20 }, (_, i) => ({ fac: '시설 ' + i, slots: 7, total: 0, done: 0 })) });
  eq(good(s.api('dashboard')).pc.workshop.length, 12, '최대 12줄');
  // 진행 막대용 sec(초)와 마지막 확인 시각. 묶음 중에는 runnerProgress로도 옴
  const Q = (end, sec) => [{ fac: '옷감 가공 시설', slots: 7, total: 1, done: 0, busy: '옷감', end, visitAt: null, queue: [{ name: '옷감', end, sec }] }];
  const pcW = () => { const p = good(s.api('dashboard')).pc; return [p.workshop[0].queue[0], p.workshopAt]; };
  sync(s, false, { workshop: Q(T, 90.4), workshopAt: T });
  eq(pcW(), [{ name: '옷감', end: T, sec: 90 }, T]);
  good(s.api('runnerProgress', { id: 'cmd-labor-9', progress: '옷감 가공 넣기', workshop: Q(T + 5000, -1), workshopAt: T + 5000 }));
  eq(pcW(), [{ name: '옷감', end: T + 5000 }, T + 5000], '틀린 sec는 뺌');
  sync(s, false, { workshop: Q(T, 90), workshopAt: T });
  eq(pcW(), [{ name: '옷감', end: T + 5000 }, T + 5000], '늦게 도착한 예전 상태는 버림');
  sync(s, false, { workshop: Q(T + 7000, 90), workshopAt: T + 5000 });
  eq(pcW(), [{ name: '옷감', end: T + 7000, sec: 90 }, T + 5000], '같은 시각이면 받음(다음 방문만 바뀐 것)');
  sync(s, false, { workshop: Q(T, 90), workshopAt: T - 3_600_000 });
  eq(pcW()[1], T - 3_600_000, '한 시간 앞이면 PC 시계가 바뀐 것으로 보고 받음');
  good(s.api('runnerProgress', { id: 'cmd-labor-9', progress: '낚시' }));
  eq(pcW()[1], T - 3_600_000, '안 보내면 그대로');
  sync(s, false, { workshop: [], workshopAt: 'x' });
  eq([good(s.api('dashboard')).pc.workshop, good(s.api('dashboard')).pc.workshopAt], [[], null]);
});

test('runnerSync: 점호·노동·교환 준비에 준비물을 주고, 퇴근은 대기 중 교환 준비를 취소', () => {
  const s = ready();
  good(s.api('itemSave', { item: { title: '앨빈', desc: '', cycle: '매주', kind: '직접', autoKey: '', town: '두갈드아일', trades: [{ options: [[{ name: '야채볶음', qty: 2 }]], gold: 0, times: 1 }] } }));
  addCmd(s, 'cmd-roll-01', '점호');
  let r = sync(s, true);
  eq(r.prep.names, ['통나무', '야채볶음']);
  eq(r.prep.need, [{ name: '통나무', need: 110 }, { name: '야채볶음', need: 2, weekly: 2 }], '매주 항목(앨빈) 몫은 weekly');
  eq(r.prep.week, [{ name: '통나무', need: 110 + 110 * 5 }, { name: '야채볶음', need: 2 }], '이번 주: 일일 교환은 남은 날 수(수~일 5일)만큼 더');
  result(s, 'cmd-roll-01', null);
  addCmd(s, 'cmd-collect-1', '수거');
  eq(sync(s, true).prep, null, '수거엔 안 줌');
  result(s, 'cmd-collect-1', null);
  addCmd(s, 'cmd-free-001', '자유', '노동 계획 보여줘');
  eq(sync(s, true).prep.need.length, 2, '명령창(노동 계획 미리보기)엔 줌');
  result(s, 'cmd-free-001', null);
  addCmd(s, 'cmd-prep-01', '준비');
  r = sync(s, true);
  eq(r.command.kind, '준비');
  ok(r.prep && r.prep.need.length === 2);
  ok(Array.isArray(r.memos), '교환 준비에도 메모');
  eq(sync(s, true, {}, { holding: ['cmd-prep-01'] }).prep.names.length, 2, '붙잡은 동안에도 줌');
  result(s, 'cmd-prep-01', null);
  // 대기 중인 교환 준비는 퇴근이 취소
  addCmd(s, 'cmd-prep-02', '준비');
  addCmd(s, 'cmd-stop-01', '퇴근');
  eq(cmdRow(s, 'cmd-prep-02')['상태'], '취소');
  result(s, sync(s, true).command.id, null);
  // 야근: 대기 중인 노동은 취소, 하던 노동을 멈추라는 표시, 맨 먼저 가져가고 준비물도 줌
  addCmd(s, 'cmd-labor-9', '노동');
  addCmd(s, 'cmd-roll-02', '점호');
  addCmd(s, 'cmd-night-1', '야근');
  eq([cmdRow(s, 'cmd-labor-9')['상태'], cmdRow(s, 'cmd-labor-9')['결과']], ['취소', '야근으로 취소됐어요.']);
  eq(good(s.api('runnerPoll', {})).stopWaiting, true, '야근도 하던 노동을 멈추게');
  r = sync(s, true);
  eq([r.command.kind, r.command.status], ['야근', '진행']);
  eq(r.prep.need.length, 2, '야근엔 준비물(긴 교환 가공 목표)');
});

test('runnerPoll claim: 대기 지시가 있으면 확인하면서 바로 접수, 없으면 잠금 없이 캐시만', () => {
  const s = ready();
  const body = (o = {}) => ({ runnerId: RID, startedAt: kst('2026-12-15T08:00:00'), status: st(), claim: true, ...o });
  sync(s, true); // 대기 표시를 시트로 맞춤
  const tries = s.state.lockTries;
  let p = good(s.api('runnerPoll', body()));
  eq([p.waiting, p.sync], [false, undefined]);
  eq(s.state.lockTries, tries, '대기 지시가 없으면 잠금을 안 잡음');
  addCmd(s, 'cmd-roll-01', '점호');
  p = good(s.api('runnerPoll', body()));
  eq(p.waiting, true);
  eq([p.sync.command.id, p.sync.command.status], ['cmd-roll-01', '진행']);
  ok(p.sync.prep && Array.isArray(p.sync.prep.names), '점호엔 준비물 이름도');
  eq(p.sync.settings.modelRollCall, 'haiku', '설정도');
  eq(typeof p.sync.serverNow, 'number');
  eq(cmdRow(s, 'cmd-roll-01')['상태'], '진행');
  eq(pcVal(s, '현재작업id'), 'cmd-roll-01');
  eq(good(s.api('runnerPoll', {})).waiting, false, '접수한 뒤엔 대기 표시가 내려감');
  result(s, 'cmd-roll-01', null);
  // claim 없이 보낸 확인(작업 중 확인)은 접수하지 않음
  addCmd(s, 'cmd-stop-01', '퇴근');
  p = good(s.api('runnerPoll', {}));
  eq([p.waiting, p.stopWaiting, p.sync], [true, true, undefined]);
  eq(cmdRow(s, 'cmd-stop-01')['상태'], '대기');
  // 실행기 인자가 틀리면 접수하지 않고 bad_request, 잠금을 못 잡으면 busy(다음 확인에서 다시)
  err(s.api('runnerPoll', body({ runnerId: 'x y' })), 'bad_request');
  s.state.lockBusy = true;
  err(s.api('runnerPoll', body()), 'busy');
  s.state.lockBusy = false;
  eq(cmdRow(s, 'cmd-stop-01')['상태'], '대기');
  eq(s.state.lockHeld, false);
  eq(good(s.api('runnerPoll', body())).sync.command.id, 'cmd-stop-01');
});

test('빠르게: 한 요청에서 같은 탭은 한 번만 읽고, 쓰기 요청은 다 읽은 뒤에 씀', () => {
  const s = ready();
  const ops = (fn) => {
    const stats = s.state.ss.stats;
    const a = stats.ops.length;
    fn();
    return stats.ops.slice(a);
  };
  const readsOf = (list) => list.filter((o) => o[0] === 'R').map((o) => o.slice(2));
  const readAfterWrite = (list) => {
    const firstW = list.findIndex((o) => o[0] === 'W');
    return firstW >= 0 && list.slice(firstW).some((o) => o[0] === 'R');
  };
  const once = (list, msg) => {
    const r = readsOf(list);
    eq(r.length, new Set(r).size, msg + ': 같은 탭을 두 번 읽음 ' + r.join(','));
  };
  // 대시보드: 항목·재료·체크·PC상태·명령·설정 한 번씩(예전엔 체크·PC상태·설정을 두 번씩)
  let o = ops(() => good(s.api('dashboard')));
  eq(readsOf(o).sort(), ['PC상태', '명령', '설정', '재료', '체크', '항목'].sort());
  // 놀 때 접수: 명령·설정·PC상태만, 쓰기는 읽기를 다 한 뒤
  o = ops(() => sync(s, true));
  eq(readsOf(o).sort(), ['PC상태', '명령', '설정'].sort());
  ok(!readAfterWrite(o), '쓴 뒤에 다시 읽으면 느림: ' + o.join(','));
  // 점호 접수: 준비물까지 읽어도 한 번씩, 쓰기는 끝에
  addCmd(s, 'cmd-roll-01', '점호');
  o = ops(() => sync(s, true));
  once(o, '점호 접수');
  ok(!readAfterWrite(o), '점호 접수: ' + o.join(','));
  // 점호 결과(오늘 두 번째): 판정에 쓰는 표를 먼저 읽고 끝에 씀
  yesterday(s, '2026-12-15 05:40:10', BASE);
  result(s, 'cmd-roll-01', rc(kst('2026-12-15T11:50:00'), { ...BASE }));
  addCmd(s, 'cmd-roll-02', '점호');
  sync(s, true);
  o = ops(() => result(s, 'cmd-roll-02', rc(kst('2026-12-15T11:59:00'), { ...BASE, logs: 520 })));
  once(o, '점호 결과');
  ok(!readAfterWrite(o), '점호 결과: ' + o.join(','));
  // 진행도: 명령·PC상태 한 번씩, 쓰기는 끝에
  addCmd(s, 'cmd-labor-1', '노동');
  sync(s, true);
  o = ops(() => good(s.api('runnerProgress', { id: 'cmd-labor-1', progress: '경갑 3/30' })));
  eq(readsOf(o).sort(), ['PC상태', '명령'].sort());
  ok(!readAfterWrite(o), '진행도: ' + o.join(','));
  // 작업분 기록: 길어지는 기준값 탭은 머리글만 읽고 붙임
  for (let i = 0; i < 40; i++) s.appendDirect('기준값', { '기준종류': '작업', '기간키': 'D2026-12-14', '종류': '채집', '통나무': '1' });
  const snapAt = (logs) => ({ items: { '통나무': logs, '생가죽': 0, '상급 생가죽': 0, '상급 생가죽+': 0 }, gold: 10 });
  const before = s.rows('기준값').length;
  o = ops(() => good(s.api('runnerWork', { id: 'cmd-labor-1', kind: '채집', startedAt: s.clock.now - 60000, endedAt: s.clock.now, before: snapAt(10), after: snapAt(30) })));
  eq(readsOf(o), ['설정', '기준값']);
  eq(s.rows('기준값').length, before + 1);
  eq(s.rows('기준값').at(-1)['통나무'], '20');
});

test('빠르게: 마지막 재료는 점호 저장 뒤 캐시에서, 캐시가 없으면 재료 탭 끝 30줄만', () => {
  const s = ready();
  const t = (ms) => s.ctx.kstText_(ms);
  // 시각 순으로 쌓인 재료 60줄(끝 30줄 안에서는 순서가 조금 뒤섞여도 가장 늦은 시각)
  for (let i = 0; i < 60; i++) {
    const at = kst('2026-12-15T06:00:00') + (i === 58 ? 59 : i === 59 ? 58 : i) * 60000;
    s.appendDirect('재료', { '시각': t(at), '게임일': 'D2026-12-15', '통나무': String(i), '골드': '7' });
  }
  const readsOf = (fn) => {
    const stats = s.state.ss.stats;
    const a = stats.ops.length;
    fn();
    return stats.ops.slice(a).filter((o) => o === 'R 재료').length;
  };
  let d;
  eq(readsOf(() => { d = good(s.api('dashboard')); }), 2, '머리글 + 끝 30줄');
  eq([d.materials.logs, d.materials.at], [58, kst('2026-12-15T06:59:00')]);
  // 점호 결과를 저장하면 캐시에 들어가서 다음부터 재료 탭을 안 읽음
  addCmd(s, 'cmd-roll-01', '점호');
  sync(s, true);
  const bag = { '야채볶음': 2, '통나무': 500 };
  result(s, 'cmd-roll-01', rc(kst('2026-12-15T11:59:40'), { ...BASE }, { bagItems: bag }));
  eq(readsOf(() => { d = good(s.api('dashboard')); }), 0, '캐시에서');
  eq([d.materials.logs, d.materials.at, d.materials.bagItems], [500, kst('2026-12-15T11:59:40'), bag]);
  eq(readsOf(() => sync(s, true, {}, { holding: ['cmd-labor-x'] })), 0, '노동 중 접수(준비물)도 캐시에서');
  // 캐시를 지워도 시트에서 같은 값
  s.state.cache.delete('mbny.mat.latest');
  const d2 = good(s.api('dashboard'));
  eq(d2.materials, d.materials, '캐시와 시트가 같은 값');
  // 늦게 온 더 이른 기록은 캐시의 더 늦은 기록을 덮지 않음
  result(s, 'cmd-roll-01', rc(kst('2026-12-15T12:01:00'), { ...BASE, logs: 600 }));
  s.clock.now += 60_000;
  result(s, 'cmd-roll-01', rc(kst('2026-12-15T11:58:00'), { ...BASE, logs: 400 }));
  eq(good(s.api('dashboard')).materials.logs, 600);
  // 캐시에 못 넣으면 버전을 지워서 옛 값을 못 쓰고 시트를 읽게 함
  const realPut = s.state.cache.set.bind(s.state.cache);
  s.state.cache.set = (k, v) => { if (k === 'mbny.mat.latest') throw new Error('too big'); return realPut(k, v); };
  result(s, 'cmd-roll-01', rc(kst('2026-12-15T12:02:30'), { ...BASE, logs: 700 }));
  s.state.cache.set = realPut;
  eq(s.state.cache.has('mbny.tv.재료'), false, '재료 버전을 지움');
  eq(good(s.api('dashboard')).materials.logs, 700);
  // 재료를 손으로 고치면(onEdit) 바로 보임
  const lastRow = s.rows('재료').at(-1)._row;
  s.writeDirect('재료', lastRow, { '통나무': '777' });
  eq(good(s.api('dashboard')).materials.logs, 777);
});

// 표 캐시 테스트 도우미: 캐시 탭을 시트에서 읽었는지, 캐시 없이 읽은 답(비교용)
const CACHED_TABS = ['항목', '설정', '체크', 'PC상태', '명령'];
const pickDash = (d) => ({ items: d.items, checks: d.checks, pc: d.pc, commands: d.commands, settings: d.settings, prep: d.prep });
function cacheProbe(s) {
  const run = (fn) => {
    const stats = s.state.ss.stats;
    const a = stats.ops.length;
    const res = fn();
    const reads = stats.ops.slice(a).filter((o) => o[0] === 'R').map((o) => o.slice(2)).filter((n) => CACHED_TABS.includes(n));
    return { res, reads: [...new Set(reads)].sort() };
  };
  const dash = () => run(() => pickDash(good(s.api('dashboard'))));
  const truth = () => {
    const keep = s.ctx.TCACHE_TABS_;
    s.ctx.TCACHE_TABS_ = [];
    try {
      return pickDash(good(s.api('dashboard')));
    } finally {
      s.ctx.TCACHE_TABS_ = keep;
    }
  };
  return { run, dash, truth };
}

test('빠르게: 표 캐시 — 두 번째 새로고침은 캐시에서, 앱·실행기·손으로 고친 건 바로 보임', () => {
  const s = ready();
  const { dash, truth } = cacheProbe(s);
  let r = dash();
  eq(r.reads, [...CACHED_TABS].sort(), '처음은 시트에서 읽어 캐시에 넣음');
  r = dash();
  eq(r.reads, [], '두 번째는 캐시에서');
  eq(r.res, truth(), '캐시에서 꺼내도 같아야 해요');

  // 앱이 쓴 것: 쓴 요청이 저장 뒤 새 값을 넣어 두므로 바로 보이고 시트도 안 읽음
  const before = r.res;
  good(s.api('check', { itemId: before.items[0].id, periodKey: 'D2026-12-15', op: 'done' }));
  r = dash();
  eq(r.reads, [], '체크한 요청이 새 값을 넣어 둠');
  ok(JSON.stringify(r.res.checks) !== JSON.stringify(before.checks), '체크가 바로 보임');
  eq(r.res, truth());
  addCmd(s, 'cmd-cache-01', '점호');
  r = dash();
  eq(r.reads, []);
  ok(r.res.commands.some((c) => c.id === 'cmd-cache-01'), '지시가 바로 보임');
  eq(r.res, truth());

  // 실행기가 쓴 것(접수·상태)
  sync(s, true, { progress: '점호 중' });
  r = dash();
  eq(r.reads, []);
  eq(r.res.commands.find((c) => c.id === 'cmd-cache-01').status, '진행');
  eq(r.res, truth());

  // 사람이 시트 칸을 고치면(onEdit) 그 탭만 다시 읽어 바로 보임
  const row = s.rows('설정').find((x) => x['키'] === 'popupLimitMin');
  s.writeDirect('설정', row._row, { '값': '45' });
  r = dash();
  eq(r.reads, ['설정']);
  eq(r.res.settings.popupLimitMin, 45);
  eq(r.res, truth());
  eq(dash().reads, []);

  // 줄 삭제처럼 onEdit이 안 오는 변경은 늦어도 5분 뒤에 보임
  s.sheet('설정').vals[row._row - 1][1] = '50';
  eq(dash().res.settings.popupLimitMin, 45, '5분 안에는 캐시 값');
  s.clock.now += 301000;
  r = dash();
  eq(r.res.settings.popupLimitMin, 50);
  eq(r.res, truth());
  // 다른 탭·이상한 이벤트의 onEdit은 아무 일 없음
  s.ctx.onEdit({});
  s.ctx.onEdit(null);
  s.ctx.onEdit({ range: { getSheet: () => s.sheet('메모') } });
  eq(dash().reads, []);
});

test('빠르게: 표 캐시 — 읽는 사이에 써도 옛 값은 안 쓰임, 실패한 쓰기·캐시 오류·큰 표도 안전', () => {
  const s = ready();
  const { dash, truth } = cacheProbe(s);
  dash();
  // 읽는 요청 R이 버전을 보고 시트를 읽음(아직 안 넣음) → 그사이 쓰는 요청 W가 저장 → R이 늦게 넣음
  s.state.cache.delete('mbny.tc.체크');
  s.ctx.resetRequest_();
  s.ctx.tcachePrefetch_(['체크']);
  s.ctx.openTable_('체크', false);
  const late = s.ctx.TCACHE_PENDING_;
  ok(late['체크'], 'R은 읽은 값을 넣으려고 기억함');
  const item = truth().items[1];
  good(s.api('check', { itemId: item.id, periodKey: 'D2026-12-15', op: 'done' }));
  s.ctx.TCACHE_PENDING_ = late;
  s.ctx.tcacheFlushPending_();
  let r = dash();
  eq(r.reads, ['체크'], 'R이 넣은 옛 값은 버전이 달라 안 쓰고 시트에서 읽음');
  eq(r.res, truth());
  ok(JSON.stringify(r.res.checks).includes('완료'), 'W가 쓴 체크가 보임');

  // 잠금 안에서 쓰다가 실패해도 쓴 칸이 남을 수 있으니 그 탭 캐시는 버림
  eq(dash().reads, []);
  s.ctx.resetRequest_();
  assert.throws(() => s.ctx.withLock_(() => {
    const t = s.ctx.openTable_('설정', true);
    const row = s.ctx.keyRows_(t).popupLimitMin;
    s.ctx.set_(t, row, { '값': '33' });
    s.ctx.writeRow_(t, row);
    throw new Error('중간 실패(시험)');
  }), /중간 실패/);
  ok(!s.state.lockHeld && !s.ctx.IN_LOCK_, '실패해도 잠금이 풀림');
  r = dash();
  eq(r.reads, ['설정']);
  eq(r.res.settings.popupLimitMin, 33);

  // 캐시에서 꺼낸 표에는 쓸 수 없음(옛 줄 번호로 쓰지 않게)
  s.ctx.resetRequest_();
  const cachedT = s.ctx.openTable_('설정', false);
  ok(cachedT.fromCache, '잠금 밖 읽기는 캐시에서');
  assert.throws(() => s.ctx.writeRow_(cachedT, cachedT.rows[0]), /캐시에서 꺼낸 표/);
  ok(!s.ctx.openTable_('설정', true).fromCache, '쓸 표는 시트에서 새로');

  // 쓴 뒤 캐시에 못 넣으면 그 탭 캐시를 지움 → 시트에서 읽음
  s.state.cachePutFail = true;
  good(s.api('check', { itemId: item.id, periodKey: 'D2026-12-15', op: 'undo' }));
  ok(!s.state.cache.has('mbny.tc.체크') && !s.state.cache.has('mbny.tv.체크'), '버전·값 머리를 지움');
  r = dash();
  ok(r.reads.includes('체크'));
  eq(r.res, truth());
  s.state.cachePutFail = false;

  // 표가 너무 크면 캐시하지 않고 늘 시트에서(답은 같음)
  s.ctx.TCACHE_CHUNK_ = 40;
  s.state.cache.clear();
  dash();
  r = dash();
  ok(r.reads.includes('항목') && !s.state.cache.has('mbny.tc.항목'), '8조각(320자)을 넘는 항목 탭은 캐시하지 않고 시트에서: ' + r.reads.join(','));
  eq(r.res, truth());

  // 여러 조각으로 나눠도 이모지가 깨지지 않음
  s.ctx.TCACHE_MAX_CHUNKS_ = 400;
  addCmd(s, 'cmd-emoji-01', '자유', '🐔'.repeat(20) + ' 달걀 😀 모으기 🥚');
  for (let size = 7; size <= 13; size++) {
    s.ctx.TCACHE_CHUNK_ = size;
    s.state.cache.clear();
    dash();
    r = dash();
    eq(r.reads, [], '조각 ' + size + '자: 캐시에서');
    eq(r.res.commands.find((c) => c.id === 'cmd-emoji-01').text, '🐔'.repeat(20) + ' 달걀 😀 모으기 🥚');
    eq(r.res, truth());
  }
});

// ---------------------------------------------------------------------------
// 실행
// ---------------------------------------------------------------------------

let passed = 0;
const failed = [];
for (const t of tests) {
  try {
    t.fn();
    passed++;
    console.log('  통과  ' + t.name);
  } catch (e) {
    failed.push(t.name);
    console.log('  실패  ' + t.name);
    console.log('        ' + String(e && e.stack ? e.stack : e).split('\n').slice(0, 6).join('\n        '));
  }
}
console.log(`\n서버 테스트: ${tests.length}개 중 ${passed}개 통과 (확인 ${checks}개)`);
if (failed.length) {
  console.log('실패: ' + failed.join(', '));
  process.exit(1);
}
