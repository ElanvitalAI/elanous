import { expect, test } from 'bun:test';
import { parseWorkspaceConfig } from './workspace-config.js';
import { workspaceUp } from './workspace-up.js';
import type { ElsResult } from './core.js';

const a = `version: 1
seats:
  OP: {}
  API: {}
  WORK: {}
spaces:
  HQ: { coordinator: OP, seats: [API] }
  LAB: { coordinator: WORK }
`;
const b = `version: 1
seats:
  OP: {}
  API: {}
  WORK: {}
  NEW: {}
spaces:
  HQ: { coordinator: API, seats: [OP, NEW] }
  LAB: { coordinator: WORK }
`;

test('two declarations converge with literal mutations and preserve an unlisted live seat', async () => {
  const extra = { tab: 'tab-extra', pane: 'pane-extra', title: 'EXTRA', seat: 'EXTRA', state: 'running', ptyId: 'pty-extra' };
  const state = {
    workspaces: [{ id: 'ws-extra', name: 'OTHER', coordinatorSeat: 'EXTRA' }] as { id: string; name: string; coordinatorSeat?: string }[],
    tabs: [{ id: 'tab-extra', workspaceId: 'ws-extra', label: 'EXTRA' }],
    panes: [extra] as typeof extra[],
  };
  const mutations: string[] = [];
  const plans: string[] = [];
  const deps = {
    print: (s: string) => { plans.push(s); },
    confirm: async (): Promise<'approve'> => 'approve',
    request: async (r: any): Promise<ElsResult> => {
      if (r.op === 'ls') return { exitCode: 0, message: JSON.stringify(state) };
      if (r.op === 'coordinator') {
        const ws = state.workspaces.find(w => w.id === r.ws);
        if (!ws) throw new Error(`unknown workspace ${r.ws}`);
        mutations.push(`coordinator:${ws.name}:${r.seat}`);
        ws.coordinatorSeat = r.seat;
        return { exitCode: 0, message: `coordinator ${ws.name}=${r.seat}` };
      }
      if (r.op === 'move-tab') {
        const tab = state.tabs.find(t => t.id === r.tab);
        const ws = state.workspaces.find(w => w.id === r.ws);
        if (!tab || !ws) throw new Error(`unknown move-tab ${r.tab} -> ${r.ws}`);
        mutations.push(`move-tab:${tab.id}:${ws.name}`);
        tab.workspaceId = ws.id;
        return { exitCode: 0, message: `els tab move: ${tab.id} -> ${ws.id}` };
      }
      if (r.op === 'rename' && r.kind === 'tab') {
        const tab = state.tabs.find(t => t.id === r.id);
        if (!tab) throw new Error(`unknown rename tab ${r.id}`);
        mutations.push(`rename:tab:${tab.id}:${r.name}`);
        tab.label = r.name;
        return { exitCode: 0, message: `els rename: tab ${tab.id} renamed to ${r.name}` };
      }
      if (r.op === 'reorder' && r.kind === 'tab') {
        const idx = state.tabs.findIndex(t => t.id === r.id);
        if (idx < 0) throw new Error(`unknown reorder tab ${r.id}`);
        const [moving] = state.tabs.splice(idx, 1);
        const beforeIdx = r.before ? state.tabs.findIndex(t => t.id === r.before) : state.tabs.length;
        state.tabs.splice(beforeIdx < 0 ? state.tabs.length : beforeIdx, 0, moving!);
        mutations.push(`reorder:tab:${r.id}<${r.before ?? 'end'}`);
        return { exitCode: 0, message: `els reorder: tab ${r.id} moved` };
      }
      if (r.op === 'reorder' && r.kind === 'workspace') {
        const idx = state.workspaces.findIndex(w => w.id === r.id);
        if (idx < 0) throw new Error(`unknown reorder workspace ${r.id}`);
        const [moving] = state.workspaces.splice(idx, 1);
        const beforeIdx = r.before ? state.workspaces.findIndex(w => w.id === r.before) : state.workspaces.length;
        state.workspaces.splice(beforeIdx < 0 ? state.workspaces.length : beforeIdx, 0, moving!);
        mutations.push(`reorder:workspace:${r.id}<${r.before ?? 'end'}`);
        return { exitCode: 0, message: `els reorder: workspace ${r.id} moved` };
      }
      throw new Error(`unexpected event ${r.op}`);
    },
    open: async (id: string, space: string): Promise<ElsResult> => {
      mutations.push(`open:${space}:${id}`);
      let ws = state.workspaces.find(w => w.name === space);
      if (!ws) { ws = { id: `ws-${space}`, name: space }; state.workspaces.push(ws); }
      state.tabs.push({ id: `tab-${id}`, workspaceId: ws.id, label: id });
      state.panes.push({ tab: `tab-${id}`, pane: `pane-${id}`, title: id, seat: id, state: 'running', ptyId: `pty-${id}` });
      return { exitCode: 0, message: JSON.stringify({ pane: `pane-${id}`, existing: false }) };
    },
  };
  const apply = async (name: string, text: string, expected: string[]) => {
    const parsed = parseWorkspaceConfig(text, '/tmp/synthetic/.elanous/workspace.yaml');
    expect(parsed.errors).toEqual([]);
    mutations.length = 0;
    plans.length = 0;
    const result = await workspaceUp(parsed.config!, deps);
    expect(result).toEqual({ exitCode: 0, message: 'els up: done' });
    expect(mutations).toEqual(expected);
    expect(plans.join('')).toContain('? unlisted EXTRA (pane-extra) — left open');
    expect(state.panes.find(p => p.seat === 'EXTRA')).toEqual({ tab: 'tab-extra', pane: 'pane-extra', title: 'EXTRA', seat: 'EXTRA', state: 'running', ptyId: 'pty-extra' });
    console.log(JSON.stringify({ phase: name, result, mutations, plans, snapshot: state }));
  };
  await apply('A', a, ['open:HQ:OP', 'open:HQ:API', 'coordinator:HQ:OP', 'open:LAB:WORK', 'coordinator:LAB:WORK']);
  const afterA = JSON.stringify(state);
  await apply('A again', a, []);
  expect(JSON.stringify(state)).toBe(afterA);
  await apply('B', b, ['open:HQ:NEW', 'reorder:tab:tab-API<tab-OP', 'coordinator:HQ:API']);
  expect(state.workspaces.map(w => [w.name, w.coordinatorSeat])).toEqual([['OTHER', 'EXTRA'], ['HQ', 'API'], ['LAB', 'WORK']]);
  expect(state.panes.map(p => [p.seat, p.state])).toEqual([['EXTRA', 'running'], ['OP', 'running'], ['API', 'running'], ['WORK', 'running'], ['NEW', 'running']]);
  const afterB = JSON.stringify(state);
  await apply('B again', b, []);
  expect(JSON.stringify(state)).toBe(afterB);
});
