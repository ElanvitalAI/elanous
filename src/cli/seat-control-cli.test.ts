import { expect, test } from 'bun:test';
import { runSeatControl, runSeatProvider, runSeatProviderBatch, SEAT_STOP_OWNER_WINDOW_MS } from './seat-control-cli.js';
import { createSeatModelDriver } from '../tui/seat-model-port.js';

test('seat control uses one live local TUI and a transport-derived sender', async () => {
  const calls: unknown[] = [];
  const deps = { sender: () => 'OP', rows: () => [{ id: 'tui:123', kind: 'tui', seat: 'TC', alive: true }],
    send: async (...args: unknown[]) => { calls.push(args); return { status: 'success' as const, reason: 'waiting' }; } };
  expect(await runSeatControl('TC', 'migrate', deps)).toEqual({ status: 'success', reason: 'waiting' });
  expect(calls).toEqual([['tui:123', 'seat-stop', { mode: 'migrate', sender: 'OP' }, { timeoutMs: SEAT_STOP_OWNER_WINDOW_MS }]]);
});

test('unknown sender, unauthorized caller, invalid mode and ambiguous targets never send', async () => {
  let calls = 0;
  const rows = () => [{ id: 'tui:1', kind: 'tui', seat: 'TC', alive: true }];
  const send = async () => { calls++; return { status: 'success' as const }; };
  expect(await runSeatControl('TC', 'quit', { sender: () => null, rows, send })).toEqual({ status: 'denied', reason: 'sender-unavailable' });
  expect(await runSeatControl('TC', 'quit', { sender: () => 'OTHER', rows, send })).toEqual({ status: 'denied', reason: 'seat-control-not-authorized' });
  expect(await runSeatControl('TC', 'restart', { sender: () => 'OP', rows, send })).toEqual({ status: 'denied', reason: 'invalid-mode' });
  expect(await runSeatControl('TC', 'force', { sender: () => 'OP', rows: () => [...rows(), ...rows()], send })).toEqual({ status: 'denied', reason: 'ambiguous-seat' });
  expect(calls).toBe(0);
});

test('a pinned migration rejects each changed ledger identity before seat-stop', async () => {
  const expected = { id: 'tui:10', ownerPid: 10, sessionId: 'session-a', workdir: '/seats/TC' };
  let calls = 0;
  for (const changed of [
    { id: 'tui:20' }, { ownerPid: 20 }, { sessionId: 'session-b' }, { workdir: '/other' },
  ]) {
    const result = await runSeatControl('TC', 'migrate', {
      sender: () => 'OP', rows: () => [{ ...expected, ...changed, kind: 'tui', alive: true, seat: 'TC' }],
      send: async () => { calls++; return { status: 'success' as const }; },
    }, expected);
    expect(result).toEqual({ status: 'denied', reason: 'target-changed' });
  }
  expect(calls).toBe(0);
});

test('a live TUI whose build predates seat control (no seat on its row) is named, not «not running» — and nothing is sent (RES #100614)', async () => {
  let calls = 0;
  const send = async () => { calls++; return { status: 'success' as const }; };
  const rows = () => [{ id: 'tui:53576', kind: 'tui', seat: 'JUD-B', alive: false, ownerPid: 53576 }, { id: 'tui:51820', kind: 'tui', alive: true, ownerPid: 51820 }];
  const seatOfPid = (pid: number) => pid === 51820 ? 'JUD-B' : undefined;
  expect(await runSeatControl('JUD-B', 'migrate', { sender: () => 'OP', rows, send, seatOfPid })).toEqual({ status: 'unknown-pty', reason: 'seat-build-predates-control',
    policy: 'restart JUD-B: its TUI (tui:51820, pid 51820) runs a build from before seat control and cannot take migrate' });
  expect(await runSeatControl('JUD-B', 'migrate', { sender: () => 'OP', rows, send, seatOfPid: () => 'OTHER' })).toEqual({ status: 'unknown-pty', reason: 'seat-not-running' });
  expect(calls).toBe(0);
});

test('seat-stop passes the owner-pickup window (RFC 30s pending contract) to send — the 2s default misclassifies live TUIs as owner-unreachable (#133752)', async () => {
  let sentOptions: unknown = undefined;
  const deps = {
    sender: () => 'OP',
    rows: () => [{ id: 'tui:485', kind: 'tui', seat: 'TC', alive: true }],
    send: async (_id: unknown, _action: unknown, _payload: unknown, options?: unknown) => { sentOptions = options; return { status: 'success' as const, reason: 'waiting' }; },
  };
  expect(await runSeatControl('TC', 'migrate', deps)).toEqual({ status: 'success', reason: 'waiting' });
  const timeoutMs = (sentOptions as { timeoutMs?: number } | undefined)?.timeoutMs;
  expect(typeof timeoutMs).toBe('number');
  expect(timeoutMs!).toBeGreaterThanOrEqual(25_000);  // 출처: #133752 — 창 하한 = RFC 30s − 5s 여유
  expect(timeoutMs!).toBeLessThanOrEqual(30_000);  // 출처: #133752 — RFC PTY_CONTROL_STALE_MS 상한
});

test('seat provider targets one live session, stores authenticated sender outside payload, and allows GUARDIAN/OP/CLAUDE-OP only', async () => {
  const calls: unknown[] = [];
  for (const caller of ['GUARDIAN', 'OP', 'CLAUDE-OP']) {
    const result = await runSeatProvider('TC', 'openrouter', 'mock-model-a', {
      sender: () => caller,
      rows: () => [{ id: 'tui:123', kind: 'tui', seat: 'TC', alive: true, sessionId: 's1', ownerPid: 123, workdir: '/seats/TC' }],
      send: async (...args: unknown[]) => { calls.push(args); return { status: 'success' as const, reason: 'applied-next-turn' }; },
    });
    expect(result).toEqual({ status: 'success', reason: 'applied-next-turn' });
  }
  expect(calls).toHaveLength(3);
  expect(calls[0]).toEqual(['tui:123', 'seat-model', { targetSeat: 'TC', expectedSessionId: 's1', provider: 'openrouter', model: 'mock-model-a' }, { timeoutMs: SEAT_STOP_OWNER_WINDOW_MS, requesterSeat: 'GUARDIAN' }]);
});

test('seat provider denies spoofed/unauthorized senders, invalid models, missing sessions and ambiguous tabs before sending', async () => {
  let calls = 0;
  const send = async () => { calls++; return { status: 'success' as const }; };
  const live = { id: 'tui:1', kind: 'tui', seat: 'TC', alive: true, sessionId: 's1' };
  expect(await runSeatProvider('TC', 'openrouter', undefined, { sender: () => 'HAND-03', rows: () => [live], send })).toEqual({ status: 'denied', reason: 'seat-provider-control-not-authorized' });
  expect(await runSeatProvider('TC', 'openrouter', undefined, { sender: () => 'RES-INFRA', rows: () => [live], send })).toEqual({ status: 'denied', reason: 'seat-provider-control-not-authorized' });
  expect(await runSeatProvider('TC', 'openrouter', undefined, { sender: () => null, rows: () => [live], send })).toEqual({ status: 'denied', reason: 'sender-unavailable' });
  expect(await runSeatProvider('TC', 'not-a-provider', undefined, { sender: () => 'GUARDIAN', rows: () => [live], send })).toEqual({ status: 'denied', reason: 'invalid-provider-or-model' });
  expect(await runSeatProvider('TC', 'openrouter', undefined, { sender: () => 'GUARDIAN', rows: () => [{ ...live, sessionId: '' }], send })).toEqual({ status: 'denied', reason: 'seat-session-unavailable' });
  expect(await runSeatProvider('TC', 'openrouter', undefined, { sender: () => 'GUARDIAN', rows: () => [live, { ...live, id: 'tui:2' }], send })).toEqual({ status: 'denied', reason: 'ambiguous-seat' });
  expect(calls).toBe(0);
});

test('isolated 20-tab universe: switches 20 live HAND tabs within 5 min without restart, defers busy turns to boundary, and refuses forged senders', async () => {
  const startedAt = Date.now();
  const tabs = Array.from({ length: 20 }, (_, index) => {
    const seat = `HAND-${String(index + 1).padStart(2, '0')}`;
    const state = { seat, id: `tui:${index + 1}`, sessionId: `session-${index + 1}`, busy: index % 2 === 1, active: 'grok/mock-initial', restarts: 0 };
    const driver = createSeatModelDriver({
      busy: () => state.busy,
      apply: async (req) => { state.active = `${req.provider}/${req.model ?? req.provider}`; return 'applied-next-turn'; },
    });
    return { state, driver };
  });
  const byId = new Map(tabs.map((t) => [t.state.id, t]));
  let manifestReads = 0;
  const rows = () => { manifestReads += 1; return tabs.map((t) => ({ id: t.state.id, kind: 'tui', seat: t.state.seat, alive: true, sessionId: t.state.sessionId })); };
  const send = async (id: string, _action: 'seat-model', payload: { targetSeat: string; expectedSessionId: string; provider: string; model?: string }, options: { timeoutMs: number; requesterSeat: string }) => {
    expect('sender' in (payload as object)).toBe(false);
    expect(options.requesterSeat).toBe('GUARDIAN');
    const tab = byId.get(id)!;
    const outcome = await tab.driver.request({ requestId: `req-${tab.state.seat}`, provider: payload.provider, ...(payload.model ? { model: payload.model } : {}) });
    return outcome === 'applied-next-turn' || outcome === 'deferred-until-turn-boundary'
      ? { status: 'success' as const, reason: outcome }
      : { status: 'denied' as const, reason: outcome };
  };

  // Forged sender fails closed with explicit reason before reading rows or reaching any tab.
  expect(await runSeatProviderBatch('openrouter', 'mock-forged', { sender: () => 'HAND-03', rows, send }))
    .toEqual({ status: 'denied', reason: 'seat-provider-control-not-authorized', results: [] });
  expect(await runSeatProviderBatch('openrouter', 'mock-forged', { sender: () => null, rows, send }))
    .toEqual({ status: 'denied', reason: 'sender-unavailable', results: [] });
  expect(await runSeatProviderBatch('openrouter', 'mock-forged', { sender: () => 'GUARDIAN', rows: () => [], send }))
    .toEqual({ status: 'denied', reason: 'no-live-hands', results: [] });
  expect(manifestReads).toBe(0);
  expect(tabs.every((t) => t.state.active === 'grok/mock-initial')).toBe(true);

  // Authorized GUARDIAN switches all 20 tabs concurrently from a single manifest snapshot.
  const batch = await runSeatProviderBatch('openrouter', 'mock-switched', { sender: () => 'GUARDIAN', rows, send });
  expect(manifestReads).toBe(1);
  expect(batch.status).toBe('success');
  expect(batch.results).toHaveLength(20);
  // Idle tabs (even index) applied immediately; busy tabs (odd index) kept their in-flight model until turn boundary.
  expect(tabs.filter((_, i) => i % 2 === 0).every((t) => t.state.active === 'openrouter/mock-switched')).toBe(true);
  expect(tabs.filter((_, i) => i % 2 === 1).every((t) => t.state.active === 'grok/mock-initial')).toBe(true);
  expect(batch.results.filter((_, i) => i % 2 === 1).every((r) => r.result.reason === 'deferred-until-turn-boundary')).toBe(true);

  // Complete in-flight turns -> every busy tab switches at its turn boundary without restart.
  for (const tab of tabs) {
    if (tab.state.busy) {
      tab.state.busy = false;
      expect(await tab.driver.turnEnded()).toBe('applied-next-turn');
    }
  }
  const elapsedMs = Date.now() - startedAt;
  expect(tabs.every((t) => t.state.active === 'openrouter/mock-switched' && t.state.restarts === 0)).toBe(true);
  expect(elapsedMs).toBeLessThan(5 * 60_000); // 출처: #41492 SEAT-PROVIDER-EXTERNAL-CONTROL done-when (20탭 5분 안)
});
