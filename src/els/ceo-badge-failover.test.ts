// ELS-CEO-BADGE-FAILOVER (seat-state/OP/CEO-CHANNEL-ROBUST-ELS-1121.md §⑤):
// Isolated test universe with a REAL els server + Unix socket + REAL PTY tabs verifying all 3 cases:
//   Case 1 (OP idle PTY): normal delivery to OP, crown badge on OP tab, red sidebar count+age until answered.
//   Case 2 (OP busy/working PTY): real `els status` = working → immediate mid-turn interrupt signal + crown badge on OP tab.
//   Case 3 (OP dead/exited PTY): real `els status` = exited → immediate automatic failover to live RES PTY + crown badge moves to RES tab.
// Plus mid-flight OP death SLA failover and fail-open red alert when both OP and RES are unavailable.
import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parsePaneRows } from './attach-view.js';
import {
  CEO_CROWN_BADGE,
  createCeoBadgeFailoverController,
  decideCeoRoute,
  formatCeoWaitingAge,
  parseElsStatusState,
  type CeoDeliveryPayload,
} from './ceo-badge-failover.js';
import { requestEls } from './client.js';
import type { ElsPty } from './core.js';
import { processStartStamp } from './peer-seat.js';
import { elsSocketPath, startElsServer } from './server.js';
import { buildTabRow, layoutSpaceList, withCommands } from './space-tabs-view.js';
import { guardElsProcesses, reapElsProcesses } from './test-support/els-process-guard.js';
import { startPty } from '../pty-shell/registry.js';

const liveHandles = new Set<ReturnType<typeof startPty>>();
guardElsProcesses();
afterEach(async () => {
  for (const h of liveHandles) { try { h.kill(); } catch { /* already dead */ } }
  liveHandles.clear();
  await reapElsProcesses();
});

/** Real node-pty spawn via startElsServer's official DI seam (avoids hq-find-guard temp-HOME holder wrapper exit 127 — see mail-wake-pty-e2e.test.ts). */
const spawnRealPty = (command: readonly string[], cwd: string, title: string, env: Readonly<Record<string, string>>): ElsPty => {
  const handle = startPty({
    cmd: command[0]!,
    args: command.slice(1),
    kind: 'shell',
    nickname: title,
    workdir: cwd,
    purpose: 'els-ceo-badge-failover-test',
    env: { ...env },
  });
  liveHandles.add(handle);
  const start = processStartStamp(process.pid);
  return {
    id: handle.id,
    isAlive: () => handle.isAlive(),
    write: (text: string) => handle.write(text),
    writeAll: (text: string) => handle.writeAll(text),
    bracketedPasteEnabled: () => handle.bracketedPasteEnabled(),
    renderScreen: (options?: { readonly ansi?: boolean; readonly scrollBack?: number }) => handle.renderScreen(options),
    onExit: (cb: () => void) => { void handle.onExit(cb); },
    kill: () => handle.kill(),
    resize: (cols: number, rows: number) => handle.resize(cols, rows),
    lastOutputAt: () => handle.lastOutputAt,
    ...(start !== undefined ? { processBinding: { pid: process.pid, generation: handle.id, start } } : {}),
  };
};

const SOCKET_SAFE_TMP = tmpdir().length > 40 ? '/tmp' : tmpdir(); // Source: src/tui/capsule-done-wakes-turn-pty-e2e.test.ts
const POLL_INTERVAL_MS = 50; // Source: src/els/attach-pty.test.ts
const STATUS_WAIT_MS = 10_000; // Source: src/agent-events/transport.ts ANSWER_TIMEOUT_MS
const PTY_TEST_TIMEOUT_MS = 30_000; // Source: src/els/attach-pty.test.ts
const SIDEBAR_WIDTH = 36; // Source: src/els/space-tabs-view.ts
const SIDEBAR_HEIGHT = 18; // Source: src/els/space-tabs-view.ts
const TAB_WIDTH = 80; // Source: src/els/space-tabs-view.ts

const stripAnsi = (text: string): string => text.replace(/\u001b\[[0-9;:?]*[A-Za-z]/g, '');

async function waitForStatus(socketPath: string, pane: string, expected: string): Promise<string> {
  const deadline = Date.now() + STATUS_WAIT_MS;
  let last = 'unknown';
  while (Date.now() < deadline) {
    const res = await requestEls(socketPath, { op: 'status', pane });
    last = parseElsStatusState(res);
    if (last === expected) return last;
    await Bun.sleep(POLL_INTERVAL_MS);
  }
  throw new Error(`timed out waiting for pane ${pane} status=${expected} (last=${last})`);
}

async function spawnRealPtyPane(socketPath: string, cwd: string, title: string, shellCmd: string): Promise<string> {
  const created = await requestEls(socketPath, {
    op: 'new',
    ws: 'HQ',
    cwd,
    title,
    command: ['/bin/sh', '-c', shellCmd],
  });
  if (created.exitCode !== 0) throw new Error(`els new failed: ${created.message}`);
  return (JSON.parse(created.message) as { pane: string }).pane;
}

describe('ELS-CEO-BADGE-FAILOVER pure routing, age formatting & els status parsing', () => {
  test('decideCeoRoute maps els status states cleanly and never silently drops', () => {
    expect(decideCeoRoute('idle')).toMatchObject({ action: 'deliver-op', mode: 'normal', targetSeat: 'OP', badgeSeat: 'OP' });
    expect(decideCeoRoute('working')).toMatchObject({ action: 'interrupt-op', mode: 'mid-turn-interrupt', targetSeat: 'OP', badgeSeat: 'OP' });
    expect(decideCeoRoute('exited', 'idle')).toMatchObject({ action: 'failover-res', mode: 'immediate-failover', targetSeat: 'RES', badgeSeat: 'RES' });
    expect(decideCeoRoute('blocked', 'working')).toMatchObject({ action: 'failover-res', mode: 'immediate-failover', targetSeat: 'RES', badgeSeat: 'RES' });
    expect(decideCeoRoute('missing', 'exited')).toMatchObject({ action: 'alert-no-live-target', mode: 'stranded-red', targetSeat: null });
    expect(formatCeoWaitingAge(45_000)).toBe('45s');
    expect(formatCeoWaitingAge(125_000)).toBe('2m05s');
    expect(formatCeoWaitingAge(3_780_000)).toBe('1h03m');
    expect(parseElsStatusState({ exitCode: 1, message: 'unknown pane' })).toBe('missing');
    expect(parseElsStatusState({ exitCode: 0, message: '{"state":"working"}' })).toBe('working');
  });
});

describe('ELS-CEO-BADGE-FAILOVER real els server + real PTY 3-case E2E', () => {
  test('Case 1 (OP idle real PTY): normal delivery, crown badge on OP tab, red sidebar waiting count + oldest age, clears when answered', async () => {
    const root = mkdtempSync(join(SOCKET_SAFE_TMP, 'els-ceo-c1-'));
    const started = await startElsServer({ stateRoot: root, stall: false, spawn: spawnRealPty });
    if ('exitCode' in started) throw new Error(started.message);
    const sock = elsSocketPath(root);
    try {
      const opPane = await spawnRealPtyPane(sock, root, 'OP', "printf '❯ \\n'; exec sleep 30");
      const resPane = await spawnRealPtyPane(sock, root, 'RES', "printf '❯ \\n'; exec sleep 30");
      expect(await waitForStatus(sock, opPane, 'idle')).toBe('idle');
      expect(await waitForStatus(sock, resPane, 'idle')).toBe('idle');

      let nowMs = 1_700_000_000_000;
      const deliveries: CeoDeliveryPayload[] = [];
      const ctrl = createCeoBadgeFailoverController({
        request: (req) => requestEls(sock, req),
        resolvePane: (seat) => (seat === 'OP' ? opPane : resPane),
        deliverToSeat: (payload) => { deliveries.push(payload); return true; },
        now: () => nowMs,
      });

      const receipt = await ctrl.onCeoMessage({ id: 'ceo-1', text: 'Are we ready?' });
      expect(receipt).toMatchObject({
        action: 'deliver-op',
        mode: 'normal',
        targetSeat: 'OP',
        targetPane: opPane,
        badgePane: opPane,
        opState: 'idle',
        delivered: true,
      });
      expect(deliveries).toHaveLength(1);
      expect(deliveries[0]).toMatchObject({ id: 'ceo-1', mode: 'normal', targetSeat: 'OP', targetPane: opPane });

      // Advance clock 45s → sidebar shows RED waiting count=1 and oldest age=45s; OP tab carries crown badge.
      nowMs += 45_000;
      const snap = ctrl.snapshot();
      expect(snap).toMatchObject({ pendingCount: 1, oldestAgeMs: 45_000, red: true, badgeSeat: 'OP', badgePane: opPane });

      const ls = await requestEls(sock, { op: 'ls' });
      const rows = ctrl.applyToRows(withCommands(parsePaneRows(ls.message), ls.message));
      const tabRow = buildTabRow(rows, opPane, TAB_WIDTH);
      expect(stripAnsi(tabRow.line ?? '')).toContain(`OP ${CEO_CROWN_BADGE}`);
      expect(stripAnsi(tabRow.line ?? '')).not.toContain(`RES ${CEO_CROWN_BADGE}`);

      const sidebar = layoutSpaceList(rows, opPane, SIDEBAR_WIDTH, SIDEBAR_HEIGHT, undefined, snap.pendingCount, [], undefined, 'grouped', undefined, undefined, new Map(), false, undefined, new Map(), new Set(), snap.oldestAgeMs);
      expect(sidebar.lines[0]).toContain('\u001b[31m');
      expect(stripAnsi(sidebar.lines[0]!)).toContain('🔴 CEO waiting: 1 · 45s');

      // Answered → crown badge and red sidebar alert clear back to 0.
      expect(ctrl.markAnswered('ceo-1')).toBe(true);
      const clearedSnap = ctrl.snapshot();
      expect(clearedSnap).toMatchObject({ pendingCount: 0, red: false, badgePane: null });
      const clearedRows = ctrl.applyToRows(withCommands(parsePaneRows(ls.message), ls.message));
      expect(stripAnsi(buildTabRow(clearedRows, opPane, TAB_WIDTH).line ?? '')).not.toContain(CEO_CROWN_BADGE);
      const clearedSidebar = layoutSpaceList(clearedRows, opPane, SIDEBAR_WIDTH, SIDEBAR_HEIGHT, undefined, 0);
      expect(clearedSidebar.lines[0]).not.toContain('\u001b[31m');
    } finally {
      await started.close();
      rmSync(root, { recursive: true, force: true });
    }
  }, PTY_TEST_TIMEOUT_MS);

  test('Case 2 (OP busy/working real PTY): real els status=working triggers mid-turn interrupt signal + crown badge on OP', async () => {
    const root = mkdtempSync(join(SOCKET_SAFE_TMP, 'els-ceo-c2-'));
    const started = await startElsServer({ stateRoot: root, stall: false, spawn: spawnRealPty });
    if ('exitCode' in started) throw new Error(started.message);
    const sock = elsSocketPath(root);
    try {
      const opPane = await spawnRealPtyPane(sock, root, 'OP', "printf '⠋ Thinking (esc to interrupt)\\n'; exec sleep 30");
      const resPane = await spawnRealPtyPane(sock, root, 'RES', "printf '❯ \\n'; exec sleep 30");
      expect(await waitForStatus(sock, opPane, 'working')).toBe('working');

      let nowMs = 1_700_000_000_000;
      const deliveries: CeoDeliveryPayload[] = [];
      const ctrl = createCeoBadgeFailoverController({
        request: (req) => requestEls(sock, req),
        resolvePane: (seat) => (seat === 'OP' ? opPane : resPane),
        deliverToSeat: (payload) => { deliveries.push(payload); return true; },
        now: () => nowMs,
      });

      const receipt = await ctrl.onCeoMessage({ id: 'ceo-busy-1', text: 'Priority interrupt check' });
      expect(receipt).toMatchObject({
        action: 'interrupt-op',
        mode: 'mid-turn-interrupt',
        targetSeat: 'OP',
        targetPane: opPane,
        badgePane: opPane,
        opState: 'working',
        slaVerdict: 'busy-op-interrupt',
        delivered: true,
      });
      expect(deliveries).toHaveLength(1);
      expect(deliveries[0]!.mode).toBe('mid-turn-interrupt');

      // Second message 65s later → oldest age tracks the first message (1m05s), count=2, red in sidebar.
      nowMs += 65_000;
      await ctrl.onCeoMessage({ id: 'ceo-busy-2', text: 'Follow-up' });
      const sla = await ctrl.evaluateSla();
      expect(sla).toMatchObject({
        opState: 'working',
        pendingCount: 2,
        oldestAgeMs: 65_000,
        red: true,
        seenSlaBreached: true,
        answerSlaBreached: false,
      });
      const ls = await requestEls(sock, { op: 'ls' });
      const rows = ctrl.applyToRows(withCommands(parsePaneRows(ls.message), ls.message));
      const sidebar = layoutSpaceList(rows, opPane, SIDEBAR_WIDTH, SIDEBAR_HEIGHT, undefined, sla.pendingCount, [], undefined, 'grouped', undefined, undefined, new Map(), false, undefined, new Map(), new Set(), sla.oldestAgeMs);
      expect(sidebar.lines[0]).toContain('\u001b[31m');
      expect(stripAnsi(sidebar.lines[0]!)).toContain('🔴 CEO waiting: 2 · 1m05s');
    } finally {
      await started.close();
      rmSync(root, { recursive: true, force: true });
    }
  }, PTY_TEST_TIMEOUT_MS);

  test('Case 3 (OP dead/exited real PTY): real els status=exited immediately fails over to live RES PTY and moves crown badge to RES', async () => {
    const root = mkdtempSync(join(SOCKET_SAFE_TMP, 'els-ceo-c3-'));
    const started = await startElsServer({ stateRoot: root, stall: false, spawn: spawnRealPty });
    if ('exitCode' in started) throw new Error(started.message);
    const sock = elsSocketPath(root);
    try {
      const opPane = await spawnRealPtyPane(sock, root, 'OP', 'exit 0');
      const resPane = await spawnRealPtyPane(sock, root, 'RES', "printf '❯ \\n'; exec sleep 30");
      expect(await waitForStatus(sock, opPane, 'exited')).toBe('exited');
      expect(await waitForStatus(sock, resPane, 'idle')).toBe('idle');

      let nowMs = 1_700_000_000_000;
      const deliveries: CeoDeliveryPayload[] = [];
      const audits: Array<{ event: string; data: Record<string, unknown> }> = [];
      const ctrl = createCeoBadgeFailoverController({
        request: (req) => requestEls(sock, req),
        resolvePane: (seat) => (seat === 'OP' ? opPane : resPane),
        deliverToSeat: (payload) => { deliveries.push(payload); return true; },
        now: () => nowMs,
        onAudit: (event, data) => { audits.push({ event, data }); },
      });

      const receipt = await ctrl.onCeoMessage({ id: 'ceo-failover-1', text: 'OP is down, handle urgently' });
      expect(receipt).toMatchObject({
        action: 'failover-res',
        mode: 'immediate-failover',
        targetSeat: 'RES',
        targetPane: resPane,
        badgePane: resPane,
        opState: 'exited',
        resState: 'idle',
        slaVerdict: 'op-unavailable-failover-res',
        delivered: true,
      });
      expect(deliveries).toHaveLength(1);
      expect(deliveries[0]).toMatchObject({ id: 'ceo-failover-1', targetSeat: 'RES', targetPane: resPane, mode: 'immediate-failover' });
      expect(audits[0]?.event).toBe('ceo-route');

      nowMs += 15_000;
      const ls = await requestEls(sock, { op: 'ls' });
      const rows = ctrl.applyToRows(withCommands(parsePaneRows(ls.message), ls.message));
      const tabRow = buildTabRow(rows, resPane, TAB_WIDTH);
      expect(stripAnsi(tabRow.line ?? '')).toContain(`RES ${CEO_CROWN_BADGE}`);
      expect(stripAnsi(tabRow.line ?? '')).not.toContain(`OP ${CEO_CROWN_BADGE}`);

      const snap = ctrl.snapshot();
      const sidebar = layoutSpaceList(rows, resPane, SIDEBAR_WIDTH, SIDEBAR_HEIGHT, undefined, snap.pendingCount, [], undefined, 'grouped', undefined, undefined, new Map(), false, undefined, new Map(), new Set(), snap.oldestAgeMs);
      expect(sidebar.lines[0]).toContain('\u001b[31m');
      expect(stripAnsi(sidebar.lines[0]!)).toContain('🔴 CEO waiting: 1 · 15s');

      // Fail-closed: if RES also dies, a new CEO message is NEVER silently dropped (stays stranded red).
      const deadResPane = await spawnRealPtyPane(sock, root, 'RES-DEAD', 'exit 0');
      expect(await waitForStatus(sock, deadResPane, 'exited')).toBe('exited');
      const bothDeadCtrl = createCeoBadgeFailoverController({
        request: (req) => requestEls(sock, req),
        resolvePane: (seat) => (seat === 'OP' ? opPane : deadResPane),
        deliverToSeat: () => true,
        now: () => nowMs,
      });
      const stranded = await bothDeadCtrl.onCeoMessage({ id: 'ceo-both-dead', text: 'Anyone alive?' });
      expect(stranded).toMatchObject({
        action: 'alert-no-live-target',
        mode: 'stranded-red',
        targetSeat: null,
        opState: 'exited',
        resState: 'exited',
        slaVerdict: 'both-unavailable-red-alert',
        delivered: false,
      });
      expect(bothDeadCtrl.snapshot()).toMatchObject({ pendingCount: 1, red: true });
    } finally {
      await started.close();
      rmSync(root, { recursive: true, force: true });
    }
  }, PTY_TEST_TIMEOUT_MS);

  test('Mid-flight OP PTY death detected by evaluateSla via real els status triggers immediate RES failover before 5m timeout', async () => {
    const root = mkdtempSync(join(SOCKET_SAFE_TMP, 'els-ceo-mid-'));
    const started = await startElsServer({ stateRoot: root, stall: false, spawn: spawnRealPty });
    if ('exitCode' in started) throw new Error(started.message);
    const sock = elsSocketPath(root);
    try {
      const opPane = await spawnRealPtyPane(sock, root, 'OP', "printf '❯ \\n'; exec sleep 30");
      const resPane = await spawnRealPtyPane(sock, root, 'RES', "printf '❯ \\n'; exec sleep 30");
      expect(await waitForStatus(sock, opPane, 'idle')).toBe('idle');
      expect(await waitForStatus(sock, resPane, 'idle')).toBe('idle');

      let nowMs = 1_700_000_000_000;
      const deliveries: CeoDeliveryPayload[] = [];
      const ctrl = createCeoBadgeFailoverController({
        request: (req) => requestEls(sock, req),
        resolvePane: (seat) => (seat === 'OP' ? opPane : resPane),
        deliverToSeat: (payload) => { deliveries.push(payload); return true; },
        now: () => nowMs,
      });

      const initial = await ctrl.onCeoMessage({ id: 'ceo-mid-1', text: 'Check landing train' });
      expect(initial.targetSeat).toBe('OP');

      // OP pane closes / dies 10s later (well before the 5-min answer SLA).
      const closeRes = await requestEls(sock, { op: 'close', pane: opPane, confirmed: true });
      expect(closeRes.exitCode).toBe(0);
      nowMs += 10_000;
      const sla = await ctrl.evaluateSla();
      expect(sla.opState).toBe('missing');
      expect(sla.answerSlaBreached).toBe(false);
      expect(sla.failedOverIds).toEqual(['ceo-mid-1']);
      expect(sla.badgeSeat).toBe('RES');
      expect(sla.badgePane).toBe(resPane);
      expect(deliveries.at(-1)).toMatchObject({ id: 'ceo-mid-1', targetSeat: 'RES', targetPane: resPane, mode: 'immediate-failover' });
    } finally {
      await started.close();
      rmSync(root, { recursive: true, force: true });
    }
  }, PTY_TEST_TIMEOUT_MS);
});
