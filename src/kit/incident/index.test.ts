import { expect, test } from 'bun:test';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DecisionLedger } from '../../decisions/decision-ledger.js';
import { moveCase, noteCase } from '../case-ledger/index.js';
import { liveIncidentIo } from './live.js';
import { signalHeldIncident } from './signal-fixture.js';
import { loadIncidentPolicy, raise, readIncidents, resolve, tick, type IncidentNotice } from './index.js';

test('incident delivery can run while a different producer acquires the ledger', () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'incident-delivery-'));
  try {
    const policy = loadIncidentPolicy().policy!;
    let lockDuringDelivery = true;
    raise({ stateRoot, policy, notify: () => {
      lockDuringDelivery = existsSync(join(stateRoot, 'incidents', 'incident.lock'));
    } }, { key: 'delivery-test', by: 'DSP', detail: 'test' }, new Date());
    expect(lockDuringDelivery).toBe(false);
  } finally { rmSync(stateRoot, { recursive: true, force: true }); }
});

test('SIGTERM during incident delivery leaves no incident lock', async () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'incident-signal-'));
  const child = Bun.spawn([process.execPath, '-e', `
    import { loadIncidentPolicy, raise } from './src/kit/incident/index.ts';
    raise({ stateRoot: process.argv[1], policy: loadIncidentPolicy().policy, notify() {
      process.kill(process.pid, 'SIGTERM');
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 1000);
    } }, { key: 'signal-test', by: 'DSP', detail: 'test' }, new Date());
  `, stateRoot], { stdout: 'ignore', stderr: 'inherit' });
  try {
    expect(await child.exited).toBe(143);
    expect(existsSync(join(stateRoot, 'incidents', 'incident.lock'))).toBe(false);
  } finally { rmSync(stateRoot, { recursive: true, force: true }); }
});

test('a producer reclaims the lock after watchdog termination of a blocked child', async () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'incident-held-signal-'));
  try {
    expect(await signalHeldIncident(stateRoot)).toEqual({ held: true, exit: 137, lockAbsent: false });
    const policy = loadIncidentPolicy().policy!;
    const recovered = raise({ stateRoot, policy: { ...policy, lockStaleEmptyMs: null } },
      { key: 'recovered', by: 'DSP', detail: 'test' }, new Date());
    expect(recovered.outcome).toBe('opened');
    expect(existsSync(join(stateRoot, 'incidents', 'incident.lock'))).toBe(false);
  } finally { rmSync(stateRoot, { recursive: true, force: true }); }
});

test('a later tick retries both notices after delivery fails', () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'incident-retry-'));
  try {
    const policy = loadIncidentPolicy().policy!;
    const now = new Date('2026-12-14T00:00:00Z');
    const later = new Date(now.getTime() + Math.max(...Object.values(policy.clockMin)) * 60_000);
    const io = { stateRoot, policy };
    for (const key of ['first', 'second']) raise(io, { key, owner: 'DSP', by: 'DSP', detail: key }, now);
    try { tick({ ...io, notify: () => { throw new Error('offline'); } }, later); } catch { /* older sender propagates */ }
    const sent: string[] = [];
    const online = { ...io, notify: (n: IncidentNotice) => { sent.push(n.dedupeKey); } };
    tick(online, later);
    tick(online, later);
    expect(sent).toEqual(['incident:first:2026-12-14T00:00:00.000Z:1', 'incident:second:2026-12-14T00:00:00.000Z:1']);
  } finally { rmSync(stateRoot, { recursive: true, force: true }); }
});


test('resolving a failed action notice cancels it durably', () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'incident-resolve-notice-'));
  try {
    const policy = loadIncidentPolicy().policy!;
    const now = new Date('2026-12-14T00:00:00Z');
    const io = { stateRoot, policy, notify: () => false as const };
    raise(io, { key: 'fixed', by: 'DSP', detail: 'test', actionRequired: true }, now);
    expect(readIncidents(io)[0]?.meta.pendingNotices).toHaveLength(1);
    resolve(io, 'fixed', { by: 'DSP', why: 'fixed' }, now);
    const retry = tick({ ...io, notify: () => {} }, now);
    expect(retry.notices).toEqual([]);
    expect(readIncidents(io)[0]?.meta.pendingNotices).toEqual([]);
  } finally { rmSync(stateRoot, { recursive: true, force: true }); }
});

test('legacy pending notices only retry for the current unresolved episode and step', () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'incident-legacy-notice-'));
  try {
    const policy = loadIncidentPolicy().policy!;
    const now = new Date('2026-12-14T00:00:00Z');
    const later = new Date(now.getTime() + Math.max(...Object.values(policy.clockMin)) * 60_000);
    const io = { stateRoot, policy, notify: () => false as const };
    const old = raise(io, { key: 'reopened', by: 'DSP', detail: 'test' }, now).notices[0]!;
    raise(io, { key: 'closed', by: 'DSP', detail: 'test' }, now);
    for (const key of ['reopened', 'closed']) {
      moveCase(stateRoot, policy.domain, key, 'resolved', { by: 'DSP', why: 'legacy resolution' }, now);
    }
    const fresh = raise(io, { key: 'reopened', by: 'DSP', detail: 'test' }, later).notices[0]!;
    noteCase(stateRoot, policy.domain, 'reopened', { by: 'DSP', why: 'legacy pending data', meta: {
      pendingNotices: [old, { ...fresh, dedupeKey: 'incident:reopened:2026-12-14T04:00:00.000Z:1' }, fresh],
    } }, later);
    const retry = tick({ ...io, notify: () => {} }, later);
    expect(retry.notices.map(n => n.dedupeKey)).toEqual(['incident:reopened:2026-12-14T04:00:00.000Z:0']);
  } finally { rmSync(stateRoot, { recursive: true, force: true }); }
});

test('a retried incident card is accepted once by decisions raise', () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'incident-card-retry-'));
  const savedEnv = { PATH: process.env.PATH, ELANOUS_SEAT: process.env.ELANOUS_SEAT };
  try {
    const policy = loadIncidentPolicy().policy!;
    const now = new Date('2026-12-14T00:00:00Z');
    const later = new Date(now.getTime() + Math.max(...Object.values(policy.clockMin)) * 60_000);
    const io = { stateRoot, policy };
    raise(io, { key: 'crown-test', owner: 'OP', coordinator: 'OP', by: 'DSP', detail: '처리 기한 경과' }, now);
    const first = tick({ ...io, notify: () => false }, later);
    expect(first.carded).toEqual(['crown-test→CROWN']);
    expect(readIncidents(io)[0]?.meta.pendingNotices).toHaveLength(1);
    // Replace only executable discovery. The child parses the live arguments and writes through the real decisions CLI.
    writeFileSync(join(stateRoot, 'elanous'), `#!/usr/bin/env bun
import { Command } from ${JSON.stringify(import.meta.resolve('commander'))};
import { registerDecisionsCommands } from ${JSON.stringify(import.meta.resolve('../../cli/decisions-cli.ts'))};
import { setElanousConfigDir } from ${JSON.stringify(import.meta.resolve('../../elanous-config-dir.ts'))};
const [flag, stateDir, ...args] = process.argv.slice(2);
if (flag !== '--config-dir' || stateDir !== ${JSON.stringify(stateRoot)}) throw new Error('expected isolated config');
setElanousConfigDir(stateDir);
const cli = new Command();
registerDecisionsCommands(cli, { stateDir, resolveVersion: () => ({ released: null, dev: null, codename: null }) });
await cli.parseAsync(args, { from: 'user' });
`, { mode: 0o700 });
    process.env.PATH = [stateRoot, join(process.execPath, '..'), savedEnv.PATH].join(':');
    delete process.env.ELANOUS_SEAT;
    const online = liveIncidentIo(stateRoot, () => false)!;
    expect(tick(online, later).notices).toHaveLength(1);
    expect(readIncidents(io)[0]?.meta.pendingNotices).toEqual([]);
    expect(tick(online, later).notices).toEqual([]);
    const cards = new DecisionLedger({ stateDir: stateRoot }).list({ status: 'all' });
    expect(cards).toHaveLength(1);
    expect(cards[0]?.options.map(o => o.key)).toEqual(['a', 'b', 'c']);
    expect(cards[0]?.refs).toContain('incident:crown-test:2026-12-14T00:00:00.000Z:3');
  } finally {
    for (const [key, value] of Object.entries(savedEnv)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    rmSync(stateRoot, { recursive: true, force: true });
  }
});
