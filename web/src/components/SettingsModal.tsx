import { Loader2, QrCode } from 'lucide-react';
import { toDataURL } from 'qrcode';
import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import type { Actions } from '../hooks/useActions';
import { notifyPermission, requestNotify, showNotify } from '../hooks/useDesktopNotify';
import { useNow } from '../hooks/useNow';
import { errorText, pairStart } from '../lib/api';
import { maskApiUrl, maskToken } from '../lib/connect';
import { splitRemaining } from '../lib/period';
import { baseToText, lateToText, levelToText, parseBase, parseLate, parseLevel, parseRecipes, parseShops, parseTargets, recipesToText, shopsToText, targetsToText } from '../lib/laborText';

/** 레벨업 먼저 할 스킬: 서버의 '없음'은 빈칸으로 보여줌 */
const firstOf = (v: string) => (v === '없음' ? '' : v || '');
import type { Conn } from '../lib/storage';
import type { Settings } from '../lib/types';
import { ModalFrame } from './ModalFrame';

const INPUT =
  'w-full min-h-[44px] bg-[#0B0C0E] border border-[#242730] rounded px-3 text-[14px] text-[#EDEDEF] outline-none focus:border-[#4B5160]';
const BTN_SUB =
  'min-h-[44px] px-3 rounded bg-[#1C1E24] border border-[#2A2D35] hover:bg-[#242730] text-[13.5px] font-medium text-[#EDEDEF] flex items-center justify-center gap-2 transition-colors disabled:opacity-40';

type NumKey =
  | 'tracyHideLimit'
  | 'tracyHideLogs'
  | 'tracyFineLimit'
  | 'tracyFineLogs'
  | 'malcolmQty'
  | 'malcolmGold'
  | 'connorQty'
  | 'connorGold'
  | 'goldTolerance'
  | 'rollCallAlertHour'
  | 'laborBlockHours'
  | 'laborUnitMin'
  | 'laborLevelKeep'
  | 'laborBagMax'
  | 'laborLevelGather'
  | 'laborFishMin';

const NUM_KEYS: NumKey[] = [
  'tracyHideLimit',
  'tracyHideLogs',
  'tracyFineLimit',
  'tracyFineLogs',
  'malcolmQty',
  'malcolmGold',
  'connorQty',
  'connorGold',
  'goldTolerance',
  'rollCallAlertHour',
  'laborBlockHours',
  'laborUnitMin',
  'laborLevelKeep',
  'laborBagMax',
  'laborLevelGather',
  'laborFishMin',
];

/** 숫자 칸 한국어 이름과 최댓값 (서버 apps-script/Settings.js settingDefs_와 같게) */
const NUM_RULE: Record<NumKey, { label: string; max: number; min?: number }> = {
  tracyHideLimit: { label: '트레이시 생가죽 하루 횟수', max: 1000 },
  tracyHideLogs: { label: '트레이시 생가죽 통나무 개수', max: 10000 },
  tracyFineLimit: { label: '트레이시 상급 하루 횟수', max: 1000 },
  tracyFineLogs: { label: '트레이시 상급 통나무 개수', max: 10000 },
  malcolmQty: { label: '말콤 생가죽 개수', max: 10000 },
  malcolmGold: { label: '말콤 생가죽 골드', max: 1_000_000_000 },
  connorQty: { label: '코너 상급+ 개수', max: 10000 },
  connorGold: { label: '코너 상급+ 골드', max: 1_000_000_000 },
  goldTolerance: { label: '골드 허용 오차', max: 1_000_000_000 },
  rollCallAlertHour: { label: '점호 알림 시작 시각', max: 23 },
  laborBlockHours: { label: '막힌 일 쉬는 시간', max: 48, min: 1 },
  laborUnitMin: { label: '노동 한 단위', max: 120, min: 5 },
  laborLevelKeep: { label: '레벨업 결과물 최대', max: 999, min: 1 },
  laborBagMax: { label: '가방 정리 기준', max: 100, min: 50 },
  laborLevelGather: { label: '레벨업 채집 개수', max: 100, min: 5 },
  laborFishMin: { label: '자동 낚시 시간', max: 60, min: 1 },
};

const TEXTAREA =
  'w-full bg-[#0B0C0E] border border-[#242730] rounded px-3 py-2.5 text-[13px] leading-[1.6] text-[#EDEDEF] outline-none focus:border-[#4B5160] resize-y';

/** 여러 줄 입력칸 + 설명 */
function ListField({
  id,
  label,
  hint,
  value,
  onChange,
  rows,
  placeholder,
}: {
  id: string;
  label: string;
  hint: string;
  value: string;
  onChange: (v: string) => void;
  rows: number;
  placeholder: string;
}) {
  return (
    <div>
      <label htmlFor={id} className="block text-[12.5px] text-[#8A8F98] mb-1.5">
        {label}
      </label>
      <textarea
        id={id}
        rows={rows}
        value={value}
        spellCheck={false}
        onChange={(e) => onChange(e.target.value)}
        placeholder={placeholder}
        className={TEXTAREA}
      />
      <p className="text-[12px] text-[#5C616B] mt-1">{hint}</p>
    </div>
  );
}

/** 서버 isHttpsUrl_과 같은 검사: 소문자 https://로 시작하고 공백·따옴표·꺾쇠·역슬래시가 없어야 한다 */
const HTTPS_URL = /^https:\/\/[^\s<>"'`\\]+$/;

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="border-b border-[#1F2229] px-4 py-4 space-y-3">
      <h4 className="text-[13px] font-semibold text-[#EDEDEF]">{title}</h4>
      {children}
    </section>
  );
}

/** 둘 중 하나 고르기 */
function Choice<T extends string>({ label, options, value, onChange, hint }: {
  label: string;
  options: { value: T; text: string }[];
  value: T;
  onChange: (v: T) => void;
  hint?: string;
}) {
  return (
    <div>
      <div className="text-[12.5px] text-[#8A8F98] mb-1.5">{label}</div>
      <div className="grid grid-cols-2 gap-1.5" role="radiogroup" aria-label={label}>
        {options.map((o) => (
          <button
            key={o.value}
            type="button"
            role="radio"
            aria-checked={value === o.value}
            onClick={() => onChange(o.value)}
            className={`min-h-[44px] px-2 rounded border text-[13.5px] font-medium transition-colors ${
              value === o.value ? 'bg-[#EDEDEF] border-[#EDEDEF] text-[#0B0C0E]' : 'bg-[#1C1E24] border-[#2A2D35] text-[#8A8F98] hover:bg-[#242730]'
            }`}
          >
            {o.text}
          </button>
        ))}
      </div>
      {hint && <p className="text-[12px] text-[#5C616B] mt-1">{hint}</p>}
    </div>
  );
}

const SHOW_OPTS: { value: '숨김' | '보임'; text: string }[] = [
  { value: '숨김', text: '숨김' },
  { value: '보임', text: '보임' },
];

/** Windows 알림 켜기: 결근·로그아웃·감독관 팝업·지시 실패를 이 기기 알림으로 */
function NotifySetting() {
  const [perm, setPerm] = useState(() => notifyPermission());
  const desc =
    perm === 'granted'
      ? '켜져 있어요. 앱이 열려 있고 다른 창을 보고 있을 때 결근·로그아웃·감독관 팝업·지시 실패를 알려요.'
      : perm === 'denied'
        ? '브라우저에서 막혀 있어요. 주소창 왼쪽 자물쇠 → 알림 → 허용으로 바꿔 주세요.'
        : perm === 'unsupported'
          ? '이 브라우저는 알림을 지원하지 않아요.'
          : '앱이 열려 있을 때 결근·로그아웃·감독관 팝업·지시 실패를 이 기기 알림으로 알려요. 게임 PC는 실행기가 따로 알림을 띄워서 켤 필요 없어요.';
  return (
    <div className="space-y-2">
      <p className="text-[12.5px] text-[#8A8F98]">{desc}</p>
      {perm === 'default' && (
        <button type="button" onClick={() => void requestNotify().then(setPerm)} className={BTN_SUB + ' w-full'}>
          알림 켜기
        </button>
      )}
      {perm === 'granted' && (
        <button type="button" onClick={() => void showNotify('알림 시험: 이렇게 보여요.', 'test')} className={BTN_SUB + ' w-full'}>
          시험 알림 보내기
        </button>
      )}
    </div>
  );
}

function NumField({
  id,
  label,
  value,
  onChange,
  suffix,
}: {
  id: string;
  label: string;
  value: string;
  onChange: (v: string) => void;
  suffix?: string;
}) {
  return (
    <div className="min-w-0">
      <label htmlFor={id} className="block text-[12.5px] text-[#8A8F98] mb-1.5">
        {label}
      </label>
      <div className="relative">
        <input
          id={id}
          type="number"
          inputMode="numeric"
          min={0}
          step={1}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          className={`${INPUT} tabular-nums ${suffix ? 'pr-10' : ''}`}
        />
        {suffix && (
          <span className="absolute right-3 top-1/2 -translate-y-1/2 text-[12.5px] text-[#5C616B] pointer-events-none">
            {suffix}
          </span>
        )}
      </div>
    </div>
  );
}

/** 폰 연결 QR */
function PairBlock({ conn }: { conn: Conn }) {
  const now = useNow(1000);
  const [busy, setBusy] = useState(false);
  const [qr, setQr] = useState<{ img: string; expiresAt: number } | null>(null);
  const [err, setErr] = useState('');

  const make = async () => {
    setBusy(true);
    setErr('');
    try {
      const r = await pairStart(conn);
      const link = `${location.origin}${import.meta.env.BASE_URL}#pair=${encodeURIComponent(r.code)}&u=${encodeURIComponent(conn.apiUrl)}`;
      const img = await toDataURL(link, { margin: 2, width: 232, errorCorrectionLevel: 'M' });
      setQr({ img, expiresAt: r.expiresAt });
    } catch (e) {
      setQr(null);
      setErr(errorText(e));
    } finally {
      setBusy(false);
    }
  };

  const left = qr ? qr.expiresAt - now : 0;
  const expired = qr != null && left <= 0;
  const rest = splitRemaining(left);
  const sec = Math.max(0, Math.floor(left / 1000) % 60);

  return (
    <div className="space-y-3">
      <p className="text-[12.5px] leading-relaxed text-[#8A8F98]">
        폰 카메라로 찍고 Chrome으로 여세요. 5분 동안 한 번만 쓸 수 있어요.
      </p>
      {qr && !expired && (
        <div className="flex flex-col items-center gap-2">
          <img src={qr.img} alt="폰 연결 QR 코드" width={232} height={232} className="rounded bg-white" />
          <span className="text-[12.5px] text-[#8A8F98] tabular-nums">
            남은 시간 {rest.minutes}분 {String(sec).padStart(2, '0')}초
          </span>
        </div>
      )}
      {expired && <p className="text-[12.5px] text-[#F59E0B]">QR이 만료됐어요. 다시 만들어 주세요.</p>}
      {err && <p className="text-[12.5px] text-[#EF4444]">{err}</p>}
      <button type="button" onClick={() => void make()} disabled={busy} className={`${BTN_SUB} w-full`}>
        {busy ? <Loader2 className="w-4 h-4 animate-spin" /> : <QrCode className="w-4 h-4 text-[#8A8F98]" />}
        <span>{qr && !expired ? 'QR 다시 만들기' : 'QR 만들기'}</span>
      </button>
    </div>
  );
}

/** 설정 모달 */
export function SettingsModal({
  settings,
  conn,
  actions,
  onClose,
  onSaved,
  onDisconnect,
}: {
  settings: Settings;
  conn: Conn;
  actions: Actions;
  onClose: () => void;
  onSaved: (text: string) => void;
  onDisconnect: () => void;
}) {
  const [remoteName, setRemoteName] = useState(settings.remoteName);
  const [remoteUrl, setRemoteUrl] = useState(settings.remoteUrl);
  const [nums, setNums] = useState<Record<NumKey, string>>(() => {
    const o = {} as Record<NumKey, string>;
    for (const k of NUM_KEYS) o[k] = Number.isFinite(settings[k]) ? String(settings[k]) : '';
    return o;
  });
  const [recipes, setRecipes] = useState(() => recipesToText(settings.laborRecipes));
  const [baseText, setBaseText] = useState(() => baseToText(settings.laborBase));
  const [lateText, setLateText] = useState(() => lateToText(settings.laborLate));
  const [targetText, setTargetText] = useState(() => targetsToText(settings.laborTargets));
  const [levelText, setLevelText] = useState(() => levelToText(settings.laborLevel));
  const [levelFirst, setLevelFirst] = useState(() => firstOf(settings.laborLevelFirst));
  const [shopText, setShopText] = useState(() => shopsToText(settings.buyShops));
  const [plan, setPlan] = useState(settings.laborPlan);
  const [tasks, setTasks] = useState(settings.homeTasks);
  const [store, setStore] = useState(settings.homeStore);
  const [err, setErr] = useState('');
  const [saving, setSaving] = useState(false);
  const [confirmOff, setConfirmOff] = useState(false);
  // 모달을 열 때 값. 열려 있는 동안 새로고침으로 다른 기기 값이 들어와도, 사용자가 건드린 칸만 보낸다.
  const [base] = useState(settings);
  // 저장 중에 모달이 닫혔으면 응답 뒤에 다시 닫지 않는다(뒤로 가기가 한 번 더 일어나 앱 밖으로 나가지 않게)
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const setNum = (k: NumKey) => (v: string) => setNums((o) => ({ ...o, [k]: v }));

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (saving) return;
    setErr('');
    const patch: Partial<Settings> = {};
    const name = remoteName.trim();
    const url = remoteUrl.trim();
    if (name !== base.remoteName) {
      if (!name) {
        setErr('앱 이름을 넣어 주세요.');
        return;
      }
      patch.remoteName = name;
    }
    if (url !== base.remoteUrl) {
      if (!HTTPS_URL.test(url)) {
        setErr('원격 화면 링크는 https://(소문자)로 시작하고 공백이 없어야 해요.');
        return;
      }
      patch.remoteUrl = url;
    }
    if (plan !== base.laborPlan) patch.laborPlan = plan;
    if (tasks !== base.homeTasks) patch.homeTasks = tasks;
    if (store !== base.homeStore) patch.homeStore = store;
    const lf = levelFirst.trim();
    if (lf !== firstOf(base.laborLevelFirst).trim()) patch.laborLevelFirst = lf || '없음';
    for (const k of NUM_KEYS) {
      const raw = nums[k].trim();
      const n = Number(raw);
      const rule = NUM_RULE[k];
      const min = rule.min ?? 0;
      if (raw === '' || !Number.isInteger(n) || n < min || n > rule.max) {
        setErr(
          k === 'rollCallAlertHour'
            ? '점호 알림 시작 시각은 0~23시 사이로 넣어 주세요.'
            : `${rule.label}은(는) ${min}~${rule.max.toLocaleString('ko-KR')} 사이의 정수로 넣어 주세요.`,
        );
        return;
      }
      if (n !== base[k]) patch[k] = n;
    }
    // 노동 기준 목록: 글자를 고친 칸만 다시 읽어서 보낸다
    const lists = [
      { text: recipes, from: recipesToText(base.laborRecipes), parse: parseRecipes, key: 'laborRecipes' },
      { text: baseText, from: baseToText(base.laborBase), parse: parseBase, key: 'laborBase' },
      { text: lateText, from: lateToText(base.laborLate), parse: parseLate, key: 'laborLate' },
      { text: targetText, from: targetsToText(base.laborTargets), parse: parseTargets, key: 'laborTargets' },
      { text: levelText, from: levelToText(base.laborLevel), parse: parseLevel, key: 'laborLevel' },
      { text: shopText, from: shopsToText(base.buyShops), parse: parseShops, key: 'buyShops' },
    ] as const;
    for (const x of lists) {
      if (x.text.trim() === x.from.trim()) continue;
      const r = x.parse(x.text);
      if (r.error) {
        setErr(r.error);
        return;
      }
      (patch as Record<string, unknown>)[x.key] = r.list;
    }
    if (Object.keys(patch).length === 0) {
      onClose();
      return;
    }
    setSaving(true);
    const r = await actions.saveSettings(patch);
    if (!mounted.current) {
      // 이미 닫힌 모달: 저장 결과만 알려 준다
      if (r) onSaved('설정을 저장했어요.');
      return;
    }
    setSaving(false);
    if (r) {
      onSaved('설정을 저장했어요.');
      onClose();
    }
  };

  return (
    <ModalFrame title="설정" onClose={onClose}>
      <form onSubmit={(e) => void submit(e)} className="flex-1 min-h-0 flex flex-col">
        <div className="flex-1 overflow-y-auto">
          <Section title="첫 화면">
            <Choice label="일일미션 · 숙제 · 교환 할 일" options={SHOW_OPTS} value={tasks} onChange={setTasks} />
            <Choice
              label="곳간 · 공방 (교환 준비물 · 사다 주세요)"
              options={SHOW_OPTS}
              value={store}
              onChange={setStore}
              hint="숨겨도 기록은 그대로 쌓여요. 점호도 1시간마다 계속해요."
            />
          </Section>

          <Section title="원격 화면">
            <div>
              <label htmlFor="st-rname" className="block text-[12.5px] text-[#8A8F98] mb-1.5">
                앱 이름
              </label>
              <input
                id="st-rname"
                type="text"
                maxLength={40}
                value={remoteName}
                onChange={(e) => setRemoteName(e.target.value)}
                placeholder="예) Chrome 원격 데스크톱"
                className={INPUT}
              />
            </div>
            <div>
              <label htmlFor="st-rurl" className="block text-[12.5px] text-[#8A8F98] mb-1.5">
                링크 (https://만)
              </label>
              <input
                id="st-rurl"
                type="url"
                inputMode="url"
                maxLength={500}
                value={remoteUrl}
                onChange={(e) => setRemoteUrl(e.target.value)}
                placeholder="https://remotedesktop.google.com/access"
                className={INPUT}
              />
            </div>
          </Section>

          <Section title="물물교환 · 상점">
            <div className="grid grid-cols-2 gap-3">
              <NumField id="st-thl" label="트레이시 생가죽 · 하루" suffix="회" value={nums.tracyHideLimit} onChange={setNum('tracyHideLimit')} />
              <NumField id="st-thg" label="트레이시 생가죽 · 통나무" suffix="개" value={nums.tracyHideLogs} onChange={setNum('tracyHideLogs')} />
              <NumField id="st-tfl" label="트레이시 상급 · 하루" suffix="회" value={nums.tracyFineLimit} onChange={setNum('tracyFineLimit')} />
              <NumField id="st-tfg" label="트레이시 상급 · 통나무" suffix="개" value={nums.tracyFineLogs} onChange={setNum('tracyFineLogs')} />
              <NumField id="st-mq" label="말콤 생가죽 · 개수" suffix="개" value={nums.malcolmQty} onChange={setNum('malcolmQty')} />
              <NumField id="st-mg" label="말콤 생가죽 · 골드" value={nums.malcolmGold} onChange={setNum('malcolmGold')} />
              <NumField id="st-cq" label="코너 상급+ · 개수" suffix="개" value={nums.connorQty} onChange={setNum('connorQty')} />
              <NumField id="st-cg" label="코너 상급+ · 골드" value={nums.connorGold} onChange={setNum('connorGold')} />
              <NumField id="st-gt" label="골드 허용 오차" value={nums.goldTolerance} onChange={setNum('goldTolerance')} />
            </div>
          </Section>

          <Section title="점호 알림">
            <div className="grid grid-cols-2 gap-3">
              <NumField
                id="st-rch"
                label="알림 시작 시각"
                suffix="시"
                value={nums.rollCallAlertHour}
                onChange={setNum('rollCallAlertHour')}
              />
            </div>
            <p className="text-[12.5px] text-[#5C616B]">이 시각부터 06시까지 점호가 1시간 넘게 없으면 알려요.</p>
          </Section>

          <Section title="노동 기준">
            <Choice
              label="노동 방식"
              options={[
                { value: '아랫단계', text: '아랫단계' },
                { value: '전체', text: '전체' },
              ]}
              value={plan}
              onChange={setPlan}
              hint="아랫단계: 목재·금속·옷감·가죽 시설을 첫 단계 가공으로 늘 채워요. 더 넣을 게 없는 남는 시간에만 아래 목표를 만들어요. 야근 때만 긴 가공을 넣어요. 교환 준비·레벨업은 안 해요. 다음 묶음부터 바뀌어요."
            />
            {plan === '전체' && (
            <p className="text-[12.5px] text-[#5C616B]">
              할 일은 실행기가 이 기준으로 정해요. 순서: 가공 시설 받기 → 목표(재료 가공 → 아래 단계부터 제작) → 제작 스킬 6개 레벨업 → 남는 여력에 미션·교환
              부족분(주간 교환은 마감 24시간 전부터)·기본 재료·후반 재료. 채집 스킬 레벨업은 안 해요.
            </p>
            )}
            <ListField
              id="st-ltarget"
              label="목표 (계속 만들 것)"
              hint="이름 유지 수. 가방에 유지 수보다 적으면 재료부터 만들어 채워요. 0이면 안 만들어요."
              value={targetText}
              onChange={setTargetText}
              rows={3}
              placeholder={'최상급 치명타 비약 15\n상급 산성 마법 유탄 0\n파이크퍼치 필레 리소토 5'}
            />
            {plan === '전체' && (
            <>
            <ListField
              id="st-lrec"
              label="교환 물품 제작표"
              hint="물품 | 방법(요리/제작/가공/채집/낚시/직접) | 재료. 비어 있는 물품은 실행기가 커넥터로 찾아 채워요. '직접'이면 곳간에 '직접 요리 필요'."
              value={recipes}
              onChange={setRecipes}
              rows={6}
              placeholder={'야채볶음 | 요리 | 감자 8, 양파 3\n농어 | 낚시\n강철괴 | 가공 | 철괴 3 | 3개씩'}
            />
            <ListField
              id="st-lbase"
              label="기본 재료 보유량 (가방 기준)"
              hint="이름 최소~최대. 최소 아래면 캐고, 최대에 닿으면 안 캐요(최대를 안 쓰면 최소의 2배). 돌아가며 캐요."
              value={baseText}
              onChange={setBaseText}
              rows={4}
              placeholder={'통나무 20~40\n양털 20'}
            />
            </>
            )}
            <ListField
              id="st-llate"
              label={plan === '전체' ? '후반 재료 목표' : '야근 긴 가공 (후반 재료)'}
              hint={
                plan === '전체'
                  ? '이름 목표. 오래 걸리거나 여러 단계인 가공품을 미리 만들어 둬요. 교환용 몫은 쓰지 않아요.'
                  : '야근 때 이 목록과 그 재료 중에서 긴 가공을 골라 08:00까지 채워요. 안 만들 것은 줄을 지우세요. 개수는 전체 방식에서만 써요. 교환용 몫은 쓰지 않아요.'
              }
              value={lateText}
              onChange={setLateText}
              rows={4}
              placeholder={'특급 목재 20\n상급 가죽 20'}
            />
            {plan === '전체' && (
            <>
            <ListField
              id="st-llvl"
              label="레벨업 표"
              hint="스킬 | 방법 | 대상 | 횟수. 실행기는 제작 스킬 6개(대장 기술·목공·매직 크래프트·중갑·경갑·천옷 제작) 줄만 써요. '먼저 할 스킬' 다음엔 가장 낮은 스킬부터."
              value={levelText}
              onChange={setLevelText}
              rows={5}
              placeholder={'요리 | 요리 | 야채볶음 | 2\n목공 | 제작 | 라이트 크로스보우S | 3'}
            />
            <div>
              <label htmlFor="st-lfirst" className="block text-[12.5px] text-[#8A8F98] mb-1.5">
                레벨업 먼저 할 스킬
              </label>
              <input
                id="st-lfirst"
                type="text"
                maxLength={100}
                value={levelFirst}
                onChange={(e) => setLevelFirst(e.target.value)}
                placeholder="예) 중갑 제작, 경갑 제작"
                className={INPUT}
              />
              <p className="mt-1 text-[11.5px] text-[#8A8F98]">쉼표로, 앞쪽부터 해요. 그다음은 레벨 낮은 순이에요. 비우면 레벨 낮은 순만.</p>
            </div>
            <ListField
              id="st-lshop"
              label="사다 주세요 상점표"
              hint="이름 | 상점 | 가격(골드). 아는 칸만 쓰면 곳간 '사다 주세요'에 같이 보여요."
              value={shopText}
              onChange={setShopText}
              rows={3}
              placeholder={'셀러리 | 던바튼 식료품점 | 120\n식용유 | | 300'}
            />
            </>
            )}
            <div className="grid grid-cols-2 gap-3">
              <NumField id="st-lbh" label="막힌 일 쉬는 시간" suffix="시간" value={nums.laborBlockHours} onChange={setNum('laborBlockHours')} />
              <NumField id="st-lum" label="노동 한 단위" suffix="분" value={nums.laborUnitMin} onChange={setNum('laborUnitMin')} />
              {plan === '전체' && <NumField id="st-llk" label="레벨업 결과물 최대" suffix="개" value={nums.laborLevelKeep} onChange={setNum('laborLevelKeep')} />}
              <NumField id="st-lbm" label="가방 정리 기준" suffix="%" value={nums.laborBagMax} onChange={setNum('laborBagMax')} />
              <NumField id="st-lfm" label="자동 낚시 시간" suffix="분" value={nums.laborFishMin} onChange={setNum('laborFishMin')} />
            </div>
          </Section>

          <Section title="Windows 알림">
            <NotifySetting />
          </Section>

          <Section title="폰 연결">
            <PairBlock conn={conn} />
          </Section>

          <Section title="연결 정보">
            <dl className="text-[12.5px] space-y-1.5">
              <div className="flex justify-between gap-3">
                <dt className="text-[#8A8F98] flex-shrink-0">서버 주소</dt>
                <dd className="text-[#EDEDEF] truncate">{maskApiUrl(conn.apiUrl)}</dd>
              </div>
              <div className="flex justify-between gap-3">
                <dt className="text-[#8A8F98]">토큰</dt>
                <dd className="text-[#EDEDEF] tabular-nums">{maskToken(conn.token)}</dd>
              </div>
            </dl>
            {confirmOff ? (
              <div className="space-y-2">
                <p className="text-[12.5px] text-[#F59E0B]">이 기기에서만 연결 정보를 지워요. 다시 연결하려면 연결 코드가 필요해요.</p>
                <div className="grid grid-cols-2 gap-2">
                  <button type="button" onClick={() => setConfirmOff(false)} className={BTN_SUB}>
                    그대로 두기
                  </button>
                  <button
                    type="button"
                    onClick={onDisconnect}
                    className="min-h-[44px] rounded bg-[#2A1517] border border-[#EF4444]/60 text-[#EF4444] text-[13.5px] font-medium"
                  >
                    연결 끊기
                  </button>
                </div>
              </div>
            ) : (
              <button
                type="button"
                onClick={() => setConfirmOff(true)}
                className="w-full min-h-[44px] px-3 rounded bg-[#1C1E24] border border-[#2A2D35] hover:bg-[#242730] text-[13.5px] font-medium text-[#EF4444] transition-colors"
              >
                연결 끊기
              </button>
            )}
          </Section>
        </div>

        <div className="border-t border-[#1F2229] p-3 flex-shrink-0 space-y-2">
          {err && <p className="text-[12.5px] text-[#EF4444]">{err}</p>}
          <div className="grid grid-cols-2 gap-2">
            <button type="button" onClick={onClose} className={BTN_SUB}>
              닫기
            </button>
            <button
              type="submit"
              disabled={saving}
              className="min-h-[44px] rounded bg-[#EDEDEF] text-[#0B0C0E] hover:bg-white text-[13.5px] font-semibold disabled:opacity-40 flex items-center justify-center gap-2"
            >
              {saving && <Loader2 className="w-4 h-4 animate-spin" />}
              <span>저장</span>
            </button>
          </div>
        </div>
      </form>
    </ModalFrame>
  );
}
