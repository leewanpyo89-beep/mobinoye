import { Loader2, SlidersHorizontal } from 'lucide-react';
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { AlertBanner, HandPutBanner } from './components/AlertBanner';
import { BottomBar } from './components/BottomBar';
import { ClaudeScreen } from './components/ClaudeScreen';
import { ConnectScreen, PairConfirmScreen } from './components/ConnectScreen';
import { Header } from './components/Header';
import { ManageModal } from './components/ManageModal';
import { PcPanel } from './components/PcPanel';
import { RemoteModal } from './components/RemoteModal';
import { SettingsModal } from './components/SettingsModal';
import { Storehouse } from './components/Storehouse';
import { TaskSection } from './components/TaskSection';
import { Toast } from './components/Toast';
import { Workbench } from './components/Workbench';
import { useActions } from './hooks/useActions';
import { useDashboard, type AuthErrorCode } from './hooks/useDashboard';
import { useBuyNotify, useDesktopNotify, useHandNotify } from './hooks/useDesktopNotify';
import { useNow } from './hooks/useNow';
import { useToast } from './hooks/useToast';
import { ApiError, pairClaim } from './lib/api';
import { now as clockNow } from './lib/clock';
import { isValidApiUrl, readPairHash } from './lib/connect';
import { kstHHMM } from './lib/period';
import { currentDayKey, nightOnOf, pickBanner } from './lib/status';
import {
  clearAll,
  getStr,
  KEYS,
  loadConn,
  loadConnDraft,
  saveCache,
  saveConn,
  setStr,
  type Conn,
} from './lib/storage';
import type { CheckOp, CmdKind, CmdSource, Command, Dashboard, Item } from './lib/types';
import { uiState } from './lib/uiState';

// ---------- 시작 상태 (모듈을 읽을 때 한 번만) ----------

type Boot = { pair: { code: string; apiUrl: string } } | { conn: Conn | null };

function readBoot(): Boot {
  const raw = window.location.hash;
  // 주소창·방문 기록에 코드가 남지 않게 모양과 상관없이 '#pair='면 읽자마자 지운다(잘린 QR 포함)
  if (raw.startsWith('#pair=')) history.replaceState(null, '', window.location.pathname + window.location.search);
  const pair = readPairHash(raw);
  if (pair) return { pair };
  if (import.meta.env.DEV && window.location.hash === '#mock') {
    history.replaceState(null, '', window.location.pathname + window.location.search);
    return { conn: { apiUrl: 'mock', token: 'dev' } };
  }
  return { conn: loadConn() };
}

const BOOT = readBoot();

type Phase =
  | { kind: 'pairConfirm'; code: string; apiUrl: string; cur: Conn }
  | { kind: 'pairing'; code: string; apiUrl: string; switching: boolean }
  | { kind: 'connect'; draft: { apiUrl: string; token: string }; error: string; openDirect: boolean }
  | { kind: 'main'; conn: Conn; initial: Dashboard | null };

function bootPhase(): Phase {
  if ('pair' in BOOT) {
    const cur = loadConn();
    // 이미 다른 서버에 연결된 기기면 바로 바꾸지 않고 먼저 묻는다(남이 만든 링크로 연결이 몰래 바뀌지 않게)
    if (cur && cur.apiUrl !== BOOT.pair.apiUrl && isValidApiUrl(BOOT.pair.apiUrl)) {
      return { kind: 'pairConfirm', ...BOOT.pair, cur };
    }
    return { kind: 'pairing', ...BOOT.pair, switching: false };
  }
  if (BOOT.conn) return { kind: 'main', conn: BOOT.conn, initial: null };
  return { kind: 'connect', draft: loadConnDraft(), error: '', openDirect: false };
}

const PAIR_FAIL = '연결 코드가 만료됐어요. PC에서 QR을 다시 띄워 주세요.';

/** 폰 연결 실패 문구 (API.md 1장: rate_limited는 '시도 너무 많음', 오프라인은 따로) */
function pairFailText(e: unknown): string {
  if (e instanceof ApiError) {
    if (e.code === 'rate_limited') return '연결 시도가 너무 많아요. 10분 뒤 다시 해 주세요.';
    if (e.code === 'network') return '서버에 연결하지 못했어요. 인터넷 연결을 확인해 주세요.';
    if (e.code === 'busy') return '서버가 바빠요. 잠시 뒤 QR을 다시 찍어 주세요.';
  }
  return PAIR_FAIL;
}

/** 화면 틀: 어떤 폭이든 가운데 최대 420px, 높이 100dvh */
function Frame({ children }: { children: ReactNode }) {
  return (
    <div className="min-h-[100dvh] bg-[#07080A] flex justify-center">
      <div className="relative w-full max-w-[420px] h-[100dvh] flex flex-col bg-[#0B0C0E] text-[#EDEDEF] overflow-hidden min-[421px]:border-x min-[421px]:border-[#1F2229] pt-[env(safe-area-inset-top)]">
        {children}
      </div>
    </div>
  );
}

export default function App() {
  const [phase, setPhase] = useState<Phase>(bootPhase);
  const claimed = useRef(false);

  // 앱이 열린 채로 #pair= 주소가 들어오면 새로 읽어서 처리한다(시작 때 한 번만 읽으므로)
  useEffect(() => {
    const onHash = () => {
      // 다시 읽을 때 readBoot가 해시를 지운다
      if (window.location.hash.startsWith('#pair=')) window.location.reload();
    };
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
  }, []);

  // 폰 연결: #pair=…로 열렸으면 토큰 없이 코드로 토큰을 받는다
  useEffect(() => {
    if (phase.kind !== 'pairing' || claimed.current) return;
    claimed.current = true;
    const { code, apiUrl, switching } = phase;
    // 실패하면 연결 화면. 기존 연결이 있으면 그 값을 채워 둬서 [연결하기]로 바로 돌아갈 수 있게 한다.
    const fail = (error: string) => {
      const cur = loadConn();
      setPhase({
        kind: 'connect',
        draft: cur ?? { apiUrl: isValidApiUrl(apiUrl) ? apiUrl : '', token: '' },
        error,
        openDirect: cur != null,
      });
    };
    if (!isValidApiUrl(apiUrl)) {
      fail(PAIR_FAIL);
      return;
    }
    pairClaim(apiUrl, code)
      .then((r) => {
        if (typeof r.token !== 'string' || !r.token) throw new Error('no token');
        const conn = { apiUrl, token: r.token };
        // 다른 서버로 바꾸면 예전 서버의 저장본·표시 기록은 지운다
        if (switching) clearAll();
        saveConn(conn);
        setPhase({ kind: 'main', conn, initial: null });
      })
      .catch((e: unknown) => fail(pairFailText(e)));
  }, [phase]);

  const onAuthError = useCallback((code: AuthErrorCode) => {
    // 저장된 토큰은 지우지 않고, 입력값을 채운 연결 화면을 다시 띄운다
    setPhase({
      kind: 'connect',
      draft: loadConnDraft(),
      error: code === 'forbidden' ? '토큰이 맞지 않아요' : '서버에 토큰 설정이 없어요',
      openDirect: true,
    });
  }, []);

  const onConnected = useCallback((conn: Conn, data: Dashboard) => {
    saveConn(conn);
    saveCache(data, clockNow());
    setPhase({ kind: 'main', conn, initial: data });
  }, []);

  const onDisconnect = useCallback(() => {
    clearAll();
    setPhase({ kind: 'connect', draft: { apiUrl: '', token: '' }, error: '', openDirect: false });
  }, []);

  return (
    <Frame>
      {phase.kind === 'main' ? (
        <MainApp
          key={phase.conn.apiUrl + '\n' + phase.conn.token}
          conn={phase.conn}
          initial={phase.initial}
          onAuthError={onAuthError}
          onDisconnect={onDisconnect}
        />
      ) : phase.kind === 'pairConfirm' ? (
        <PairConfirmScreen
          curApiUrl={phase.cur.apiUrl}
          nextApiUrl={phase.apiUrl}
          onSwitch={() => setPhase({ kind: 'pairing', code: phase.code, apiUrl: phase.apiUrl, switching: true })}
          onKeep={() => setPhase({ kind: 'main', conn: phase.cur, initial: null })}
        />
      ) : (
        <ConnectScreen
          key={phase.kind === 'connect' ? phase.error + phase.draft.apiUrl : 'pairing'}
          draft={phase.kind === 'connect' ? phase.draft : { apiUrl: '', token: '' }}
          initialError={phase.kind === 'connect' ? phase.error : ''}
          openDirect={phase.kind === 'connect' ? phase.openDirect : false}
          pairing={phase.kind === 'pairing'}
          onConnected={onConnected}
        />
      )}
    </Frame>
  );
}

// ---------- 연결된 뒤의 앱 ----------

type Layer = 'claude' | 'remote' | 'manage' | 'settings';

const QUEUED_TEXT = '지시를 넣었어요. PC가 가져가면 시작해요.';

function MainApp({
  conn,
  initial,
  onAuthError,
  onDisconnect,
}: {
  conn: Conn;
  initial: Dashboard | null;
  onAuthError: (code: AuthErrorCode) => void;
  onDisconnect: () => void;
}) {
  const toast = useToast();
  const onError = useCallback((text: string) => toast.show(text, 'error'), [toast.show]);
  const dash = useDashboard({ conn, initial, onAuthError, onError });
  const actions = useActions(conn, dash, toast);
  const now = useNow(15_000);

  const [layers, setLayers] = useState<Layer[]>([]);
  const layersRef = useRef(layers);
  layersRef.current = layers;
  const [doneDismissed, setDoneDismissed] = useState(() => getStr(KEYS.doneDismissed));
  const [hiddenCmd, setHiddenCmd] = useState(() => getStr(KEYS.hiddenCmd));

  // 뒤로 가기(안드로이드 뒤로 버튼)로 화면·모달을 닫는다
  useEffect(() => {
    history.replaceState({ mbnyDepth: 0 }, '');
    const onPop = (e: PopStateEvent) => {
      const st = e.state as { mbnyDepth?: unknown } | null;
      const depth = st && typeof st.mbnyDepth === 'number' ? st.mbnyDepth : 0;
      setLayers((ls) => ls.slice(0, depth));
    };
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, []);

  const open = useCallback((layer: Layer) => {
    const ls = layersRef.current;
    if (ls.includes(layer)) return;
    const next = [...ls, layer];
    history.pushState({ mbnyDepth: next.length }, '');
    layersRef.current = next;
    setLayers(next);
  }, []);
  // 열린 화면·모달이 없으면 뒤로 가지 않는다(이미 닫힌 뒤 한 번 더 불려도 앱 밖으로 나가지 않게)
  const close = useCallback(() => {
    const ls = layersRef.current;
    if (ls.length === 0) return;
    layersRef.current = ls.slice(0, -1); // popstate가 오기 전에 두 번 눌려도 한 번만 뒤로
    history.back();
  }, []);

  const top = layers[layers.length - 1] ?? null;
  const modal = top === 'remote' || top === 'manage' || top === 'settings' ? top : null;
  const onClaude = layers.includes('claude');

  useEffect(() => {
    uiState.modalOpen = modal != null;
    return () => {
      uiState.modalOpen = false;
    };
  }, [modal]);

  const data = dash.data;

  const command = useCallback(
    (kind: CmdKind, text: string, source: CmdSource, okText?: string) => void actions.command(kind, text, source, okText),
    [actions],
  );

  const onOp = useCallback(
    (item: Item, op: CheckOp) => {
      // 서버 응답 전의 새 항목(임시 id)은 체크할 수 없다
      if (!data || item.id.startsWith('tmp-')) return;
      const mission = item.autoKey.startsWith('mission:');
      const okText =
        op === 'approve'
          ? `${item.title} 검수 통과로 표시했어요.`
          : op === 'reject'
            ? `${item.title}을(를) 안 함으로 표시했어요.`
            : mission
              ? op === 'done'
                ? `${item.title}을(를) 완료로 표시했어요. (진행도 숫자는 커넥터 값 유지)`
                : `${item.title} 완료 표시를 해제했어요.`
              : undefined;
      void actions.check(data, item, op, okText);
    },
    [actions, data],
  );

  // Windows 알림(앱이 열려 있고 다른 창을 볼 때)
  useDesktopNotify(data, data ? pickBanner(data, now, doneDismissed) : null);
  useHandNotify(data);
  // 사다 주세요 칸을 숨겼으면 그 알림도 안 띄움
  useBuyNotify(data && data.settings.homeStore === '보임' ? data : null, toast.show);

  // ---------- 그리기 ----------

  if (!data) {
    return (
      <div className="flex flex-col items-center justify-center h-full gap-3 px-6 text-center">
        {dash.loadError ? (
          <>
            <p className="text-[14px] text-[#EDEDEF]">{dash.loadError}</p>
            <button
              type="button"
              onClick={() => void dash.refresh()}
              className="min-h-[44px] px-4 rounded bg-[#1C1E24] border border-[#2A2D35] hover:bg-[#242730] text-[13.5px] font-medium text-[#EDEDEF]"
            >
              다시 시도
            </button>
          </>
        ) : (
          <>
            <Loader2 className="w-5 h-5 animate-spin text-[#8A8F98]" />
            <p className="text-[13.5px] text-[#8A8F98]">불러오는 중…</p>
          </>
        )}
      </div>
    );
  }

  const banner = pickBanner(data, now, doneDismissed);
  // 첫 화면 칸(설정 homeTasks·homeStore). 둘 다 숨기면 노동·가공만 보이고 원격·명령창은 헤더 아이콘으로
  const showTasks = data.settings.homeTasks === '보임';
  const showStore = data.settings.homeStore === '보임';
  const simple = !showTasks && !showStore;

  return (
    <>
      {dash.offline && (
        <div className="border-b border-[#1F2229] bg-[#111215] px-4 py-1.5 text-[12px] text-[#8A8F98] tabular-nums flex-shrink-0">
          오프라인 · {dash.savedAt ? kstHHMM(dash.savedAt) : '–'} 저장본
        </div>
      )}

      <div className="flex-1 min-h-0">
        {onClaude ? (
          <ClaudeScreen
            data={data}
            now={now}
            onBack={close}
            onCommand={(kind, text, fromInput) => command(kind, text, fromInput ? '명령창' : '버튼')}
            onCancel={(c: Command) => void actions.cancel(c)}
          />
        ) : (
          <div className="flex flex-col h-full">
            <div className="flex-1 overflow-y-auto pb-4">
              <Header
                onSettings={() => open('settings')}
                onRemote={simple ? () => open('remote') : undefined}
                onClaude={simple ? () => open('claude') : undefined}
              />
              <AlertBanner
                kind={banner}
                onRemote={() => open('remote')}
                night={nightOnOf(data)}
                onPopupDone={() =>
                  command('팝업확인', '팝업확인', '버튼', `[눌렀어요]를 보냈어요. PC가 받으면 ${nightOnOf(data) ? '야근을 이어서 걸어요' : '하던 노동을 이어가요'}.`)
                }
                onDismissDone={() => {
                  const key = currentDayKey(data, clockNow());
                  setStr(KEYS.doneDismissed, key);
                  setDoneDismissed(key);
                }}
              />
              <HandPutBanner rows={data.pc.handPut} />
              <PcPanel
                data={data}
                now={now}
                hiddenCmdId={hiddenCmd}
                onHideCmd={(id) => {
                  setStr(KEYS.hiddenCmd, id);
                  setHiddenCmd(id);
                }}
                onRemote={() => open('remote')}
                onCommand={(kind, text) => command(kind, text, '버튼', QUEUED_TEXT)}
              />
              <Workbench data={data} />
              {showTasks && <TaskSection data={data} now={now} cycle="매일" onOp={onOp} />}
              {showTasks && <TaskSection
                data={data}
                now={now}
                cycle="매주"
                onOp={onOp}
                footer={
                  <div className="border-b border-[#1F2229] px-4 py-2.5">
                    <button
                      type="button"
                      onClick={() => open('manage')}
                      className="w-full min-h-[44px] rounded bg-[#111215] border border-[#1F2229] hover:bg-[#17191E] text-[13.5px] font-medium text-[#8A8F98] hover:text-[#EDEDEF] flex items-center justify-center gap-2 transition-colors"
                    >
                      <SlidersHorizontal className="w-4 h-4" />
                      <span>+ 항목 추가 · 편집</span>
                    </button>
                  </div>
                }
              />}
              {showStore && <Storehouse
                data={data}
                now={now}
                onCollect={() => command('수거', '가공품 수거', '버튼', QUEUED_TEXT)}
                onBuy={(name, done) => void actions.buyCheck(name, done)}
              />}
            </div>
            {!simple && <BottomBar onOpen={() => open('claude')} />}
          </div>
        )}
      </div>

      {modal === 'remote' && <RemoteModal settings={data.settings} onClose={close} />}
      {modal === 'manage' && (
        <ManageModal data={data} actions={actions} onClose={close} onSaved={(t) => toast.show(t, 'success')} />
      )}
      {modal === 'settings' && (
        <SettingsModal
          settings={data.settings}
          conn={conn}
          actions={actions}
          onClose={close}
          onSaved={(t) => toast.show(t, 'success')}
          onDisconnect={onDisconnect}
        />
      )}

      <Toast toast={toast.toast} />
    </>
  );
}
