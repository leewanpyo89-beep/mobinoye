// 처음 설정: Apps Script 편집기에서 setup을 한 번 실행한다(여러 번 실행해도 된다).
// - 없는 탭·머리글만 추가, 비어 있는 첫 시트는 '항목'으로 이름을 바꿔 쓴다.
// - 항목이 하나도 없을 때만 처음 항목 9개를 넣는다(docs/API.md 7장).
// - 설정·PC상태에 없는 키만 넣는다.
// - SECRET_TOKEN이 있는지만 기록한다(값은 절대 기록하지 않음).

/** 처음 항목 9개 (디자인 2차안 그대로) */
function seedItemDefs_() {
  return [
    { cycle: '매일', title: '일일 미션', desc: '미션 진행도 · 자동', kind: '자동', autoKey: 'mission:daily' },
    { cycle: '매일', title: '트레이시 · 생가죽 교환', desc: '통나무 1개씩 하루 10회', kind: '자동', autoKey: 'barter:tracy_hide' },
    { cycle: '매일', title: '트레이시 · 상급 생가죽 교환', desc: '통나무 10개씩 하루 10회', kind: '자동', autoKey: 'barter:tracy_fine' },
    { cycle: '매일', title: '말콤 · 생가죽 구매', desc: '상점 · 30개', kind: '자동', autoKey: 'shop:malcolm_hide' },
    { cycle: '매일', title: '코너 · 상급 생가죽+ 구매', desc: '상점 · 30개', kind: '자동', autoKey: 'shop:connor_fineplus' },
    { cycle: '매일', title: '아르바이트', desc: '커넥터로 못 읽어요', kind: '직접', autoKey: '' },
    { cycle: '매주', title: '주간 미션', desc: '미션 진행도 · 자동', kind: '자동', autoKey: 'mission:weekly' },
    { cycle: '매주', title: '어비스', desc: '성장 가이드', kind: '자동', autoKey: 'growth:abyss' },
    { cycle: '매주', title: '레이드', desc: '성장 가이드', kind: '자동', autoKey: 'growth:raid' }
  ];
}

function setup() {
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(30000)) throw new Error('다른 작업이 진행 중이에요. 잠시 뒤 다시 실행해 주세요.');
  IN_LOCK_ = true;
  try {
    resetRequest_();
    var ss = ss_();
    var summary = { tabsCreated: [], renamedFirstSheet: false, itemsSeeded: 0, settingsAdded: 0, pcKeysAdded: 0, tokenSet: false };

    // 새 스프레드시트의 빈 첫 시트('시트1')는 '항목' 탭으로 바꿔 쓴다.
    if (!ss.getSheetByName(TAB_ITEMS_)) {
      var first = ss.getSheets()[0];
      if (first && TAB_ORDER_.indexOf(first.getName()) < 0 && first.getLastRow() === 0 && first.getLastColumn() === 0) {
        first.setName(TAB_ITEMS_);
        textFormatAll_(first);
        first.setFrozenRows(1);
        summary.renamedFirstSheet = true;
      }
    }

    TAB_ORDER_.forEach(function (name) {
      var existed = !!ss.getSheetByName(name);
      ensureSheet_(name);
      if (!existed) summary.tabsCreated.push(name);
    });

    summary.itemsSeeded = seedItems_();
    summary.settingsAdded = ensureSettingsKeys_();
    summary.pcKeysAdded = ensurePcKeys_();
    SpreadsheetApp.flush();
    tcacheInvalidate_(TCACHE_TABS_); // 탭을 만들거나 바꿨을 수 있으니 표 캐시는 모두 버린다

    var secret = getSecret_();
    summary.tokenSet = !!secret;
    Logger.log('모비노예 setup 완료: 새 탭 ' + summary.tabsCreated.length + '개, 처음 항목 ' + summary.itemsSeeded +
      '개, 설정 키 ' + summary.settingsAdded + '개, PC상태 키 ' + summary.pcKeysAdded + '개 추가');
    if (!secret) {
      Logger.log('SECRET_TOKEN: 없음 → 프로젝트 설정 > 스크립트 속성에 SECRET_TOKEN을 추가하세요(없으면 모든 요청을 거절해요).');
    } else if (secret.length < 32) {
      Logger.log('SECRET_TOKEN: 설정됨(그런데 짧아요. tools/new-token.ps1로 만든 값을 쓰세요).');
    } else {
      Logger.log('SECRET_TOKEN: 설정됨');
    }
    return summary;
  } finally {
    IN_LOCK_ = false;
    lock.releaseLock();
  }
}

/** 항목 탭에 데이터 줄이 하나도 없을 때만 처음 항목을 넣는다. 넣은 개수를 돌려준다. */
function seedItems_() {
  var t = openTable_(TAB_ITEMS_, true);
  var hasData = t.rows.some(function (r) {
    return r.v.some(function (v) { return String(v).trim() !== ''; });
  });
  if (hasData) return 0;
  var orders = { '매일': 0, '매주': 0 };
  var rows = seedItemDefs_().map(function (d) {
    return {
      'id': Utilities.getUuid(), '제목': d.title, '설명': d.desc, '주기': d.cycle, '구분': d.kind,
      '자동키': d.autoKey, '순서': orders[d.cycle]++, '삭제됨': ''
    };
  });
  appendRows_(t, rows);
  return rows.length;
}
