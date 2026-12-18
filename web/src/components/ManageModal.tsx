import { ChevronDown, ChevronUp, Pencil, Plus, Trash2 } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import type { Actions } from '../hooks/useActions';
import { itemsOf } from '../lib/status';
import { parseTrades, tradesToText } from '../lib/trades';
import { AUTO_KEYS, type Cycle, type Dashboard, type Item, type Kind } from '../lib/types';
import { ModalFrame } from './ModalFrame';

const INPUT =
  'w-full min-h-[44px] bg-[#0B0C0E] border border-[#242730] rounded px-3 text-[14px] text-[#EDEDEF] outline-none focus:border-[#4B5160]';
const SELECT =
  'w-full min-h-[44px] bg-[#0B0C0E] border border-[#242730] rounded px-3 text-[13.5px] text-[#EDEDEF] outline-none focus:border-[#4B5160]';
const ICON_BTN =
  'min-w-[44px] min-h-[44px] flex items-center justify-center text-[#8A8F98] hover:text-[#EDEDEF] disabled:opacity-25 disabled:hover:text-[#8A8F98]';

const CYCLE_LABEL: Record<Cycle, string> = { 매일: '오늘의 노동', 매주: '이번 주 노동' };

/** 항목 추가 · 편집 모달 */
export function ManageModal({
  data,
  actions,
  onClose,
  onSaved,
}: {
  data: Dashboard;
  actions: Actions;
  onClose: () => void;
  onSaved: (text: string) => void;
}) {
  const [tab, setTab] = useState<'list' | 'form'>('list');
  const [editing, setEditing] = useState<Item | null>(null);
  const [title, setTitle] = useState('');
  const [desc, setDesc] = useState('');
  const [cycle, setCycle] = useState<Cycle>('매일');
  const [kind, setKind] = useState<Kind>('직접');
  const [autoKey, setAutoKey] = useState('');
  const [town, setTown] = useState('');
  const [place, setPlace] = useState('');
  const [opensOn, setOpensOn] = useState('');
  const [tradesText, setTradesText] = useState('');

  const resetForm = (item: Item | null) => {
    setEditing(item);
    setTitle(item?.title ?? '');
    setDesc(item?.desc ?? '');
    setCycle(item?.cycle ?? '매일');
    setKind(item?.kind ?? '직접');
    setAutoKey(item?.autoKey ?? '');
    setTown(item?.town ?? '');
    setPlace(item?.place ?? '');
    setOpensOn(item?.opensOn ?? '');
    setTradesText(tradesToText(item?.trades ?? []));
  };

  // 트레이시·말콤·코너는 설정의 물물교환 값으로 계산하므로 교환 칸을 쓰지 않는다
  const settingTrade = kind === '자동' && /^(barter|shop):/.test(autoKey);
  const parsed = settingTrade ? { trades: [], error: null } : parseTrades(tradesText);

  const submit = (e: FormEvent) => {
    e.preventDefault();
    const t = title.trim();
    if (!t || parsed.error) return;
    const draft = {
      ...(editing ? { id: editing.id } : {}),
      title: t,
      desc: desc.trim(),
      cycle,
      kind,
      autoKey: kind === '자동' ? autoKey : '',
      town: town.trim(),
      place: place.trim(),
      trades: parsed.trades,
      opensOn: /^\d{4}-\d{2}-\d{2}$/.test(opensOn) ? opensOn : '',
    };
    void actions.saveItem(draft).then((r) => {
      if (r) onSaved(editing ? `'${t}' 항목을 수정했어요.` : `'${t}' 항목을 추가했어요.`);
    });
    resetForm(null);
    setTab('list');
  };

  const list = [...itemsOf(data, '매일'), ...itemsOf(data, '매주')];

  return (
    <ModalFrame title="항목 추가 · 편집" onClose={onClose}>
      <div className="grid grid-cols-2 border-b border-[#1F2229] flex-shrink-0">
        <button
          type="button"
          onClick={() => {
            setTab('list');
            resetForm(null);
          }}
          className={`min-h-[44px] text-[13.5px] font-medium border-b-2 transition-colors ${
            tab === 'list' ? 'border-[#EDEDEF] text-[#EDEDEF]' : 'border-transparent text-[#8A8F98]'
          }`}
        >
          기존 항목 수정·삭제
        </button>
        <button
          type="button"
          onClick={() => {
            setTab('form');
            resetForm(null);
          }}
          className={`min-h-[44px] text-[13.5px] font-medium border-b-2 flex items-center justify-center gap-1.5 transition-colors ${
            tab === 'form' ? 'border-[#EDEDEF] text-[#EDEDEF]' : 'border-transparent text-[#8A8F98]'
          }`}
        >
          <Plus className="w-4 h-4" />
          <span>{editing ? '항목 수정' : '새 항목 추가'}</span>
        </button>
      </div>

      <div className="flex-1 overflow-y-auto">
        {tab === 'list' ? (
          <div className="divide-y divide-[#1F2229]">
            {list.length === 0 && <div className="px-4 py-4 text-[13px] text-[#5C616B]">항목이 없어요</div>}
            {list.map((item) => {
              const same = list.filter((i) => i.cycle === item.cycle);
              const idx = same.findIndex((i) => i.id === item.id);
              // 서버 응답 전의 임시 항목은 잠시 손대지 않는다
              const temp = item.id.startsWith('tmp-');
              return (
                <div key={item.id} className="pl-4 pr-2 py-1.5 flex items-center justify-between gap-1 hover:bg-[#17191E]">
                  <div className="min-w-0">
                    <div className="text-[14px] font-medium text-[#EDEDEF] truncate">{item.title}</div>
                    <div className="text-[12.5px] text-[#8A8F98] truncate">
                      {CYCLE_LABEL[item.cycle]}
                      {item.town ? ` · ${item.town}` : ''}
                      {item.place ? ` ${item.place}` : ''}
                      {item.opensOn ? ` · ${item.opensOn.slice(5).replace('-', '/')}부터` : ''}
                      {item.desc ? ` · ${item.desc}` : ''}
                    </div>
                  </div>
                  <div className="flex items-center flex-shrink-0">
                    <button
                      type="button"
                      disabled={temp || idx <= 0}
                      onClick={() => void actions.moveItem(data, item, -1)}
                      className={ICON_BTN}
                      aria-label="위로"
                    >
                      <ChevronUp className="w-4 h-4" />
                    </button>
                    <button
                      type="button"
                      disabled={temp || idx >= same.length - 1}
                      onClick={() => void actions.moveItem(data, item, 1)}
                      className={ICON_BTN}
                      aria-label="아래로"
                    >
                      <ChevronDown className="w-4 h-4" />
                    </button>
                    <button
                      type="button"
                      disabled={temp}
                      onClick={() => {
                        resetForm(item);
                        setTab('form');
                      }}
                      className={ICON_BTN}
                      aria-label="수정"
                    >
                      <Pencil className="w-4 h-4" />
                    </button>
                    <button
                      type="button"
                      disabled={temp}
                      onClick={() => void actions.deleteItem(item)}
                      className="min-w-[44px] min-h-[44px] flex items-center justify-center text-[#8A8F98] hover:text-[#EF4444] disabled:opacity-25"
                      aria-label="삭제"
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        ) : (
          <form onSubmit={submit} className="p-4 space-y-4">
            <div>
              <label htmlFor="mf-title" className="block text-[12.5px] text-[#8A8F98] mb-1.5">
                제목
              </label>
              <input
                id="mf-title"
                type="text"
                required
                maxLength={60}
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="예) 던바튼 · 양털 깎기"
                className={INPUT}
              />
            </div>

            <div>
              <label htmlFor="mf-desc" className="block text-[12.5px] text-[#8A8F98] mb-1.5">
                보조 설명
              </label>
              <input
                id="mf-desc"
                type="text"
                maxLength={80}
                value={desc}
                onChange={(e) => setDesc(e.target.value)}
                placeholder="예) 매일 1회 · 상점 구매"
                className={INPUT}
              />
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <label htmlFor="mf-cycle" className="block text-[12.5px] text-[#8A8F98] mb-1.5">
                  주기
                </label>
                <select id="mf-cycle" value={cycle} onChange={(e) => setCycle(e.target.value as Cycle)} className={SELECT}>
                  <option value="매일">오늘의 노동</option>
                  <option value="매주">이번 주 노동</option>
                </select>
              </div>
              <div>
                <label htmlFor="mf-kind" className="block text-[12.5px] text-[#8A8F98] mb-1.5">
                  구분
                </label>
                <select id="mf-kind" value={kind} onChange={(e) => setKind(e.target.value as Kind)} className={SELECT}>
                  <option value="직접">손노동</option>
                  <option value="자동">자동</option>
                </select>
              </div>
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <label htmlFor="mf-town" className="block text-[12.5px] text-[#8A8F98] mb-1.5">
                  마을 (같은 마을끼리 묶음)
                </label>
                <input
                  id="mf-town"
                  type="text"
                  maxLength={20}
                  value={town}
                  onChange={(e) => setTown(e.target.value)}
                  placeholder="예) 이멘마하"
                  className={INPUT}
                />
              </div>
              <div>
                <label htmlFor="mf-place" className="block text-[12.5px] text-[#8A8F98] mb-1.5">
                  장소
                </label>
                <input
                  id="mf-place"
                  type="text"
                  maxLength={20}
                  value={place}
                  onChange={(e) => setPlace(e.target.value)}
                  placeholder="예) 대장간"
                  className={INPUT}
                />
              </div>
            </div>

            <div>
              <label htmlFor="mf-opens" className="block text-[12.5px] text-[#8A8F98] mb-1.5">
                여는 날 (그 전엔 흐리게 보이고 세지 않음 · 비우면 지금부터)
              </label>
              <input
                id="mf-opens"
                type="date"
                value={opensOn}
                onChange={(e) => setOpensOn(e.target.value)}
                className={INPUT}
              />
            </div>

            {kind === '자동' && (
              <div>
                <label htmlFor="mf-auto" className="block text-[12.5px] text-[#8A8F98] mb-1.5">
                  자동 확인
                </label>
                <select id="mf-auto" value={autoKey} onChange={(e) => setAutoKey(e.target.value)} className={SELECT}>
                  {AUTO_KEYS.map((k) => (
                    <option key={k.key} value={k.key}>
                      {k.label}
                    </option>
                  ))}
                </select>
              </div>
            )}

            <div>
              <label htmlFor="mf-trades" className="block text-[12.5px] text-[#8A8F98] mb-1.5">
                교환·구매 (곳간의 필요 / 가방 / 부족 계산용)
              </label>
              {settingTrade ? (
                <div className="text-[12.5px] text-[#5C616B]">이 항목은 설정의 물물교환 값으로 계산해요.</div>
              ) : (
                <>
                  <textarea
                    id="mf-trades"
                    rows={3}
                    value={tradesText}
                    onChange={(e) => setTradesText(e.target.value)}
                    placeholder={'한 줄에 교환 하나\n야채볶음 2\n사과 주스 1 | 연금술 부스러기 3 ×4\n골드 61500'}
                    className="w-full bg-[#0B0C0E] border border-[#242730] rounded px-3 py-2 text-[14px] text-[#EDEDEF] outline-none focus:border-[#4B5160] resize-y"
                  />
                  <div className={`text-[12px] mt-1 ${parsed.error ? 'text-[#EF4444]' : 'text-[#5C616B]'}`}>
                    {parsed.error ??
                      '"이름 개수"를 쉼표로 함께, |는 또는, 골드 N(모르면 골드 ?), 끝의 ×N은 기간당 횟수(없으면 1)'}
                  </div>
                </>
              )}
            </div>

            <div className="grid grid-cols-2 gap-2 pt-2">
              <button
                type="button"
                onClick={() => {
                  resetForm(null);
                  setTab('list');
                }}
                className="min-h-[44px] rounded bg-[#1C1E24] border border-[#2A2D35] text-[13.5px] font-medium text-[#EDEDEF]"
              >
                취소
              </button>
              <button
                type="submit"
                disabled={!title.trim() || !!parsed.error}
                className="min-h-[44px] rounded bg-[#EDEDEF] text-[#0B0C0E] text-[13.5px] font-semibold disabled:opacity-40"
              >
                {editing ? '수정 저장' : '추가하기'}
              </button>
            </div>
          </form>
        )}
      </div>
    </ModalFrame>
  );
}
