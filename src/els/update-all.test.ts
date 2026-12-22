import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSeatControl, SEAT_STOP_OWNER_WINDOW_MS } from '../cli/seat-control-cli.js';
import { loadIncidentPolicy, raise, readIncidents, resolve, type IncidentIo, type IncidentNotice } from '../kit/incident/index.js';
import { listPtyManifestRowsStrict, setPtyManifestDbPathForTesting } from '../pty-shell/pty-manifest.js';
import { createSeatStopDriver } from '../tui/seat-stop-port.js';
import { loadUpdateAllPolicy,
  buildLagIncidentKey,
  computeRemoteBuildLagBoard,
  formatRemoteBuildLagBoard,
  remoteUpdateIncidents,
  unidentifiedTabIncidents,
  updateAllElsTabs,
  updatePreview,
  updateSummary,
  updateInstallProgress,
  updateResultsTable,
  type FollowUpCatchUpRequest,
  type UpdateAllDeps,
  type UpdateSeatRow,
} from './update-all.js';
import { recordRemoteBuildLagIncidents, recordUnidentifiedTabIncidents, type TabActionDispatch } from './update-all-incident.js';

const desired = 'a'.repeat(40);
const pane = (seat: string, address = `msb1:w/t/${seat}`) => ({ address, host: 'msb1', reach: 'local', seat, state: 'working', cwd: `/seats/${seat}`, pid: 10, kind: 'pty' });

test('preview counts distinct older seats per host and marks unknown hosts', () => {
  const listing = { hosts: [{ name: 'mshq', reach: 'local' }, { name: 'msb1', reach: 'up' }, { name: 'minim5', reach: 'down' }], panes: [
    { ...pane('TC', 'mshq:w/t/a'), host: 'mshq', build: { age: 'older', desired } },
    { ...pane('TC', 'mshq:w/t/b'), host: 'mshq', build: { age: 'older', desired } },
    { ...pane('TC', 'msb1:w/t/c'), host: 'msb1', reach: 'up', build: { age: 'older', desired } },
    { ...pane('UX', 'msb1:w/t/d'), host: 'msb1', reach: 'up', build: { age: 'current', desired } },
  ] };
  expect(updatePreview(listing, '0.3.33', 'a'.repeat(40), 'a'.repeat(40))).toBe('This Mac already has 0.3.33 (aaaaaaaa). At least 2 seats are still on an older build (this Mac 1 · msb1 1 · minim5 0+). Some seat or build information is unavailable. Each switches to the new build when its current turn ends. Continue? [y/N] ');
  expect(updateSummary([
    { tab: 'mshq:w/t/1', seat: 'TC', result: 'updated', detail: 'ok' },
    { tab: 'mshq:w/t/2', seat: 'TC', result: 'updated', detail: 'ok' },
    { tab: 'msb1:w/t/3', seat: 'TC', result: 'waiting', detail: 'turn running' },
    { tab: 'minim5:*', seat: '', result: 'failed', detail: 'down' },
  ])).toBe('Done: migrated 1 · waiting 1 (msb1:TC: turn running) · unreachable 0 · unreachable hosts 1 (minim5:*)\neln tabs: migrated 2 / waiting 1 / unreachable 0 · other runtimes: 0 (no migration needed)');
  expect(updateSummary([
    { tab: 'mshq:w/t/1', seat: 'TC', result: 'waiting', detail: 'waiting' },
    { tab: 'mshq:w/t/2', seat: 'TC', result: 'failed', detail: 'ambiguous' },
  ])).toBe('Done: migrated 0 · waiting 0 · unreachable 1 (mshq:TC)\neln tabs: migrated 0 / waiting 1 / unreachable 1 · other runtimes: 0 (no migration needed)');
});

test('results table has the English literal header and explicit runtime', () => {
  expect(updateResultsTable([{ tab: 'host:tab', seat: 'TC', runtime: 'eln', result: 'updated', detail: 'ok' }])).toBe(
    '| Tab | Seat | Runtime | Result | Detail |\n|---|---|---|---|---|\n| host:tab | TC | eln | updated | ok |',
  );
});

test('a changed desired SHA refuses local update-all before listing or migration', async () => {
  let listed = 0;
  const result = await updateAllElsTabs({
    sender: () => 'RES-INFRA', expectedDesired: desired, target: () => ({ desired: 'b'.repeat(40), installed: 'b'.repeat(40) }),
    list: async () => { listed++; return { hosts: [{ name: 'msb1', reach: 'local' }], panes: [pane('TC')] }; },
    seats: () => [], migrate: async () => { throw new Error('unexpected migration'); }, sleep: async () => {}, now: () => 0,
  });
  expect(result.reason).toBe('approved-desired-changed');
  expect(listed).toBe(0);
});

test('local OP update calls the real migrate door once per seat, waits for turn end and verifies same session on desired build', async () => {
  let rows: UpdateSeatRow[] = [{ id: 'tui:10', ownerPid: 10, alive: true, kind: 'tui', seat: 'TC', workdir: '/seats/TC', sessionId: 'same-session', build: { sha: 'b'.repeat(40), source: 'installed' } }];
  const sent: unknown[] = [];
  let ticks = 0;
  const result = await updateAllElsTabs({
    sender: () => 'OP', target: () => ({ desired, installed: desired }),
    list: async () => ({ hosts: [{ name: 'msb1', reach: 'local' }], panes: [pane('TC')] }),
    seats: () => rows,
    migrate: (seat, expected) => runSeatControl(seat, 'migrate', { sender: () => 'OP', rows: () => rows,
      send: async (...args) => { sent.push(args); return { status: 'success', reason: 'waiting' }; } }, expected),
    sleep: async () => { ticks++; rows = [{ id: 'tui:11', ownerPid: 11, alive: true, kind: 'tui', seat: 'TC', workdir: '/seats/TC', sessionId: 'same-session', build: { sha: desired, source: 'installed' } }]; },
    now: () => ticks * 1_000, timeoutMs: 2_000,
  });
  expect(result.ok).toBe(true);
  expect(result.rows.map(row => row.result)).toEqual(['updated']);
  expect(sent).toEqual([['tui:10', 'seat-stop', { mode: 'migrate', sender: 'OP', expected: {
    id: 'tui:10', ownerPid: 10, sessionId: 'same-session', workdir: '/seats/TC',
  } }, { timeoutMs: SEAT_STOP_OWNER_WINDOW_MS }]]);
  expect(updateResultsTable(result.rows)).toBe('| Tab | Seat | Runtime | Result | Detail |\n|---|---|---|---|---|\n| msb1:w/t/TC | TC | eln | updated | aaaaaaaaaaaa |');
});

test('another pane in the same seat directory cannot migrate or claim the TUI', async () => {
  let migrated = 0;
  const result = await updateAllElsTabs({
    sender: () => 'OP', target: () => ({ desired, installed: desired }),
    list: async () => ({ hosts: [{ name: 'msb1', reach: 'local' }], panes: [{ ...pane('TC'), pid: 12 }] }),
    seats: () => [{ id: 'tui:10', ownerPid: 10, alive: true, kind: 'tui', seat: 'TC', workdir: '/seats/TC', sessionId: 'same' }],
    migrate: async () => { migrated++; return { status: 'success', reason: 'waiting' }; },
    sleep: async () => {}, now: () => 0,
  });
  expect(result.rows[0]).toMatchObject({ result: 'failed', detail: 'live TUI missing' });
  expect(updateResultsTable(result.rows)).toBe('| Tab | Seat | Runtime | Result | Detail |\n|---|---|---|---|---|\n| msb1:w/t/TC | TC | unknown | failed | live TUI missing |');
  expect(migrated).toBe(0);
});

test('OP triggers monitor is skipped before baton handoff; missing OP TUI still fails', async () => {
  const configDir = mkdtempSync(join(tmpdir(), 'update-all-triggers-'));
  setPtyManifestDbPathForTesting(join(configDir, 'pty', 'manifest.db'));
  try {
    const batonCalls: string[] = [];
    const op = { ...pane('OP'), kind: 'eln', cwd: configDir };
    const monitor = {
      ...op, address: 'msb1:w8bfc943b/t/p7138a9cc', title: '⏱ triggers',
      command: ['bun', 'bin/elanous.mjs', 'loop', 'trigger', 'triggers', 'OP', '--state-root', configDir],
    };
    const deps: UpdateAllDeps = {
      sender: () => 'OP', target: () => ({ desired, installed: desired }),
      list: async () => ({ hosts: [{ name: op.host, reach: 'local' }], panes: [monitor] }),
      seatRuntime: () => 'eln', seats: listPtyManifestRowsStrict,
      migrate: async () => { throw new Error('unexpected migration'); },
      sleep: async () => {}, now: () => 0,
      baton: {
        acting: 'TC',
        hand: async () => { batonCalls.push('hand'); return { ok: false }; },
        giveBack: async () => { batonCalls.push('giveBack'); return true; },
        skip: async () => { batonCalls.push('skip'); },
      },
    };
    const result = await updateAllElsTabs(deps);
    expect(result).toMatchObject({ ok: true, requested: 0, rows: [
      { tab: monitor.address, seat: 'OP', result: 'skipped', cause: 'triggers-monitor' },
    ] });
    expect(batonCalls).toEqual([]);
    const missing = { ...monitor, address: 'msb1:w/t/missing', fgCommand: ['eln'] };
    const control = await updateAllElsTabs({ ...deps, baton: undefined,
      list: async () => ({ hosts: [{ name: op.host, reach: 'local' }], panes: [missing] }),
    });
    expect(control).toMatchObject({ ok: false, requested: 0, rows: [
      { tab: missing.address, result: 'failed', detail: 'live TUI missing', cause: 'live-tui-missing' },
    ] });
  } finally {
    setPtyManifestDbPathForTesting(null);
    rmSync(configDir, { recursive: true, force: true });
  }
});

test('second run after a migration still finds the eln seat when the live TUI is a descendant of the pane (OP #134152)', async () => {
  let rows: UpdateSeatRow[] = [{ id: 'tui:105', ownerPid: 105, alive: true, kind: 'tui', seat: 'TC', workdir: '/seats/TC', sessionId: 'same-session', build: { sha: 'b'.repeat(40), source: 'installed' } }];
  const sent: unknown[] = [];
  let ticks = 0;
  const result = await updateAllElsTabs({
    sender: () => 'OP', target: () => ({ desired, installed: desired }),
    list: async () => ({ hosts: [{ name: 'msb1', reach: 'local' }], panes: [pane('TC')] }),
    seats: () => rows,
    processTree: () => new Map([[105, 104], [104, 10]]),
    migrate: (seat, expected) => runSeatControl(seat, 'migrate', { sender: () => 'OP', rows: () => rows,
      send: async (...args) => { sent.push(args); return { status: 'success', reason: 'waiting' }; } }, expected),
    sleep: async () => { ticks++; rows = [{ id: 'tui:106', ownerPid: 106, alive: true, kind: 'tui', seat: 'TC', workdir: '/seats/TC', sessionId: 'same-session', build: { sha: desired, source: 'installed' } }]; },
    now: () => ticks * 1_000, timeoutMs: 2_000,
  });
  expect(result.ok).toBe(true);
  expect(result.rows.map(row => row.result)).toEqual(['updated']);
  expect(sent).toEqual([['tui:105', 'seat-stop', { mode: 'migrate', sender: 'OP', expected: {
    id: 'tui:105', ownerPid: 105, sessionId: 'same-session', workdir: '/seats/TC',
  } }, { timeoutMs: SEAT_STOP_OWNER_WINDOW_MS }]]);
});

test('immediate rerun after a real migration: both update-all calls report the seat updated on the desired build, never live TUI missing (JUD-C #134453 · OP #134505)', async () => {
  // One universe, two real calls — the f7b completion line (rehearsal-1500 run4): migrate, then an
  // immediate second update-all in the same universe. Each seat-stop hands over like the real TUI
  // relaunch: the next TUI generation is a descendant of the pane pid, not the pane pid itself.
  const tree = new Map([[104, 10], [105, 10], [106, 104], [107, 105]]);
  const generations: UpdateSeatRow[] = [
    { id: 'tui:10', ownerPid: 10, alive: true, kind: 'tui', seat: 'TC', workdir: '/seats/TC', sessionId: 'same-session', build: { sha: 'b'.repeat(40), source: 'installed' } },
    { id: 'tui:106', ownerPid: 106, alive: true, kind: 'tui', seat: 'TC', workdir: '/seats/TC', sessionId: 'same-session', build: { sha: desired, source: 'installed' } },
    { id: 'tui:107', ownerPid: 107, alive: true, kind: 'tui', seat: 'TC', workdir: '/seats/TC', sessionId: 'same-session', build: { sha: desired, source: 'installed' } },
  ];
  let generation = 0; let ticks = 0;
  const sent: unknown[] = [];
  // Typed return so the object literal keeps UpdateAllDeps contextual typing — without it the
  // migrate callback's (seat, expected) parameters fall to implicit any (TS7006, poller preflight).
  const deps = (): UpdateAllDeps => ({
    sender: () => 'OP', target: () => ({ desired, installed: desired }),
    list: async () => ({ hosts: [{ name: 'msb1', reach: 'local' }], panes: [pane('TC')] }),
    seats: () => [generations[Math.min(generation, generations.length - 1)]!],
    processTree: () => tree,
    migrate: (seat, expected) => runSeatControl(seat, 'migrate', {
      sender: () => 'OP', rows: () => [generations[Math.min(generation, generations.length - 1)]!],
      send: async (...args) => { sent.push(args); return { status: 'success', reason: 'waiting' }; },
    }, expected),
    sleep: async () => { ticks++; generation++; },
    now: () => ticks * 1_000, timeoutMs: 2_000,
  });
  const first = await updateAllElsTabs(deps());
  const second = await updateAllElsTabs(deps());  // 즉시 재실행 — 같은 시험 우주에서 두 번째 호출 (f7b)
  expect(first.ok).toBe(true);
  expect(second.ok).toBe(true);
  expect(first.rows.map(row => row.result)).toEqual(['updated']);
  expect(second.rows.map(row => row.result)).toEqual(['updated']);
  expect(second.rows[0]?.detail).toBe(desired.slice(0, 12));  // 두 번째 결과도 최신: desired 빌드 12자리
  expect([...first.rows, ...second.rows].filter(row => row.detail.includes('live TUI missing'))).toEqual([]);  // live TUI missing 0
  // UPDATE-ALL-SKIP-CURRENT (11-26): the rerun finds tui:106 already on the desired install — it reports «updated» and
  // sends no second seat-stop (the second wave used to relaunch every hand a second time).
  expect(sent).toEqual([['tui:10', 'seat-stop', { mode: 'migrate', sender: 'OP', expected: {
    id: 'tui:10', ownerPid: 10, sessionId: 'same-session', workdir: '/seats/TC',
  } }, { timeoutMs: SEAT_STOP_OWNER_WINDOW_MS }]]);
});

test('a child TUI under a different pane never matches, with or without a process tree', async () => {
  let migrated = 0;
  const result = await updateAllElsTabs({
    sender: () => 'OP', target: () => ({ desired, installed: desired }),
    list: async () => ({ hosts: [{ name: 'msb1', reach: 'local' }], panes: [{ ...pane('TC'), pid: 12 }] }),
    seats: () => [{ id: 'tui:105', ownerPid: 105, alive: true, kind: 'tui', seat: 'TC', workdir: '/seats/TC', sessionId: 'same' }],
    processTree: () => new Map([[105, 104], [104, 10]]),
    migrate: async () => { migrated++; return { status: 'success', reason: 'waiting' }; },
    sleep: async () => {}, now: () => 0,
  });
  expect(result.rows[0]).toMatchObject({ result: 'failed', detail: 'live TUI missing' });
  expect(migrated).toBe(0);
});

test('migrate refuses a ledger row replaced after pane PID/cwd verification', async () => {
  let reads = 0; const sent: unknown[] = [];
  const result = await updateAllElsTabs({
    sender: () => 'OP', target: () => ({ desired, installed: desired }),
    list: async () => ({ hosts: [{ name: 'msb1', reach: 'local' }], panes: [pane('TC')] }),
    seats: () => [{ id: reads++ ? 'tui:20' : 'tui:10', ownerPid: reads > 1 ? 20 : 10, alive: true, kind: 'tui', seat: 'TC', workdir: '/seats/TC', sessionId: 'same' }],
    migrate: (seat, expected) => runSeatControl(seat, 'migrate', { sender: () => 'OP', rows: () => [{ id: 'tui:20', ownerPid: 20, alive: true, kind: 'tui', seat: 'TC', workdir: '/seats/TC', sessionId: 'same' }],
      send: async (...args) => { sent.push(args); return { status: 'success', reason: 'waiting' }; } }, expected),
    sleep: async () => {}, now: () => 0, timeoutMs: 0,
  });
  expect(result.rows[0]).toMatchObject({ result: 'failed', detail: 'target-changed' });
  expect(sent).toEqual([]);
});

test('ordinary panes remain skipped; an unconfigured remote host is a named failure', async () => {
  let ticks = 0;
  const result = await updateAllElsTabs({
    sender: () => 'OP', target: () => ({ desired, installed: desired }),
    list: async () => ({ hosts: [{ name: 'msb1', reach: 'local' }, { name: 'mbp', reach: 'up' }],
      panes: [pane('TC'), { ...pane('TC', 'msb1:w/t/shell'), seat: null, pid: 12 }, { ...pane('UX', 'mbp:w/t/UX'), host: 'mbp', reach: 'up' }] }),
    seats: () => [{ id: `tui:${ticks ? 11 : 10}`, ownerPid: ticks ? 11 : 10, alive: true, kind: 'tui', seat: 'TC', workdir: '/seats/TC', sessionId: 'same', build: { sha: desired, source: 'installed' } }],
    migrate: async () => ({ status: 'success', reason: 'waiting' }),
    sleep: async () => { ticks++; }, now: () => ticks * 1_000, timeoutMs: 2_000,
  });
  expect(result.ok).toBe(false);
  expect(result.rows.map(row => row.result)).toEqual(['failed', 'failed', 'updated', 'skipped']);
});

test('request acceptance is not completion: same process, changed session and timeout stay unverified', async () => {
  let ticks = 0;
  const result = await updateAllElsTabs({
    sender: () => 'OP', target: () => ({ desired, installed: desired }),
    list: async () => ({ hosts: [{ name: 'msb1', reach: 'local' }], panes: [pane('TC')] }),
    // Starts on an older build (a TUI already on the desired build is not migrated — UPDATE-ALL-SKIP-CURRENT).
    seats: () => [{ id: 'tui:10', ownerPid: 10, alive: true, kind: 'tui', seat: 'TC', workdir: '/seats/TC', sessionId: ticks ? 'different' : 'original', build: { sha: ticks ? desired : 'b'.repeat(40), source: 'installed' } }],
    migrate: async () => ({ status: 'success', reason: 'accepted' }),
    sleep: async () => { ticks++; }, now: () => ticks * 1_000, timeoutMs: 2_000,
  });
  expect(result.ok).toBe(false);
  expect(result.rows[0]?.result).toBe('waiting');
  expect(result.rows[0]?.detail).toContain('unverified');
});

test('authorization and installed target gate all effects; remote and missing local seat are named failures', async () => {
  let migrated = 0;
  const deps = {
    sender: () => 'TC-H-CX-13', target: () => ({ desired, installed: desired }),
    list: async () => ({ hosts: [{ name: 'msb1', reach: 'local' }, { name: 'mbp', reach: 'down' }], panes: [pane('TC'), { ...pane('UX', 'mbp:w/t/p'), host: 'mbp', reach: 'up' }] }),
    seats: () => [] as UpdateSeatRow[], migrate: async () => { migrated++; return { status: 'success', reason: 'waiting' }; },
    sleep: async () => {}, now: () => 0,
  };
  expect((await updateAllElsTabs(deps)).reason).toBe('operator-seat-required');
  expect((await updateAllElsTabs({ ...deps, sender: () => 'OP', target: () => ({ desired, installed: 'b'.repeat(40) }) })).reason).toBe('desired-build-not-installed');
  const result = await updateAllElsTabs({ ...deps, sender: () => 'OP' });
  expect(result.ok).toBe(false);
  expect(result.rows.map(row => row.detail)).toEqual(['remote host unavailable', 'remote result unavailable', 'live TUI missing']);
  expect(migrated).toBe(0);
});

test('registered remote host is updated once and returns verified host and pane rows', async () => {
  const calls: string[] = [];
  const address = 'aws1:w1/t1/p1';
  const result = await updateAllElsTabs({
    sender: () => 'OP', target: () => ({ desired, installed: desired }),
    list: async () => ({ hosts: [{ name: 'mshq', reach: 'local' }, { name: 'aws1', reach: 'up' }],
      panes: [{ ...pane('TC', address), host: 'aws1', reach: 'up' }] }),
    seats: () => [], migrate: async () => { throw new Error('remote pane must not use local ledger'); },
    remoteUpdate: async (host, panes, target) => {
      calls.push(host.name);
      expect(panes.map((row) => row.address)).toEqual([address]);
      expect(target).toBe(desired);
      return { result: 'updated', detail: `old→${desired.slice(0, 12)}`,
        panes: [{ tab: address, seat: 'TC', result: 'updated', detail: desired.slice(0, 12) }] };
    },
    sleep: async () => {}, now: () => 0,
  });
  expect(calls).toEqual(['aws1']);
  expect(result.ok).toBe(true);
  expect(result.rows.map((row) => [row.tab, row.result])).toEqual([['aws1:*', 'updated'], [address, 'updated']]);
});

test('a remote receipt for another pane cannot claim success', async () => {
  const address = 'aws1:w1/t1/p1';
  const result = await updateAllElsTabs({
    sender: () => 'RES-INFRA', target: () => ({ desired, installed: desired }),
    list: async () => ({ hosts: [{ name: 'mshq', reach: 'local' }, { name: 'aws1', reach: 'up' }],
      panes: [{ ...pane('TC', address), host: 'aws1', reach: 'up' }] }),
    seats: () => [], migrate: async () => { throw new Error('must not migrate the other host locally'); },
    remoteUpdate: async () => ({ result: 'updated', detail: 'claimed',
      panes: [{ tab: 'aws1:w1/t1/other', seat: 'TC', result: 'updated', detail: 'claimed' }] }),
    sleep: async () => {}, now: () => 0,
  });
  expect(result.ok).toBe(false);
  expect(result.rows.map(row => row.result)).toEqual(['failed', 'failed']);
  expect(result.rows[0]?.detail).toContain('does not match listed panes');
});

test('verification ledger failure after the request is a failed row, not a successful migration', async () => {
  let calls = 0;
  const result = await updateAllElsTabs({
    sender: () => 'OP', target: () => ({ desired, installed: desired }),
    list: async () => ({ hosts: [{ name: 'msb1', reach: 'local' }], panes: [pane('TC')] }),
    seats: () => { if (++calls > 1) throw new Error('disk read failed'); return [{ id: 'tui:10', ownerPid: 10, alive: true, kind: 'tui', seat: 'TC', workdir: '/seats/TC', sessionId: 'original' }]; },
    migrate: async () => ({ status: 'success', reason: 'waiting' }),
    sleep: async () => {}, now: () => 0, timeoutMs: 1_000,
  });
  expect(result.ok).toBe(false);
  expect(result.rows[0]).toMatchObject({ result: 'failed', detail: 'verification failed: disk read failed' });
});

test('a seat label with a different working directory cannot migrate another seat process', async () => {
  let called = false;
  const result = await updateAllElsTabs({
    sender: () => 'OP', target: () => ({ desired, installed: desired }),
    list: async () => ({ hosts: [{ name: 'msb1', reach: 'local' }], panes: [pane('TC')] }),
    seats: () => [{ id: 'tui:10', ownerPid: 10, alive: true, kind: 'tui', seat: 'TC', workdir: '/other', sessionId: 'other' }],
    migrate: async () => { called = true; return { status: 'success', reason: 'waiting' }; },
    sleep: async () => {}, now: () => 0,
  });
  expect(result.rows[0]).toMatchObject({ result: 'failed', detail: 'live TUI missing' });
  expect(called).toBe(false);
});

test('UPDATEALL-PIN-TARGET: a desired build change B during migration keeps verified A rows and binds one coalesced follow-up catch-up', async () => {
  let ticks = 0;
  const shaB = 'c'.repeat(40);
  const followUps: FollowUpCatchUpRequest[] = [];
  const result = await updateAllElsTabs({
    sender: () => 'OP',
    expectedDesired: desired,
    target: () => ({ desired: ticks ? shaB : desired, installed: desired }),
    list: async () => ({ hosts: [{ name: 'sim-hq', reach: 'local' }], panes: [{ ...pane('TC', 'sim-hq:w/t/TC'), host: 'sim-hq' }] }),
    seats: () => [{ id: `tui:${ticks ? 11 : 10}`, ownerPid: ticks ? 11 : 10, alive: true, kind: 'tui', seat: 'TC', workdir: '/seats/TC', sessionId: 'same', build: { sha: ticks ? desired : 'b'.repeat(40), source: 'installed' } }],
    migrate: async () => ({ status: 'success', reason: 'waiting' }),
    requestFollowUpCatchUp: (req) => { followUps.push(req); return { ok: true, detail: 'queued' }; },
    sleep: async () => { ticks++; }, now: () => ticks * 1_000, timeoutMs: 2_000,
  });
  expect(result.ok).toBe(true);
  expect(result.pinnedSha).toBe(desired);
  expect(result.rows[0]).toMatchObject({
    result: 'updated',
    detail: desired.slice(0, 12),
    executedSha: desired,
    verifiedSessionId: 'same',
  });
  expect(followUps).toEqual([{ fromSha: desired, toDesired: shaB, toInstalled: desired, reason: 'target-changed-during-migration' }]);
  expect(result.followUpCatchUp).toMatchObject({ fromSha: desired, toDesired: shaB, requested: true, coalescedCount: 1, detail: 'queued' });
});

test('synthetic clock reports each local request and shrinking pending seats every 30 seconds', async () => {
  let time = 0; const progress: string[] = [];
  const old = ['TC', 'UX'].map(seat => ({ id: `tui:${seat}`, ownerPid: 10, alive: true, kind: 'tui', seat, workdir: `/seats/${seat}`, sessionId: seat }));
  const result = await updateAllElsTabs({
    sender: () => 'OP', target: () => ({ desired, installed: desired }),
    list: async () => ({ hosts: [{ name: 'msb1', reach: 'local' }], panes: [pane('TC'), pane('UX')] }),
    seats: () => old.map(row => row.seat === 'TC' && time >= 31_000 ? { ...row, ownerPid: 11, build: { sha: desired, source: 'installed' } } : row),
    migrate: async () => ({ status: 'success', reason: 'waiting' }),
    sleep: async ms => { time += ms; }, now: () => time, timeoutMs: 65_000,
    progress: message => progress.push(message),
  });
  expect(progress).toEqual(['Migration requested: msb1:w/t/TC · TC', 'Migration requested: msb1:w/t/UX · UX',
    'Remaining seats: 2 · 35s remaining', 'Seat done: TC · unknown→aaaaaaaaaaaa', 'Remaining seats: 1 · 5s remaining',
    'Stragglers at deadline: UX (still unknown)']);
  expect(result.rows.map(row => row.result)).toEqual(['updated', 'waiting']);
  expect(result.ok).toBe(true);
});

test('synthetic remote delay reports countdown and always clears its timer on failure', async () => {
  let time = 0; let tick = () => {}; let stopped = false; const progress: string[] = [];
  const result = await updateAllElsTabs({
    sender: () => 'OP', target: () => ({ desired, installed: desired }),
    list: async () => ({ hosts: [{ name: 'mshq', reach: 'local' }, { name: 'mbp', reach: 'up' }], panes: [{ ...pane('TC', 'mbp:w/t/TC'), host: 'mbp', reach: 'up' }] }),
    seats: () => [], migrate: async () => { throw new Error('unexpected'); },
    every: (cb, ms) => { expect(ms).toBe(30_000); tick = cb; return () => { stopped = true; }; },
    remoteUpdate: async () => { time = 30_000; tick(); time = 60_000; tick(); throw new Error('offline'); },
    progress: message => progress.push(message), sleep: async () => {}, now: () => time,
  });
  expect(progress).toEqual(['Remote update requested: mbp · 1 seats awaiting confirmation', 'Remote mbp · 1 seats awaiting confirmation · 120s remaining', 'Remote mbp · 1 seats awaiting confirmation · 90s remaining'] /* update-all.yaml remote_seat_timeout_ms: 150 s per seat */);
  expect(stopped).toBe(true);
  expect(result.ok).toBe(false);
});

test('a desired change mid-run stops further seat migrations onto the stale pinned build (#133752)', async () => {
  const migrated: string[] = [];
  let flipped = false;
  let clock = 0;
  const result = await updateAllElsTabs({
    sender: () => 'OP',
    target: () => flipped ? { desired: 'c'.repeat(40), installed: 'c'.repeat(40) } : { desired, installed: desired },
    list: async () => ({ hosts: [{ name: 'msb1', reach: 'local' }], panes: [pane('TC'), { ...pane('UX'), pid: 20 }] }),
    seats: () => [
      { id: 'tui:10', ownerPid: 10, alive: true, kind: 'tui', seat: 'TC', workdir: '/seats/TC', sessionId: 's1' },
      { id: 'tui:20', ownerPid: 20, alive: true, kind: 'tui', seat: 'UX', workdir: '/seats/UX', sessionId: 's2' },
    ],
    migrate: async (seat: string) => { migrated.push(seat); flipped = true; return { status: 'success', reason: 'waiting' }; },
    sleep: async () => { clock += 31 * 60 * 1000 + 1; },  // 출처: #133752 — 검증 루프 즉시 종료(기본 30분 deadline 초과 점프)
    now: () => clock,
  });
  expect(migrated).toEqual(['TC']);  // UX 는 낡은 desired 로 더 이상 이전하지 않는다
  expect(result.rows.filter((row) => row.detail === 'desired-build-changed').map((row) => row.tab)).toEqual(['msb1:w/t/UX']);
});

test('other runtimes are skipped without attempting migration and summarized separately', async () => {
  const calls: string[] = [];
  const result = await updateAllElsTabs({
    sender: () => 'OP', target: () => ({ desired, installed: desired }),
    list: async () => ({ hosts: [{ name: 'msb1', reach: 'local' }], panes: [
      { ...pane('TC', 'msb1:w/t/a'), kind: 'codex' },
      { ...pane('UX', 'msb1:w/t/b'), kind: 'claude' },
      { ...pane('REL', 'msb1:w/t/c'), kind: 'grok' },
      { ...pane('OP', 'msb1:w/t/d'), kind: 'shell' },
    ] }),
    seats: () => [], migrate: async seat => { calls.push(seat); return { status: 'success', reason: 'waiting' }; },
    sleep: async () => {}, now: () => 0,
  });
  expect(calls).toEqual([]);
  expect(result.rows.map(row => [row.runtime, row.result, row.detail])).toEqual([
    ['codex', 'skipped', 'codex tab, uses new install on next command'],
    ['claude', 'skipped', 'claude tab, uses new install on next command'],
    ['grok', 'skipped', 'grok tab, uses new install on next command'],
    ['shell', 'skipped', 'shell tab, uses new install on next command'],
  ]);
  expect(updateSummary(result.rows)).toBe('Done: migrated 0 · waiting 0 · unreachable 0\neln tabs: migrated 0 / waiting 0 / unreachable 0 · other runtimes: 4 (no migration needed)');
});

test('installation progress uses the literal request count, never a guessed count', () => {
  expect(updateInstallProgress('already up to date (skipped)', 3)).toBe('Install: already up to date (skipped) · Migration requested for 3 seats · Progress every 30s');
  expect(updateInstallProgress('updated', undefined)).toBe('Install: updated · Migration requested for an unknown number of seats · Progress every 30s');
});

// ELS-UPDATE-ALL-REMAINING-STUCK (대표 11-25 20:4x): the TUI restarts via execve in place, so the pid never changes.
test('exec-in-place restart (same pid, newer registration) counts as done and exits before the deadline', async () => {
  let time = 0; const progress: string[] = [];
  const oldRow = { id: 'tui:10', ownerPid: 10, alive: true, kind: 'tui', seat: 'TC', workdir: '/seats/TC', sessionId: 's-TC', startedAt: 1000,
    build: { sha: 'b'.repeat(40), source: 'installed' } };
  const result = await updateAllElsTabs({
    sender: () => 'OP', target: () => ({ desired, installed: desired }),
    list: async () => ({ hosts: [{ name: 'msb1', reach: 'local' }], panes: [pane('TC')] }),
    seats: () => [time >= 3_000 ? { ...oldRow, startedAt: 5000, build: { sha: desired, source: 'installed' } } : oldRow],
    migrate: async () => ({ status: 'success', reason: 'waiting' }),
    sleep: async ms => { time += ms; }, now: () => time, timeoutMs: 600_000,
    progress: message => progress.push(message),
  });
  expect(time).toBe(3_000);
  expect(result.ok).toBe(true);
  expect(result.rows.map(row => row.result)).toEqual(['updated']);
  expect(progress).toEqual(['Migration requested: msb1:w/t/TC · TC', 'Seat done: TC · bbbbbbbbbbbb→aaaaaaaaaaaa']);
});

test('same pid with the same registration time is not a restart and stays a straggler', async () => {
  let time = 0; const progress: string[] = [];
  const row = { id: 'tui:10', ownerPid: 10, alive: true, kind: 'tui', seat: 'TC', workdir: '/seats/TC', sessionId: 's-TC', startedAt: 1000,
    build: { sha: 'b'.repeat(40), source: 'installed' } }; // an older build that never restarts (UPDATE-ALL-SKIP-CURRENT)
  const result = await updateAllElsTabs({
    sender: () => 'OP', target: () => ({ desired, installed: desired }),
    list: async () => ({ hosts: [{ name: 'msb1', reach: 'local' }], panes: [pane('TC')] }),
    seats: () => [row], migrate: async () => ({ status: 'success', reason: 'waiting' }),
    sleep: async ms => { time += ms; }, now: () => time, timeoutMs: 5_000,
    progress: message => progress.push(message),
  });
  expect(result.rows.map(r => r.result)).toEqual(['waiting']);
  expect(progress.at(-1)).toBe('Stragglers at deadline: TC (still bbbbbbbbbbbb)');
});

test('three fake seats: slow done, exited skipped, remote unreachable fails the run', async () => {
  let time = 0; const progress: string[] = [];
  const slow = { id: 'tui:20', ownerPid: 20, alive: true, kind: 'tui', seat: 'SLOW', workdir: '/seats/SLOW', sessionId: 's-SLOW', startedAt: 100,
    build: { sha: 'c'.repeat(40), source: 'installed' } };
  const result = await updateAllElsTabs({
    sender: () => 'OP', target: () => ({ desired, installed: desired }),
    list: async () => ({ hosts: [{ name: 'msb1', reach: 'local' }, { name: 'far', reach: 'down' }], panes: [
      { ...pane('SLOW'), pid: 20 },
      { ...pane('GONE'), state: 'exited' },
      { address: 'far:w/t/R', host: 'far', reach: 'down', seat: 'REMOTE', state: 'working', cwd: '/seats/REMOTE', pid: 30, kind: 'pty' },
    ] }),
    seats: () => [time >= 40_000 ? { ...slow, startedAt: 900, build: { sha: desired, source: 'installed' } } : slow],
    migrate: async () => ({ status: 'success', reason: 'waiting' }),
    sleep: async ms => { time += ms; }, now: () => time, timeoutMs: 600_000,
    progress: message => progress.push(message),
  });
  expect(time).toBe(40_000);
  expect(result.ok).toBe(false);
  expect(result.rows.map(r => `${r.tab}=${r.result}`)).toEqual(['far:*=failed', 'far:w/t/R=failed', 'msb1:w/t/SLOW=updated', 'msb1:w/t/GONE=skipped']);
  expect(progress).toEqual(['Migration requested: msb1:w/t/SLOW · SLOW', 'Seat skipped: GONE · msb1:w/t/GONE (exited)',
    'Remaining seats: 1 · 570s remaining', 'Seat done: SLOW · cccccccccccc→aaaaaaaaaaaa']);
});

// SIM — UPDATE-ALL-SKIP-CURRENT (11-26 21:30–23:58 · 14 of 34 hand relaunches were «same-as-installed»: a second update-all
// wave 2–3 min after the first re-migrated hands that had just relaunched). Seeds 1–5 vary how many hands already moved.
for (const seed of [1, 2, 3, 4, 5]) {
  test(`sim seed ${seed}: a second wave migrates only the hands still on the old build`, async () => {
    let a = seed; const r = () => { a = (a * 1103515245 + 12345) % 2147483648; return a / 2147483648; };
    const hands = Array.from({ length: 6 + Math.floor(r() * 10) }, (_, i) => `TC-H${i}`);
    const moved = new Set(hands.filter(() => r() < 0.7));
    const sent: string[] = []; let clock = 0;
    const result = await updateAllElsTabs({
      sender: () => 'OP', target: () => ({ desired, installed: desired }),
      list: async () => ({ hosts: [{ name: 'msb1', reach: 'local' }], panes: hands.map((h, i) => ({ ...pane(h, `msb1:w/t/${h}`), pid: 100 + i, cwd: `/seats/${h}` })) }),
      seats: () => hands.map((h, i) => ({ id: `tui:${100 + i}`, ownerPid: 100 + i, alive: true, kind: 'tui', seat: h, workdir: `/seats/${h}`, sessionId: `s-${h}`,
        build: { sha: moved.has(h) ? desired : 'b'.repeat(40), source: 'installed' } })),
      migrate: async (seat) => { sent.push(seat); return { status: 'success', reason: 'waiting' }; },
      sleep: async (ms) => { clock += ms ?? 1_000; }, now: () => clock, timeoutMs: 2_000,
    });
    expect(sent.sort()).toEqual(hands.filter(h => !moved.has(h)).sort());
    expect(result.rows.filter(row => moved.has(row.seat)).every(row => row.result === 'updated' && row.detail === desired.slice(0, 12))).toBe(true);
  });
}

// REMOTE-UPDATE-TRANSPORT (11-30): `herdr` is this Mac's herdr panes, not an SSH host — skipped, never a failed remote update.
test('the herdr pseudo-host is skipped without a remote update call or a failed herdr:* row', async () => {
  let remoteCalls = 0;
  const result = await updateAllElsTabs({
    sender: () => 'OP', target: () => ({ desired, installed: desired }),
    list: async () => ({ hosts: [{ name: 'hosta', reach: 'local' }, { name: 'herdr', reach: 'up' }],
      panes: [{ address: 'herdr:w1A/t1/p1', host: 'herdr', reach: 'up', state: 'working', cwd: '/seats/OP' }] }),
    seats: () => [], migrate: async () => { throw new Error('unexpected migration'); },
    remoteUpdate: async () => { remoteCalls++; throw new Error('registered host missing from listing snapshot'); },
    sleep: async () => {}, now: () => 0,
  });
  expect(remoteCalls).toBe(0);
  expect(result.rows).toEqual([{ tab: 'herdr:w1A/t1/p1', seat: '', result: 'skipped', detail: 'herdr pane on this Mac — not an ELS tab' }]);
  expect(updateSummary(result.rows)).toBe('Done: migrated 0 · waiting 0 · unreachable 0\neln tabs: migrated 0 / waiting 0 / unreachable 0 · other runtimes: 0 (no migration needed)');
});

test('remote update incidents: a failed host raises its key with the failed tab count, an updated host resolves, herdr and local rows never', () => {
  expect(remoteUpdateIncidents([
    { tab: 'hostb:*', seat: '', result: 'failed', detail: 'remote update failed: hostb: remote SSH update transport not configured' },
    { tab: 'hostb:w/t/1', seat: '', result: 'failed', detail: 'remote result unavailable' },
    { tab: 'hostb:w/t/2', seat: '', result: 'failed', detail: 'remote result unavailable' },
    { tab: 'hostc:*', seat: '', result: 'updated', detail: 'ok' },
    { tab: 'herdr:*', seat: '', result: 'failed', detail: 'x' },
    { tab: 'hosta:w/t/3', seat: 'TC', result: 'failed', detail: 'live TUI missing' },
  ])).toEqual({
    raise: [{ host: 'hostb', detail: 'els update-all: remote host hostb not updated — remote update failed: hostb: remote SSH update transport not configured · 2 tab(s) left on their old build' }],
    resolve: ['hostc'],
  });
});

// 12-01 01:49 rail: HAND-AGY-1·2·3 (agy · kind other) failed «live TUI missing» and 14 seatless eln tabs failed «unidentified tab» —
// a good rail returned rc 1. Neither is a failed update.
test('a non-eln runtime tab is skipped and a seatless old eln tab is listed as skipped; the run stays ok', async () => {
  const result = await updateAllElsTabs({
    sender: () => 'OP', target: () => ({ desired, installed: desired }),
    list: async () => ({ hosts: [{ name: 'hosta', reach: 'local' }], panes: [
      { address: 'hosta:w/t/agy', host: 'hosta', reach: 'local', seat: 'HAND-AGY-1', state: 'working', cwd: '/seats/HAND-AGY-1', pid: 20, kind: 'other' },
      { address: 'hosta:w/t/x', host: 'hosta', reach: 'local', seat: null, state: 'idle', cwd: '/plain', pid: 21, kind: 'eln', build: { sha: 'b'.repeat(40), desired, age: 'older' } },
      { address: 'hosta:w/t/TC', host: 'hosta', reach: 'local', seat: 'TC', state: 'idle', cwd: '/seats/TC', pid: 22, kind: 'eln' },
    ] }),
    seats: () => [{ id: 'tui:22', ownerPid: 22, alive: true, kind: 'tui', seat: 'TC', workdir: '/seats/TC', sessionId: 's', build: { sha: desired, source: 'installed' } }],
    migrate: async () => { throw new Error('unexpected migration'); }, sleep: async () => {}, now: () => 0,
  });
  expect(result.rows.map(row => `${row.tab}|${row.seat}|${row.runtime}|${row.result}|${row.detail}`)).toEqual([
    'hosta:w/t/agy|HAND-AGY-1|other|skipped|runtime other — not an eln TUI',
    'hosta:w/t/x||eln|skipped|unidentified tab — eln TUI with no seat identity on build bbbbbbbbbbbb (desired aaaaaaaaaaaa)',
    'hosta:w/t/TC|TC|eln|updated|aaaaaaaaaaaa',
  ]);
  expect(result.ok).toBe(true);
  expect(updateSummary(result.rows).split('\n').at(-1)).toBe('unidentified eln tabs: 1 (hosta:w/t/x) — no seat identity, not migrated');
});

test('a tab labelled other with a live eln TUI of its seat is still migrated, not skipped', async () => {
  const result = await updateAllElsTabs({
    sender: () => 'OP', target: () => ({ desired, installed: desired }),
    list: async () => ({ hosts: [{ name: 'hosta', reach: 'local' }], panes: [
      { address: 'hosta:w/t/TC', host: 'hosta', reach: 'local', seat: 'TC', state: 'idle', cwd: '/seats/TC', pid: 22, kind: 'other' }] }),
    seats: () => [{ id: 'tui:22', ownerPid: 22, alive: true, kind: 'tui', seat: 'TC', workdir: '/seats/TC', sessionId: 's', build: { sha: desired, source: 'installed' } }],
    migrate: async () => { throw new Error('unexpected migration'); }, sleep: async () => {}, now: () => 0,
  });
  expect(result.rows.map(row => `${row.result}|${row.detail}`)).toEqual(['updated|aaaaaaaaaaaa']);
});

// UNIDENTIFIED-TABS-OWNER synthetic E4: injecting an unidentified stale eln tab raises `unidentified-tab-stale`
// with target + reason and connects a RELEASE-ROCKET restart-or-cleanup action without executing deletion/restart or
// confusing normal eln tabs or non-eln runtime tabs.
test('synthetic E4: unidentified stale eln tab raises unidentified-tab-stale to RELEASE-ROCKET (liaison-map owner) with restart-or-cleanup action, leaving normal and non-eln tabs untouched', async () => {
  const oldSha = 'b'.repeat(40);
  const migratedSeats: string[] = [];
  const notices: IncidentNotice[] = [];
  const guardianActions: TabActionDispatch[] = [];
  const root = mkdtempSync(join(tmpdir(), 'unidentified-tab-e4-'));
  try {
    const result = await updateAllElsTabs({
      sender: () => 'OP',
      target: () => ({ desired, installed: desired }),
      list: async () => ({
        hosts: [{ name: 'simhost', reach: 'local' }],
        panes: [
          { address: 'simhost:w1/t1/stale-unid', host: 'simhost', reach: 'local', seat: null, state: 'idle', cwd: '/tmp/plain', pid: 31, kind: 'eln', build: { sha: oldSha, desired, age: 'older' } },
          { address: 'simhost:w1/t1/current-unid', host: 'simhost', reach: 'local', seat: null, state: 'idle', cwd: '/tmp/plain', pid: 32, kind: 'eln', build: { sha: desired, desired, age: 'current' } },
          { address: 'simhost:w1/t1/TC', host: 'simhost', reach: 'local', seat: 'TC', state: 'idle', cwd: '/seats/TC', pid: 33, kind: 'eln' },
          { address: 'simhost:w1/t1/codex', host: 'simhost', reach: 'local', seat: 'SIM-CODEX', state: 'working', cwd: '/seats/SIM-CODEX', pid: 34, kind: 'codex' },
          { address: 'simhost:w1/t1/shell', host: 'simhost', reach: 'local', seat: null, state: 'idle', cwd: '/tmp/shell', pid: 35, kind: 'shell' },
          { address: 'simhost:w1/t1/other', host: 'simhost', reach: 'local', seat: 'SIM-OTHER', state: 'working', cwd: '/seats/SIM-OTHER', pid: 36, kind: 'other' },
        ],
      }),
      seats: () => [
        { id: 'tui:33', ownerPid: 33, alive: true, kind: 'tui', seat: 'TC', workdir: '/seats/TC', sessionId: 's-TC', build: { sha: desired, source: 'installed' } },
      ],
      migrate: async seat => { migratedSeats.push(seat); return { status: 'success', reason: 'waiting' }; },
      sleep: async () => {},
      now: () => 0,
    });

    expect(result.ok).toBe(true);
    expect(migratedSeats).toEqual([]);

    const plan = unidentifiedTabIncidents(result.rows, 'RELEASE-ROCKET');
    expect(plan.raise.map(item => item.key)).toEqual(['unidentified-tab-stale:simhost:w1/t1/stale-unid']);
    expect(plan.raise[0]).toMatchObject({
      kind: 'unidentified-tab-stale',
      tab: 'simhost:w1/t1/stale-unid',
      owner: 'RELEASE-ROCKET',
      reason: `unidentified tab — eln TUI with no seat identity on build ${oldSha.slice(0, 12)} (desired ${desired.slice(0, 12)})`,
      action: {
        kind: 'restart-or-cleanup',
        owner: 'RELEASE-ROCKET',
        target: 'simhost:w1/t1/stale-unid',
        cleanupCommand: 'els pane close simhost:w1/t1/stale-unid',
      },
    });
    expect(plan.raise[0]!.action.restartCommand).toContain('simhost:w1/t1/stale-unid');

    const { policy } = loadIncidentPolicy();
    expect(policy).not.toBeNull();
    const io: IncidentIo = { stateRoot: root, policy: policy!, notify: notice => { notices.push(notice); } };
    const door = {
      raise: (input: Parameters<typeof raise>[1], now: Date) => raise(io, input, now),
      resolve: (key: string, meta: { by: string; why: string }, now: Date) => resolve(io, key, meta, now),
      listOpenKeys: () => readIncidents(io).filter(inc => inc.state !== 'resolved').map(inc => inc.key),
    };
    const t0 = new Date('2026-12-01T00:00:00Z');
    const recorded = recordUnidentifiedTabIncidents(result.rows, door, {
      now: t0,
      onOwnerAction: action => guardianActions.push(action),
    });

    expect(recorded.lines).toEqual([
      'incident unidentified-tab-stale:simhost:w1/t1/stale-unid opened · owner RELEASE-ROCKET · action restart-or-cleanup (simhost:w1/t1/stale-unid)',
    ]);
    expect(guardianActions).toHaveLength(1);
    expect(guardianActions[0]).toMatchObject({
      incidentKey: 'unidentified-tab-stale:simhost:w1/t1/stale-unid',
      event: 'unidentified-tab-stale',
      owner: 'RELEASE-ROCKET',
      target: 'simhost:w1/t1/stale-unid',
      outcome: 'opened',
      executed: false,
      action: { kind: 'restart-or-cleanup', owner: 'RELEASE-ROCKET', target: 'simhost:w1/t1/stale-unid' },
    });

    const incidents = readIncidents(io);
    expect(incidents.map(inc => ({ key: inc.key, owner: inc.owner, state: inc.state }))).toEqual([
      { key: 'unidentified-tab-stale:simhost:w1/t1/stale-unid', owner: 'RELEASE-ROCKET', state: 'detected' },
    ]);
    expect(incidents[0]!.meta.detail).toContain('target=simhost:w1/t1/stale-unid');
    expect(incidents[0]!.meta.detail).toContain('reason=unidentified tab');
    expect(incidents[0]!.meta.detail).toContain('owner-action=restart-or-cleanup');
    expect(notices).toHaveLength(1);
    expect(notices[0]!.to).toBe('RELEASE-ROCKET');
    expect(notices[0]!.key).toBe('unidentified-tab-stale:simhost:w1/t1/stale-unid');
    expect(notices[0]!.body).toContain('simhost:w1/t1/stale-unid');
    expect(notices[0]!.body).toContain('restart-or-cleanup');

    // One raw-output line per injected tab (UNIDENTIFIED-TABS-OWNER judge: the evidence must show each event's target + reason
    // and its guardian action, and that normal / non-eln tabs open no event) — asserted literally, then printed.
    const kindOf: Record<string, string> = {
      'simhost:w1/t1/stale-unid': 'old-unidentified-eln',
      'simhost:w1/t1/current-unid': 'current-unidentified-eln',
      'simhost:w1/t1/TC': 'normal-eln',
      'simhost:w1/t1/codex': 'non-eln',
      'simhost:w1/t1/shell': 'non-eln',
      'simhost:w1/t1/other': 'non-eln',
    };
    const ledger = readIncidents(io);
    const perTab = result.rows.map(row => {
      const event = plan.raise.find(item => item.tab === row.tab);
      const action = guardianActions.find(item => item.target === row.tab);
      const incident = ledger.find(inc => inc.key === event?.key);
      return {
        tab: row.tab,
        kind: kindOf[row.tab] ?? 'unexpected',
        row: `${row.result}|${row.runtime ?? '-'}|${row.detail}`,
        event: event ? { name: event.kind, key: event.key, target: event.tab, reason: event.reason } : null,
        incident: incident ? { owner: incident.owner, state: incident.state, notifiedTo: notices.filter(n => n.key === incident.key).map(n => n.to) } : null,
        guardianAction: action ? { kind: action.action.kind, owner: action.owner, outcome: action.outcome, executed: action.executed, restart: action.action.restartCommand, cleanup: action.action.cleanupCommand } : null,
        migrated: migratedSeats.includes(row.seat),
      };
    });
    const staleReason = `unidentified tab — eln TUI with no seat identity on build ${oldSha.slice(0, 12)} (desired ${desired.slice(0, 12)})`;
    expect(perTab).toEqual([
      {
        tab: 'simhost:w1/t1/stale-unid', kind: 'old-unidentified-eln', row: `skipped|eln|${staleReason}`,
        event: { name: 'unidentified-tab-stale', key: 'unidentified-tab-stale:simhost:w1/t1/stale-unid', target: 'simhost:w1/t1/stale-unid', reason: staleReason },
        incident: { owner: 'RELEASE-ROCKET', state: 'detected', notifiedTo: ['RELEASE-ROCKET'] },
        guardianAction: {
          kind: 'restart-or-cleanup', owner: 'RELEASE-ROCKET', outcome: 'opened', executed: false,
          restart: 'els seat <seat> (restart simhost:w1/t1/stale-unid on desired build with seat identity)',
          cleanup: 'els pane close simhost:w1/t1/stale-unid',
        },
        migrated: false,
      },
      { tab: 'simhost:w1/t1/current-unid', kind: 'current-unidentified-eln', row: 'skipped|eln|not a seat tab', event: null, incident: null, guardianAction: null, migrated: false },
      { tab: 'simhost:w1/t1/TC', kind: 'normal-eln', row: 'updated|eln|aaaaaaaaaaaa', event: null, incident: null, guardianAction: null, migrated: false },
      { tab: 'simhost:w1/t1/codex', kind: 'non-eln', row: 'skipped|codex|codex tab, uses new install on next command', event: null, incident: null, guardianAction: null, migrated: false },
      { tab: 'simhost:w1/t1/shell', kind: 'non-eln', row: 'skipped|shell|shell tab, uses new install on next command', event: null, incident: null, guardianAction: null, migrated: false },
      { tab: 'simhost:w1/t1/other', kind: 'non-eln', row: 'skipped|other|runtime other — not an eln TUI', event: null, incident: null, guardianAction: null, migrated: false },
    ]);
    for (const line of perTab) console.log(`UNIDENTIFIED-TABS ${JSON.stringify(line)}`);
    console.log(`UNIDENTIFIED-TABS ${JSON.stringify({ ledgerLines: recorded.lines, events: plan.raise.length, nonEventTabs: perTab.filter(t => !t.event).map(t => t.kind) })}`);

    // Clearing the stale tab (absent on the next run) resolves the incident without touching other tabs.
    const cleared = recordUnidentifiedTabIncidents(
      result.rows.filter(row => row.tab !== 'simhost:w1/t1/stale-unid'),
      door,
      { now: new Date('2026-12-01T00:05:00Z') },
    );
    expect(cleared.resolved).toEqual(['unidentified-tab-stale:simhost:w1/t1/stale-unid']);
    expect(readIncidents(io).map(inc => inc.state)).toEqual(['resolved']);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

// UPDATEALL-PIN-TARGET synthetic E4 (1) — pinned SHA A, mid-run B coalesced follow-up, no-change, real failure, approval & install mismatch.
test('synthetic E4 (UPDATEALL-PIN-TARGET ①): A→B keeps verified A rows & coalesces B follow-up once; no-change emits no follow-up; real failure & pre-approval/install mismatches never count as success', async () => {
  const shaA = '1'.repeat(40);
  const shaB = '2'.repeat(40);
  const shaOld = '0'.repeat(40);

  // Case 1: A→B mid-run across multiple panes — verified A row stays updated, unstarted panes wait (never updated), follow-up fires once.
  let flipped = false;
  let ticks = 0;
  const followUpCalls: FollowUpCatchUpRequest[] = [];
  const aToB = await updateAllElsTabs({
    sender: () => 'OP',
    expectedDesired: shaA,
    target: () => (flipped ? { desired: shaB, installed: shaB } : { desired: shaA, installed: shaA }),
    list: async () => ({
      hosts: [{ name: 'sim-hq', reach: 'local' }],
      panes: [
        { address: 'sim-hq:w1/t1/TC', host: 'sim-hq', reach: 'local', seat: 'TC', state: 'working', cwd: '/seats/TC', pid: 101, kind: 'eln' },
        { address: 'sim-hq:w1/t2/UX', host: 'sim-hq', reach: 'local', seat: 'UX', state: 'working', cwd: '/seats/UX', pid: 102, kind: 'eln' },
        { address: 'sim-hq:w1/t3/QA', host: 'sim-hq', reach: 'local', seat: 'QA', state: 'working', cwd: '/seats/QA', pid: 103, kind: 'eln' },
      ],
    }),
    seats: () => [
      {
        id: ticks === 0 ? 'tui:101' : 'tui:111',
        ownerPid: ticks === 0 ? 101 : 111,
        alive: true,
        kind: 'tui',
        seat: 'TC',
        workdir: '/seats/TC',
        sessionId: 'sess-TC',
        build: { sha: ticks === 0 ? shaOld : shaA, source: 'installed' },
      },
      { id: 'tui:102', ownerPid: 102, alive: true, kind: 'tui', seat: 'UX', workdir: '/seats/UX', sessionId: 'sess-UX', build: { sha: shaOld, source: 'installed' } },
      { id: 'tui:103', ownerPid: 103, alive: true, kind: 'tui', seat: 'QA', workdir: '/seats/QA', sessionId: 'sess-QA', build: { sha: shaOld, source: 'installed' } },
    ],
    migrate: async () => { flipped = true; return { status: 'success', reason: 'waiting' }; },
    requestFollowUpCatchUp: (req) => { followUpCalls.push(req); return { ok: true, detail: 'follow-up-bound' }; },
    sleep: async () => { ticks++; },
    now: () => ticks * 1_000,
    timeoutMs: 2_000,
  });
  expect(aToB.ok).toBe(true);
  expect(aToB.pinnedSha).toBe(shaA);
  expect(aToB.rows[0]).toMatchObject({ tab: 'sim-hq:w1/t1/TC', result: 'updated', executedSha: shaA, verifiedSessionId: 'sess-TC' });
  expect(aToB.rows[1]).toMatchObject({ tab: 'sim-hq:w1/t2/UX', result: 'waiting', detail: 'desired-build-changed' });
  expect(aToB.rows[2]).toMatchObject({ tab: 'sim-hq:w1/t3/QA', result: 'waiting', detail: 'desired-build-changed' });
  expect(followUpCalls).toHaveLength(1);
  expect(followUpCalls[0]).toEqual({ fromSha: shaA, toDesired: shaB, toInstalled: shaB, reason: 'target-changed-during-migration' });
  expect(aToB.followUpCatchUp).toMatchObject({ fromSha: shaA, toDesired: shaB, requested: true, coalescedCount: 1 });

  // Case 2: No change (A→A) — succeeds cleanly with zero follow-up requests.
  const noChangeFollowUps: FollowUpCatchUpRequest[] = [];
  let noChangeTicks = 0;
  const noChange = await updateAllElsTabs({
    sender: () => 'OP',
    expectedDesired: shaA,
    target: () => ({ desired: shaA, installed: shaA }),
    list: async () => ({
      hosts: [{ name: 'sim-hq', reach: 'local' }],
      panes: [{ address: 'sim-hq:w1/t1/TC', host: 'sim-hq', reach: 'local', seat: 'TC', state: 'working', cwd: '/seats/TC', pid: 201, kind: 'eln' }],
    }),
    seats: () => [{
      id: noChangeTicks === 0 ? 'tui:201' : 'tui:202',
      ownerPid: noChangeTicks === 0 ? 201 : 202,
      alive: true,
      kind: 'tui',
      seat: 'TC',
      workdir: '/seats/TC',
      sessionId: 'sess-NC',
      build: { sha: noChangeTicks === 0 ? shaOld : shaA, source: 'installed' },
    }],
    migrate: async () => ({ status: 'success', reason: 'waiting' }),
    requestFollowUpCatchUp: (req) => { noChangeFollowUps.push(req); return { ok: true }; },
    sleep: async () => { noChangeTicks++; },
    now: () => noChangeTicks * 1_000,
    timeoutMs: 2_000,
  });
  expect(noChange.ok).toBe(true);
  expect(noChange.pinnedSha).toBe(shaA);
  expect(noChange.followUpCatchUp).toBeUndefined();
  expect(noChangeFollowUps).toEqual([]);

  // Case 3: Real failure & unverified tab & remote failure never count as success.
  let failTicks = 0;
  const realFailure = await updateAllElsTabs({
    sender: () => 'OP',
    expectedDesired: shaA,
    target: () => ({ desired: shaA, installed: shaA }),
    list: async () => ({
      hosts: [{ name: 'sim-hq', reach: 'local' }, { name: 'sim-remote-err', reach: 'up' }],
      panes: [
        { address: 'sim-hq:w1/t1/TC', host: 'sim-hq', reach: 'local', seat: 'TC', state: 'working', cwd: '/seats/TC', pid: 301, kind: 'eln' },
        { address: 'sim-hq:w1/t2/UX', host: 'sim-hq', reach: 'local', seat: 'UX', state: 'working', cwd: '/seats/UX', pid: 302, kind: 'eln' },
        { address: 'sim-remote-err:w1/t1/R1', host: 'sim-remote-err', reach: 'up', seat: 'R1', state: 'working', cwd: '/seats/R1', pid: 303, kind: 'eln' },
      ],
    }),
    seats: () => [
      { id: 'tui:301', ownerPid: 301, alive: true, kind: 'tui', seat: 'TC', workdir: '/seats/TC', sessionId: 'sess-F1', build: { sha: shaOld, source: 'installed' } },
      { id: 'tui:302', ownerPid: 302, alive: true, kind: 'tui', seat: 'UX', workdir: '/seats/UX', sessionId: 'sess-F2', build: { sha: shaOld, source: 'installed' } },
    ],
    migrate: async (seat) => (seat === 'TC' ? { status: 'failed', reason: 'control-refused' } : { status: 'success', reason: 'waiting' }),
    remoteUpdate: async () => { throw new Error('hard transport fault'); },
    sleep: async () => { failTicks++; },
    now: () => failTicks * 1_000,
    timeoutMs: 1_000,
  });
  expect(realFailure.ok).toBe(false);
  expect(realFailure.rows.find(r => r.tab === 'sim-hq:w1/t1/TC')).toMatchObject({ result: 'failed', detail: 'control-refused' });
  expect(realFailure.rows.find(r => r.tab === 'sim-hq:w1/t2/UX')).toMatchObject({ result: 'waiting', cause: 'unverified-timeout' });
  expect(realFailure.rows.find(r => r.tab === 'sim-remote-err:*')).toMatchObject({ result: 'failed', cause: 'remote-failed' });

  // Case 4: Pre-approval target mismatch & install artifact mismatch are safely refused with 0 side effects.
  let sideEffects = 0;
  const approvalMismatch = await updateAllElsTabs({
    sender: () => 'OP',
    expectedDesired: shaA,
    target: () => ({ desired: shaB, installed: shaB }),
    list: async () => { sideEffects++; return { hosts: [{ name: 'sim-hq', reach: 'local' }], panes: [] }; },
    seats: () => [],
    migrate: async () => { sideEffects++; return { status: 'success', reason: 'waiting' }; },
    sleep: async () => {},
    now: () => 0,
  });
  expect(approvalMismatch.ok).toBe(false);
  expect(approvalMismatch.reason).toBe('approved-desired-changed');
  const installMismatch = await updateAllElsTabs({
    sender: () => 'OP',
    expectedDesired: shaA,
    target: () => ({ desired: shaA, installed: shaOld }),
    list: async () => { sideEffects++; return { hosts: [{ name: 'sim-hq', reach: 'local' }], panes: [] }; },
    seats: () => [],
    migrate: async () => { sideEffects++; return { status: 'success', reason: 'waiting' }; },
    sleep: async () => {},
    now: () => 0,
  });
  expect(installMismatch.ok).toBe(false);
  expect(installMismatch.reason).toBe('desired-build-not-installed');
  expect(sideEffects).toBe(0);
});

// UPDATEALL-PIN-TARGET synthetic E4 (2) — msg:253389 federation runtime classification & remote ELS restart readiness backoff.
test('synthetic E4 (UPDATEALL-PIN-TARGET ② msg:253389): federation agy/claude skip cleanly without misclassifying eln/unknown; remote restart readiness retries with bounded backoff and rejects persistent/config/incomplete failures', async () => {
  const shaA = '3'.repeat(40);
  const declaredRuntimes: Record<string, string> = {
    'HAND-AGY-SIM': 'agy',
    'HAND-CC-SIM': 'claude',
    'HAND-ELN-MISS': 'eln',
    'HAND-UNK-SIM': 'unknown',
    'TC': 'eln',
  };

  // Part A: Runtime classification (agy/claude skipped · eln missing & unknown NEVER misclassified as skipped).
  const rtResult = await updateAllElsTabs({
    sender: () => 'OP',
    expectedDesired: shaA,
    target: () => ({ desired: shaA, installed: shaA }),
    seatRuntime: (seat) => declaredRuntimes[seat],
    list: async () => ({
      hosts: [{ name: 'sim-hq', reach: 'local' }],
      panes: [
        { address: 'sim-hq:w1/t1/agy', host: 'sim-hq', reach: 'local', seat: 'HAND-AGY-SIM', state: 'working', cwd: '/seats/HAND-AGY-SIM', pid: 401, kind: 'pty' },
        { address: 'sim-hq:w1/t2/claude', host: 'sim-hq', reach: 'local', seat: 'HAND-CC-SIM', state: 'working', cwd: '/seats/HAND-CC-SIM', pid: 402, kind: 'pty' },
        { address: 'sim-hq:w1/t3/eln-miss', host: 'sim-hq', reach: 'local', seat: 'HAND-ELN-MISS', state: 'working', cwd: '/seats/HAND-ELN-MISS', pid: 403, kind: 'other' },
        { address: 'sim-hq:w1/t4/unk', host: 'sim-hq', reach: 'local', seat: 'HAND-UNK-SIM', state: 'working', cwd: '/seats/HAND-UNK-SIM', pid: 404, kind: 'other' },
        { address: 'sim-hq:w1/t5/TC', host: 'sim-hq', reach: 'local', seat: 'TC', state: 'idle', cwd: '/seats/TC', pid: 405, kind: 'eln' },
      ],
    }),
    seats: () => [
      { id: 'tui:405', ownerPid: 405, alive: true, kind: 'tui', seat: 'TC', workdir: '/seats/TC', sessionId: 'sess-TC', build: { sha: shaA, source: 'installed' } },
    ],
    migrate: async () => { throw new Error('unexpected migration'); },
    sleep: async () => {},
    now: () => 0,
  });
  expect(rtResult.ok).toBe(false);
  expect(rtResult.rows.find(r => r.seat === 'HAND-AGY-SIM')).toMatchObject({ runtime: 'agy', result: 'skipped' });
  expect(rtResult.rows.find(r => r.seat === 'HAND-CC-SIM')).toMatchObject({ runtime: 'claude', result: 'skipped' });
  expect(rtResult.rows.find(r => r.seat === 'HAND-ELN-MISS')).toMatchObject({ runtime: 'eln', result: 'failed', detail: 'live TUI missing' });
  expect(rtResult.rows.find(r => r.seat === 'HAND-UNK-SIM')).toMatchObject({ runtime: 'unknown', result: 'failed', detail: 'live TUI missing' });
  expect(rtResult.rows.find(r => r.seat === 'TC')).toMatchObject({ runtime: 'eln', result: 'updated', executedSha: shaA });
  expect(updateSummary(rtResult.rows)).toContain('other runtimes: 2 (no migration needed)');

  // Part B: Remote ELS restart readiness delay → waiting → bounded backoff → success once ready.
  const sleptMs: number[] = [];
  const progressLines: string[] = [];
  let remoteCall = 0;
  let readyProbe = 0;
  const remoteRecovered = await updateAllElsTabs({
    sender: () => 'OP',
    expectedDesired: shaA,
    target: () => ({ desired: shaA, installed: shaA }),
    list: async () => ({
      hosts: [{ name: 'sim-hq', reach: 'local' }, { name: 'sim-remote-a', reach: 'up' }],
      panes: [{ address: 'sim-remote-a:w1/t1/R1', host: 'sim-remote-a', reach: 'up', seat: 'R1', state: 'idle', cwd: '/seats/R1', pid: 501, kind: 'eln' }],
    }),
    seats: () => [],
    migrate: async () => { throw new Error('must not migrate remote locally'); },
    remoteReady: async () => { readyProbe++; const readyAt = 2; return readyProbe >= readyAt; },
    remoteRetry: { maxAttempts: 4, backoffMs: [250, 500, 1000] },
    remoteUpdate: async (host, panes, targetSha) => {
      remoteCall++;
      if (remoteCall === 1) throw new Error(`${host.name}: remote update receipt absent`);
      return {
        result: 'updated',
        detail: `old→${targetSha.slice(0, 12)}`,
        requested: 1,
        panes: panes.map(p => ({ tab: p.address, seat: p.seat ?? '', runtime: 'eln', result: 'updated', detail: targetSha.slice(0, 12), executedSha: targetSha })),
      };
    },
    progress: (m) => progressLines.push(m),
    sleep: async (ms) => { sleptMs.push(ms); },
    now: () => 0,
  });
  expect(remoteRecovered.ok).toBe(true);
  expect(remoteCall).toBe(2);
  expect(sleptMs).toEqual([250, 500]);
  expect(remoteRecovered.remoteRetries).toEqual([{
    host: 'sim-remote-a',
    attempts: 3,
    states: ['waiting', 'waiting', 'updated'],
    finalState: 'updated',
  }]);
  expect(progressLines.some(line => line.includes('waiting'))).toBe(true);

  // Part C: Persistent failure (retry limit exceeded), config error, and incomplete receipt never count as success.
  const persistentSleeps: number[] = [];
  const persistentFail = await updateAllElsTabs({
    sender: () => 'OP',
    expectedDesired: shaA,
    target: () => ({ desired: shaA, installed: shaA }),
    list: async () => ({
      hosts: [
        { name: 'sim-hq', reach: 'local' },
        { name: 'sim-remote-stuck', reach: 'up' },
        { name: 'sim-remote-cfg', reach: 'up' },
        { name: 'sim-remote-inc', reach: 'up' },
      ],
      panes: [
        { address: 'sim-remote-stuck:w1/t1/S1', host: 'sim-remote-stuck', reach: 'up', seat: 'S1', state: 'idle', cwd: '/seats/S1', pid: 601, kind: 'eln' },
        { address: 'sim-remote-cfg:w1/t1/C1', host: 'sim-remote-cfg', reach: 'up', seat: 'C1', state: 'idle', cwd: '/seats/C1', pid: 602, kind: 'eln' },
        { address: 'sim-remote-inc:w1/t1/I1', host: 'sim-remote-inc', reach: 'up', seat: 'I1', state: 'idle', cwd: '/seats/I1', pid: 603, kind: 'eln' },
        { address: 'sim-remote-inc:w1/t2/I2', host: 'sim-remote-inc', reach: 'up', seat: 'I2', state: 'idle', cwd: '/seats/I2', pid: 604, kind: 'eln' },
      ],
    }),
    seats: () => [],
    migrate: async () => { throw new Error('must not migrate remote locally'); },
    remoteRetry: { maxAttempts: 3, backoffMs: [100, 200] },
    remoteUpdate: async (host) => {
      if (host.name === 'sim-remote-stuck') throw new Error('remote result unavailable');
      if (host.name === 'sim-remote-cfg') throw new Error(`${host.name}: remote SSH update transport not configured`);
      return {
        result: 'updated',
        detail: 'partial',
        panes: [{ tab: 'sim-remote-inc:w1/t1/I1', seat: 'I1', result: 'updated', detail: shaA.slice(0, 12) }],
      };
    },
    sleep: async (ms) => { persistentSleeps.push(ms); },
    now: () => 0,
  });
  expect(persistentFail.ok).toBe(false);
  expect(persistentSleeps).toEqual([100, 200]);
  expect(persistentFail.rows.find(r => r.tab === 'sim-remote-stuck:*')).toMatchObject({ result: 'failed', cause: 'retry-limit-exceeded' });
  expect(persistentFail.rows.find(r => r.tab === 'sim-remote-cfg:*')).toMatchObject({ result: 'failed', cause: 'config-error' });
  expect(persistentFail.rows.find(r => r.tab === 'sim-remote-inc:*')).toMatchObject({ result: 'failed', cause: 'incomplete-receipt' });
  expect(persistentFail.remoteRetries?.find(t => t.host === 'sim-remote-stuck')).toEqual({
    host: 'sim-remote-stuck',
    attempts: 3,
    states: ['waiting', 'waiting', 'waiting', 'failed'],
    finalState: 'failed',
    cause: 'retry-limit-exceeded',
  });
});

// UPDATEALL-PIN-TARGET synthetic E4 (3) — msg:253443 idle in-place replacement vs busy turn-boundary deferral,
// replacement failure & unknown/unreachable guard, situation board with build lag N min, 60-min boundary & recovery.
test('synthetic E4 (UPDATEALL-PIN-TARGET ③ msg:253443): idle remote eln replaces in-place preserving session/state, busy waits for turn end without interruption, build-lag board & 60m boundary raise/resolve GUARDIAN incident', async () => {
  const shaA = '4'.repeat(40);
  const shaOld = '5'.repeat(40);

  // Part A: Real createSeatStopDriver driving idle in-place replacement vs busy turn-boundary replacement on a remote host (--local-only).
  let idleMigratedNow = 0;
  let busyMigratedNow = 0;
  let busyInFlight = true;
  let busyInterrupted = false;
  let clock = 0;

  const idleDriver = createSeatStopDriver({
    busy: () => false,
    control: {
      request: async (_mode, busy) => {
        if (!busy) { idleMigratedNow++; return 'accepted'; }
        return 'waiting';
      },
      turnEnded: async () => { idleMigratedNow++; },
    },
  });
  const busyDriver = createSeatStopDriver({
    busy: () => busyInFlight,
    control: {
      request: async (_mode, busy) => {
        if (!busy) { busyMigratedNow++; return 'accepted'; }
        return 'waiting';
      },
      turnEnded: async () => {
        if (busyInFlight) busyInterrupted = true;
        busyMigratedNow++;
      },
    },
  });

  const remoteLocalRun = await updateAllElsTabs({
    sender: () => 'RES-INFRA',
    localOnly: true,
    expectedDesired: shaA,
    target: () => ({ desired: shaA, installed: shaA }),
    list: async () => ({
      hosts: [{ name: 'sim-remote-b', reach: 'local' }],
      panes: [
        { address: 'sim-remote-b:w1/t1/IDLE', host: 'sim-remote-b', reach: 'local', seat: 'IDLE', state: 'idle', cwd: '/seats/IDLE', pid: 701, kind: 'eln' },
        { address: 'sim-remote-b:w1/t2/BUSY', host: 'sim-remote-b', reach: 'local', seat: 'BUSY', state: 'working', cwd: '/seats/BUSY', pid: 702, kind: 'eln' },
      ],
    }),
    seats: () => [
      {
        id: 'tui:701',
        ownerPid: 701,
        alive: true,
        kind: 'tui',
        seat: 'IDLE',
        workdir: '/seats/IDLE',
        sessionId: 'sess-IDLE',
        stateHash: 'state-idle-v1',
        busy: false,
        startedAt: idleMigratedNow === 0 ? 1_000 : 2_000,
        build: { sha: idleMigratedNow === 0 ? shaOld : shaA, source: 'installed' },
      },
      {
        id: 'tui:702',
        ownerPid: 702,
        alive: true,
        kind: 'tui',
        seat: 'BUSY',
        workdir: '/seats/BUSY',
        sessionId: 'sess-BUSY',
        stateHash: 'state-busy-v1',
        busy: busyInFlight,
        startedAt: busyMigratedNow === 0 ? 1_000 : 5_000,
        build: { sha: busyMigratedNow === 0 ? shaOld : shaA, source: 'installed' },
      },
    ],
    migrate: async (seat) => {
      const driver = seat === 'IDLE' ? idleDriver : busyDriver;
      const reason = await driver.request({ requestId: `req-${seat}`, mode: 'migrate' }, `sess-${seat}`);
      return { status: 'success', reason };
    },
    sleep: async (ms) => {
      clock += ms;
      if (clock === 3_000) {
        busyInFlight = false;
        await busyDriver.turnEnded();
      }
    },
    now: () => clock,
    timeoutMs: 10_000,
  });

  expect(remoteLocalRun.ok).toBe(true);
  expect(idleMigratedNow).toBe(1);
  expect(busyInterrupted).toBe(false);
  expect(remoteLocalRun.rows.find(r => r.seat === 'IDLE')).toMatchObject({
    result: 'updated',
    executedSha: shaA,
    verifiedSessionId: 'sess-IDLE',
    replaceMode: 'in-place-idle',
  });
  // UPDATE-ALL-REMOTE-NO-TURN-WAIT (12-17 minim5): the remote --local-only child does not wait for the busy tab's turn boundary —
  // its migration is requested, the row says waiting at once, the child returns before the turn ends (clock 3 000) and the next
  // wave verifies it.
  expect(busyMigratedNow).toBe(0);
  expect(clock).toBeLessThan(3_000);
  expect(remoteLocalRun.rows.find(r => r.seat === 'BUSY')).toMatchObject({
    result: 'waiting',
    cause: 'turn-boundary-deferred',
    replaceMode: 'turn-boundary',
  });
  expect(remoteLocalRun.waits ?? {}).toEqual({});

  // Part B: Unverified state-loss replacement, migrate failure, and unreachable remote never count as success.
  let badTicks = 0;
  const unverifiedStateLoss = await updateAllElsTabs({
    sender: () => 'OP',
    expectedDesired: shaA,
    target: () => ({ desired: shaA, installed: shaA }),
    list: async () => ({
      hosts: [{ name: 'sim-hq', reach: 'local' }, { name: 'sim-remote-down', reach: 'down' }],
      panes: [
        { address: 'sim-hq:w1/t1/LOST', host: 'sim-hq', reach: 'local', seat: 'LOST', state: 'idle', cwd: '/seats/LOST', pid: 711, kind: 'eln' },
        { address: 'sim-remote-down:w1/t1/OFF', host: 'sim-remote-down', reach: 'down', seat: 'OFF', state: 'unknown', cwd: '/seats/OFF', pid: 712, kind: 'eln' },
      ],
    }),
    seats: () => [{
      id: 'tui:711',
      ownerPid: 711,
      alive: true,
      kind: 'tui',
      seat: 'LOST',
      workdir: '/seats/LOST',
      sessionId: 'sess-LOST',
      stateHash: badTicks === 0 ? 'state-before' : 'state-corrupted',
      startedAt: badTicks === 0 ? 1_000 : 2_000,
      build: { sha: badTicks === 0 ? shaOld : shaA, source: 'installed' },
    }],
    migrate: async () => ({ status: 'success', reason: 'accepted' }),
    sleep: async () => { badTicks++; },
    now: () => badTicks * 1_000,
    timeoutMs: 2_000,
  });
  expect(unverifiedStateLoss.ok).toBe(false);
  expect(unverifiedStateLoss.rows.find(r => r.seat === 'LOST')).toMatchObject({ result: 'waiting', cause: 'unverified-timeout' });
  expect(unverifiedStateLoss.rows.find(r => r.tab === 'sim-remote-down:*')).toMatchObject({ result: 'failed' });

  // Part C: Situation board (installed SHA, running build, lag N min), exact 60-min boundary, unknown/unreachable, and GUARDIAN incident raise + recovery.
  const baseMs = Date.parse('2026-12-01T00:00:00Z');
  const minMs = 60_000;
  const boardAt60 = computeRemoteBuildLagBoard([
    { host: 'sim-remote-b', tab: 'sim-remote-b:w1/t1/B60', seat: 'B60', runtime: 'eln', reach: 'up', installedSha: shaA, runningSha: shaOld, installedAtMs: baseMs, state: 'working' },
    { host: 'sim-remote-b', tab: 'sim-remote-b:w1/t2/UNK', seat: 'UNK', runtime: 'eln', reach: 'up', installedSha: shaA, runningSha: null, installedAtMs: baseMs, state: 'unknown' },
    { host: 'sim-remote-off', tab: 'sim-remote-off:w1/t1/OFF', seat: 'OFF', runtime: 'eln', reach: 'down', installedSha: shaA, runningSha: shaOld, installedAtMs: baseMs, state: 'idle' },
  ], baseMs + 60 * minMs);
  expect(boardAt60[0]).toMatchObject({ status: 'lagging', lagMinutes: 60, exceedsThreshold: false });
  expect(boardAt60[1]).toMatchObject({ status: 'unknown', lagMinutes: null, exceedsThreshold: false });
  expect(boardAt60[2]).toMatchObject({ status: 'unreachable', lagMinutes: null, exceedsThreshold: false });
  const rendered60 = formatRemoteBuildLagBoard(boardAt60);
  expect(rendered60).toContain(`| sim-remote-b | sim-remote-b:w1/t1/B60 | B60 | ${shaA.slice(0, 12)} | ${shaOld.slice(0, 12)} | 60분 | lagging |`);
  expect(rendered60).toContain('| sim-remote-b | sim-remote-b:w1/t2/UNK | UNK | 444444444444 | unknown | unknown | unknown |');
  expect(rendered60).toContain('| sim-remote-off | sim-remote-off:w1/t1/OFF | OFF | 444444444444 | 555555555555 | unknown | unreachable |');

  const root = mkdtempSync(join(tmpdir(), 'build-lag-e4-'));
  try {
    const { policy } = loadIncidentPolicy();
    expect(policy).not.toBeNull();
    const notices: IncidentNotice[] = [];
    const io: IncidentIo = { stateRoot: root, policy: policy!, notify: (n) => { notices.push(n); } };
    const door = {
      raise: (input: Parameters<typeof raise>[1], now: Date) => raise(io, input, now),
      resolve: (key: string, meta: { by: string; why: string }, now: Date) => resolve(io, key, meta, now),
    };

    // Exactly 60 min → 0 GUARDIAN incidents raised.
    const rec60 = recordRemoteBuildLagIncidents(boardAt60, door, { now: new Date(baseMs + 60 * minMs) });
    expect(rec60.raised).toEqual([]);
    expect(readIncidents(io)).toEqual([]);

    // 61 min (strictly > 60 min) → GUARDIAN incident raised.
    const boardAt61 = computeRemoteBuildLagBoard([
      { host: 'sim-remote-b', tab: 'sim-remote-b:w1/t1/B60', seat: 'B60', runtime: 'eln', reach: 'up', installedSha: shaA, runningSha: shaOld, installedAtMs: baseMs, state: 'working' },
    ], baseMs + 61 * minMs);
    expect(boardAt61[0]).toMatchObject({ status: 'lagging', lagMinutes: 61, exceedsThreshold: true });
    expect(formatRemoteBuildLagBoard(boardAt61)).toContain('61분 | lagging (guardian-incident)');
    const rec61 = recordRemoteBuildLagIncidents(boardAt61, door, { now: new Date(baseMs + 61 * minMs) });
    expect(rec61.raised).toEqual([buildLagIncidentKey('sim-remote-b:w1/t1/B60')]);
    expect(readIncidents(io).map(i => ({ key: i.key, owner: i.owner, state: i.state }))).toEqual([
      { key: 'remote-build-lag:sim-remote-b:w1/t1/B60', owner: 'GUARDIAN', state: 'detected' },
    ]);
    expect(notices).toHaveLength(1);
    expect(notices[0]!.to).toBe('GUARDIAN');

    // Recovery: tab switches to installed SHA → status current (0분) → GUARDIAN incident resolved.
    const boardRecovered = computeRemoteBuildLagBoard([
      { host: 'sim-remote-b', tab: 'sim-remote-b:w1/t1/B60', seat: 'B60', runtime: 'eln', reach: 'up', installedSha: shaA, runningSha: shaA, installedAtMs: baseMs, state: 'idle' },
    ], baseMs + 65 * minMs);
    expect(boardRecovered[0]).toMatchObject({ status: 'current', lagMinutes: 0, exceedsThreshold: false });
    const recResolved = recordRemoteBuildLagIncidents(boardRecovered, door, { now: new Date(baseMs + 65 * minMs) });
    expect(recResolved.resolved).toEqual(['remote-build-lag:sim-remote-b:w1/t1/B60']);
    expect(readIncidents(io).map(i => i.state)).toEqual(['resolved']);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('UPDATE-ALL-REMOTE-NO-TURN-WAIT: the remote child verify window comes from update-all.yaml and fits inside the parent SSH budget', async () => {
  const policy = loadUpdateAllPolicy();
  expect(policy.remoteLocalVerifyMs).toBe(120_000);
  expect(policy.remoteLocalVerifyMs * 2).toBeLessThan(policy.remoteUpdateTimeoutMs);
});
