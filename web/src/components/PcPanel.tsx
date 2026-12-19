import { ExternalLink, Loader2, Moon, PackageCheck, Play, RefreshCw, Square, X } from 'lucide-react';
import { bagPctOf, cmdLabel, isAbsent, lastResult, liveLine, pcStatus, TONE_BG, waitingCommands, whenLabel, type Tone } from '../lib/status';
import type { CmdKind, Command, Dashboard } from '../lib/types';

/** 아래 버튼 한 칸: 아이콘 위·이름 아래, 높이 48px. on = 켜짐(흰색), stop = 다 꺼짐(퇴근 빨강) */
function btnCls(tone: 'off' | 'on' | 'stop'): string {
  const base =
    'min-h-[48px] px-0.5 rounded border text-[12.5px] font-medium flex flex-col items-center justify-center gap-1 transition-colors';
  if (tone === 'on') return `${base} bg-[#EDEDEF] border-[#EDEDEF] text-[#0B0C0E] font-semibold`;
  if (tone === 'stop') return `${base} bg-[#2A1517] border-[#EF4444]/60 text-[#EF4444]`;
  return `${base} bg-[#1C1E24] border-[#2A2D35] text-[#EDEDEF] hover:bg-[#242730]`;
}

/** 상태 줄 색: 왼쪽 띠와 글자 */
const LINE_CLS: Record<Tone, string> = {
  green: 'border-l-[#34D399] text-[#34D399]',
  amber: 'border-l-[#F59E0B] text-[#F59E0B]',
  gray: 'border-l-[#5C616B] text-[#8A8F98]',
  red: 'border-l-[#EF4444] text-[#EF4444]',
};

/** 끝난 지시 결과 줄 문구와 색 */
function resultLine(cmd: Command, now: number): { text: string; cls: string } {
  const label = cmdLabel(cmd);
  if (cmd.status === '완료') {
    return { text: `${label} · ${cmd.result || '완료 · ' + whenLabel(cmd.endedAt ?? cmd.createdAt, now)}`, cls: LINE_CLS.green };
  }
  if (cmd.status === '실패') {
    const r = cmd.result.trim();
    // '팝업 때문에 …'·'멈춤 …'은 그대로(이미 무슨 일인지 말함)
    return { text: `${label} · ${r ? (/^(실패|팝업 때문에|멈춤)/.test(r) ? r : '실패: ' + r) : '실패'}`, cls: LINE_CLS.red };
  }
  return { text: `${label} · ${cmd.result || '취소했어요'}`, cls: LINE_CLS.gray };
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

  const laborOn = data.commands.some((c) => c.kind === '노동' && c.status === '진행');
  const prepOn = data.commands.some((c) => c.kind === '준비' && c.status === '진행');
  const nightOn = data.commands.some((c) => c.kind === '야근' && c.status === '진행');
  // 디자인 '숙제 확인'의 읽는 중 표시: 점호가 진행 중이면 아이콘이 초록으로 돈다
  const rollOn = data.commands.some((c) => c.kind === '점호' && c.status === '진행');

  // 첫 화면에서 할 일·곳간 칸을 숨겼으면 그 버튼(점호·교환)과 원격도 빼고 노동 버튼만(원격은 헤더 아이콘)
  const showTasks = data.settings.homeTasks === '보임';
  const showStore = data.settings.homeStore === '보임';
  const simple = !showTasks && !showStore;
  const bagPct = bagPctOf(data);
  const bagFull = bagPct != null && bagPct >= data.settings.laborBagMax;

  // 상태 줄 하나: 실행기의 실제 상태(닫기 없음). 다른 일을 하는 동안 들어온 지시는 오른쪽에 '대기 N건'
  const live = liveLine(data, now);
  const waiting = waitingCommands(data).length;
  // 끝난 지시 결과는 잠깐 보여 주고 닫을 수 있음
  const done = lastResult(data, now, hiddenCmdId);
  const result = done ? resultLine(done, now) : null;

  return (
    <section className="border-b border-[#1F2229] bg-[#111215]/50 px-4 py-4 space-y-3">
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

      {/* 상태 줄: 실행 중(초록) / 쉬는 중(회색) / 대기 중(주황) / 노동 꺼짐(회색) */}
      <div
        className={`pl-3 pr-2.5 py-2.5 bg-[#0B0C0E] border border-[#1F2229] border-l-2 text-[13px] flex items-center justify-between gap-2 ${LINE_CLS[live.tone]}`}
        aria-live="polite"
      >
        <div className="flex items-center gap-2 min-w-0">
          {live.spin && <Loader2 className="w-3.5 h-3.5 animate-spin flex-shrink-0" />}
          <span className="break-words [word-break:keep-all]">{live.text}</span>
          {live.count && <span className="font-semibold tabular-nums flex-shrink-0">{live.count}</span>}
        </div>
        {/* 오른쪽 작게: 감독관 확인까지 남은 시간(두 줄), 다른 일을 하는 동안 들어온 지시 수 */}
        <div className="flex flex-col items-end flex-shrink-0 text-[11px] tabular-nums leading-tight text-[#5C616B]">
          <span>감독관 확인까지</span>
          <span>{pc.popupMinutes == null ? '–' : `약 ${pc.popupMinutes}분`}</span>
          {waiting > 0 && live.tone !== 'amber' && <span className="text-[#F59E0B] mt-0.5">대기 {waiting}건</span>}
        </div>
      </div>

      {/* 가방 %: 기준(laborBagMax) 이상이면 빨간 안내 */}
      <div className="space-y-1.5">
        <div className="flex items-center gap-3 text-[12.5px] tabular-nums">
          <span className={bagFull ? 'text-[#EF4444] font-medium' : 'text-[#8A8F98]'}>가방 {bagPct == null ? '–' : `${bagPct}%`}</span>
          <div className="flex-1 h-1 bg-[#1C1E24] rounded-full overflow-hidden">
            <div className={`h-full ${bagFull ? 'bg-[#EF4444]' : 'bg-[#8A8F98]'}`} style={{ width: `${Math.min(100, bagPct ?? 0)}%` }} />
          </div>
        </div>
        {bagFull && (
          <p className="text-[12.5px] text-[#EF4444] break-words [word-break:keep-all]">가방이 찼어요. 창고로 옮기거나 정리해 주세요. 그때까지 원재료는 안 캐요.</p>
        )}
        {(pc.stock?.notes ?? []).map((n) => (
          <p key={n} className="text-[12.5px] text-[#F59E0B] break-words">
            {n}
          </p>
        ))}
      </div>

      {pc.blocked.length > 0 && (
        <div className="text-[12.5px] text-[#F59E0B] space-y-0.5">
          {pc.blocked.map((b) => (
            <div key={b} className="break-words">
              막힌 일: {b}
            </div>
          ))}
        </div>
      )}

      {/* 끝난 지시 결과(점호 결과 등): 잠깐 보여 주고 X로 닫음 */}
      {result && done && (
        <div
          className={`pl-3 py-0.5 bg-[#0B0C0E] border border-[#1F2229] border-l-2 text-[12.5px] flex items-center justify-between gap-2 ${result.cls}`}
        >
          <span className="break-words py-2 min-w-0">{result.text}</span>
          <button
            type="button"
            onClick={() => onHideCmd(done.id)}
            className="min-w-[44px] min-h-[44px] -my-0.5 text-[#5C616B] hover:text-[#EDEDEF] flex items-center justify-center flex-shrink-0"
            aria-label="결과 닫기"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* 버튼 한 줄: 원격·점호·노동·교환·야근·퇴근 (결근이어도 누를 수 있음: 대기열에 남음). 첫 화면을 줄였으면 노동·야근·퇴근 3칸 */}
      <div className={`grid gap-1.5 pt-1 ${simple ? 'grid-cols-3' : showTasks && showStore ? 'grid-cols-6' : 'grid-cols-5'}`}>
        {!simple && (
        <button type="button" onClick={onRemote} className={btnCls('off')} aria-label="원격 화면 열기" title="원격 화면 열기">
          <ExternalLink className="w-4 h-4 text-[#8A8F98]" />
          <span>원격</span>
        </button>
        )}
        {showTasks && (
        <button type="button" onClick={() => onCommand('점호', '점호')} className={btnCls('off')} aria-label={rollOn ? '점호 중' : '점호'} title="점호">
          <RefreshCw className={`w-4 h-4 ${rollOn ? 'animate-spin text-[#34D399]' : 'text-[#8A8F98]'}`} />
          <span>점호</span>
        </button>
        )}
        <button type="button" onClick={() => onCommand('노동', '노동 시작')} className={btnCls(laborOn ? 'on' : 'off')} aria-label="노동 시작" aria-pressed={laborOn} title="노동 시작">
          <Play className="w-3.5 h-3.5 fill-current" />
          <span>{simple ? (laborOn ? '노동 중' : '노동 켜기') : '노동'}</span>
        </button>
        {/* 교환 준비만: 이번 기간에 남은 교환에 필요한 재료·요리 부족분을 채움 */}
        {showStore && (
        <button type="button" onClick={() => onCommand('준비', '교환 준비')} className={btnCls(prepOn ? 'on' : 'off')} aria-label="교환 준비" aria-pressed={prepOn} title="교환 준비">
          <PackageCheck className="w-4 h-4" />
          <span>교환</span>
        </button>
        )}
        {/* 야근 걸기: 하던 노동을 멈추고 받기 → 재료를 캐서 시설 4곳을 긴 가공으로 08:00까지 채우기(노동 방식이 전체면 기상 08:00까지 끝나는 긴 가공) */}
        <button type="button" onClick={() => onCommand('야근', '야근 걸기')} className={btnCls(nightOn ? 'on' : 'off')} aria-label={nightOn ? '야근 거는 중' : '야근 걸기'} aria-pressed={nightOn} title="야근 걸기">
          <Moon className="w-4 h-4" />
          <span>야근</span>
        </button>
        {/* 디자인 '멈추기'와 같은 짝 표시: 다 꺼져 있으면 빨강 '꺼짐' 스타일 */}
        <button type="button" onClick={() => onCommand('퇴근', '퇴근')} className={btnCls(!laborOn && !prepOn && !nightOn ? 'stop' : 'off')} aria-label={simple ? '노동 끄기' : '퇴근'} title={simple ? '노동 끄기(퇴근)' : '퇴근'}>
          <Square className="w-3.5 h-3.5 fill-current" />
          <span>{simple ? '노동 끄기' : '퇴근'}</span>
        </button>
      </div>
    </section>
  );
}
