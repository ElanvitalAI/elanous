import { describe, expect, test } from 'bun:test';
import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { agentsListView, type AgentsListRow } from '../src/els/agents-list-view.js';
import { parsePaneRows, parseRemoteRows } from '../src/els/attach-view.js';
import { runTabMenuDoorAction, type DoorRequest } from '../src/els/migrate-door.js';
import { agentPanelRows, withCommands } from '../src/els/space-tabs-view.js';
import { TAB_MENU_ACTIONS } from '../src/els/tab-badge.js';
import { SimDesktopFixture } from './fixtures/sim-desktop-fixture';

describe('isolated synthetic desktop world', () => {
  test('literal styled grid, wide Korean, alternate screen and reconnect replay', async () => {
    const world = new SimDesktopFixture();
    world.emitBytes('\x1b[1;31mA\x1b[0m한글');
    const first = await world.connect();
    const line = first.terminal.buffer.active.getLine(0)!;
    expect([0, 1, 2, 3, 4].map(i => {
      const c = line.getCell(i)!;
      return [c.getChars(), c.getWidth(), !!c.isBold(), c.getFgColorMode(), c.getFgColor()];
    })).toEqual([
      ['A', 1, true, 16777216, 1],
      ['한', 2, false, 0, -1],
      ['', 0, false, 0, -1],
      ['글', 2, false, 0, -1],
      ['', 0, false, 0, -1],
    ]);
    world.emitBytes('\x1b[?1049h\x1b[HALT');
    await world.sync(first);
    expect(first.terminal.buffer.active.type).toBe('alternate');
    expect(first.terminal.buffer.active.getLine(0)!.translateToString(true)).toBe('ALT');
    const reconnected = await world.connect();
    expect(reconnected.terminal.buffer.active.type).toBe('alternate');
    expect(reconnected.terminal.buffer.active.getLine(0)!.translateToString(true)).toBe('ALT');
    world.emitBytes('\x1b[?1049l!');
    await world.sync(first); await world.sync(reconnected); await world.sync(reconnected);
    expect(first.terminal.buffer.active.type).toBe('normal');
    expect(first.terminal.buffer.active.getLine(0)!.translateToString(true)).toBe('A한글!');
    expect(reconnected.terminal.buffer.active.getLine(0)!.translateToString(true)).toBe('A한글!');
    first.dispose(); reconnected.dispose();
  });

  test('literal approval events and isolated home/config do not leak across worlds', () => {
    const a = new SimDesktopFixture(); const b = new SimDesktopFixture();
    expect(a.home).not.toBe(b.home);
    expect(a.config).not.toBe(b.config);
    expect(a.env).toEqual({ HOME: a.home, XDG_CONFIG_HOME: a.config, ELANOUS_CONFIG_DIR: a.config });
    expect(a.home).not.toBe(process.env.HOME);
    a.approval('approval-1', 'echo safe'); a.approve('approval-1');
    expect(a.readEvents()).toEqual([
      { type: 'approval.requested', id: 'approval-1', command: 'echo safe' },
      { type: 'approval.approved', id: 'approval-1' },
    ]);
    expect(() => a.approve('approval-1')).toThrow('invalid approval');
    expect(() => b.approve('approval-1')).toThrow('invalid approval');
    expect(b.readEvents()).toEqual([]);
    expect(readdirSync(a.home)).toEqual([]);
    expect(readdirSync(a.config)).toEqual(['events.json']);
    expect(existsSync(join(a.root, 'seat-state'))).toBe(false);
  });

  test('DESKTOP-AGENTS-LIST E4: local/up/down hosts, asking/unread badges, door-only stop, approve/reject, and zero duplicate list', async () => {
    const world = new SimDesktopFixture();
    world.approval('approval-1', 'echo safe');
    const fedJson = world.federatedList();
    const view = agentsListView(fedJson);

    const brief = (row: AgentsListRow) => [
      row.pane, row.host, row.reach, `${row.activity}${row.attention}`, row.asking, row.unread, row.exited, row.stale,
    ];
    expect(view.hosts).toEqual([
      { name: 'host-a', reach: 'local', badge: '' },
      { name: 'host-b', reach: 'up', badge: '' },
      { name: 'host-c', reach: 'down', badge: '✕' },
    ]);
    expect(view.agents.map(brief)).toEqual([
      ['pa1', 'host-a', 'local', '⚪✋', true, 0, false, false],
      ['pa2', 'host-a', 'local', '🟢✉2', false, 2, false, false],
      ['host-b:wb/tb1/pb1', 'host-b', 'up', '🟢', false, 0, false, false],
    ]);
    expect(view.counts).toEqual({ live: 3, asking: 1, unread: 2, stale: 0, down: 1 });

    // No duplicate list: row order and pane identities match agentPanelRows directly.
    const parsed = JSON.parse(fedJson) as { panes: unknown[] };
    const localOnly = JSON.stringify({ ...parsed, panes: (parsed.panes as Array<{ reach?: string }>).filter((p) => p.reach === 'local') });
    const shown = withCommands([...parsePaneRows(localOnly), ...parseRemoteRows(fedJson)], localOnly);
    const panelRows = agentPanelRows(shown.map((row) => ({ row })), shown);
    expect(view.agents.map((row) => row.pane)).toEqual(panelRows.map(({ entry }) => entry.row.pane));

    // Reject clears asking state without bypass; duplicate decision is refused fail-closed.
    world.reject('approval-1');
    expect(() => world.approve('approval-1')).toThrow('invalid approval');
    const afterReject = agentsListView(world.federatedList());
    expect(afterReject.agents[0]!.asking).toBe(false);
    expect(afterReject.agents[0]!.actions.map((a) => a.kind)).toEqual(['stop']);

    // Stop goes exclusively through the existing els control door (`mode: 'quit'`).
    const stopSpec = TAB_MENU_ACTIONS.find((spec) => spec.action === 'stop')!;
    const sent: DoorRequest[] = [];
    await runTabMenuDoorAction(stopSpec, 'SEAT-A1', { send: async (request) => { sent.push(request); return 'ok'; } });
    expect(sent).toEqual([{ action: 'stop', target: { workspace: 'SEAT-A1', pane: 'seat:SEAT-A1' }, mode: 'quit' }]);
    world.stop('pa1', sent[0]!.mode as 'quit');

    const lastKnown = [{ ...view.agents[2]!, pane: 'host-c:wc/tc1/pc1', host: 'host-c', seat: 'SEAT-C1', title: 'stale-row' }];
    const afterStop = agentsListView(world.federatedList(), { lastKnown });
    expect(afterStop.agents.map(brief)).toEqual([
      ['pa1', 'host-a', 'local', '✅', false, 0, true, false],
      ['pa2', 'host-a', 'local', '🟢✉2', false, 2, false, false],
      ['host-b:wb/tb1/pb1', 'host-b', 'up', '🟢', false, 0, false, false],
      ['host-c:wc/tc1/pc1', 'host-c', 'down', '🟢', false, 0, false, true],
    ]);
    expect(afterStop.agents[0]!.actions).toEqual([]);
    expect(afterStop.agents[3]!.actions).toEqual([]);
    expect(afterStop.counts).toEqual({ live: 2, asking: 0, unread: 2, stale: 1, down: 1 });
  });
});
