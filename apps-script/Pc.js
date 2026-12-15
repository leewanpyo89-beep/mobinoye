// 집 PC 상태(PC상태 탭: 키, 값)와 재료(재료 탭 마지막 기록) 읽기
// 값은 실행기(2단계)가 쓴다. 여기서는 읽어서 화면용 모양으로만 바꾼다.

var PC_KEYS_ = ['마지막보고', '게임실행', '커넥터상태', '현재작업id', '진행도', '마지막점호',
  '마지막점호성공', '감독관확인까지분', '실행기시작', '실행기id', '마지막오류', '직접요리', '지금할일', '다음할일', '막힌일'];
var CONNECTORS_ = ['정상', '팝업', '끊김', '로그아웃', '알 수 없음'];

/** PC상태 탭 → { 키: 값 글자 } */
function readPcMap_() {
  var t = openTable_(TAB_PC_, false);
  var rows = keyRows_(t);
  var out = {};
  for (var k in rows) {
    if (hasOwn_(rows, k)) out[k] = get_(t, rows[k], '값');
  }
  return out;
}

function pcText_(m, key) {
  return hasOwn_(m, key) ? String(m[key]) : '';
}

/** 화면용 PcState */
function readPc_() {
  var m = readPcMap_();
  var game = pcText_(m, '게임실행').trim().toLowerCase();
  var connector = pcText_(m, '커넥터상태').trim();
  var popup = numOr_(pcText_(m, '감독관확인까지분'), null);
  return {
    lastReport: parseKst_(pcText_(m, '마지막보고').trim()),
    gameRunning: game === 'true' ? true : (game === 'false' ? false : null),
    connector: CONNECTORS_.indexOf(connector) >= 0 ? connector : '알 수 없음',
    currentCmdId: pcText_(m, '현재작업id').trim(),
    progress: pcText_(m, '진행도'),
    lastRollCall: parseKst_(pcText_(m, '마지막점호').trim()),
    lastRollCallOk: parseKst_(pcText_(m, '마지막점호성공').trim()),
    popupMinutes: popup,
    runnerStart: parseKst_(pcText_(m, '실행기시작').trim()),
    lastError: pcText_(m, '마지막오류'),
    manualCook: pcText_(m, '직접요리').split(',').map(function (x) { return x.trim(); }).filter(Boolean),
    planNow: pcText_(m, '지금할일'),
    planNext: pcText_(m, '다음할일'),
    blocked: pcText_(m, '막힌일').split('\n').map(function (x) { return x.trim(); }).filter(Boolean)
  };
}

/** setup용: PC상태 탭에 없는 키만 빈 값으로 넣는다. 넣은 개수를 돌려준다. */
function ensurePcKeys_() {
  var t = openTable_(TAB_PC_, true);
  var rows = keyRows_(t);
  var add = [];
  PC_KEYS_.forEach(function (k) {
    if (!hasOwn_(rows, k)) add.push({ '키': k, '값': '' });
  });
  appendRows_(t, add);
  return add.length;
}

/** 화면용 Materials: 재료 탭에서 시각이 가장 늦은 줄 (없으면 null) */
function latestMaterials_() {
  var t = openTable_(TAB_MATERIALS_, false);
  var best = null;
  var bestAt = -1;
  for (var i = 0; i < t.rows.length; i++) {
    var r = t.rows[i];
    var at = parseKst_(get_(t, r, '시각').trim());
    if (at === null) continue;
    if (at >= bestAt) {
      best = r;
      bestAt = at;
    }
  }
  if (!best) return null;
  var n = function (h) { return numOr_(get_(t, best, h), 0); };
  return {
    at: bestAt,
    dayKey: get_(t, best, '게임일').trim(),
    logs: n('통나무'),
    hide: n('생가죽'),
    fineHide: n('상급 생가죽'),
    fineHidePlus: n('상급 생가죽+'),
    gold: n('골드'),
    bagWeight: n('가방무게'),
    bagMax: n('가방최대'),
    alteringDone: n('가공완료'),
    bagItems: bagItemsFromText_(get_(t, best, '가방목록'))
  };
}

/** 재료 탭 '가방목록' 글자({ 이름: 가방 개수 }) → 객체 (비었거나 틀리면 null = 아직 못 읽음) */
function bagItemsFromText_(text) {
  var s = String(text || '').trim();
  if (!s) return null;
  try {
    var v = JSON.parse(s);
    if (!isPlainObject_(v)) return null;
    var out = {};
    for (var k in v) {
      if (hasOwn_(v, k) && typeof v[k] === 'number' && isFinite(v[k])) out[k] = v[k];
    }
    return out;
  } catch (e) {
    return null;
  }
}
