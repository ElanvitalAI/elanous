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

async function world(window: string | null, run: (w: { tick: (hhmm: string) => Promise<string[]>; ask: (hhmm: string, more: object) => void; starts: string[]; fail: { next: boolean }; root: string }) => Promise<void>) {
  const root = mkdtempSync(join(tmpdir(), 'no-start-'));
  let clock = at('06:00');
  const starts: string[] = [], fail = { next: false };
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
      runGraph: async (_decl, _input, runId) => {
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
      root, starts, fail,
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
