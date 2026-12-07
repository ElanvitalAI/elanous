// SUBAGENT-WORKING-UX — Acceptance & cross-surface consistency tests.
// Proves all 4 UX surfaces read the exact same canonical Worker Registry projection:
//   (1) Parent tab header ("N subagents running" badge + 1-line per subagent: goal · currentTool · elapsed · tier)
//   (2) els left list (indented ↳ <spinner> ... · status color · Active filter keeps waiting parent · click opens spectator)
//   (3) Desktop / PWA Agents list (parent wipCount > 0 · badge · indented subagent rows · spectatorPaneId)
//   (4) eln TUI status bar (wipCount > 0 · badge · colorized rows · collapsed done · red failed + reason)
//   (5) Click / select opens or focuses spectator view for inline and pane subagents.
import { describe, expect, test } from 'bun:test';
import { createAttachApp } from '../../els/attach-app.js';
import { createUnifiedWorkerRegistry } from '../../els/worker-registry.js';
import { composeView, maxSubagentHeaderRows, parsePaneRows } from '../../els/attach-view.js';
import { agentsListView } from '../../els/agents-list-view.js';
import { buildTabRow, isActiveSeat, layoutSpaceList, withCommands } from '../../els/space-tabs-view.js';
import { createElsAgentsRoute } from '../api/els-agents-route.js';
import { agentsViewItems } from '../../../apps/pwa/src/components/agents/agents-list-view-items.js';
import { resolveTuiSubagentStatus } from '../../tui/core/subagent-status.js';
import { AgentWorkerBridge } from './agent-worker.js';
import { WorkerRegistryStore } from './store.js';
import { readSubagentUxFromStore } from './subagent-ux.js';

const stripAnsi = (text: string): string => text.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '');

function makeHarness(startIso = '2026-12-02T10:00:00.000Z') {
  let clockMs = Date.parse(startIso);
  const now = () => new Date(clockMs);
  const store = new WorkerRegistryStore(':memory:', now);
  const tabs = createUnifiedWorkerRegistry({ store, now, autoRegisterHosts: true });
  const bridge = new AgentWorkerBridge({ store, tabs, now });

  // Parent session is registered in WorkerRegistryStore AND currently 'idle' (waiting on subagents!).
  store.registerWorker({
    id: 'parent-1',
    kind: 'cli',
    goal: 'Coordinate release audit',
    owner: 'sess-1',
    paneId: 'pa1',
    eventId: 'spawn:parent-1',
  });
  store.setActualState('parent-1', 'idle');

  const federatedListJson = JSON.stringify({
    hosts: [{ name: 'host-a', reach: 'local' }],
    workspaces: [{ id: 'w1', name: 'CORE', role: 'coordinator' }],
    tabs: [{ id: 't1', label: 'OP' }],
    panes: [
      {
        pane: 'pa1',
        tab: 't1',
        address: 'w1/t1/pa1',
        workspace: 'CORE',
        title: 'OP',
        seat: 'OP',
        state: 'idle',
        kind: 'eln',
        reach: 'local',
      },
    ],
  });

  return {
    store,
    bridge,
    federatedListJson,
    advanceSeconds(sec: number) {
      clockMs += sec * 1000;
    },
    nowMs: () => clockMs,
  };
}

describe('SUBAGENT-WORKING-UX cross-surface canonical projection', () => {
  test('2 subagents running under an idle waiting parent -> parent WIP > 0 and all 4 surfaces match identically', async () => {
    const h = makeHarness();

    h.bridge.spawnWorker({
      workerId: 'sub-1',
      kind: 'inline-agent',
      goal: 'Scan auth guards',
      parent: 'parent-1',
      fanout: 'sess-1',
      owner: 'sess-1',
      budget: JSON.stringify({ tier: 'sonnet', model: 'sonnet' }),
      eventId: 'spawn:sub-1',
    });
    h.bridge.recordToolEvent('sub-1', { name: 'grep', phase: 'start' });

    h.advanceSeconds(5);
    h.bridge.spawnWorker({
      workerId: 'sub-2',
      kind: 'pane-agent',
      goal: 'Run targeted unit tests',
      parent: 'parent-1',
      fanout: 'sess-1',
      owner: 'sess-1',
      background: true,
      paneId: 'child-pa2',
      budget: JSON.stringify({ tier: 'opus', model: 'opus' }),
      eventId: 'spawn:sub-2',
    });
    h.bridge.recordToolEvent('sub-2', { name: 'bash', phase: 'start' });

    // Advance 14s -> sub-1 elapsed = 19s, sub-2 elapsed = 14s
    h.advanceSeconds(14);
    const ux = h.bridge.uxProjection({ nowMs: h.nowMs(), spinnerTick: 2 });

    // Canonical projection invariants
    const group = ux.parentGroup('pa1');
    expect(group).toBeDefined();
    expect(group!.runningCount).toBe(2);
    expect(group!.wipCount).toBe(2); // parent idle (0) + 2 running subagents > 0
    expect(group!.badgeText).toBe('2 subagents running');
    // English-only product text
    expect(/[\u3131-\uD79D]/.test(group!.headerLine)).toBe(false);

    // (1) els Parent Tab Header
    const spaceRows = withCommands(parsePaneRows(h.federatedListJson), h.federatedListJson);
    const tabRow = buildTabRow(spaceRows, 'pa1', 120, undefined, ux);
    expect(stripAnsi(tabRow.line ?? '')).toContain('2 subagents running');
    expect(tabRow.subagentHeaderLines?.length).toBe(3); // badge + 2 subagent rows
    const headerPlain = tabRow.subagentHeaderLines!.map(stripAnsi).join('\n');
    expect(headerPlain).toContain('2 subagents running');
    expect(headerPlain).toContain('Scan auth guards · grep · 19s · sonnet');
    expect(headerPlain).toContain('Run targeted unit tests · bash · 14s · opus');
    expect(tabRow.subagentHeaderLines![1]).toContain('\u001b[32m'); // green running
    // composeView integrates header strip above pane body cleanly
    const composed = stripAnsi(composeView({
      cols: 120,
      rows: 16,
      sidebar: null,
      frame: '[screen 80x10 cursor=(row 0, col 0, visible true)]\nParent prompt>',
      status: ' OP',
      tabRow: tabRow.line,
      subagentHeader: tabRow.subagentHeaderLines,
    }));
    expect(composed).toContain('2 subagents running');
    expect(composed).toContain('Scan auth guards · grep · 19s · sonnet');

    // (2) els Left List + Active Filter
    const listLayout = layoutSpaceList(
      spaceRows,
      'pa1',
      56,
      20,
      '/Users/tester',
      0,
      [],
      undefined,
      'grouped',
      undefined,
      undefined,
      new Map(),
      true, // activeOnly = true -> waiting parent stays visible because WIP > 0!
      undefined,
      new Map(),
      new Set(),
      undefined,
      ux,
    );
    const listPlain = listLayout.lines.map(stripAnsi).join('\n');
    expect(listPlain).toContain('Active · 1');
    expect(listPlain).toContain('🟢 OP'); // waiting parent reflects active WIP dot in els left list too
    expect(listPlain).toContain('↳ ⠹ Scan auth guards · grep · 19s · sonnet');
    expect(listPlain).toContain('↳ ⠹ Run targeted unit tests · bash · 14s · opus');
    expect(listLayout.lines.some((line) => line.includes('\u001b[32m') && stripAnsi(line).includes('Scan auth guards'))).toBe(true);
    // Indented spectator hit targets map click -> spectatorPaneId
    const subHit = listLayout.spaces.find((s) => s.pane === 'spectate:sub-1');
    const sub2Hit = listLayout.spaces.find((s) => s.pane === 'child-pa2');
    expect(subHit).toBeDefined();
    expect(sub2Hit).toBeDefined();
    expect(tabRow.subagentHeaderHits).toEqual([
      { yOffset: 1, pane: 'spectate:sub-1' },
      { yOffset: 2, pane: 'child-pa2' },
    ]);

    // Also verify isActiveSeat directly honors subagentWip > 0
    expect(isActiveSeat({ ...spaceRows[0]!, state: 'idle' })).toBe(false);
    expect(isActiveSeat({ ...spaceRows[0]!, state: 'idle', subagentWip: group!.wipCount })).toBe(true);

    // (3) Desktop / PWA Agents List (through Nexus createElsAgentsRoute -> agentsListView -> agentsViewItems)
    const route = createElsAgentsRoute({
      list: async () => ({ exitCode: 0, message: h.federatedListJson }),
      stop: async () => ({ tool: 'ElsControl', action: 'stop', allowed: true, ok: true, exitCode: 0, message: 'stopped' }),
      refuse: () => undefined,
      subagentUx: () => ux,
    });
    const apiAnswer = await route.list();
    expect(apiAnswer.status).toBe(200);
    const desktopView = agentsListView(h.federatedListJson, { subagentUx: ux });
    expect(desktopView.agents[0]?.activity).toBe('🟢');
    expect(desktopView.agents[0]?.word).toBe('working');
    expect(desktopView.agents[0]?.wipCount).toBe(2);
    expect(desktopView.agents[0]?.subagentBadge).toBe('2 subagents running');

    const pwaItems = agentsViewItems(apiAnswer.body as Parameters<typeof agentsViewItems>[0]);
    expect(pwaItems.rows[0]?.marks).toContain('🟢');
    expect(pwaItems.rows[0]?.wipCount).toBe(2);
    expect(pwaItems.rows[0]?.subagentBadge).toBe('2 subagents running');
    expect(pwaItems.rows[0]?.subagents?.map((s) => ({
      workerId: s.workerId,
      line: s.line,
      color: s.color,
      spectatorPaneId: s.spectatorPaneId,
    }))).toEqual([
      {
        workerId: 'sub-1',
        line: '⠹ Scan auth guards · grep · 19s · sonnet',
        color: 'green',
        spectatorPaneId: 'spectate:sub-1',
      },
      {
        workerId: 'sub-2',
        line: '⠹ Run targeted unit tests · bash · 14s · opus',
        color: 'green',
        spectatorPaneId: 'child-pa2',
      },
    ]);

    // (4) eln TUI status bar
    const tuiStatus = resolveTuiSubagentStatus(ux, ['parent-1'], 0);
    expect(tuiStatus.wipCount).toBe(2);
    expect(stripAnsi(tuiStatus.footerLines.join('\n'))).toBe([
      '2 subagents running',
      '  ↳ ⠹ Scan auth guards · grep · 19s · sonnet',
      '  ↳ ⠹ Run targeted unit tests · bash · 14s · opus',
    ].join('\n'));
    expect(tuiStatus.footerLines[1]).toContain('\x1b[32m');

    // (5) Spectator screen projection for click-to-spectate
    const spectateText = ux.spectatorScreen('spectate:sub-1');
    expect(spectateText).toContain('[spectator · sub-1]');
    expect(spectateText).toContain('Tool: grep');
    expect(spectateText).toContain('Tier: sonnet');

    // Tool end clears currentTool across all surfaces (no stale finished tool shown as running)
    h.bridge.recordToolEvent('sub-1', { name: 'grep', phase: 'end', ok: true });
    const uxAfterToolEnd = h.bridge.uxProjection({ nowMs: h.nowMs(), spinnerTick: 2 });
    const childAfterEnd = uxAfterToolEnd.parentGroup('pa1')!.children.find((c) => c.workerId === 'sub-1')!;
    expect(childAfterEnd.currentTool).toBeNull();
    expect(childAfterEnd.line).toContain('thinking · 19s · sonnet');
    expect(resolveTuiSubagentStatus(uxAfterToolEnd, ['parent-1'], 0, { painted: false }).footerLines[1]).toContain('thinking');
  });

  test('completion collapses to 1-line result and failure renders red + failure reason across all 4 surfaces', () => {
    const h = makeHarness();

    h.bridge.spawnWorker({
      workerId: 'sub-done',
      kind: 'inline-agent',
      goal: 'Check schema drift',
      parent: 'parent-1',
      fanout: 'sess-1',
      budget: JSON.stringify({ tier: 'haiku' }),
      eventId: 'spawn:sub-done',
    });
    h.bridge.spawnWorker({
      workerId: 'sub-fail',
      kind: 'inline-agent',
      goal: 'Deploy canary pod',
      parent: 'parent-1',
      fanout: 'sess-1',
      budget: JSON.stringify({ tier: 'opus' }),
      eventId: 'spawn:sub-fail',
    });

    h.advanceSeconds(7);
    h.bridge.recordCompletion('sub-done', { state: 'done', summary: 'No drift across 12 tables' });
    h.advanceSeconds(4);
    h.bridge.recordCompletion('sub-fail', { state: 'error', error: 'ImagePullBackOff on canary' });

    const ux = h.bridge.uxProjection({ nowMs: h.nowMs() });
    const spaceRows = withCommands(parsePaneRows(h.federatedListJson), h.federatedListJson);

    // Header (1)
    const tabRow = buildTabRow(spaceRows, 'pa1', 120, undefined, ux);
    expect(stripAnsi(tabRow.subagentHeaderLines![0]!)).toContain('1 subagent failed');
    expect(stripAnsi(tabRow.subagentHeaderLines![1]!)).toContain('✓ Check schema drift · 7s · haiku · No drift across 12 tables');
    expect(tabRow.subagentHeaderLines![1]).toContain('\u001b[2m'); // dim collapsed done
    expect(stripAnsi(tabRow.subagentHeaderLines![2]!)).toContain('✗ Deploy canary pod · 11s · opus · failed: ImagePullBackOff on canary');
    expect(tabRow.subagentHeaderLines![2]).toContain('\u001b[31m'); // red failed

    // els Left List (2)
    const leftList = layoutSpaceList(
      spaceRows, 'pa1', 80, 18, undefined, 0, [], undefined, 'grouped',
      undefined, undefined, new Map(), false, undefined, new Map(), new Set(), undefined, ux,
    );
    expect(leftList.lines.some((line) => line.includes('\u001b[31m') && stripAnsi(line).includes('ImagePullBackOff on canary'))).toBe(true);
    expect(leftList.lines.some((line) => line.includes('\u001b[2m') && stripAnsi(line).includes('No drift across 12 tables'))).toBe(true);

    // Desktop / PWA (3)
    const pwaItems = agentsViewItems(agentsListView(h.federatedListJson, { subagentUx: ux }));
    expect(pwaItems.rows[0]?.subagentBadge).toBe('1 subagent failed');
    expect(pwaItems.rows[0]?.subagents).toEqual([
      {
        workerId: 'sub-done',
        line: '✓ Check schema drift · 7s · haiku · No drift across 12 tables',
        color: 'dim',
        collapsed: true,
        state: 'done',
        spectatorPaneId: 'spectate:sub-done',
      },
      {
        workerId: 'sub-fail',
        line: '✗ Deploy canary pod · 11s · opus · failed: ImagePullBackOff on canary',
        color: 'red',
        collapsed: false,
        state: 'failed',
        failureReason: 'ImagePullBackOff on canary',
        spectatorPaneId: 'spectate:sub-fail',
      },
    ]);

    // eln TUI status bar (4) — when all subagents are done and parent is working,
    // runningChildrenCount MUST be 0 while wipCount retains parent own active WIP (1).
    h.store.setActualState('parent-1', 'working');
    const uxParentWorking = h.bridge.uxProjection({ nowMs: h.nowMs() });
    const tuiDoneParentWorking = resolveTuiSubagentStatus(uxParentWorking, ['parent-1'], 0);
    expect(tuiDoneParentWorking.wipCount).toBe(1);
    expect(tuiDoneParentWorking.runningChildrenCount).toBe(0);
    h.store.setActualState('parent-1', 'idle');

    const tuiStatus = resolveTuiSubagentStatus(ux, ['parent-1'], 0);
    expect(tuiStatus.wipCount).toBe(0);
    expect(tuiStatus.runningChildrenCount).toBe(0);
    expect(tuiStatus.footerLines[0]).toBe('1 subagent failed');
    expect(tuiStatus.footerLines[1]).toContain('\x1b[2m');
    expect(tuiStatus.footerLines[1]).toContain('No drift across 12 tables');
    expect(tuiStatus.footerLines[2]).toContain('\x1b[31m');
    expect(tuiStatus.footerLines[2]).toContain('ImagePullBackOff on canary');
  });

  test('overflowing subagents preserve parent terminal body height and summarize excess rows', () => {
    const h = makeHarness();
    for (let i = 1; i <= 12; i++) {
      h.bridge.spawnWorker({
        workerId: `sub-many-${i}`,
        kind: 'inline-agent',
        goal: `Worker task ${i}`,
        parent: 'parent-1',
        fanout: 'sess-1',
        budget: JSON.stringify({ tier: 'sonnet' }),
        eventId: `spawn:sub-many-${i}`,
      });
    }
    const ux = h.bridge.uxProjection({ nowMs: h.nowMs() });
    const spaceRows = withCommands(parsePaneRows(h.federatedListJson), h.federatedListJson);
    const tabRow = buildTabRow(spaceRows, 'pa1', 100, undefined, ux, 4);
    expect(tabRow.subagentHeaderLines).toHaveLength(4);
    expect(stripAnsi(tabRow.subagentHeaderLines![0]!)).toContain('12 subagents running');
    expect(stripAnsi(tabRow.subagentHeaderLines![3]!)).toContain('+10 more subagents');

    const composed = stripAnsi(composeView({
      cols: 100,
      rows: 10,
      sidebar: null,
      frame: '[screen 80x10 cursor=(row 0, col 0, visible true)]\nPARENT_BODY_LINE\nSECOND_BODY_LINE',
      status: ' OP',
      tabRow: tabRow.line,
      subagentHeader: Array.from({ length: 10 }, (_, idx) => `header-${idx}`),
    }));
    expect(composed).toContain('PARENT_BODY_LINE');
    expect(composed).toContain('SECOND_BODY_LINE');

    // Tiny viewport keeps composeView & buildTabRow header counts in sync and TUI footer caps cleanly
    expect(maxSubagentHeaderRows(4, true)).toBe(1);
    const tinyTabRow = buildTabRow(spaceRows, 'pa1', 100, undefined, ux, maxSubagentHeaderRows(4, true));
    expect(tinyTabRow.subagentHeaderLines).toHaveLength(1);
    expect(stripAnsi(tinyTabRow.subagentHeaderLines![0]!)).toContain('12 subagents running (+12 subagents)');

    const cappedTui = resolveTuiSubagentStatus(ux, ['parent-1'], 0, { maxLines: 4, painted: false });
    expect(cappedTui.footerLines).toHaveLength(4);
    expect(cappedTui.footerLines[0]).toBe('12 subagents running');
    expect(cappedTui.footerLines[3]).toBe('  +10 more subagents');

    // When some children completed later while child #1 keeps running, running child #1 stays visible under maxLines cap
    for (let i = 2; i <= 12; i++) {
      h.bridge.recordCompletion(`sub-many-${i}`, { state: 'done', summary: `ok ${i}` });
    }
    const uxMixed = h.bridge.uxProjection({ nowMs: h.nowMs() });
    const mixedTui = resolveTuiSubagentStatus(uxMixed, ['parent-1'], 0, { maxLines: 4, painted: false });
    expect(mixedTui.footerLines).toHaveLength(4);
    expect(mixedTui.footerLines[1]).toContain('Worker task 1');
    expect(mixedTui.footerLines[3]).toBe('  +10 more subagents');

    // When multiple active children fill all keepSlots while completed rows also exist, completedRows must NOT leak (slice(-0) guard)
    const mixedTuiAllSlotsFull = resolveTuiSubagentStatus(
      (() => {
        const h2 = makeHarness();
        for (let i = 1; i <= 4; i++) {
          h2.bridge.spawnWorker({ workerId: `a-${i}`, kind: 'inline-agent', goal: `Active ${i}`, parent: 'parent-1', fanout: 'sess-1', eventId: `sp:a-${i}` });
        }
        for (let i = 1; i <= 3; i++) {
          h2.bridge.spawnWorker({ workerId: `c-${i}`, kind: 'inline-agent', goal: `Done ${i}`, parent: 'parent-1', fanout: 'sess-1', eventId: `sp:c-${i}` });
          h2.bridge.recordCompletion(`c-${i}`, { state: 'done', summary: `ok ${i}` });
        }
        return h2.bridge.uxProjection({ nowMs: h2.nowMs() });
      })(),
      ['parent-1'],
      0,
      { maxLines: 4, painted: false },
    );
    expect(mixedTuiAllSlotsFull.footerLines).toHaveLength(4);
    expect(mixedTuiAllSlotsFull.footerLines[0]).toBe('4 subagents running');
    expect(mixedTuiAllSlotsFull.footerLines[3]).toBe('  +5 more subagents');
  });

  test('click in els left list and parent header focuses spectator screen; right panel clicks are ignored', async () => {
    const h = makeHarness();
    h.bridge.spawnWorker({
      workerId: 'sub-spec',
      kind: 'inline-agent',
      goal: 'Inspect auth tokens',
      parent: 'parent-1',
      fanout: 'sess-1',
      budget: JSON.stringify({ tier: 'sonnet' }),
      eventId: 'spawn:sub-spec',
    });
    h.bridge.recordToolEvent('sub-spec', { name: 'grep', phase: 'start' });
    const ux = h.bridge.uxProjection({ nowMs: h.nowMs(), spinnerTick: 1 });

    const writes: string[] = [];
    let nextTick: (() => void) | undefined;
    const app = createAttachApp({
      request: async (req) => req.op === 'ls'
        ? { exitCode: 0, message: h.federatedListJson }
        : { exitCode: 0, message: 'ok' },
      attach: (_pane, _size, handlers) => {
        handlers.onFrame({ pane: 'pa1', seq: 1, screen: '[screen 80x20 cursor=(row 0, col 0, visible true)]\nParent pane waiting\n', back: 0, cols: 80, rows: 20 });
        return { input: () => undefined, resize: () => undefined, scroll: () => undefined, detach: () => undefined };
      },
      size: () => ({ cols: 120, rows: 24 }),
      write: (chunk) => { writes.push(chunk); },
      memory: { load: () => ({ sidebar: true, groupFolds: {}, activeOnly: false }), save: () => undefined },
      setInterval: (fn) => { nextTick = fn as () => void; return 1 as unknown as ReturnType<typeof setInterval>; },
      clearInterval: () => undefined,
      pollMs: 1000,
      chatCommand: ['eln'],
      env: {},
      cwd: '/tmp',
      subagentUx: () => ux,
    });

    await app.start('pa1');
    const rendered = stripAnsi(writes.join(''));
    expect(rendered).toContain('1 subagent running');
    expect(rendered).toContain('Inspect auth tokens');

    const rightWrites: string[] = [];
    const appWithRight = createAttachApp({
      request: async (req) => req.op === 'ls' ? { exitCode: 0, message: h.federatedListJson } : { exitCode: 0, message: 'ok' },
      attach: (_pane, _size, handlers) => {
        handlers.onFrame({ pane: 'pa1', seq: 1, screen: '[screen 80x20 cursor=(row 0, col 0, visible true)]\nParent pane waiting\n', back: 0, cols: 80, rows: 20 });
        return { input: () => undefined, resize: () => undefined, scroll: () => undefined, detach: () => undefined };
      },
      size: () => ({ cols: 120, rows: 24 }),
      write: (chunk) => { rightWrites.push(chunk); },
      memory: { load: () => ({ sidebar: true, groupFolds: {}, activeOnly: false }), save: () => undefined },
      setInterval: () => 1 as unknown as ReturnType<typeof setInterval>,
      clearInterval: () => undefined,
      pollMs: 1000,
      chatCommand: ['eln'],
      env: {},
      cwd: '/tmp',
      subagentUx: () => ux,
      rightViews: [{ id: 'notes', title: 'Notes', create: () => ({ id: 'notes', title: 'Notes', render: () => ['panel-1', 'panel-2', 'panel-3'], key: () => 'consumed' }) }],
      rightPolicy: { defaultCols: 30, minCols: 20, maxCols: 50, mainMinCols: 30, resizeStepCols: 4, repeatMs: 500 },
    });
    await appWithRight.start('pa1');
    // Toggle right side panel open (ctrl+b e) -> occupies rightmost 30 cols [91..120]; click inside it at (105, 3).
    appWithRight.key('\u0002e');
    const beforeRightClickLen = rightWrites.length;
    appWithRight.key('\u001b[<0;105;3M');
    expect(stripAnsi(rightWrites.slice(beforeRightClickLen).join(''))).not.toContain('[spectator · sub-spec]');
    appWithRight.key('\u0002q');
    await appWithRight.done;

    // Click row 2 in centre parent header (x=40 right of 28-col sidebar, y=3 = 2nd header row: badge=y2, sub-spec=y3)
    app.key('\u001b[<0;40;3M');
    const afterClick = stripAnsi(writes.at(-1) ?? '');
    expect(afterClick).toContain('[spectator · sub-spec]');
    expect(afterClick).toContain('Goal: Inspect auth tokens');
    expect(afterClick).toContain('Tool: grep');

    // Quit cleanly
    app.key('\u0002q');
    await app.done;
    void nextTick;
  });

  test('resolves parent aliases bidirectionally and redacts secret tokens before persisting worker_watch.detail', () => {
    const h = makeHarness();

    // Child spawns referencing parent's paneId ('pa1') instead of workerId ('parent-1')
    h.bridge.spawnWorker({
      workerId: 'sub-alias',
      kind: 'inline-agent',
      goal: 'Check secret handling',
      parent: 'pa1',
      fanout: 'sess-1',
      owner: 'sess-1',
      eventId: 'spawn:sub-alias',
    });

    h.bridge.recordToolEvent('sub-alias', {
      name: 'bash',
      phase: 'start',
      summary: 'Authorization: Bearer super-secret-jwt-token-123456',
    });
    h.bridge.recordToolEvent('sub-alias', {
      name: 'bash',
      phase: 'end',
      ok: false,
      summary: 'failed with key sk-proj-abcdefghijklmnopqrstuvwxyz999999',
    });
    h.bridge.recordCompletion('sub-alias', {
      state: 'error',
      error: 'token leak xoxb-1234567890-abcdefg',
    });

    h.bridge.spawnWorker({
      workerId: 'sub-stop',
      kind: 'inline-agent',
      goal: 'Stoppable worker',
      parent: 'parent-1',
      fanout: 'sess-1',
      owner: 'sess-1',
      eventId: 'spawn:sub-stop',
    });
    h.bridge.stopWorker('sub-stop', 'aborted with ghp_1234567890abcdefghij1234');

    const ux = readSubagentUxFromStore(h.store, { nowMs: h.nowMs() });
    expect(ux.parentGroup('parent-1')?.children.map((c) => c.workerId)).toEqual(['sub-alias', 'sub-stop']);
    expect(ux.parentGroup('pa1')?.children.map((c) => c.workerId)).toEqual(['sub-alias', 'sub-stop']);

    const events = h.store.eventsSince(0);
    const serialized = events.map((e) => e.detail ?? '').join('\n');
    expect(serialized).not.toContain('super-secret-jwt-token-123456');
    expect(serialized).not.toContain('sk-proj-abcdefghijklmnopqrstuvwxyz999999');
    expect(serialized).not.toContain('xoxb-1234567890-abcdefg');
    expect(serialized).not.toContain('1234567890abcdefghij1234');
    expect(serialized).toContain('Bearer ***');
    expect(serialized).toContain('sk-proj-***');
    expect(serialized).toContain('xoxb-***');
    expect(serialized).toContain('ghp_***');
  });
});

test('ELS liveness keeps live work, stalls orphaned work in yellow, and summarizes hidden rows', () => {
  let nowMs = Date.parse('2026-12-05T06:00:00Z');
  const store = new WorkerRegistryStore(':memory:', () => new Date(nowMs));
  try {
    const add = (id: string, kind: 'cli' | 'inline-agent', parent?: string) => {
      store.registerWorker({ id, goal: id, kind, parent });
      store.setActualState(id, 'working');
    };
    add('quiet-old', 'inline-agent', 'gone');
    nowMs = Date.parse('2026-12-06T11:40:00Z');
    add('quiet-recent', 'inline-agent', 'gone');
    nowMs = Date.parse('2026-12-06T11:59:00Z');
    add('living', 'cli');
    add('active-recent', 'inline-agent', 'living');
    nowMs = Date.parse('2026-12-06T12:00:00Z');

    const ux = readSubagentUxFromStore(store);
    expect([...ux.elsGhosts!(new Set()).entries()].sort()).toEqual([
      ['quiet-old', 'hidden'], ['quiet-recent', 'stalled'],
    ]);
    const view = layoutSpaceList([
      { pane: 'living', wsId: 'ws', workspace: 'Work', title: 'Parent', state: 'idle' },
    ], 'living', 75, 20, undefined, 0, [], undefined, 'status', undefined, undefined, undefined,
    false, undefined, undefined, undefined, undefined, ux);
    expect(view.lines.find((line) => line.includes('active-recent'))).toContain('\x1b[32m');
    expect(view.lines.find((line) => line.includes('quiet-recent'))).toContain('\x1b[33m');
    const sidebar = stripAnsi(view.lines.join('\n'));
    expect(sidebar).toContain('⏸ stalled · parent gone · quiet-recent');
    expect(sidebar).toContain('1 stalled hidden');
    expect(sidebar).not.toContain('quiet-old');
    expect(store.getWorker('quiet-old')?.actualState).toBe('working');
  } finally {
    store.close();
  }
});
