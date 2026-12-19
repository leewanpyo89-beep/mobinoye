// 게임 PC에 Windows 알림 띄우기 (브라우저 권한 없이, 실행기가 직접)
// - Windows PowerShell의 WinRT 알림 API를 쓴다. 따로 설치할 것 없음.
// - 알림 글은 환경변수로 넘기고 XML 글자 노드로만 넣는다(스크립트·XML에 끼워 넣지 않음).
// - 실패해도 실행기는 계속 돈다(기록만).
import { spawn } from 'node:child_process';
import { handText } from './rawplan.mjs';

const PS = 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe';
/** Windows PowerShell의 앱 id (등록 없이 알림을 띄울 수 있음, 알림에 'Windows PowerShell'로 보임) */
export const TOAST_APP_ID = '{1AC14E77-02E7-4E5D-B744-2EB1AE5198B7}\\WindowsPowerShell\\v1.0\\powershell.exe';

const SCRIPT = [
  "$ErrorActionPreference = 'Stop'",
  "$ProgressPreference = 'SilentlyContinue'",
  'try {',
  '[void][Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType = WindowsRuntime]',
  '[void][Windows.Data.Xml.Dom.XmlDocument, Windows.Data.Xml.Dom.XmlDocument, ContentType = WindowsRuntime]',
  '$x = New-Object Windows.Data.Xml.Dom.XmlDocument',
  `$x.LoadXml('<toast><visual><binding template="ToastGeneric"><text/><text/></binding></visual></toast>')`,
  "$t = $x.GetElementsByTagName('text')",
  // $t[0]은 목록을 훑다가 오류가 나므로 Item()으로 꺼낸 뒤 고친다
  '$a = $t.Item(0); $b = $t.Item(1)',
  '[void]$a.AppendChild($x.CreateTextNode($env:MBNY_TOAST_TITLE))',
  '[void]$b.AppendChild($x.CreateTextNode($env:MBNY_TOAST_BODY))',
  '$n = New-Object Windows.UI.Notifications.ToastNotification $x',
  '$n.Tag = $env:MBNY_TOAST_TAG',
  '$n.Group = "mobinoye"',
  `[Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier('${TOAST_APP_ID}').Show($n)`,
  '} catch { [Console]::Error.WriteLine($_.Exception.Message); exit 1 }',
].join('\n');

const ENCODED = Buffer.from(SCRIPT, 'utf16le').toString('base64');

/** 알림 하나. 돌려줌: Promise<{ ok, error }> */
export function showToast(title, body, tag = 'mobinoye') {
  return new Promise((resolve) => {
    const env = {};
    for (const [k, v] of Object.entries(process.env)) if (!/^(MOBINOYE|CLAUDE|ANTHROPIC)/i.test(k)) env[k] = v;
    env.MBNY_TOAST_TITLE = String(title).slice(0, 80);
    env.MBNY_TOAST_BODY = String(body).slice(0, 200);
    env.MBNY_TOAST_TAG = String(tag).replace(/[^A-Za-z0-9_-]/g, '').slice(0, 60) || 'mobinoye';
    let err = '';
    let p;
    try {
      p = spawn(PS, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', ENCODED], { env, windowsHide: true });
    } catch (e) {
      resolve({ ok: false, error: String(e && e.message) });
      return;
    }
    const timer = setTimeout(() => p.kill(), 20_000);
    p.stderr.setEncoding('utf8');
    p.stderr.on('data', (d) => {
      if (err.length < 500) err += d;
    });
    p.on('error', (e) => (err += String(e && e.message)));
    p.on('close', (code) => {
      clearTimeout(timer);
      resolve({ ok: code === 0, error: code === 0 ? '' : err.trim().slice(0, 300) || 'code ' + code });
    });
  });
}

const CONNECTOR_TOAST = {
  팝업: ['감독관 등장: 팝업 확인 필요', '게임 화면의 확인 팝업을 누르고 앱에서 [눌렀어요]를 눌러 주세요. 노동은 기다렸다가 이어서 해요.'],
  로그아웃: ['로그아웃: 원격 화면에서 로그인 필요', '다시 로그인할 때까지 자동 점호는 쉬어요.'],
  끊김: ['커넥터 끊김', '게임이 켜져 있는지, [환경설정 > 게임]의 AI 커넥터가 켜져 있는지 확인해 주세요.'],
};

/** 연결 상태가 바뀔 때 알림 { title, body, key } (알릴 게 없으면 null). night: 야근을 거는 중 */
export function toastForConnector(prev, next, night = false) {
  if (prev === next || !CONNECTOR_TOAST[next]) return null;
  const [title, text] = CONNECTOR_TOAST[next];
  const body = night ? text.replace('노동은 기다렸다가 이어서 해요.', '그러면 야근을 이어서 걸어요.') : text;
  return { title, body, key: 'conn-' + next, repeatMs: 10 * 60_000 }; // 상태가 바뀔 때만 오므로 짧게
}

/** 채집 도구가 없거나 고장(다른 도구도 없음): 도구마다 6시간에 한 번 */
export function toastForTool(tool, item) {
  return {
    title: `${tool} 필요`,
    body: `${item} 채집 도구가 없거나 고장났어요. 가방에 새 도구를 넣어 주세요(앱에도 적었어요).`,
    key: 'tool-' + tool,
    repeatMs: 6 * 3_600_000,
  };
}

/** 채집 중 하루 FALL_DAY_MAX번 넘어져서 다음 06:00까지 쉼(25번): 채집물마다 하루 한 번 */
export function toastForFall(item, n, buyQty = 0) {
  return {
    title: `${item}: 오늘 ${n}번 넘어져서 내일 06:00까지 쉬어요`,
    body: `${item} 채집 중에 공격받아 넘어졌어요. 필요하면 게임에서 직접 캐거나 구해 주세요${buyQty > 0 ? `(교환·미션에 모자란 ${buyQty}개는 앱 '사다 주세요'에 올렸어요)` : ''}.`,
    key: 'fall-' + item,
    repeatMs: 12 * 3_600_000,
  };
}

/** 가공이 시설 레벨 부족으로 실제로 막힘(22번): 가공마다 3시간에 한 번 */
export function toastForAlterBlock(name, fac, same) {
  return {
    title: same ? `${name}: 커넥터로 못 넣음` : `${name}: 시설 레벨 부족`,
    body: same
      ? `같은 이름 가공이 여럿이라 이름으로 넣으면 시설 레벨이 모자란 레시피가 들어가요. 게임에서 직접 넣거나 ${fac || '가공 시설'} 레벨을 올려 주세요(레벨이 오르면 바로 다시 해요).`
      : `${fac || '가공 시설'} 레벨이 모자라 못 넣었어요. 30분 뒤에 다시 해요.`,
    key: 'alter-' + name,
    repeatMs: 3 * 3_600_000,
  };
}

/** 가방이 차서 레벨업 채집을 쉼: 6시간에 한 번. 그 때문에 할 일이 없어 쉬는 동안(resting)은 1시간마다(27번 나) */
export function toastForBag(pct, resting = false, raw = false) {
  return {
    title: '가방 정리 필요',
    body: resting
      ? `가방 ${pct}%라 채집을 못 해서 할 일 없이 쉬고 있어요. 가방을 정리해 주세요.`
      : raw
        ? `가방 ${pct}%: 원재료 캐기를 쉬고 가방에 있는 것만 가공해요. 창고로 옮기거나 정리해 주세요.`
        : `가방 ${pct}%: 레벨업·기본 재료 채집을 쉬고 교환 부족분만 캐요. 가방을 정리해 주세요.`,
    key: 'bag-full',
    repeatMs: (resting ? 1 : 6) * 3_600_000,
  };
}

/**
 * 사람이 게임에서 넣을 큰 묶음(목재 50개짜리): 시설이 비거나 곧 빌 때. x: lib/rawplan.mjs handNow.
 * 30분마다 다시, 야근·팝업 대기 중(once)에는 3시간에 한 번
 */
export function toastForHand(x, once = false) {
  return {
    title: `${x.name} ${x.makes}개짜리 넣기`,
    body: `${handText(x)} · 빈 칸 ${x.free}개`,
    key: 'hand-' + x.name,
    repeatMs: once ? 3 * 3_600_000 : 30 * 60_000,
  };
}

/**
 * 같은 알림(key)을 다시 보내도 되는지: 마지막으로 보낸 때(at)부터 이번 알림의 repeatMs가 지났으면.
 * 같은 key라도 간격이 다를 수 있어서(가방: 평소 6시간, 쉬는 동안 1시간) 보낸 시각으로 센다. 예전 기록(at 없음)은 until − repeatMs.
 */
export function toastDue(old, now, repeatMs = 0) {
  if (!old || typeof old !== 'object') return true;
  const at = typeof old.at === 'number' ? old.at : (Number(old.until) || 0) - repeatMs;
  return now - at >= repeatMs;
}

const KIND_LABEL = { 점호: '점호', 노동: '노동', 준비: '교환 준비', 야근: '야근 걸기', 퇴근: '퇴근', 수거: '가공품 수거', 채집: '채집', 자유: '명령창', 팝업확인: '팝업 확인' };

/**
 * 지시 결과 알림 { title, body, key } 또는 null
 * - 실패만 알림. 거절(마비노기와 상관없는 명령창)은 안 알림.
 * - 팝업·로그아웃·끊김은 연결 상태 알림이 따로 뜨므로 안 알림.
 * - 노동·교환 준비는 끝날 때 완료든 실패든 알림.
 */
export function toastForResult(cmd, status, result) {
  const text = String(result || '').replace(/^실패:\s*/, '').trim();
  const label = cmd.kind === '채집' && cmd.text ? String(cmd.text).slice(0, 30) : KIND_LABEL[cmd.kind] || cmd.kind;
  if (cmd.kind === '노동' || cmd.kind === '준비' || cmd.kind === '야근') {
    const name = KIND_LABEL[cmd.kind];
    return { title: status === '완료' ? name + ' 끝' : name + ' 멈춤', body: text || status, key: 'labor-' + cmd.id, repeatMs: 3 * 3_600_000 };
  }
  if (status !== '실패' || /^거절/.test(text)) return null;
  if (/팝업 확인 필요|로그아웃|AI 커넥터/.test(text)) return null;
  return { title: label + ' 실패', body: text || '실패', key: 'fail-' + text, repeatMs: 3 * 3_600_000 }; // 자동 점호가 같은 이유로 계속 실패해도 3시간에 한 번
}
