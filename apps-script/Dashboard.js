// 화면용 전체 상태(dashboard). 시트는 읽기만 한다(캐시에 '앱 열림'만 남김).

function dashboard_() {
  var now = now_();
  appSeenPut_();
  tcachePrefetch_(TCACHE_TABS_, [[TAB_MATERIALS_, MAT_CACHE_KEY_]]); // 자주 읽는 탭과 마지막 재료를 캐시 호출 한 번으로
  var items = listItems_();
  var mat = latestMaterials_();
  return {
    serverNow: now,
    dayKey: dayKey_(now),
    weekKey: weekKey_(now),
    nextDailyReset: nextDailyReset_(now),
    nextWeeklyReset: nextWeeklyReset_(now),
    items: items,
    checks: currentChecks_(items, now),
    pc: readPc_(now),
    commands: recentCommands_(),
    materials: mat,
    settings: readSettings_(),
    prep: currentPrep_(items, now, mat)
  };
}
