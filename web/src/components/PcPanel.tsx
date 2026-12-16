import { ExternalLink, Loader2, Moon, PackageCheck, Play, RefreshCw, Square, X } from 'lucide-react';
import {
  cmdLabel,
  isAbsent,
  parseProgress,
  pcStatus,
  runningCommand,
  TONE_BG,
  waitingCommands,
  whenLabel,
} from '../lib/status';
import type { CmdKind, Command, Dashboard } from '../lib/types';

const RECENT_MS = 10 * 60_000;

const BTN =
  'min-h-[44px] px-3 rounded bg-[#1C1E24] border border-[#2A2D35] hover:bg-[#242730] text-[13.5px] font-medium text-[#EDEDEF] flex items-center justify-center gap-2 transition-colors';

/** 최근 명령 상태 줄 문구와 색 */
function recentLine(cmd: Command, now: number): { text: string; cls: string } {
  const label = cmdLabel(cmd);
  switch (cmd.status) {
    case '대기':
      return { text: `${label} · 대기 중 · PC가 가져가면 시작해요`, cls: 'border-l-[#F59E0B] text-[#F59E0B]' };
    case '진행':
      return { text: `${label} · 진행 중${cmd.progress ? ' · ' + cmd.progress : ''}`, cls: 'border-l-[#EDEDEF] text-[#EDEDEF]' };
    case '완료':
      return {
        text: `${label} · ${cmd.result || '완료 · ' + whenLabel(cmd.endedAt ?? cmd.createdAt, now)}`,
        cls: 'border-l-[#34D399] text-[#34D399]',
      };
    case '실패': {
      const r = cmd.result.trim();
      return {
        text: `${label} · ${r ? (r.startsWith('실패') ? r : '실패: ' + r) : '실패'}`,
        cls: 'border-l-[#EF4444] text-[#EF4444]',
      };
    }
    default:
      return { text: `${label} · 취소했어요`, cls: 'border-l-[#5C616B] text-[#8A8F98]' };
  }
}

/** 대리 출근 (집 PC) 블록 */
export function PcPanel({
  data,
  now,
  hiddenCmdId,
  onHideCmd,
  onRemote,
  onCommand,
}: {
  data: Dashboard;
  now: number;
  hiddenCmdId: string | null;
  onHideCmd: (id: string) => void;
  onRemote: () => void;
  onCommand: (kind: CmdKind, text: string) => void;
}) {
  const pc = data.pc;
  const absent = isAbsent(pc, now);
  const status = pcStatus(pc, now);

  const running = runningCommand(data);
  const waiting = waitingCommands(data);
  const progressText = running ? pc.progress || running.progress : '';
  const prog = parseProgress(progressText);
  const laborOn = data.commands.some((c) => c.kind === '노동' && c.status === '진행');
  const prepOn = data.commands.some((c) => c.kind === '준비' && c.status === '진행');
  const nightOn = data.commands.some((c) => c.kind === '야근' && c.status === '진행');
  // 디자인 '숙제 확인'의 읽는 중 표시: 점호가 진행 중이면 아이콘이 초록으로 돈다
  const rollOn = data.commands.some((c) => c.kind === '점호' && c.status === '진행');

  const barColor = absent ? 'bg-[#EF4444]' : status.tone === 'amber' ? 'bg-[#F59E0B]' : running ? 'bg-[#34D399]' : 'bg-[#5C616B]';

  // 오른쪽 아래: 대기/진행 중 지시
  const active = running ?? waiting[0] ?? null;
  const extra = waiting.length - (running ? 0 : 1);
  const activeText = active
    ? `${cmdLabel(active)} · ${active.status === '진행' ? '진행 중' : '대기 중'}${extra > 0 ? ` 외 ${extra}건` : ''}`
    : '대기 중인 지시 없음';

  // 최근 명령 상태 줄
  const last = data.commands.length ? data.commands[data.commands.length - 1] : null;
  const showLast =
    last &&
    last.id !== hiddenCmdId &&
    (now - last.createdAt < RECENT_MS || last.status === '대기' || last.status === '진행');
  const line = showLast && last ? recentLine(last, now) : null;

  return (
    <section className="border-b border-[#1F2229] bg-[#111215]/50 px-4 py-4 space-y-3.5">
      <div className="flex items-center justify-between gap-2 text-[13px]">
        <div className="flex items-center gap-2 font-medium text-[#EDEDEF] min-w-0">
          <span className={`w-1.5 h-1.5 rounded-full flex-shrink-0 ${TONE_BG[status.tone]}`} />
          <span className="truncate">대리 출근 (집 PC) · {status.label}</span>
        </div>
        <span className="text-[12.5px] text-[#8A8F98] tabular-nums flex-shrink-0">
          {absent
            ? pc.lastReport == null
              ? '응답 기록 없음'
              : `마지막 응답 ${whenLabel(pc.lastReport, now)}`
            : `실행기 응답 ${whenLabel(pc.lastReport, now)}`}
        </span>
      </div>

      {/* 진행 줄 + 3px 막대 */}
      <div className="space-y-1.5">
        <div className="flex items-baseline justify-between gap-3 text-[14px]">
          <span className="text-[#EDEDEF] font-medium truncate">
            {running ? `${cmdLabel(running)}${progressText ? ' · ' + progressText : ''}` : '쉬는 중'}
          </span>
          {prog && (
            <span className="font-semibold tabular-nums text-[#EDEDEF] flex-shrink-0">
              {prog.done}/{prog.total}
            </span>
          )}
        </div>
        <div className="h-[3px] w-full bg-[#1F2229] overflow-hidden">
          <div className={`h-full transition-all duration-300 ${barColor}`} style={{ width: `${prog ? prog.pct : 0}%` }} />
        </div>
        <div className="flex items-center justify-between gap-2 text-[12.5px] text-[#8A8F98] tabular-nums">
          <span className="flex-shrink-0">
            {pc.popupMinutes == null ? '감독관 확인까지 –' : `감독관 확인까지 약 ${pc.popupMinutes}분`}
          </span>
          <span className="truncate text-right">{activeText}</span>
        </div>
      </div>

      {/* 노동 할 일: 지금 → 다음, 막힌 일 */}
      {(laborOn || prepOn || nightOn) && (pc.planNow || pc.planNext) && (
        <div className="text-[12.5px] text-[#8A8F98] break-words">
          <span className="text-[#EDEDEF]">{pc.planNow || '준비 중'}</span>
          {pc.planNext && <span> → 다음: {pc.planNext}</span>}
        </div>
      )}
      {pc.blocked.length > 0 && (
        <div className="text-[12.5px] text-[#F59E0B] space-y-0.5">
          {pc.blocked.map((b) => (
            <div key={b} className="break-words">
              막힌 일: {b}
            </div>
          ))}
        </div>
      )}

      {/* 최근 명령 상태 줄 */}
      {line && last && (
        <div
          className={`pl-3 py-0.5 bg-[#0B0C0E] border border-[#1F2229] border-l-2 text-[12.5px] flex items-center justify-between gap-2 ${line.cls}`}
        >
          <div className="flex items-center gap-2 min-w-0 py-2">
            {last.status === '진행' && <Loader2 className="w-3.5 h-3.5 animate-spin flex-shrink-0" />}
            <span className="break-words">{line.text}</span>
          </div>
          <button
            type="button"
            onClick={() => onHideCmd(last.id)}
            className="min-w-[44px] min-h-[44px] -my-0.5 text-[#5C616B] hover:text-[#EDEDEF] flex items-center justify-center flex-shrink-0"
            aria-label="상태 닫기"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* 버튼: 원격·점호 / 노동·교환 준비 / 야근 걸기·퇴근 (결근이어도 누를 수 있음: 대기열에 남음) */}
      <div className="grid grid-cols-2 gap-2 pt-1">
        <button type="button" onClick={onRemote} className={BTN}>
          <ExternalLink className="w-4 h-4 text-[#8A8F98]" />
          <span>원격 화면 열기</span>
        </button>
        <button type="button" onClick={() => onCommand('점호', '점호')} className={BTN}>
          <RefreshCw className={`w-4 h-4 ${rollOn ? 'animate-spin text-[#34D399]' : 'text-[#8A8F98]'}`} />
          <span>{rollOn ? '점호 중…' : '점호'}</span>
        </button>
      </div>
      <div className="grid grid-cols-2 gap-2">
        <button
          type="button"
          onClick={() => onCommand('노동', '노동 시작')}
          className={`min-h-[44px] px-2 rounded border text-[13.5px] font-medium flex items-center justify-center gap-1.5 transition-colors ${
            laborOn
              ? 'bg-[#EDEDEF] border-[#EDEDEF] text-[#0B0C0E] font-semibold'
              : 'bg-[#1C1E24] border-[#2A2D35] text-[#EDEDEF] hover:bg-[#242730]'
          }`}
        >
          <Play className="w-3.5 h-3.5 fill-current flex-shrink-0" />
          <span>노동 시작</span>
        </button>
        {/* 교환 준비만: 이번 기간에 남은 교환에 필요한 재료·요리 부족분을 채움 */}
        <button
          type="button"
          onClick={() => onCommand('준비', '교환 준비')}
          className={`min-h-[44px] px-2 rounded border text-[13.5px] font-medium flex items-center justify-center gap-1.5 transition-colors ${
            prepOn
              ? 'bg-[#EDEDEF] border-[#EDEDEF] text-[#0B0C0E] font-semibold'
              : 'bg-[#1C1E24] border-[#2A2D35] text-[#EDEDEF] hover:bg-[#242730]'
          }`}
        >
          <PackageCheck className="w-4 h-4 flex-shrink-0" />
          <span>교환 준비</span>
        </button>
        {/* 야근 걸기: 하던 노동을 멈추고 받기 → 시설마다 기상 08:00까지 끝나는 긴 가공(밤엔 점호만) */}
        <button
          type="button"
          onClick={() => onCommand('야근', '야근 걸기')}
          className={`min-h-[44px] px-2 rounded border text-[13.5px] font-medium flex items-center justify-center gap-1.5 transition-colors ${
            nightOn
              ? 'bg-[#EDEDEF] border-[#EDEDEF] text-[#0B0C0E] font-semibold'
              : 'bg-[#1C1E24] border-[#2A2D35] text-[#EDEDEF] hover:bg-[#242730]'
          }`}
        >
          <Moon className="w-4 h-4 flex-shrink-0" />
          <span>{nightOn ? '야근 거는 중…' : '야근 걸기'}</span>
        </button>
        {/* 디자인 '멈추기'와 같은 짝 표시: 노동이 꺼져 있으면 빨강 '꺼짐' 스타일 */}
        <button
          type="button"
          onClick={() => onCommand('퇴근', '퇴근')}
          className={`min-h-[44px] px-2 rounded border text-[13.5px] font-medium flex items-center justify-center gap-1.5 transition-colors ${
            !laborOn && !prepOn && !nightOn
              ? 'bg-[#2A1517] border-[#EF4444]/60 text-[#EF4444]'
              : 'bg-[#1C1E24] border-[#2A2D35] text-[#EDEDEF] hover:bg-[#242730]'
          }`}
        >
          <Square className="w-3.5 h-3.5 fill-current flex-shrink-0" />
          <span>퇴근</span>
        </button>
      </div>
    </section>
  );
}
