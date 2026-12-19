// 설정 (설정 탭: 키, 값, 설명)
// - 아는 키만 받고(화이트리스트), 숫자 키는 숫자로 바꿔 범위를 검사한다.
// - remoteUrl은 https://로 시작할 때만 받는다.
// - 노동 기준(제작표·기본 재료·후반 재료·레벨업 표)은 목록(json)이다. 시트에는 JSON 글자로 두고, 줄마다 검사·정리한다.

/**
 * 설정 정의: 기본값·종류·범위·설명 (docs/API.md Settings와 같아야 한다)
 * - type 'choice'는 options 중 하나(시트에 없거나 틀리면 기본값)
 * - label: 오류 안내에 쓰는 한국어 이름(화면 토스트에 그대로 나간다. 영어 키를 쓰지 않는다)
 * - desc: 설정 탭 '설명' 칸에 넣는 글
 */
function settingDefs_() {
  return [
    { key: 'remoteName', type: 'text', def: 'Chrome 원격 데스크톱', max: 40, label: '원격 화면 앱 이름', desc: '원격 화면 앱 이름' },
    { key: 'remoteUrl', type: 'url', def: 'https://remotedesktop.google.com/access', max: 500, label: '원격 화면 링크', desc: '원격 화면 링크 (https://로 시작해야 함)' },
    { key: 'rollCallAlertHour', type: 'int', def: 22, min: 0, max: 23, label: '점호 알림 시작 시각', desc: "'아직 점호 안 했어요' 알림 시작 시각(시, 0~23)" },
    { key: 'popupLimitMin', type: 'int', def: 60, min: 1, max: 1440, label: '감독관 팝업 한도(분)', desc: '감독관 팝업 추정 한도(분): 커넥터 사용 시간 합, 쉬어도 다시 세지 않음' },
    { key: 'tracyHideLimit', type: 'int', def: 10, min: 0, max: 1000, label: '트레이시 생가죽 하루 횟수', desc: '트레이시 생가죽 교환: 하루 횟수' },
    { key: 'tracyHideLogs', type: 'int', def: 1, min: 0, max: 10000, label: '트레이시 생가죽 통나무 개수', desc: '트레이시 생가죽 교환: 1회당 통나무 개수' },
    { key: 'tracyFineLimit', type: 'int', def: 10, min: 0, max: 1000, label: '트레이시 상급 생가죽 하루 횟수', desc: '트레이시 상급 생가죽 교환: 하루 횟수' },
    { key: 'tracyFineLogs', type: 'int', def: 10, min: 0, max: 10000, label: '트레이시 상급 생가죽 통나무 개수', desc: '트레이시 상급 생가죽 교환: 1회당 통나무 개수' },
    { key: 'malcolmQty', type: 'int', def: 30, min: 0, max: 10000, label: '말콤 생가죽 개수', desc: '말콤 생가죽 구매 개수' },
    { key: 'malcolmGold', type: 'int', def: 7500, min: 0, max: 1000000000, label: '말콤 생가죽 골드', desc: '말콤 생가죽 구매 골드' },
    { key: 'connorQty', type: 'int', def: 30, min: 0, max: 10000, label: '코너 상급 생가죽+ 개수', desc: '코너 상급 생가죽+ 구매 개수' },
    { key: 'connorGold', type: 'int', def: 18000, min: 0, max: 1000000000, label: '코너 상급 생가죽+ 골드', desc: '코너 상급 생가죽+ 구매 골드' },
    { key: 'goldTolerance', type: 'int', def: 5000, min: 0, max: 1000000000, label: '골드 허용 오차', desc: '골드 검산 허용 오차' },
    { key: 'nameLogs', type: 'text', def: '통나무', max: 30, label: '게임 표시 이름(통나무)', desc: '게임 표시 이름: 통나무' },
    { key: 'nameHide', type: 'text', def: '생가죽', max: 30, label: '게임 표시 이름(생가죽)', desc: '게임 표시 이름: 생가죽' },
    { key: 'nameFineHide', type: 'text', def: '상급 생가죽', max: 30, label: '게임 표시 이름(상급 생가죽)', desc: '게임 표시 이름: 상급 생가죽' },
    { key: 'nameFineHidePlus', type: 'text', def: '상급 생가죽+', max: 30, label: '게임 표시 이름(상급 생가죽+)', desc: '게임 표시 이름: 상급 생가죽+' },
    { key: 'modelRollCall', type: 'model', def: 'haiku', max: 64, label: '점호 모델', desc: '실행기 모델: 점호' },
    { key: 'modelCollect', type: 'model', def: 'haiku', max: 64, label: '수거 모델', desc: '실행기 모델: 수거' },
    { key: 'modelLabor', type: 'model', def: 'haiku', max: 64, label: '노동 모델', desc: '실행기 모델: 노동(할 일 목록 실행만)' },
    { key: 'modelChat', type: 'model', def: 'sonnet', max: 64, label: '명령창 모델', desc: '실행기 모델: 명령창' },
    { key: 'laborPlan', type: 'choice', options: ['아랫단계', '전체'], def: '아랫단계', label: '노동 방식', desc: "노동: '아랫단계'면 목재·금속·옷감·가죽 시설을 첫 단계 가공으로 늘 채우고 남는 시간에만 목표(요리·약품), 야근 때만 후반 재료의 긴 가공, '전체'면 목표·레벨업·미션·교환 준비·제작까지" },
    { key: 'homeTasks', type: 'choice', options: ['숨김', '보임'], def: '숨김', label: '첫 화면 할 일 칸', desc: '첫 화면: 일일미션·숙제·교환 할 일 칸 (숨김/보임)' },
    { key: 'homeStore', type: 'choice', options: ['숨김', '보임'], def: '숨김', label: '첫 화면 곳간·공방 칸', desc: '첫 화면: 교환 준비물·사다 주세요·가공 시설 표 칸 (숨김/보임)' },
    { key: 'laborBlockHours', type: 'int', def: 3, min: 1, max: 48, label: '막힌 일 쉬는 시간(시간)', desc: '노동: 레벨·시설·도구·레시피로 막힌 일을 쉬는 시간' },
    { key: 'laborLevelKeep', type: 'int', def: 20, min: 1, max: 999, label: '레벨업 결과물 최대(개)', desc: '노동: 레벨업으로 만든 것이 가방에 이보다 많으면(이번 주 교환에 쓸 양은 빼고) 그 레시피는 쉼' },
    { key: 'laborBagMax', type: 'int', def: 85, min: 50, max: 100, label: '가방 정리 기준(%)', desc: '노동: 가방이 이만큼 차면 레벨업·기본 재료 채집은 쉬고(교환 부족분만 캠) 앱·PC에 가방 정리 필요를 알려요' },
    { key: 'laborLevelGather', type: 'int', def: 30, min: 5, max: 100, label: '레벨업 채집 개수(개)', desc: '노동: 채집 스킬 레벨업으로 한 번에 캘 개수(그만큼 캤을 즈음 멈춤)' },
    { key: 'laborUnitMin', type: 'int', def: 20, min: 5, max: 120, label: '노동 한 단위(분)', desc: '노동: 가공 시설 작업이 이보다 짧으면 다 끝난 뒤 들르고, 길면 마지막 작업이 시작할 때 들러요' },
    { key: 'laborFishMin', type: 'int', def: 10, min: 1, max: 60, label: '자동 낚시 시간(분)', desc: '노동: 자동 낚시를 켜고 기다리는 시간' },
    { key: 'laborLevelFirst', type: 'text', def: '중갑 제작, 경갑 제작', max: 100, label: '레벨업 먼저 할 스킬', desc: "노동: 레벨업을 먼저 할 생활 스킬(쉼표로, 앞쪽부터). 그다음은 레벨 낮은 순. '없음'이면 레벨 낮은 순만" },
    { key: 'laborRecipes', type: 'json', def: [], max: 80, label: '교환 물품 제작표', desc: '노동: 물품 → 방법(요리/제작/가공/채집/낚시/직접) → 재료 (JSON)' },
    { key: 'laborBase', type: 'json', def: [], max: 40, label: '기본 재료 보유량', desc: '노동: 기본 재료 최소·최대 보유량 (JSON)' },
    { key: 'laborLate', type: 'json', def: [], max: 60, label: '후반 재료 목표', desc: '노동: 후반 재료(가공품) 목표 수량 (JSON)' },
    { key: 'laborLevel', type: 'json', def: [], max: 40, label: '레벨업 표', desc: '노동: 생활 스킬별 레벨업 작업 (JSON)' },
    { key: 'laborTargets', type: 'json', def: [{ name: '최상급 치명타 비약', keep: 15 }, { name: '상급 산성 마법 유탄', keep: 0 }, { name: '파이크퍼치 필레 리소토', keep: 5 }], max: 10, label: '목표(계속 만들 것)', desc: '노동: 계속 만들 목표 물품과 가방에 둘 개수(유지 수, 0이면 안 만듦) (JSON)' },
    { key: 'buyShops', type: 'json', def: [], max: 40, label: '사다 주세요 상점표', desc: '사다 주세요: 재료별 상점·가격(골드) (JSON)' }
  ];
}

var LABOR_HOWS_ = ['요리', '제작', '가공', '채집', '낚시', '직접'];
var LABOR_JSON_MAX_ = 40000; // 시트 칸 하나에 들어가게

/** 노동 기준 목록 검사·정리. 잘못된 줄이 있으면 '라벨 N번째 줄: …' 안내로 bad_request */
function cleanLaborList_(d, v) {
  var label = d.label;
  if (typeof v === 'string') {
    try {
      v = JSON.parse(v);
    } catch (e) {
      throw badRequest_(label + ' 형식이 잘못됐어요.');
    }
  }
  if (!Array.isArray(v)) throw badRequest_(label + ' 형식이 잘못됐어요.');
  if (v.length > d.max) throw badRequest_(label + '는 ' + d.max + '줄까지만 돼요.');
  var seen = {};
  var out = [];
  for (var i = 0; i < v.length; i++) {
    var at = label + ' ' + (i + 1) + '번째 줄';
    var r = v[i];
    if (!isPlainObject_(r)) throw badRequest_(at + ' 형식이 잘못됐어요.');
    var name = laborName_(r.name, at + ' 이름');
    var row;
    if (d.key === 'laborRecipes') {
      if (LABOR_HOWS_.indexOf(r.how) < 0) throw badRequest_(at + ': 방법은 ' + LABOR_HOWS_.join('/') + ' 중 하나예요.');
      var inputs = r.inputs === undefined || r.inputs === null ? [] : r.inputs;
      if (!Array.isArray(inputs) || inputs.length > 10) throw badRequest_(at + ': 재료는 10개까지예요.');
      row = {
        name: name, how: r.how, makes: laborInt_(r.makes === undefined || r.makes === null ? 1 : r.makes, 1, 1000, at + ' 한 번에 만드는 수'),
        variant: laborVariant_(r.variant, at),
        inputs: inputs.map(function (x, j) {
          if (!isPlainObject_(x)) throw badRequest_(at + ' 재료 형식이 잘못됐어요.');
          return { name: laborName_(x.name, at + ' ' + (j + 1) + '번째 재료'), qty: laborInt_(x.qty, 1, 10000, at + ' 재료 수') };
        })
      };
    } else if (d.key === 'laborBase') {
      var min = laborInt_(r.min, 0, 100000, at + ' 최소');
      var max = r.max === undefined || r.max === null || r.max === '' ? min * 2 : laborInt_(r.max, 0, 200000, at + ' 최대');
      if (max < min) throw badRequest_(at + ': 최대는 최소보다 작을 수 없어요.');
      row = { name: name, min: min, max: max };
    } else if (d.key === 'laborLate') {
      row = { name: name, target: laborInt_(r.target, 1, 100000, at + ' 목표') };
    } else if (d.key === 'laborTargets') {
      row = { name: name, keep: laborInt_(r.keep, 0, 100000, at + ' 유지 수') };
    } else if (d.key === 'buyShops') {
      var shop = r.shop === undefined || r.shop === null ? '' : laborShop_(r.shop, at);
      var price = r.price === undefined || r.price === null || r.price === '' ? null : laborInt_(r.price, 0, 1000000000, at + ' 가격');
      if (!shop && price === null) throw badRequest_(at + ': 상점이나 가격 중 하나는 있어야 해요.');
      row = { name: name, shop: shop, price: price };
    } else {
      var skill = laborName_(r.skill, at + ' 스킬');
      if (['요리', '제작', '가공', '채집', '낚시'].indexOf(r.how) < 0) throw badRequest_(at + ': 방법은 요리/제작/가공/채집/낚시 중 하나예요.');
      if (seen['s:' + skill]) throw badRequest_(at + ': ' + skill + '이(가) 두 번 있어요.');
      seen['s:' + skill] = true;
      row = { skill: skill, how: r.how, name: name, variant: laborVariant_(r.variant, at), count: laborInt_(r.count === undefined || r.count === null ? 1 : r.count, 1, 20, at + ' 횟수') };
      out.push(row);
      continue;
    }
    if (seen[name]) throw badRequest_(at + ': ' + name + '이(가) 두 번 있어요.');
    seen[name] = true;
    out.push(row);
  }
  if (JSON.stringify(out).length > LABOR_JSON_MAX_) throw badRequest_(label + '가 너무 길어요.');
  return out;
}
function laborName_(v, what) {
  if (typeof v !== 'string' || !v.trim()) throw badRequest_(what + '이(가) 비어 있어요.');
  var s = v.replace(/[\u0000-\u001F\u007F]/g, ' ').trim();
  if (s.length > 40) throw badRequest_(what + '은(는) 40자까지예요.');
  return s;
}
function laborShop_(v, at) {
  if (typeof v !== 'string') throw badRequest_(at + ' 상점 형식이 잘못됐어요.');
  var s = v.replace(/[\u0000-\u001F\u007F]/g, ' ').trim();
  if (s.length > 40) throw badRequest_(at + ' 상점은 40자까지예요.');
  return s;
}
function laborInt_(v, min, max, what) {
  var n = typeof v === 'number' ? v : (typeof v === 'string' && v.trim() !== '' ? Number(v.trim()) : NaN);
  if (!isFinite(n) || Math.round(n) !== n || n < min || n > max) throw badRequest_(what + '은(는) ' + min + '~' + max + ' 사이 정수예요.');
  return n;
}
function laborVariant_(v, at) {
  if (v === undefined || v === null || v === '') return null;
  return laborInt_(v, 0, 99, at + ' 변형 번호');
}

/** 값 하나 검사·변환. 잘못되면 bad_request (안내 글에는 영어 키 대신 한국어 label을 쓴다) */
function coerceSetting_(d, v) {
  var label = d.label || d.desc;
  if (d.type === 'json') return cleanLaborList_(d, v);
  if (d.type === 'int') {
    var n = typeof v === 'number' ? v : (typeof v === 'string' && v.trim() !== '' ? Number(v.replace(/,/g, '').trim()) : NaN);
    if (!isFinite(n)) throw badRequest_(label + ' 값은 숫자여야 해요.');
    n = Math.round(n);
    if (n < d.min || n > d.max) throw badRequest_(label + ' 값은 ' + d.min + '~' + d.max + ' 사이여야 해요.');
    return n;
  }
  if (d.type === 'choice') {
    if (d.options.indexOf(v) < 0) throw badRequest_(label + ' 값은 ' + d.options.join('/') + ' 중 하나예요.');
    return v;
  }
  var s = textArg_(typeof v === 'number' ? String(v) : v, label, d.max, { required: true });
  if (d.type === 'url' && !isHttpsUrl_(s)) throw badRequest_(label + '는 https://로 시작해야 해요.');
  if (d.type === 'model' && !/^[A-Za-z0-9._\[\]-]{1,64}$/.test(s)) throw badRequest_(label + ' 이름 형식이 잘못됐어요.');
  return s;
}

/** 'https://'(소문자)로 시작하고 공백·따옴표·꺾쇠가 없는 링크만 */
function isHttpsUrl_(s) {
  return /^https:\/\/[^\s<>"'`\\]+$/.test(s);
}

/** 시트에서 읽은 글자 → 값. 잘못된 값은 기본값 */
function settingFromText_(d, text) {
  try {
    if (text === '' || text === null || text === undefined) return d.def;
    return coerceSetting_(d, text);
  } catch (e) {
    return d.def;
  }
}

/** 화면용 Settings: 시트에 없는 키는 기본값 */
function readSettings_() {
  var t = openTable_(TAB_SETTINGS_, false);
  var rows = keyRows_(t);
  var out = {};
  settingDefs_().forEach(function (d) {
    out[d.key] = hasOwn_(rows, d.key) ? settingFromText_(d, get_(t, rows[d.key], '값').trim()) : d.def;
  });
  return out;
}

/** settingsSave: 아는 키만, 숫자는 숫자로. 하나라도 잘못되면 아무것도 저장하지 않는다. */
function settingsSave_(b) {
  if (!isPlainObject_(b.settings)) throw badRequest_('설정 형식이 잘못됐어요.');
  var input = b.settings;
  var changes = [];
  settingDefs_().forEach(function (d) {
    if (hasOwn_(input, d.key) && input[d.key] !== undefined) {
      changes.push({ d: d, value: coerceSetting_(d, input[d.key]) });
    }
  });

  if (changes.length) {
    var t = openTable_(TAB_SETTINGS_, true);
    var rows = keyRows_(t);
    var add = [];
    changes.forEach(function (c) {
      var text = c.d.type === 'json' ? JSON.stringify(c.value) : c.value;
      if (hasOwn_(rows, c.d.key)) {
        set_(t, rows[c.d.key], { '값': text });
        writeRow_(t, rows[c.d.key]);
      } else {
        add.push({ '키': c.d.key, '값': text, '설명': c.d.desc });
      }
    });
    appendRows_(t, add);
  }
  return { settings: readSettings_() };
}

/** setup용: 설정 탭에 없는 키만 기본값으로 넣는다. 넣은 개수를 돌려준다. */
function ensureSettingsKeys_() {
  var t = openTable_(TAB_SETTINGS_, true);
  var rows = keyRows_(t);
  var add = [];
  settingDefs_().forEach(function (d) {
    if (!hasOwn_(rows, d.key)) add.push({ '키': d.key, '값': d.type === 'json' ? JSON.stringify(d.def) : d.def, '설명': d.desc });
  });
  appendRows_(t, add);
  return add.length;
}
