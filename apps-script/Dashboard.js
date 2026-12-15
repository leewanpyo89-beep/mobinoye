// 화면용 전체 상태(dashboard). 읽기만 한다.

function dashboard_() {
  var now = now_();
  var items = listItems_();
  return {
    serverNow: now,
    dayKey: dayKey_(now),
    weekKey: weekKey_(now),
    nextDailyReset: nextDailyReset_(now),
    nextWeeklyReset: nextWeeklyReset_(now),
    items: items,
    checks: currentChecks_(items, now),
    pc: readPc_(),
    commands: recentCommands_(),
    materials: latestMaterials_(),
    settings: readSettings_()
  };
}
