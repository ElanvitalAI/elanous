// REMOTE-HAND-HQ-LEDGER-VIEW (0.4.3 P0 · 대표 12-01) — a remote hand reopened on its host left HQ's registry row on its dead pane
// (local reconcile never rebinds a remote row): the wake heals a consented row to the seat's ONE live pane on that host.
// Synthetic remote els answers (no ssh). Expected values are literals.
import { afterEach, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { requestEls } from '../els/client.js';
import { registerSeatPaneAddress, resolveWake, wakeRecipient } from './msg-wake.js';

const SOCKET_SAFE_TMP = tmpdir().length > 40 ? '/tmp' : tmpdir();
const cleanup: (() => void)[] = [];
afterEach(() => { for (const fn of cleanup.splice(0).reverse()) fn(); });

test('REMOTE-HAND-HQ-LEDGER-VIEW: a remote hand reopened on its host — the stale row heals to the seat\'s one live pane', async () => {
  const remoteHost = 'remote-els.invalid';
  const root = mkdtempSync(join(SOCKET_SAFE_TMP, 'elswake-'));
  cleanup.push(() => rmSync(root, { recursive: true, force: true }));
  const calls: { op: string; pane?: string }[] = [];
  const deps = { seatStateRoot: join(root, 'seats'), stateRoot: root, live: true,
    elsRequestForHost: async (_host: string, request: Parameters<typeof requestEls>[1]) => {
      calls.push({ op: request.op, ...('pane' in request && typeof request.pane === 'string' ? { pane: request.pane } : {}) });
      return { exitCode: 0, message: request.op === 'ls'
        ? JSON.stringify({ panes: [{ address: 'w1/t2/p9', pane: 'p9', seat: 'CX6' }, { address: 'w1/t3/p8', pane: 'p8', seat: 'CX7' }] })
        : request.op === 'status' ? JSON.stringify({ state: 'idle', inputEmpty: true }) : 'els send: turn started' };
    } };
  registerSeatPaneAddress({ address: 'CX6', paneId: 'els:w1/t1/p1', kind: 'els', host: remoteHost, enableWake: true }, deps);
  expect((await wakeRecipient('CX6', 16, { from: 'OP' }, deps)).result).toBe('injected');
  expect(calls).toEqual([{ op: 'ls' }, { op: 'status', pane: 'p9' }, { op: 'send-verified', pane: 'p9' }]);
  expect(resolveWake('CX6', deps)).toMatchObject({ wake: 'els', host: remoteHost, target: 'els:w1/t2/p9', optIn: true });
});

test('REMOTE-HAND-HQ-LEDGER-VIEW: no heal when the seat has two live panes on the host', async () => {
  const remoteHost = 'remote-els.invalid';
  const root = mkdtempSync(join(SOCKET_SAFE_TMP, 'elswake-'));
  cleanup.push(() => rmSync(root, { recursive: true, force: true }));
  const panes = [{ address: 'w1/t2/p9', pane: 'p9', seat: 'CX8' }, { address: 'w1/t4/p7', pane: 'p7', seat: 'CX8' }];
  const deps = { seatStateRoot: join(root, 'seats'), stateRoot: root, live: true,
    elsRequestForHost: async (_host: string, request: Parameters<typeof requestEls>[1]) => ({ exitCode: 0, message: request.op === 'ls'
      ? JSON.stringify({ panes }) : JSON.stringify({ state: 'idle', inputEmpty: true }) }) };
  registerSeatPaneAddress({ address: 'CX8', paneId: 'els:w1/t1/p1', kind: 'els', host: remoteHost, enableWake: true }, deps);
  const two = await wakeRecipient('CX8', 17, { from: 'OP' }, deps);
  expect([two.result, two.reason]).toEqual(['busy', 'els-pane-not-found-or-ambiguous']);
  expect(resolveWake('CX8', deps)).toMatchObject({ target: 'els:w1/t1/p1' });
});
