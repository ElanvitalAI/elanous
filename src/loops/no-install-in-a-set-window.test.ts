// NO-INSTALL-IN-A-SET-WINDOW: on 12-26 08:00 the CEO shows the HQ to guests, and nothing could keep an install (and its nexus restart) away
// from those hours by itself: spacing lets a named, urgent or high-leverage one through, and stopping the trigger waits for somebody to remember.
import { expect, test } from 'bun:test';
import { appendFileSync, mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { OpsValueStore } from '../kit/ops-values/store.js';
import { railHeld } from './rail-held.js';
import { defaultConditionProbes } from './trigger-conditions.js';
import { openTriggerRegistry, readTriggerDecl, registerTrigger, tickTriggers, type TriggerTickDeps } from './trigger-registry.js';

const at = (hhmm: string) => Date.parse(`2026-12-26T${hhmm}:00+09:00`);
const WINDOW = '2026-12-26T06:30+09:00/2026-12-26T10:00+09:00';

async function world(window: string | null, run: (w: { tick: (hhmm: string) => Promise<string[]>; ask: (hhmm: string, more: object) => void; starts: string[]; whys: unknown[]; fail: { next: boolean }; root: string }) => Promise<void>) {
  const root = mkdtempSync(join(tmpdir(), 'no-start-'));
  let clock = at('06:00');
  const starts: string[] = [], whys: unknown[] = [], fail = { next: false };
  const db = openTriggerRegistry(root);
  try {
    mkdirSync(join(root, 'loops'));
    registerTrigger(db, readTriggerDecl('graphs/ops/rail.yaml', resolve('.')), { now: new Date(clock) });
    if (window) {
      const store = OpsValueStore.open(root)!;
      try { store.set('rail-on-landing.yaml#no_start', window, 'OP', 'a demonstration', null, new Date(clock).toISOString()); } finally { store.close(); }
    }
    const deps: TriggerTickDeps = {
      now: () => new Date(clock), vars: { stateRoot: root, seatState: root }, railLoad5: () => 0,
      probes: { ...defaultConditionProbes(), now: () => new Date(clock) },
      runGraph: async (_decl, input, runId) => {
        whys.push((input as { why?: string }).why);
        starts.push(new Date(clock + 9 * 3_600_000).toISOString().slice(11, 16));
        const failed = fail.next; fail.next = false;
        if (!failed) { // as the graph's own `done-mark` step
          const mark = join(root, 'ops-graphs/rail.done');
          mkdirSync(join(root, 'ops-graphs'), { recursive: true }); writeFileSync(mark, ''); utimesSync(mark, clock / 1000, clock / 1000);
        }
        return { status: failed ? 'failed' : 'done', runId } as never;
      },
      postCard: async () => 'card', scheduleAction: async () => {},
    };
    await run({
      root, starts, whys, fail,
      ask: (hhmm, more) => appendFileSync(join(root, 'loops/trigger-events.jsonl'), JSON.stringify({ id: hhmm, at: new Date(at(hhmm)).toISOString(), topic: 'rail.now', why: 'test', actor: 'OP', ...more }) + '\n'),
      tick: async (hhmm) => { clock = at(hhmm); return (await tickTriggers(db, deps, { only: 'rail' })).map(e => `${e.event} ${e.detail ?? ''}`); },
    });
  } finally { db.close(); rmSync(root, { recursive: true, force: true }); }
}
const NAMED = { approved_sha: 'a'.repeat(40), approved_at: new Date(at('06:20')).toISOString(), actor: 'graph:rail-on-landing/GUARDIAN' }, URGENT = { urgent_sha: 'b'.repeat(40) };

test('inside the window no install starts, whoever asks, and the request starts by itself when it ends', async () => {
  for (const asked of [NAMED, URGENT, { actor: 'graph:rail-on-landing/GUARDIAN' }]) await world(WINDOW, async ({ tick, ask, starts }) => {
    ask('07:10', asked);
    expect((await tick('07:11')).join()).toContain('no install starts before 2026-12-26T01:00:00.000Z');
    await tick('09:59');
    expect(starts).toEqual([]);
    await tick('10:00');
    expect(starts).toEqual(['10:00']);
  });
}, 60_000);

test('a commit-only ask does not start an install before approval', async () => {
  await world(null, async ({ tick, ask, starts }) => {
    ask('07:10', { expected_sha: NAMED.approved_sha }); await tick('07:11');
    expect(starts).toEqual([]);
  });
});

test('a successful approved install without a ledger row is not repeated', async () => {
  await world(null, async ({ tick, ask, starts }) => {
    ask('07:10', NAMED); await tick('07:11'); await tick('07:12');
    expect(starts).toEqual(['07:11']);
    ask('08:20', URGENT); await tick('08:21'); // another install, and the answered approval must not come back behind it
    await tick('08:22'); await tick('09:40');
    expect(starts).toEqual(['07:11', '08:21']);
  });
});

test('a repeat of a failed install waits too, and an install before the window is as always', async () => {
  await world(WINDOW, async ({ tick, ask, starts, fail }) => {
    fail.next = true;
    ask('06:20', NAMED); await tick('06:21');
    await tick('06:50'); // its repeat is due by now
    expect(starts).toEqual(['06:21']);
    await tick('10:01');
    expect(starts).toEqual(['06:21', '10:01']);
  });
}, 60_000);

test('without a window, or with one nobody can read, without an end or longer than allowed, installs go on', async () => {
  for (const window of [null, 'none', 'tomorrow morning', '2026-12-26T06:30+09:00', '2026-12-26T06:30+09:00/2026-12-27T10:00+09:00', `${WINDOW}/x`]) await world(window, async ({ tick, ask, starts }) => {
    ask('07:10', NAMED); await tick('07:11');
    expect(starts).toEqual(['07:11']);
  });
}, 60_000);

test('a build that waits says that the window holds it', async () => {
  await world(WINDOW, async ({ root }) => {
    const say = (hhmm: string, more: object = {}) => railHeld(root, 'base', at(hhmm), { due: 0, spacingMin: 60, sayMin: 10, ...more })?.text;
    expect(say('07:00')).toBe('rail-on-landing.yaml#no_start holds every install until 10:00');
    expect(say('07:00', { ask: { id: 'a', actor: 'OP', why: 'spacing' } })).toContain('until 10:00');
    expect(say('10:00')).toBeUndefined();
  });
});

// NEWEST-APPROVAL-INSTALLS: on 12-29 an approval of two days before came back after a failed run, stood before the fresh one and kept it from starting for 19 minutes.
const X = 'c'.repeat(40), BASE = 'd'.repeat(40);
const line = (root: string, file: string, row: object) => { mkdirSync(join(root, file, '..'), { recursive: true }); appendFileSync(join(root, file), JSON.stringify(row) + '\n'); };
const approval = (why: string, hhmm: string, sha: string, from = BASE) => ({ id: `rail-${from}..${sha}`, why, approved_sha: sha, approved_at: new Date(at(hhmm)).toISOString(), actor: 'graph:rail-on-landing/GUARDIAN' });
const installed = (root: string, hhmm: string, target: string, rc = 0) => {
  const row = { stage: 'rail', id: hhmm, actor: 'OP', path: 'rail', subject: 'hq', at: new Date(at(hhmm)).toISOString() };
  line(root, 'stage-ledger/rail.jsonl', { ...row, phase: 'request', reason: 'install', meta: { kind: 'rail', host: 'hq', door: 'test', target } });
  line(root, 'stage-ledger/rail.jsonl', { ...row, phase: 'result', outcome: rc ? 'failed' : 'done', reason: `rc=${rc}`, meta: { rc } });
};

test('a newer answered approval goes before an older one, and the older one does not come back', async () => {
  await world(null, async ({ root, tick, ask, whys, fail }) => {
    fail.next = true;
    ask('06:20', approval('old', '06:20', NAMED.approved_sha)); await tick('06:21');
    ask('06:30', approval('new', '06:30', X)); await tick('06:31');
    expect(whys).toEqual(['old', 'new']);
    installed(root, '06:31', X, 1); // started and failed: its own repeat is another matter
    fail.next = true;
    ask('07:40', { ...URGENT, why: 'urgent' }); await tick('07:41'); await tick('07:43');
    expect(whys).toEqual(['old', 'new', 'urgent']);
  });
});

test('an approval ends when a finished install put another build under it', async () => {
  await world(null, async ({ root, tick, ask, whys }) => {
    ask('06:20', approval('from a build that is gone', '06:20', X));
    installed(root, '06:25', URGENT.urgent_sha); await tick('06:30');
    expect(whys).toEqual([]);
    ask('06:40', approval('from the installed build', '06:40', X, URGENT.urgent_sha)); await tick('06:41');
    expect(whys).toEqual(['from the installed build']);
  });
});

test('an urgent ask waits until the answer for its commit is written, then one run installs it', async () => {
  await world(null, async ({ root, tick, ask, starts }) => {
    const pair = `${BASE}..${X}`, now = new Date(at('07:00')).toISOString();
    line(root, 'loops/rail-on-condition.jsonl', { at: now, pair, batch: pair, card: 'D-1', delivered: false });
    ask('07:10', { urgent_sha: X }); await tick('07:11');
    expect(starts).toEqual([]); // the run would be refused: «missing landing decision»
    line(root, 'loops/rail-on-landing.jsonl', { at: now, pair, batch: pair, card: 'D-1', decision: 'council-approve' });
    ask('07:12', approval('answered', '07:12', X)); await tick('07:13'); await tick('07:20');
    expect(starts).toEqual(['07:13']);
  });
});
