// SUPER-ELAN-MAIL-WAKE (OP 12-09 20:5x · mail #346913 to TC stored only — «받는 쪽 패널이 자동 깨우기 대상이 아님»): the TC · UX · MK
// addresses belong to the super Elans now — a mail resolves to the loop table (cron) and touches the agent's wake.signal (the
// needs-thought flag its condition trigger watches) · a non-loop address touches nothing.
import { afterEach, expect, test } from 'bun:test';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loopAgentIdOf, resolveWake, touchAgentWakeSignal, wakeRecipient } from './msg-wake.js';

const roots: string[] = [];
afterEach(() => { for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true }); });
const NOW = Date.parse('2026-12-09T12:00:00.000Z');

test('TC · UX · MK are owned by the super Elans (agent.yaml identity.address) · OP is not a loop agent address', () => {
  expect(['TC', 'ux', 'seat:MK', 'OP'].map(loopAgentIdOf)).toEqual(['tc-super-agent', 'ux-super-agent', 'mk-super-agent', null]);
});

test('a mail to TC touches tc-super-agent\'s wake.signal once · the post itself is untouched', async () => {
  const root = mkdtempSync(join(tmpdir(), 'mail-wake-super-')); roots.push(root);
  const touched: string[] = [];
  const r = await wakeRecipient('TC', 346913, { from: 'OP' }, { stateRoot: root, now: () => NOW, touchWakeSignal: (id, sr, ms) => { touched.push(id); touchAgentWakeSignal(id, sr, ms); } });
  expect([r.agentSignal, touched]).toEqual(['wake-signal:tc-super-agent', ['tc-super-agent']]);
  const f = join(root, 'loop-agents', 'tc-super-agent', 'wake.signal');
  expect(existsSync(f) && readFileSync(f, 'utf8')).toBe('2026-12-09T12:00:00.000Z mail\n');
});

test('a failed touch only says so (the pane route and the next tick still read the mail) · a reply or a self mail touches nothing', async () => {
  const fail = await wakeRecipient('UX', 1, { from: 'OP' }, { now: () => NOW, touchWakeSignal: () => { throw new Error('disk full'); } });
  expect(fail.agentSignal).toBe('wake-signal-failed:ux-super-agent:disk full');
  const touched: string[] = [];
  const reply = await wakeRecipient('MK', 2, { from: 'OP', kind: 'reply' }, { now: () => NOW, touchWakeSignal: id => { touched.push(id); } });
  const self = await wakeRecipient('MK', 3, { from: 'MK' }, { now: () => NOW, touchWakeSignal: id => { touched.push(id); } });
  expect([reply.result, self.result, touched]).toEqual(['skipped-reply', 'skipped-self', []]);
});

// #48597: the shipped GATE-DESK table route wins before pane discovery; it still touches the declared agent's signal.
test('GATE-DESK uses its declared loop-table route, even when a live pane exists', async () => {
  expect(loopAgentIdOf('GATE-DESK')).toBe('gate-desk');
  const noCensus = { listHerdrPanes: () => null, readRegistry: () => ({ status: 'absent' as const }) };
  expect(resolveWake('GATE-DESK', noCensus)).toEqual({ wake: 'cron', source: 'loop-table' });
  const pane = { ...noCensus, listHerdrPanes: () => [{ paneId: 'w1:p1', title: 'eln | GATE-DESK', cwd: '/x/seats/GATE-DESK', status: 'idle' }] };
  expect(resolveWake('GATE-DESK', pane)).toEqual({ wake: 'cron', source: 'loop-table' });
  const touched: string[] = [];
  const r = await wakeRecipient('GATE-DESK', 351329, { from: 'OP' }, { ...noCensus, now: () => NOW, touchWakeSignal: id => { touched.push(id); } });
  expect([r.wake, r.result, r.agentSignal, touched]).toEqual(['cron', 'wake-deferred', 'wake-signal:gate-desk', ['gate-desk']]);
});

// Preserve the original fallback contract using an address not already claimed by the shipped loop table.
test('an agent declaration resolves without a census; a live pane wins over that fallback', () => {
  const noCensus = { listHerdrPanes: () => null, readRegistry: () => ({ status: 'absent' as const }),
    loopAgentOf: (address: string) => address === 'SIM-DESK' ? 'sim-desk' : null };
  expect(resolveWake('SIM-DESK', noCensus)).toEqual({ wake: 'cron', target: 'sim-desk', source: 'loop-agent' });
  expect(resolveWake('NOBODY-HERE', noCensus)).toMatchObject({ wake: 'none', source: 'unresolved' });
  const pane = { ...noCensus, listHerdrPanes: () => [{ paneId: 'w1:p1', title: 'eln | SIM-DESK', cwd: '/x/seats/SIM-DESK', status: 'idle' }] };
  expect(resolveWake('SIM-DESK', pane)).toMatchObject({ wake: 'herdr', target: 'w1:p1', source: 'herdr.pane' });
});
