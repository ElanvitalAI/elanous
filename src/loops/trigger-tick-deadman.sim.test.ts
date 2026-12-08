// TRIGGER-TICK-DEADMAN ⊕ TRIGGER-UNKNOWN-IS-ALARM (대표 12-08 «tick 문제가 재발하지 않기 위한 장치» · Bloom 4·5).
// 12-08 09:04→16:2x KST every registry tick failed («database is locked») for five hours and nobody outside it noticed:
//   ① a failed pass still beats (with `err`) — the outside clock (nexus) counted it as alive;
//   ② the HQ tick ran from a hand crontab line without the registry marker — the clock said «not-installed» and stood down;
//   ③ watchers-check, which could say BROKEN, is itself fired by that tick (the watcher inside the watched).
// These scenes run the real nexus sweep (`sweepTriggerClock`) over a real beat ledger and registry file in an isolated root.
import { afterEach, expect, test } from 'bun:test';
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beat, beatLedgerPath } from '../kit/heartbeat/index.js';
import { openMsgStore } from '../msg/msg-store.js';
import { runTriggerClock, sweepTriggerClock, type TriggerClockState } from './trigger-clock.js';

const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) { try { chmodSync(join(d, 'watchers'), 0o755); } catch { /* none */ } rmSync(d, { recursive: true, force: true }); } });
const T0 = Date.parse('2026-12-08T00:00:00.000Z');
// chmod 000 only denies a non-root reader; under root the unreadable-ledger scenes would read the file — skip them there (the
// port-level unknown scene above still runs everywhere).
const CAN_DENY = process.getuid?.() !== 0;
const at = (min: number) => new Date(T0 + min * 60_000);

function hq(): string {
  const root = mkdtempSync(join(tmpdir(), 'tick-deadman-')); dirs.push(root);
  writeFileSync(join(root, 'graph-trigger-registry.db'), '');
  return root;
}
const HAND_LINE = [{ enabled: 1, command: null, raw: '*/2 * * * * elanous hq fence --role cron -- elanous loop trigger tick --state-root /x --json # HQ-RETURN-1205' }];

test('TRIGGER-TICK-DEADMAN: every pass fails («database is locked») from a hand crontab line → seen at 6 min and carded to OP in that same sweep (card_after_min 0 · «5분 안 경보» — crown 12-08), the error named', async () => {
  const root = hq();
  beat('trigger-tick', { root, saw: 288, last: at(0).toISOString(), now: at(0) }); // the last good pass
  const sweeps: string[] = [];
  let card = '';
  const spawned: string[] = [];
  for (let m = 2; m <= 30; m += 2) {
    beat('trigger-tick', { root, saw: 0, last: at(m).toISOString(), err: 'database is locked', now: at(m) }); // the failing tick still beats
    if (m % 5 === 0 || m === 6) {
      const r = await sweepTriggerClock({ stateRoot: root, schedules: HAND_LINE, now: at(m), spawn: async (c) => { spawned.push(c); return { code: 0 }; } });
      sweeps.push(`${m}:${r.status}`);
      if (r.carded) card = r.line;
    }
  }
  expect(sweeps).toEqual(['6:carded', '10:stale', '20:woke', '30:woke']); // one card at the first stale sweep · a wake per wake window
  expect(card).toContain('last beat 6m ago · every pass since fails: database is locked');
  // the wake ran in the same first stale sweep, through the installed launcher, for this state root (then once per wake window)
  expect(spawned.length).toBe(3);
  expect(spawned[0]).toMatch(new RegExp(`elanous loop trigger tick --state-root ${JSON.stringify(root).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')} --json$`));
  expect(card).toContain('no schedule entry (hand crontab line) · ran the installed tick rc=0');
});

test('TRIGGER-TICK-DEADMAN: a healthy tick beating without err stays ok; a host with no registry is not this clock\'s', async () => {
  const root = hq();
  beat('trigger-tick', { root, saw: 300, last: at(9).toISOString(), now: at(9) });
  expect((await sweepTriggerClock({ stateRoot: root, schedules: HAND_LINE, now: at(10), spawn: async () => ({ code: 0 }) })).status).toBe('ok');
  const bare = mkdtempSync(join(tmpdir(), 'tick-deadman-bare-')); dirs.push(bare);
  expect((await sweepTriggerClock({ stateRoot: bare, schedules: [], now: at(10), spawn: async () => ({ code: 0 }) })).status).toBe('not-installed');
});

test('TRIGGER-TICK-DEADMAN: the wake spawn throws (real sweep) → the card still goes out in that same sweep, naming the failed wake', async () => {
  const root = hq();
  beat('trigger-tick', { root, saw: 1, last: at(0).toISOString(), now: at(0) });
  const r = await sweepTriggerClock({ stateRoot: root, schedules: HAND_LINE, now: at(7), spawn: async () => { throw new Error('spawn ENOENT bun'); } });
  expect(r.status).toBe('carded');
  expect(r.line).toContain('wake failed — spawn ENOENT bun');
});

test('TRIGGER-TICK-DEADMAN: a wake that never returns (hung spawn · real sweep · real mailbox) does not hold back the card', async () => {
  const root = hq();
  beat('trigger-tick', { root, saw: 1, last: at(0).toISOString(), now: at(0) });
  void sweepTriggerClock({ stateRoot: root, schedules: HAND_LINE, now: at(7), spawn: () => new Promise(() => {}) }); // never settles
  await Bun.sleep(300);
  const store = openMsgStore(join(root, 'msg', 'messages.db'));
  try {
    const mail = store.list('OP') as Array<{ body: string }>;
    expect(mail).toHaveLength(1);
    expect(mail[0]!.body).toContain('[trigger-clock · 레지스트리 틱 멈춤]');
  } finally { store.close(); }
});

test('TRIGGER-UNKNOWN-IS-ALARM: a host without a registry — unreadable → readable → unreadable again cards both episodes (the readable sweep closes the first)', async () => {
  const policy = { staleAfterMin: 6, wakeEveryMin: 10, cardAfterMin: 0, cardEveryH: 6, owner: 'OP' };
  let state: TriggerClockState = { staleSince: null, lastWakeAt: null, lastCardAt: null };
  let readable = false; const cards: string[] = [];
  const ports = (m: number) => ({ now: at(m), lastTickAt: () => (readable ? null : undefined), installed: () => true, hasRegistry: () => false,
    wake: async () => ({ ok: true, line: 'rc=0' }), card: async (_to: string, body: string) => { cards.push(body); return `msg#${cards.length}`; },
    readState: () => state, writeState: (s: TriggerClockState) => { state = s; } });
  const run = async (m: number) => (await runTriggerClock(policy, ports(m))).status;
  const first = await run(0); readable = true; const mid = await run(5); readable = false; const second = await run(10);
  expect([first, mid, second]).toEqual(['carded', 'ok', 'carded']);
  expect(cards).toHaveLength(2);
});

test('TRIGGER-UNKNOWN-IS-ALARM: an unreadable beat ledger is not «fine» — unknown, then one card after card_after_min, cleared once readable', async () => {
  const policy = { staleAfterMin: 6, wakeEveryMin: 10, cardAfterMin: 20, cardEveryH: 6, owner: 'OP' };
  let state: TriggerClockState = { staleSince: null, lastWakeAt: null, lastCardAt: null };
  let readable = false;
  const cards: string[] = [];
  const ports = (m: number) => ({ now: at(m), lastTickAt: () => (readable ? at(m - 1).toISOString() : undefined), installed: () => true, hasRegistry: () => true,
    wake: async () => ({ ok: true, line: 'rc=0' }), card: async (_to: string, body: string) => { cards.push(body); return `msg#${cards.length}`; },
    readState: () => state, writeState: (s: TriggerClockState) => { state = s; } });
  const seen = [];
  for (const m of [0, 5, 10, 20, 25]) seen.push((await runTriggerClock(policy, ports(m))).status);
  expect(seen).toEqual(['unknown', 'unknown', 'unknown', 'carded', 'unknown']);
  expect(cards).toHaveLength(1);
  expect(cards[0]).toContain('[trigger-clock · 관측 불가] trigger-tick beat ledger unreadable since 2026-12-08T00:00:00.000Z');
  readable = true;
  expect((await runTriggerClock(policy, ports(30))).status).toBe('ok');
  expect(state.unknownSince).toBeUndefined();
});

test('TRIGGER-TICK-DEADMAN: a good pass then a failing one (still inside stale_after_min) → ok, but the failure is named on the line', async () => {
  const root = hq();
  beat('trigger-tick', { root, saw: 300, last: at(0).toISOString(), now: at(0) });
  beat('trigger-tick', { root, saw: 0, last: at(2).toISOString(), err: 'database is locked', now: at(2) });
  const r = await sweepTriggerClock({ stateRoot: root, schedules: HAND_LINE, now: at(3), spawn: async () => ({ code: 0 }) });
  expect([r.status, r.line]).toEqual(['ok', 'trigger-tick beat 3m ago · newest pass failed: database is locked']);
});

test('TRIGGER-TICK-DEADMAN: the beat ledger was rotated away and the tick is gone → still this clock\'s host: stale, then one card', async () => {
  const root = hq(); // registry, no beats at all
  const sweep = (m: number) => sweepTriggerClock({ stateRoot: root, schedules: HAND_LINE, now: at(m), spawn: async () => ({ code: 0 }) });
  const seen = [(await sweep(0)).status, (await sweep(10)).status, (await sweep(21)).status];
  expect(seen).toEqual(['carded', 'woke', 'woke']);
});

test('TRIGGER-TICK-DEADMAN: stale → a good pass then a failing one → recovered, and the failure is named', async () => {
  const root = hq();
  beat('trigger-tick', { root, saw: 1, last: at(0).toISOString(), now: at(0) });
  const sweep = (m: number) => sweepTriggerClock({ stateRoot: root, schedules: HAND_LINE, now: at(m), spawn: async () => ({ code: 0 }) });
  expect((await sweep(10)).status).toBe('carded');
  beat('trigger-tick', { root, saw: 300, last: at(11).toISOString(), now: at(11) });
  beat('trigger-tick', { root, saw: 0, last: at(12).toISOString(), err: 'database is locked', now: at(12) });
  const r = await sweep(13);
  expect([r.status, r.line]).toEqual(['recovered', 'trigger-tick beat 2m ago · stale since 2026-12-08T00:10:00.000Z recovered · newest pass failed: database is locked']);
});

test('TRIGGER-UNKNOWN-IS-ALARM: two independent unreadable episodes → two cards (the first card\'s window ends with its episode)', async () => {
  const policy = { staleAfterMin: 6, wakeEveryMin: 10, cardAfterMin: 20, cardEveryH: 6, owner: 'OP' };
  let state: TriggerClockState = { staleSince: null, lastWakeAt: null, lastCardAt: null };
  let readable = false;
  const cards: string[] = [];
  const ports = (m: number) => ({ now: at(m), lastTickAt: () => (readable ? at(m - 1).toISOString() : undefined), installed: () => true, hasRegistry: () => true,
    wake: async () => ({ ok: true, line: 'rc=0' }), card: async (_to: string, body: string) => { cards.push(body); return `msg#${cards.length}`; },
    readState: () => state, writeState: (s: TriggerClockState) => { state = s; } });
  const run = async (m: number) => (await runTriggerClock(policy, ports(m))).status;
  const first = [await run(0), await run(20)];
  readable = true; const back = await run(30);
  readable = false; const second = [await run(40), await run(60)];
  expect([...first, back, ...second]).toEqual(['unknown', 'carded', 'ok', 'unknown', 'carded']);
  expect(cards).toHaveLength(2);
});

test.skipIf(!CAN_DENY)('TRIGGER-UNKNOWN-IS-ALARM: a stale card does not mute the unknown card — the ledger turns unreadable right after → its own card at once', async () => {
  const root = hq();
  beat('trigger-tick', { root, saw: 1, last: at(0).toISOString(), now: at(0) });
  const sweep = (m: number) => sweepTriggerClock({ stateRoot: root, schedules: HAND_LINE, now: at(m), spawn: async () => ({ code: 0 }) });
  const stale = await sweep(7);
  chmodSync(beatLedgerPath(root), 0o000);
  try {
    const blind = await sweep(10);
    expect([stale.status, blind.status]).toEqual(['carded', 'carded']);
    expect(blind.line).toContain('beats ledger unreadable since 2026-12-08T00:10:00.000Z · card msg#');
  } finally { chmodSync(beatLedgerPath(root), 0o644); }
});

test.skipIf(!CAN_DENY)('TRIGGER-UNKNOWN-IS-ALARM (real sweep · real ledger · real mailbox): ledger unreadable → one card at the first sweep (unknown since) → readable again clears it', async () => {
  const root = hq();
  beat('trigger-tick', { root, saw: 1, last: at(0).toISOString(), now: at(0) });
  const ledger = beatLedgerPath(root);
  const sweep = (m: number) => sweepTriggerClock({ stateRoot: root, schedules: HAND_LINE, now: at(m), spawn: async () => ({ code: 0 }) });
  chmodSync(ledger, 0o000); // permission denied: the reader cannot open it at all
  try {
    const r1 = await sweep(1);
    const r10 = await sweep(10);
    const r21 = await sweep(21);
    const r25 = await sweep(25);
    expect([r1.status, r10.status, r21.status, r25.status]).toEqual(['carded', 'unknown', 'unknown', 'unknown']);
    expect(r10.line).toBe('beats ledger unreadable since 2026-12-08T00:01:00.000Z');
    expect(r1.carded).toMatch(/^msg#\d+$/);
    const store = openMsgStore(join(root, 'msg', 'messages.db'));
    try {
      const mail = store.list('OP') as Array<{ body: string; from: string }>;
      expect(mail.map(m => m.from)).toEqual(['TRIGGER-CLOCK']); // the store upper-cases seat ids
      expect(mail[0]!.body).toContain('[trigger-clock · 관측 불가] trigger-tick beat ledger unreadable since 2026-12-08T00:01:00.000Z');
    } finally { store.close(); }
  } finally { chmodSync(ledger, 0o644); }
  beat('trigger-tick', { root, saw: 300, last: at(29).toISOString(), now: at(29) });
  expect((await sweep(30)).status).toBe('ok');
  const state = JSON.parse(readFileSync(join(root, 'loops', 'trigger-clock', 'state.json'), 'utf8')) as Record<string, unknown>;
  expect(state.unknownSince).toBeUndefined();
});
