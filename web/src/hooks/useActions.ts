// 화면 버튼 → 서버 요청 (낙관적 반영 포함)
import { useMemo, useRef } from 'react';
import * as api from '../lib/api';
import { now } from '../lib/clock';
import { periodKeyFor } from '../lib/status';
import type { Conn } from '../lib/storage';
import type {
  CheckOp,
  CheckState,
  CmdKind,
  CmdSource,
  Command,
  Cycle,
  Dashboard,
  Item,
  Settings,
} from '../lib/types';
import type { DashboardApi } from './useDashboard';
import type { ToastApi } from './useToast';

/** check op를 로컬에서 미리 적용 (서버 규칙과 같게: docs/API.md 4장) */
function applyOp(c: CheckState | undefined, op: CheckOp, at: number): CheckState {
  const next: CheckState = { ...(c ?? {}) };
  if (op === 'done' || op === 'approve') next.manual = { status: '완료', at };
  else if (op === 'reject') next.manual = { status: '안 함', at };
  else if (next.auto?.status === '완료') next.manual = { status: '안 함', at };
  else delete next.manual;
  return next;
}

function upsertCommand(list: Command[], cmd: Command, dropId?: string): Command[] {
  const rest = list.filter((c) => c.id !== cmd.id && c.id !== dropId);
  return [...rest, cmd].sort((a, b) => a.createdAt - b.createdAt);
}

function endOrder(items: Item[], cycle: Cycle, exceptId?: string): number {
  const same = items.filter((i) => i.cycle === cycle && i.id !== exceptId);
  return same.length ? Math.max(...same.map((i) => i.order)) + 1 : 0;
}

export function useActions(conn: Conn, dash: DashboardApi, toastApi: ToastApi) {
  const { mutate } = dash;
  const { show, showUndo, hide } = toastApi;
  // 같은 지시(종류·내용·출처)가 아직 서버로 가는 중이면 새로 만들지 않는다(두 번 눌러도 하나)
  const inflightCmd = useRef(new Map<string, Promise<{ command: Command } | undefined>>());
  return useMemo(() => {
    const toast = { show, showUndo, hide };

    /** 체크 버튼 */
    function check(d: Dashboard, item: Item, op: CheckOp, okText?: string) {
      const t = now();
      const key = periodKeyFor(d, item.cycle, t);
      return mutate({
        optimistic: (x) => ({ ...x, checks: { ...x.checks, [item.id]: applyOp(x.checks[item.id], op, t) } }),
        run: () => api.checkItem(conn, item.id, key, op),
        commit: (x, r) => ({ ...x, checks: { ...x.checks, [item.id]: r.check } }),
      }).then((r) => {
        if (r && okText) toast.show(okText, 'success');
        return r;
      });
    }

    /** 지시 넣기 (점호·노동·퇴근·수거·채집·자유) */
    function command(kind: CmdKind, text: string, source: CmdSource, okText?: string) {
      const key = kind + '\n' + text + '\n' + source;
      const cur = inflightCmd.current.get(key);
      if (cur) return cur;
      const p = sendNewCommand(kind, text, source, okText).finally(() => inflightCmd.current.delete(key));
      inflightCmd.current.set(key, p);
      return p;
    }

    function sendNewCommand(kind: CmdKind, text: string, source: CmdSource, okText?: string) {
      const id = crypto.randomUUID();
      const draft: Command = {
        id,
        text,
        kind,
        source,
        status: '대기',
        result: '',
        progress: '',
        createdAt: now(),
        startedAt: null,
        endedAt: null,
      };
      return mutate({
        optimistic: (x) => ({ ...x, commands: upsertCommand(x.commands, draft) }),
        run: () => api.sendCommand(conn, { id, kind, text, source }),
        // 서버가 이미 대기 중인 같은 종류를 돌려주면 임시 줄은 지운다
        commit: (x, r) => ({ ...x, commands: upsertCommand(x.commands, r.command, id) }),
      }).then((r) => {
        // 서버가 바로 끝낸 지시(노동 중에 또 누른 [노동] 등)는 그 결과를 보여 줌
        const done = r && (r.command.status === '완료' || r.command.status === '실패') && r.command.result;
        if (r && (done || okText)) toast.show(done || okText || '');
        return r;
      });
    }

    function cancel(cmd: Command) {
      return mutate({
        optimistic: (x) => ({
          ...x,
          commands: x.commands.map((c) => (c.id === cmd.id && c.status === '대기' ? { ...c, status: '취소' as const } : c)),
        }),
        run: () => api.cancelCommand(conn, cmd.id),
        commit: (x, r) => ({ ...x, commands: upsertCommand(x.commands, r.command) }),
      });
    }

    /** 항목 추가·수정 (수정해도 자리는 서버가 유지) */
    function saveItem(draft: api.ItemDraft) {
      const tempId = draft.id ?? 'tmp-' + crypto.randomUUID();
      return mutate({
        optimistic: (x) => {
          if (draft.id) {
            return {
              ...x,
              items: x.items.map((i) =>
                i.id === draft.id
                  ? { ...i, ...draft, id: i.id, order: i.cycle === draft.cycle ? i.order : endOrder(x.items, draft.cycle, i.id) }
                  : i,
              ),
            };
          }
          const created: Item = { ...draft, id: tempId, order: endOrder(x.items, draft.cycle) };
          return { ...x, items: [...x.items, created] };
        },
        run: () => api.saveItem(conn, draft),
        commit: (x, r) => ({
          ...x,
          items: [...x.items.filter((i) => i.id !== tempId && i.id !== r.item.id), r.item],
        }),
      });
    }

    function restoreItem(item: Item) {
      return mutate({
        optimistic: (x) => ({ ...x, items: [...x.items.filter((i) => i.id !== item.id), item] }),
        run: () => api.restoreItem(conn, item.id),
        commit: (x, r) => ({ ...x, items: [...x.items.filter((i) => i.id !== r.item.id), r.item] }),
      }).then((r) => {
        if (r) toast.show(`'${item.title}' 항목을 되돌렸어요.`, 'success');
        return r;
      });
    }

    /** 삭제: 바로 빼고 되돌리기 토스트도 바로 5초 (서버 응답을 기다리지 않음) */
    function deleteItem(item: Item) {
      const p = mutate({
        optimistic: (x) => ({ ...x, items: x.items.filter((i) => i.id !== item.id) }),
        run: () => api.deleteItem(conn, item.id),
      });
      toast.showUndo(`'${item.title}' 항목을 지웠어요`, () => {
        toast.hide();
        // 삭제 응답을 받은 뒤에 되돌린다. 삭제가 실패했으면 mutate가 이미 목록을 되돌리고 오류 토스트를 띄운다.
        void p.then((r) => {
          if (r) void restoreItem(item);
        });
      });
      return p;
    }

    /** 같은 주기 안에서 위(-1)/아래(+1)로 옮기기 */
    function moveItem(d: Dashboard, item: Item, dir: -1 | 1) {
      const same = d.items.filter((i) => i.cycle === item.cycle).sort((a, b) => a.order - b.order);
      const idx = same.findIndex((i) => i.id === item.id);
      const to = idx + dir;
      if (idx < 0 || to < 0 || to >= same.length) return Promise.resolve(undefined);
      const ids = same.map((i) => i.id);
      [ids[idx], ids[to]] = [ids[to], ids[idx]];
      return mutate({
        optimistic: (x) => ({
          ...x,
          items: x.items.map((i) => (i.cycle === item.cycle && ids.includes(i.id) ? { ...i, order: ids.indexOf(i.id) } : i)),
        }),
        run: () => api.reorderItems(conn, item.cycle, ids),
      });
    }

    /** 사다 주세요 [샀어요]: 목록에서 바로 빠지고 5초 동안 '되돌리기' 토스트 */
    function buyCheck(name: string, done: boolean) {
      const p = buyWrite(name, done);
      if (done) {
        toast.showUndo(`'${name}' 샀어요로 표시했어요`, () => {
          toast.hide();
          // 샀어요 응답을 받은 뒤에 되돌린다(실패했으면 mutate가 이미 되돌리고 오류 토스트를 띄움)
          void p.then((r) => {
            if (r) void buyWrite(name, false);
          });
        });
      }
      return p;
    }

    function buyWrite(name: string, done: boolean) {
      return mutate({
        optimistic: (x) => ({
          ...x,
          pc: { ...x.pc, bought: done ? [...x.pc.bought.filter((n) => n !== name), name] : x.pc.bought.filter((n) => n !== name) },
        }),
        run: () => api.buyCheck(conn, name, done),
        commit: (x, r) => ({ ...x, pc: { ...x.pc, bought: r.bought } }),
      });
    }

    function saveSettings(patch: Partial<Settings>) {
      return mutate({
        run: () => api.saveSettings(conn, patch),
        commit: (x, r) => ({ ...x, settings: r.settings }),
      });
    }

    return { check, command, cancel, saveItem, deleteItem, restoreItem, moveItem, buyCheck, saveSettings };
  }, [conn, mutate, show, showUndo, hide]);
}

export type Actions = ReturnType<typeof useActions>;
