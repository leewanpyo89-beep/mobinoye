// 점호: 읽기 전용 커넥터 명령 목록 만들기 + Claude가 실행한 결과를 서버로 보낼 자료로 바꾸기
// 커넥터 결과는 \uXXXX가 섞인 JSON이라 JSON.parse로 그대로 읽는다(Read 도구 필요 없음).
import { CLI } from './config.mjs';

const b64 = (s) => 'base64:' + Buffer.from(s, 'utf8').toString('base64');

/** 교환 준비물 이름(서버 prep.names) 정리: 글자만, 40자, 30개까지 */
export function prepNames(prep) {
  const v = prep && Array.isArray(prep.names) ? prep.names : [];
  return [...new Set(v.filter((s) => typeof s === 'string' && s.trim()).map((s) => s.trim().slice(0, 40)))].slice(0, 30);
}

/**
 * 설정의 게임 표시 이름(+ 교환 준비물 이름)으로 get_items 검색어 고르기.
 * 다른 이름이 들어 있는 이름은 빼서 중복 검색을 줄인다(검색은 이름 일부로 찾음).
 */
export function itemQueries(settings, extra = []) {
  const names = [...new Set([settings.nameLogs, settings.nameHide, settings.nameFineHide, settings.nameFineHidePlus, ...extra]
    .filter((s) => typeof s === 'string' && s.trim()).map((s) => s.trim()))];
  return names.filter((n) => !names.some((o) => o !== n && n.includes(o))).sort();
}

/** 점호에 쓸 명령들. key는 결과를 찾는 이름. */
export function rollCallCommands(settings, extra = []) {
  const list = [
    { key: 'status', cmd: `${CLI} status` },
    { key: 'daily', cmd: `${CLI} get_daily_missions` },
    { key: 'weekly', cmd: `${CLI} get_weekly_missions` },
    { key: 'growth', cmd: `${CLI} get_growth_guide` },
  ];
  itemQueries(settings, extra).forEach((name, i) => list.push({ key: 'items' + i, cmd: `${CLI} get_items ${b64(JSON.stringify({ name }))}` }));
  list.push(
    { key: 'currencies', cmd: `${CLI} get_currencies` },
    { key: 'inventory', cmd: `${CLI} get_inventory` },
    { key: 'altering', cmd: `${CLI} get_altering_works` },
  );
  return list;
}

function parseJson(s) {
  if (typeof s !== 'string') return undefined;
  const t = s.trim();
  if (!t) return undefined;
  try {
    return JSON.parse(t);
  } catch {
    // 앞뒤에 다른 글이 붙은 경우: 처음 { 또는 [부터 끝까지
    const i = t.search(/[[{]/);
    if (i > 0) {
      try {
        return JSON.parse(t.slice(i));
      } catch {
        return undefined;
      }
    }
    return undefined;
  }
}

/** 응답 본문 꺼내기: { status:'accepted', body } 모양이면 body, 오류 모양이면 undefined */
function bodyOf(v) {
  if (v && typeof v === 'object' && !Array.isArray(v)) {
    if (v.status === 'rejected' || v.status === 'blocked' || typeof v.error === 'string') return undefined;
    if ('body' in v && v.status) return v.body && typeof v.body === 'object' && typeof v.body.error === 'string' ? undefined : v.body;
  }
  return v;
}

/** 결과 어디에든 감독관 팝업(연속 실행 제한) 표시가 있으면 true */
export function isPopup(v) {
  const s = typeof v === 'string' ? v : JSON.stringify(v ?? '');
  return /continuous_run_limit/.test(s) || /"(?:status|error)"\s*:\s*"blocked"/.test(s);
}
/** 막힘 답의 종류(kind): continuous_run_limit(감독관 1시간 팝업)·loading(로딩 화면)·unknown_modal(다른 창) 등. 막힘이 아니면 '' */
export function popupKind(v) {
  if (!isPopup(v)) return '';
  const s = typeof v === 'string' ? v : JSON.stringify(v ?? '');
  if (/continuous_run_limit/.test(s)) return 'continuous_run_limit';
  const m = /"kind"\s*:\s*"([A-Za-z0-9_]+)"/.exec(s);
  return m ? m[1] : 'blocked';
}
/**
 * 화면이 잠깐 가려진 것(로딩 화면·다른 창)만으로 막혔으면 그 종류, 감독관 팝업이 하나라도 있거나 안 막혔으면 ''.
 * 이때는 팝업 대기로 가지 않고 조금 뒤 다시 해 본다(12-19 야근이 loading·unknown_modal에 막혀 끝난 일, 36번)
 */
export function screenBlock(calls) {
  const kinds = (calls || []).filter((c) => c && !c.denied).map((c) => popupKind(c.stdout)).filter(Boolean);
  return kinds.length && kinds.every((k) => k === 'loading' || k === 'unknown_modal') ? kinds[0] : '';
}
/** 화면이 가려졌을 때 다시 해 보는 간격(ms). 다 쓰면 팝업 대기로 넘어감 */
export const SCREEN_RETRY_MS = [20_000, 20_000, 40_000, 60_000, 60_000, 120_000];

const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);

/** get_items 결과 여러 개 → { items: 이름별 합계(가방+창고), bag: 이름별 가방 개수 }. (이름, 위치) 겹침은 하나로. */
export function sumItems(list) {
  const seen = new Map();
  for (const it of list) {
    if (!it || typeof it !== 'object' || typeof it.DisplayName !== 'string' || num(it.Count) === null) continue;
    seen.set(it.DisplayName + '|' + (it.Location ?? ''), { name: it.DisplayName, count: it.Count, loc: it.Location });
  }
  const items = {};
  const bag = {};
  for (const { name, count, loc } of seen.values()) {
    items[name] = (items[name] || 0) + count;
    if (loc === 'inventory') bag[name] = (bag[name] || 0) + count;
  }
  return { items, bag };
}

/**
 * calls(runClaude 결과)와 명령 목록 → { rollCall, connector, ok, result, problems }
 * gameRunning: 게임 프로세스가 떠 있는지(로그아웃 판단용)
 */
export function buildRollCall(list, calls, at, gameRunning) {
  const byCmd = new Map();
  for (const c of calls) if (!byCmd.has(c.command)) byCmd.set(c.command, c);
  const got = {};
  const raw = {};
  const problems = [];
  let disconnected = null;
  let popup = false;
  let denied = 0;
  for (const x of list) {
    const c = byCmd.get(x.cmd);
    if (!c) continue;
    if (c.denied) {
      denied++;
      continue;
    }
    const v = parseJson(c.stdout);
    raw[x.key] = v;
    if (isPopup(c.stdout)) popup = true;
    if (c.exitCode === 5) {
      disconnected = (v && typeof v === 'object' && v.reason) || 'disconnected';
      continue;
    }
    if (c.exitCode !== 0) {
      problems.push(`${x.key} 종료코드 ${c.exitCode}`);
      continue;
    }
    const b = bodyOf(v);
    if (b === undefined) {
      if (x.key !== 'status') problems.push(`${x.key} 오류 ${v && (v.error || (v.body && v.body.error)) ? String(v.error || v.body.error).slice(0, 40) : '응답 형식'}`);
      continue;
    }
    got[x.key] = b;
  }

  const missions = (v) => (Array.isArray(v)
    ? v.filter((m) => m && typeof m === 'object').map((m) => ({ title: String(m.Title ?? ''), cur: num(m.CurrentCount), goal: num(m.GoalCount), done: m.IsCompleted === true }))
    : null);
  const growth = got.growth && Array.isArray(got.growth.Contents)
    ? got.growth.Contents.filter((g) => g && typeof g === 'object').map((g) => ({
      target: String(g.Target ?? ''), dayType: g.DayType === 'Weekly' ? 'Weekly' : 'Daily', unlocked: g.IsUnlocked !== false,
      done: typeof g.IsCompleted === 'boolean' ? g.IsCompleted : null, remaining: num(g.RemainingCount),
    }))
    : null;

  // 아이템: 검색어가 여럿이면 (이름, 위치)로 겹침을 없앤 뒤 이름별 합계. 하나라도 못 읽으면 null(0으로 잘못 세지 않게).
  // bagItems는 가방(inventory)에 있는 것만(교환 준비물 계산용, 창고는 없는 셈).
  const itemKeys = list.filter((x) => x.key.startsWith('items')).map((x) => x.key);
  let items = null;
  let bagItems = null;
  if (itemKeys.length && itemKeys.every((k) => Array.isArray(got[k]))) {
    const t = sumItems(itemKeys.flatMap((k) => got[k]));
    items = t.items;
    bagItems = t.bag;
  }
  let gold = null;
  if (Array.isArray(got.currencies)) {
    const g = got.currencies.find((c) => c && c.DisplayName === '골드');
    gold = g ? num(g.Amount) : null;
  }
  const inv = got.inventory && typeof got.inventory === 'object' ? got.inventory : null;
  const bag = inv ? { cur: num(inv.CurrentInventoryWeightAsDecimal ?? inv.CurrentInventoryWeight), max: num(inv.MaxInventoryWeightAsDecimal ?? inv.MaxInventoryWeight) } : null;
  const alteringDone = got.altering && typeof got.altering === 'object' ? num(got.altering.completedCount) : null;

  const rollCall = { at, daily: missions(got.daily), weekly: missions(got.weekly), growth, items, bagItems, gold, bag, alteringDone };
  const anyData = rollCall.daily || rollCall.weekly || rollCall.growth || rollCall.items;

  let connector = '정상';
  let result;
  let ok = true;
  if (disconnected) {
    ok = false;
    if (disconnected === 'option_off') {
      connector = '끊김';
      result = '실패: 게임 설정에서 AI 커넥터를 켜 주세요([환경설정 > 게임]).';
    } else if (gameRunning) {
      connector = '로그아웃';
      result = '실패: 로그아웃: 원격 화면에서 로그인 필요';
    } else {
      connector = '끊김';
      result = '실패: 게임이 꺼져 있어요.';
    }
  } else if (popup) {
    ok = false;
    connector = '팝업';
    result = '실패: 팝업 확인 필요';
  } else if (!anyData) {
    ok = false;
    connector = calls.length ? '알 수 없음' : '알 수 없음';
    result = denied ? '실패: 감시 훅이 명령을 막았어요(실행기 기록 확인).' : '실패: 커넥터 결과를 받지 못했어요.';
  } else {
    const part = (l) => (l ? `${l.filter((m) => m.done).length}/${l.length}` : '못 읽음');
    result = `완료: 일일 미션 ${part(rollCall.daily)} · 주간 미션 ${part(rollCall.weekly)}`;
    if (problems.length) result += ` (일부 못 읽음: ${problems.join(', ')})`.slice(0, 200);
  }
  return { rollCall: anyData ? rollCall : null, connector, ok, result, problems, denied };
}
