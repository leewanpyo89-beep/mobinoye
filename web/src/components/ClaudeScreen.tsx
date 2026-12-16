import { ChevronLeft, Lock, Send } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import {
  parseProgress,
  pcStatus,
  runningCommand,
  STATUS_COLOR,
  STATUS_TEXT,
  TONE_BG,
  whenLabel,
} from '../lib/status';
import type { CmdKind, Command, Dashboard } from '../lib/types';
import { uiState } from '../lib/uiState';

const MAX_TEXT = 500;

/** 빠른 지시. text가 있으면 그 글로 보낸다(노동 계획: 명령창 글로, 실행 없이 할 일 목록만) */
const QUICK: { label: string; kind: CmdKind; text?: string }[] = [
  { label: '점호', kind: '점호' },
  { label: '노동 시작', kind: '노동' },
  { label: '노동 계획', kind: '자유', text: '노동 계획 보여줘' },
  { label: '교환 준비', kind: '준비' },
  { label: '통나무 100개 캐와', kind: '채집' },
  { label: '가공품 수거', kind: '수거' },
  { label: '퇴근', kind: '퇴근' },
  { label: '야근 걸기', kind: '야근' },
];

/** Claude 줄 내용 (짧은 보고체) */
function replyText(c: Command): string {
  if (c.result.trim()) return c.result;
  switch (c.status) {
    case '진행':
      return c.progress || '하는 중이에요.';
    case '대기':
      return '대기열에 넣었어요. PC가 가져가면 시작해요.';
    case '취소':
      return '취소했어요.';
    case '실패':
      return '실패했어요.';
    default:
      return '끝났어요.';
  }
}

/** Claude에게 떠넘기기 화면 (디자인 renderClaudeScreen) */
export function ClaudeScreen({
  data,
  now,
  onBack,
  onCommand,
  onCancel,
}: {
  data: Dashboard;
  now: number;
  onBack: () => void;
  onCommand: (kind: CmdKind, text: string, fromInput: boolean) => void;
  onCancel: (cmd: Command) => void;
}) {
  const [input, setInput] = useState('');
  const endRef = useRef<HTMLDivElement>(null);
  const status = pcStatus(data.pc, now);
  const running = runningCommand(data);
  const prog = running ? parseProgress(data.pc.progress || running.progress) : null;
  const commands = [...data.commands].sort((a, b) => a.createdAt - b.createdAt);
  const lastKey = commands.length ? `${commands[commands.length - 1].id}:${commands.length}` : '';

  useEffect(() => {
    endRef.current?.scrollIntoView({ block: 'end' });
  }, [lastKey]);

  // 쓰던 글이 있으면 새 버전 새로고침을 미룬다(main.tsx)
  const typing = input.trim() !== '';
  useEffect(() => {
    uiState.draftTyping = typing;
    return () => {
      uiState.draftTyping = false;
    };
  }, [typing]);

  const text = input.trim();
  const tooLong = text.length > MAX_TEXT;
  const canSend = text.length > 0 && !tooLong;

  return (
    <div className="flex flex-col h-full bg-[#0B0C0E] text-[#EDEDEF]">
      <header className="border-b border-[#1F2229] bg-[#111215] px-4 py-2.5 flex-shrink-0">
        <button
          type="button"
          onClick={onBack}
          className="min-h-[44px] -ml-2 px-2 inline-flex items-center gap-1 text-[13.5px] font-medium text-[#8A8F98] hover:text-[#EDEDEF]"
        >
          <ChevronLeft className="w-4 h-4" />
          <span>돌아가기</span>
        </button>

        <div className="mt-1 flex items-center justify-between gap-2 pb-1">
          <h2 className="text-[16px] font-semibold tracking-tight flex-shrink-0">Claude에게 떠넘기기</h2>
          <div className="flex items-center gap-2 text-[12.5px] text-[#8A8F98] tabular-nums min-w-0">
            <span className={`w-1.5 h-1.5 rounded-full flex-shrink-0 ${TONE_BG[status.tone]}`} />
            <span className="truncate">
              집 PC · {status.label}
              {prog ? ` · ${prog.done}/${prog.total}` : ''}
            </span>
          </div>
        </div>
      </header>

      {/* 빠른 지시 칩 */}
      <div className="border-b border-[#1F2229] px-4 py-2.5 flex gap-2 overflow-x-auto flex-shrink-0 bg-[#0B0C0E] no-scrollbar">
        {QUICK.map((q) => (
          <button
            key={q.label}
            type="button"
            onClick={() => onCommand(q.kind, q.text ?? q.label, false)}
            className="flex-shrink-0 min-h-[44px] px-3.5 rounded bg-[#111215] border border-[#242730] hover:bg-[#17191E] text-[13px] font-medium text-[#EDEDEF] transition-colors"
          >
            {q.label}
          </button>
        ))}
      </div>

      {/* 대화: 명령 하나 = '나'(또는 '자동') 줄 + 'Claude' 줄 */}
      <div className="flex-1 overflow-y-auto divide-y divide-[#1F2229]">
        {commands.length === 0 && (
          <div className="px-4 py-6 text-[13px] text-[#5C616B]">아직 넣은 지시가 없어요.</div>
        )}
        {commands.map((c) => (
          <div key={c.id} className="divide-y divide-[#1F2229]">
            <div className="px-4 py-3.5 bg-[#0B0C0E]">
              <div className="flex items-center justify-between text-[12.5px] mb-1.5">
                <span className="font-medium text-[#EDEDEF]">{c.source === '자동' ? '자동' : '나'}</span>
                <span className="text-[#5C616B] tabular-nums">{whenLabel(c.createdAt, now)}</span>
              </div>
              <p className="text-[14px] leading-relaxed text-[#EDEDEF] whitespace-pre-wrap break-words">{c.text}</p>
            </div>
            <div className="px-4 py-3.5 bg-[#111215]/60">
              <div className="flex items-center justify-between text-[12.5px] mb-1.5">
                <span className="font-medium text-[#8A8F98]">Claude</span>
                <div className="flex items-center gap-2 tabular-nums">
                  <span className={STATUS_COLOR[c.status]}>{STATUS_TEXT[c.status]}</span>
                  <span className="text-[#5C616B]">{whenLabel(c.endedAt ?? c.startedAt ?? c.createdAt, now)}</span>
                  {c.status === '대기' && (
                    <button
                      type="button"
                      onClick={() => onCancel(c)}
                      className="min-h-[44px] min-w-[44px] -my-3 -mr-2 px-2 text-[12.5px] font-medium text-[#8A8F98] hover:text-[#EF4444]"
                    >
                      취소
                    </button>
                  )}
                </div>
              </div>
              <p className="text-[14px] leading-relaxed text-[#EDEDEF] whitespace-pre-wrap break-words">{replyText(c)}</p>
            </div>
          </div>
        ))}
        <div ref={endRef} />
      </div>

      {/* 입력 */}
      <div className="border-t border-[#1F2229] bg-[#111215] p-3.5 pb-[calc(14px+env(safe-area-inset-bottom))] flex-shrink-0">
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (!canSend) return;
            onCommand('자유', text, true);
            setInput('');
          }}
          className="flex items-center gap-2"
        >
          <input
            type="text"
            value={input}
            onChange={(e) => setInput(e.target.value)}
            placeholder="예) 통나무 100개 캐와"
            enterKeyHint="send"
            aria-label="Claude에게 보낼 지시"
            className="flex-1 min-w-0 min-h-[44px] bg-[#0B0C0E] border border-[#242730] focus:border-[#4B5160] rounded px-3.5 text-[14px] text-[#EDEDEF] placeholder-[#5C616B] outline-none"
          />
          <button
            type="submit"
            disabled={!canSend}
            className="min-w-[44px] min-h-[44px] rounded bg-[#EDEDEF] text-[#0B0C0E] hover:bg-white disabled:opacity-40 disabled:hover:bg-[#EDEDEF] flex items-center justify-center flex-shrink-0 transition-colors"
            aria-label="지시 보내기"
          >
            <Send className="w-4 h-4" />
          </button>
        </form>
        {text.length > MAX_TEXT - 100 && (
          <div className={`mt-1.5 text-right text-[12px] tabular-nums ${tooLong ? 'text-[#EF4444]' : 'text-[#5C616B]'}`}>
            {text.length}/{MAX_TEXT}
          </div>
        )}

        <div className="mt-2.5 flex items-start gap-1.5 text-[12.5px] text-[#5C616B] leading-snug">
          <Lock className="w-3.5 h-3.5 flex-shrink-0 mt-0.5 text-[#8A8F98]" />
          <span>커넥터 작업만 하도록 잠겨 있어요. 파일이나 다른 프로그램은 못 건드려요.</span>
        </div>
      </div>
    </div>
  );
}
