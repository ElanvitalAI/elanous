import { expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DecisionLedger } from '../../decisions/decision-ledger.js';
import { moveCase, noteCase } from '../case-ledger/index.js';
import { liveIncidentIo } from './live.js';
import { signalHeldIncident } from './signal-fixture.js';
import { autoResolveSweep, loadIncidentPolicy, raise, readIncidents, resolve, tick, type IncidentNotice } from './index.js';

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
    raise(io, { key: 'crown-test', owner: 'OP', coordinator: 'OP', by: 'DSP', detail: '고객 환불 결정 필요' }, now);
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

test('old undelivered cards take turns and leave room for other incidents to climb', () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'incident-card-turn-'));
  try {
    const base = loadIncidentPolicy().policy!;
    const policy = { ...base, flood: { ...base.flood, openPerDetectorMax: 100, crownPerDetectorH: 100 } };
    const io = { stateRoot, policy };
    const step = Math.max(...Object.values(policy.clockMin)) * 60_000 + 1;
    let at = Date.parse('2026-12-14T00:00:00Z');
    const stuck = Array.from({ length: 10 }, (_, i) => `stuck-${i}`);
    for (const key of stuck) raise(io, { key, owner: 'DSP', by: 'RUN-DOCTOR', detail: key }, new Date(at));
    const offline = { ...io, notify: (n: IncidentNotice) => { if (n.kind === 'card') return false as const; } };
    for (let i = 0; i < 4; i++) tick(offline, new Date(at += step));
    expect(readIncidents(io).filter(i => i.meta.pendingNotices?.some(n => n.kind === 'card'))).toHaveLength(10);

    raise(io, { key: 'new-one', owner: 'DSP', by: 'RUN-DOCTOR', detail: 'new' }, new Date(at));
    const cards: string[] = [];
    const busy = { ...io, notify: (n: IncidentNotice) => { if (n.kind === 'card') { cards.push(n.key); return false as const; } } };
    const first = tick(busy, new Date(at += step));
    expect(cards).toHaveLength(policy.flood.cardRetryPerTick);
    expect(first.climbed.some(l => l.startsWith('new-one'))).toBe(true);
    const firstTried = [...cards];
    // ten more ticks, ten minutes apart like the organs' own clock, with more undelivered mails than one tick sends: every card gets its try
    cards.length = 0;
    for (let i = 0; i < 10; i++) raise({ ...io, notify: () => false }, { key: `mail-${i}`, owner: 'DSP', by: 'RUN-DOCTOR', detail: 'mail' }, new Date(at));
    const down = { ...io, notify: (n: IncidentNotice) => { if (n.kind === 'card') cards.push(n.key); return false as const; } };
    for (let i = 0; i < 10; i++) tick(down, new Date(at += 600_000));
    expect(new Set([...cards, ...firstTried].filter(k => k.startsWith('stuck-'))).size).toBe(10);
    expect(cards.length).toBeLessThanOrEqual(10 * (policy.flood.cardRetryPerTick + 1));
  } finally { rmSync(stateRoot, { recursive: true, force: true }); }
});

test('a card is sent only while it is still true and only for what the CEO decides · the rest goes back to its owner once', () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'incident-card-true-'));
  try {
    const policy = loadIncidentPolicy().policy!;
    const day = 24 * 3_600_000; const t0 = Date.parse('2026-12-14T00:00:00Z'); let at = t0;
    const plain = { stateRoot, policy, notify: (n: IncidentNotice) => { if (n.kind === 'card') return false as const; } };
    // the state of 12-22: four old incidents each hold an undelivered CEO card
    raise(plain, { key: 'loop-stalled:dsp', owner: 'RUN-DOCTOR', by: 'RUN-DOCTOR', detail: 'dsp main tick stalled' }, new Date(at));
    raise(plain, { key: 'blocked-hands:OP', owner: 'OP', by: 'DSP', detail: 'two hands wait' }, new Date(at));
    raise(plain, { key: 'desk-stuck', owner: 'GATE-DESK', by: 'AUD', detail: 'no check started' }, new Date(at));
    raise(plain, { key: 'vm-cost', owner: 'GUARDIAN', by: 'COS', detail: 'the monthly budget is used up: more money is needed' }, new Date(at));
    const step = Math.max(...Object.values(policy.clockMin)) * 60_000 + 1;
    for (let i = 0; i < 4; i++) tick(plain, new Date(at += step));
    const open = () => Object.fromEntries(readIncidents(plain).map(i => [i.key, i]));
    expect(Object.values(open()).filter(i => i.meta.pendingNotices?.some(n => n.kind === 'card'))).toHaveLength(4);

    at = t0 + 2 * day;
    mkdirSync(join(stateRoot, 'loop-agents', 'dsp'), { recursive: true });
    writeFileSync(join(stateRoot, 'loop-agents', 'dsp', 'last-tick.json'), JSON.stringify({ at: new Date(at - 60_000).toISOString() }));
    const ticks = (from: number, everyMs: number) => writeFileSync(join(stateRoot, 'loop-agents', 'dsp', 'state.json'), JSON.stringify({ kpiHistory: Array.from({ length: 12 }, (_, i) => ({ at: new Date(from + i * everyMs).toISOString(), v: 1 })) }));
    ticks(at - 24 * 3_600_000, 600_000); // the detector stopped a day ago: its silence closes nothing
    const cards: string[] = []; const mails: string[] = [];
    const live = liveIncidentIo(stateRoot, (_key, to, body) => { mails.push(`${to} ${body}`); return 1; }, { card: n => { cards.push(n.key); }, intake: false, now: () => new Date(at) })!;
    expect(autoResolveSweep(live, new Date(at), { dryRun: true }).resolved.map(r => r.key)).toEqual(['loop-stalled:dsp']);
    ticks(at - 6_600_000, 600_000); // it was away for 22 hours and came back: still nothing
    expect(autoResolveSweep(live, new Date(at), { dryRun: true }).resolved.map(r => r.key)).toEqual(['loop-stalled:dsp']);
    ticks(at - 22 * 3_600_000, 7_200_000);
    tick(live, new Date(at));
    expect(open()['loop-stalled:dsp']?.state).toBe('resolved');
    expect(open()['blocked-hands:OP']?.state).toBe('resolved');
    expect(cards).toEqual(['vm-cost']);
    expect(mails.filter(m => m.startsWith('GATE-DESK [사건 desk-stuck'))).toHaveLength(1);
    expect(open()['desk-stuck']).toMatchObject({ state: 'escalated', meta: { holder: 'GATE-DESK', pendingNotices: [] } });
    for (let i = 0; i < 3; i++) tick(live, new Date(at += 600_000));
    expect([cards.length, mails.length]).toEqual([1, 1]);

    // a new incident climbs to the rung below the CEO and stops there
    raise(live, { key: 'desk-stuck-2', owner: 'GATE-DESK', by: 'AUD', detail: 'no check started' }, new Date(at));
    for (let i = 0; i < 5; i++) tick(live, new Date(at += step));
    expect(open()['desk-stuck-2']).toMatchObject({ state: 'escalated', meta: { holder: 'GATE-DESK' } });
    expect(mails.filter(m => m.includes('desk-stuck-2') && m.includes('담당에게 되돌림'))).toHaveLength(1);
    expect(cards).toHaveLength(1);
  } finally { rmSync(stateRoot, { recursive: true, force: true }); }
});

test('undelivered mails and returned cards share the one mail limit of a tick · the rest goes out on the next tick', () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'incident-one-limit-'));
  try {
    const policy = loadIncidentPolicy().policy!; const max = policy.flood.mailPerTickMax;
    let at = Date.parse('2026-12-14T00:00:00Z');
    const noCard = { stateRoot, policy, notify: (n: IncidentNotice) => { if (n.kind === 'card') return false as const; } };
    for (let i = 0; i < max; i++) raise(noCard, { key: `card-${i}`, owner: 'GATE-DESK', by: `AUD-${i}`, detail: 'no check started' }, new Date(at));
    const step = Math.max(...Object.values(policy.clockMin)) * 60_000 + 1;
    const held = () => readIncidents(noCard).filter(i => i.meta.pendingNotices?.some(n => n.kind === 'card')).length;
    for (let i = 0; i < 12 && held() < max; i++) tick(noCard, new Date(at += step));
    expect(held()).toBe(max);
    const mailsHeld = max - 3;
    for (let i = 0; i < mailsHeld; i++) raise({ ...noCard, notify: () => false }, { key: `mail-${i}`, owner: 'DSP', by: 'RUN-DOCTOR', detail: 'mail' }, new Date(at));

    let sent: string[] = [];
    const io = { ...noCard, crownDecides: () => false, notify: (n: IncidentNotice) => { sent.push(n.key); } };
    tick(io, new Date(at += 1000));
    expect(sent).toHaveLength(max);
    expect(sent.filter(k => k.startsWith('card-'))).toHaveLength(3);
    sent = [];
    tick(io, new Date(at += 1000));
    expect(sent.every(k => k.startsWith('card-'))).toBe(true);
    expect(sent).toHaveLength(max - 3);
    expect(readIncidents(io).filter(i => i.meta.pendingNotices?.length)).toHaveLength(0);
  } finally { rmSync(stateRoot, { recursive: true, force: true }); }
});

test('with the live readers, a fault its detector reports again on the next tick stays open, and the same fault closes once that detector stays silent', () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'incident-live-again-'));
  try {
    const hour = 3_600_000; let at = Date.parse('2026-12-14T00:00:00Z');
    const live = liveIncidentIo(stateRoot, () => 1, { card: () => {}, intake: false, now: () => new Date(at) })!;
    const dir = join(stateRoot, 'loop-agents', 'dsp'); mkdirSync(dir, { recursive: true });
    const history: { at: string; v: number }[] = [];
    // one pass as a live tick makes it: the detector's own ledger row, then what it reports, then the shared incident tick
    const pass = (reports: boolean) => {
      at += 2 * hour;
      history.push({ at: new Date(at - 60_000).toISOString(), v: 1 }); writeFileSync(join(dir, 'state.json'), JSON.stringify({ kpiHistory: history }));
      if (reports) raise(live, { key: 'blocked-hands:OP', owner: 'OP', by: 'DSP', detail: 'two hands wait' }, new Date(at));
      tick(live, new Date(at));
      return readIncidents(live).find(i => i.key === 'blocked-hands:OP')!.state;
    };
    for (let i = 0; i < 20; i++) expect(pass(true)).not.toBe('resolved'); // open for 40 hours and reported on every tick
    const silent = Array.from({ length: 14 }, () => pass(false));
    expect(silent.indexOf('resolved')).toBe(11); // 24 hours after the last report, not before
    expect(pass(true)).not.toBe('resolved'); // back again: a new episode, open
  } finally { rmSync(stateRoot, { recursive: true, force: true }); }
});
