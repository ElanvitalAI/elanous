import { afterEach, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setOpsValue } from '../../../kit/ops-values/live.js';
import { tickDeps } from '../../../loops/trigger-cli.js';
import { loadRunTimeoutPolicy } from '../../../loops/trigger-launch.js';
import { openTriggerRegistry, readTriggerDecl, registerTrigger, requestFire, tickTriggers } from '../../../loops/trigger-registry.js';

const cleanup: (() => void)[] = [];
afterEach(() => { for (const close of cleanup.splice(0)) close(); });

function scene() {
  const root = mkdtempSync(join(tmpdir(), 'think-fairness-'));
  const repo = resolve(import.meta.dir, '../../../..');
  const db = openTriggerRegistry(root);
  cleanup.push(() => { db.close(); rmSync(root, { recursive: true, force: true }); });
  const now = new Date('2026-12-21T00:07:00Z');
  const advance = (minutes: number) => now.setTime(now.getTime() + minutes * 60_000);
  const starts: string[] = [], cards: string[] = [];
  const live = new Set<number>();
  const make = () => ({ ...tickDeps({ now: () => now, hqGate: null,
    postCard: async (to, body) => { if (body.includes('[Trigger saturation]')) cards.push(to); return 'sent'; },
    launcher: {
      root: repo, timeouts: { ...loadRunTimeoutPolicy(), reserve: undefined, startRate: undefined },
      alive: pid => live.has(pid), stop: () => 'stopped',
      async start(row) {
        const pid = 1000 + starts.push(row.graphId);
        live.add(pid);
        return { pid, pidStartedAt: now.toISOString() };
      },
    },
  }, repo, root), tickShort: undefined }); // these loops stand for long runs: one queue
  const deps = make();
  const pass = (only?: string) => tickTriggers(db, deps, { only });
  function queue(graphId: string, source = 'guardian-vm-lease') {
    const decl = readTriggerDecl('graphs/triggers/' + source + '.yaml', repo);
    registerTrigger(db, { ...decl, graphId }, { now, packageRoot: repo });
    requestFire(db, graphId, now);
  }
  async function fill() {
    for (let i = 0; i < deps.tickLimit!; i++) queue('holder-' + i);
    await pass();
    expect(starts).toHaveLength(deps.tickLimit!);
  }
  return { db, root, deps, make, pass, queue, fill, advance, starts, cards, live, now };
}

async function survival(mutate: boolean) {
  const w = scene();
  await w.fill();
  const shares = w.deps.tickStages;
  w.deps.tickStages = new Map();
  for (const id of ['guardian-vm-lease', 'guardian']) {
    w.queue(id, id);
    expect((await w.pass(id)).some(e => e.detail?.includes('tick_spawn'))).toBe(true);
  }
  w.advance(1);
  if (!mutate) w.deps.tickStages = shares;
  await w.pass();
  return w.starts.slice(w.deps.tickLimit);
}

test('lease and host facts start on the next pass with every ordinary slot occupied', async () => {
  expect((await survival(false)).sort()).toEqual(['guardian', 'guardian-vm-lease']);
  expect(await survival(true)).toEqual([]);
});

test('oldest refusal survives coalescing and beats a newer retry on the next free slot', async () => {
  const w = scene();
  await w.fill();
  w.queue('z-old');
  await w.pass();
  w.advance(1);
  w.queue('a-new');
  await w.pass();
  w.advance(1);
  requestFire(w.db, 'z-old', w.now);
  await w.pass();
  w.live.delete(1001);
  await w.pass();
  expect(w.starts.at(-1)).toBe('z-old');
});

test('one card per full episode, with ledger overrides for the window and survival slots', async () => {
  const w = scene();
  expect(w.deps.saturation?.windowMin).toBe(15);
  for (const [key, value] of [['saturation_window_min', '3'], ['stage_shares.survival.max_children', '1']] as const) {
    expect((await setOpsValue({ key: 'tick-spawn.yaml#' + key, value, by: 'GUARDIAN', why: 'fairness scene' },
      { stateRoot: w.root })).ok).toBe(true);
  }
  Object.assign(w.deps, w.make());
  await w.fill();
  w.queue('guardian-survival', 'guardian-survival');
  await w.pass('guardian-survival');
  w.queue('guardian-vm-lease');
  expect((await w.pass('guardian-vm-lease')).some(e => e.detail?.includes('survival_share: 1/1'))).toBe(true);
  w.advance(2);
  await w.pass();
  expect(w.cards).toEqual([]);
  w.advance(1);
  await w.pass();
  await w.pass();
  expect(w.cards).toEqual(['GUARDIAN']);
  w.live.delete(1001);
  await w.pass('guardian-vm-lease');
  w.queue('replacement');
  await w.pass('replacement');
  w.advance(3);
  await w.pass();
  expect(w.cards).toEqual(['GUARDIAN', 'GUARDIAN']);
});
