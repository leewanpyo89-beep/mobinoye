import { ChevronDown, Loader2 } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { ApiError, ERROR_TEXT, TIMEOUT_TEXT, fetchDashboard } from '../lib/api';
import { isValidApiUrl, maskApiUrl, parseConnectCode } from '../lib/connect';
import type { Conn } from '../lib/storage';
import type { Dashboard } from '../lib/types';

const INPUT =
  'w-full min-h-[44px] bg-[#0B0C0E] border border-[#242730] rounded px-3 text-[14px] text-[#EDEDEF] placeholder-[#5C616B] outline-none focus:border-[#4B5160]';

/** 화면에 ●로만 보이게 (캡처해도 비밀값이 안 보이게, 비밀번호 저장 창도 안 뜨게 type=password는 쓰지 않음) */
const HIDDEN_TEXT = '[-webkit-text-security:disc]';

function connectError(e: unknown): string {
  if (e instanceof ApiError) {
    if (e.code === 'forbidden') return '토큰이 맞지 않아요';
    if (e.code === 'no_token_config') return '서버에 토큰 설정이 없어요';
    if (e.code === 'network' && e.message === TIMEOUT_TEXT) return TIMEOUT_TEXT;
    if (e.code === 'network')
      return '서버에 연결하지 못했어요. 인터넷 연결을 확인하고, 광고 차단 확장 프로그램이나 브라우저 추적 방지(엄격)가 script.google.com을 막고 있지 않은지 봐 주세요.';
    return e.message || ERROR_TEXT[e.code];
  }
  return ERROR_TEXT.server_error;
}

/** 폰 연결 링크가 지금과 다른 서버를 가리킬 때: 바꾸기 전에 먼저 묻는다 */
export function PairConfirmScreen({
  curApiUrl,
  nextApiUrl,
  onSwitch,
  onKeep,
}: {
  curApiUrl: string;
  nextApiUrl: string;
  onSwitch: () => void;
  onKeep: () => void;
}) {
  return (
    <div className="flex flex-col h-full overflow-y-auto">
      <header className="border-b border-[#1F2229] px-4 py-4">
        <h1 className="text-[18px] font-semibold tracking-tight text-[#EDEDEF]">모비노예</h1>
        <p className="mt-1 text-[12.5px] text-[#8A8F98]">폰 연결 링크를 열었어요.</p>
      </header>
      <div className="px-4 py-5 space-y-4">
        <p className="text-[14px] leading-relaxed text-[#F59E0B]" role="alert">
          다른 서버로 연결을 바꿀까요? 바꾸면 지금 연결은 이 기기에서 지워져요. 직접 띄운 QR이 아니면 [그대로 두기]를 눌러 주세요.
        </p>
        <dl className="text-[12.5px] space-y-1.5 border border-[#1F2229] rounded bg-[#111215] px-3 py-2.5">
          <div className="flex justify-between gap-3">
            <dt className="text-[#8A8F98] flex-shrink-0">지금 서버</dt>
            <dd className="text-[#EDEDEF] truncate">{maskApiUrl(curApiUrl)}</dd>
          </div>
          <div className="flex justify-between gap-3">
            <dt className="text-[#8A8F98] flex-shrink-0">새 서버</dt>
            <dd className="text-[#EDEDEF] truncate">{maskApiUrl(nextApiUrl)}</dd>
          </div>
        </dl>
        <div className="grid grid-cols-2 gap-2">
          <button
            type="button"
            onClick={onKeep}
            className="min-h-[44px] rounded bg-[#EDEDEF] text-[#0B0C0E] hover:bg-white text-[13.5px] font-semibold transition-colors"
          >
            그대로 두기
          </button>
          <button
            type="button"
            onClick={onSwitch}
            className="min-h-[44px] rounded bg-[#2A1517] border border-[#EF4444]/60 text-[#EF4444] text-[13.5px] font-medium"
          >
            바꾸기
          </button>
        </div>
      </div>
    </div>
  );
}

/** 연결 화면 (처음 실행·토큰 오류·폰 연결 중) */
export function ConnectScreen({
  draft,
  initialError,
  openDirect,
  pairing,
  onConnected,
}: {
  draft: { apiUrl: string; token: string };
  initialError: string;
  openDirect: boolean;
  pairing: boolean;
  onConnected: (conn: Conn, data: Dashboard) => void;
}) {
  const [code, setCode] = useState('');
  const [apiUrl, setApiUrl] = useState(draft.apiUrl);
  const [token, setToken] = useState(draft.token);
  const [direct, setDirect] = useState(openDirect);
  const [error, setError] = useState(initialError);
  const [busy, setBusy] = useState(false);

  const tryConnect = async (conn: Conn) => {
    if (!isValidApiUrl(conn.apiUrl)) {
      setError('서버 주소는 https://script.google.com/macros/s/ 로 시작해야 해요.');
      return;
    }
    if (!conn.token) {
      setError('토큰을 넣어 주세요.');
      return;
    }
    setBusy(true);
    setError('');
    try {
      const data = await fetchDashboard(conn);
      onConnected(conn, data);
    } catch (e) {
      setError(connectError(e));
      setBusy(false);
    }
  };

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (busy) return;
    if (code.trim()) {
      const parsed = parseConnectCode(code);
      if (!parsed) {
        setError('연결 코드 형식이 맞지 않아요. MBNY1. 로 시작하는 코드를 그대로 붙여 넣어 주세요.');
        return;
      }
      void tryConnect(parsed);
      return;
    }
    if (direct && (apiUrl.trim() || token.trim())) {
      void tryConnect({ apiUrl: apiUrl.trim(), token: token.trim() });
      return;
    }
    setError('연결 코드를 붙여 넣어 주세요.');
  };

  if (pairing) {
    return (
      <div className="flex flex-col items-center justify-center h-full gap-3 px-6 text-center">
        <Loader2 className="w-5 h-5 animate-spin text-[#8A8F98]" />
        <p className="text-[14px] text-[#EDEDEF]">폰을 연결하는 중이에요…</p>
      </div>
    );
  }

  return (
    <div className="flex flex-col h-full overflow-y-auto">
      <header className="border-b border-[#1F2229] px-4 py-4">
        <h1 className="text-[18px] font-semibold tracking-tight text-[#EDEDEF]">모비노예</h1>
        <p className="mt-1 text-[12.5px] text-[#8A8F98]">집 PC의 모비노예 서버와 연결해요.</p>
      </header>

      <form onSubmit={submit} className="px-4 py-5 space-y-4">
        <div>
          <label htmlFor="cn-code" className="block text-[12.5px] text-[#8A8F98] mb-1.5">
            연결 코드
          </label>
          <input
            id="cn-code"
            type="text"
            value={code}
            onChange={(e) => setCode(e.target.value)}
            autoComplete="off"
            autoCapitalize="off"
            spellCheck={false}
            placeholder="MBNY1.…"
            className={`${INPUT} ${HIDDEN_TEXT} font-mono text-[12.5px]`}
          />
          <p className="mt-1.5 text-[12.5px] leading-relaxed text-[#5C616B]">
            PC에서 tools/connect-code.ps1을 실행하면 연결 코드가 클립보드에 들어가요. 폰은 설정의 [QR 만들기]로 연결하는 게
            편해요.
          </p>
        </div>

        <details
          open={direct}
          onToggle={(e) => setDirect((e.currentTarget as HTMLDetailsElement).open)}
          className="group border border-[#1F2229] rounded bg-[#111215]"
        >
          <summary className="min-h-[44px] px-3 flex items-center justify-between text-[13.5px] font-medium text-[#8A8F98] select-none list-none [&::-webkit-details-marker]:hidden">
            <span>직접 입력</span>
            <ChevronDown className="w-4 h-4 transition-transform group-open:rotate-180" />
          </summary>
          <div className="px-3 pb-3 space-y-3">
            <div>
              <label htmlFor="cn-url" className="block text-[12.5px] text-[#8A8F98] mb-1.5">
                서버 주소 (…/exec)
              </label>
              <input
                id="cn-url"
                type="text"
                inputMode="url"
                autoComplete="off"
                spellCheck={false}
                value={apiUrl}
                onChange={(e) => setApiUrl(e.target.value)}
                placeholder="https://script.google.com/macros/s/…/exec"
                className={`${INPUT} ${HIDDEN_TEXT}`}
              />
            </div>
            <div>
              <label htmlFor="cn-token" className="block text-[12.5px] text-[#8A8F98] mb-1.5">
                토큰
              </label>
              <input
                id="cn-token"
                type="text"
                autoComplete="off"
                spellCheck={false}
                value={token}
                onChange={(e) => setToken(e.target.value)}
                className={`${INPUT} ${HIDDEN_TEXT}`}
              />
            </div>
          </div>
        </details>

        {error && (
          <p className="text-[13px] text-[#EF4444] leading-snug" role="alert">
            {error}
          </p>
        )}

        <button
          type="submit"
          disabled={busy}
          className="w-full min-h-[46px] rounded bg-[#EDEDEF] text-[#0B0C0E] hover:bg-white text-[14px] font-semibold flex items-center justify-center gap-2 transition-colors disabled:opacity-60"
        >
          {busy && <Loader2 className="w-4 h-4 animate-spin" />}
          <span>{busy ? '확인하는 중…' : '연결하기'}</span>
        </button>

        {import.meta.env.DEV && (
          <button
            type="button"
            onClick={() => void tryConnect({ apiUrl: 'mock', token: 'dev' })}
            className="w-full min-h-[44px] rounded bg-[#1C1E24] border border-[#2A2D35] text-[13px] font-medium text-[#8A8F98]"
          >
            개발용: 가짜 서버로 보기
          </button>
        )}
      </form>
    </div>
  );
}
