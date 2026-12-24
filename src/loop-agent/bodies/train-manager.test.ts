import { describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { LedgerRow, PrInfo } from '../../land-graph/land-graph.js';
import { parseKnowhowItems } from '../../seat-loop/seat-knowhow.js';
import { loadCard } from '../card.js';
import { fileAgentMemory } from '../memory.js';
import { tickAgent, type AgentPorts } from '../runtime.js';
import { withPolicies } from '../policy-context.js';
import type { LandPolicy } from '../../land-graph/lane-order.js';
import { createBody, liveDeps, type TrainManagerDeps } from './train-manager.js';
import { liveTrainStall, requestTrainRestart, trainStallPaths } from '../../kit/train-stall/live.js';

// The body delegates to the land-steward train manager (decision 11-27): lanes come from land-steward `lanes()`, the order
// from `trainOrder`, the pins from its policy pack. The card's one action proposes a pin to TC by mail — it writes nothing.
const T0 = new Date('2026-11-27T10:00:00Z');
const pr = (n: number, files: string[]): PrInfo => ({ number: n, head: `h${n}`, base: 'main', draft: false, state: 'OPEN', title: `t${n}`, author: 'x', files });
const refused = (n: number, min: number): LedgerRow => ({ at: new Date(T0.getTime() - min * 60_000).toISOString(), pr: n, head: `h${n}`, mode: 'live', event: 'refused', cls: 'merge-conflict' } as LedgerRow);

function world(opts: { ghDown?: boolean; mailDown?: boolean; pinned?: boolean } = {}) {
  const prs = [pr(40501, ['src/hot.ts']), pr(40502, ['src/hot.ts', 'src/b.ts']), pr(40503, ['src/solo.ts'])];
  const rows = [refused(40502, 10), refused(40501, 20)];
  const mails: Array<{ key: string; to: string; body: string }> = [];
  const policy: LandPolicy | null = opts.pinned ? { laneOrder: { mode: 'train', pins: [{ file: 'src/hot.ts', prs: [40501, 40502] }] } } : null;
  const deps: TrainManagerDeps = {
    readLedger: () => rows,
    listPrs: async () => (opts.ghDown ? null : prs),
    policy: () => policy,
    post: (key, to, body) => { if (opts.mailDown) return false; if (mails.some(m => m.key === key)) return null; mails.push({ key, to, body }); return 900 + mails.length; },
  };
  return { deps, mails };
}

function harness(w: ReturnType<typeof world>) {
  const root = mkdtempSync(join(tmpdir(), 'tm-'));
  const card = loadCard('train-manager');
  const memory = fileAgentMemory(root, card.id, card.supervisor);
  const ports: AgentPorts = { memory, post: () => null, beat: () => {}, speak: () => {}, llm: null };
  return { card, ports, body: createBody({ stateRoot: root, card }, w.deps) };
}

test('main verification is not starved by an unfinished overlap stage', async () => {
  const w = world();
  let checks = 0;
  w.deps.mainRed = async () => { checks++; return { sweep: { line: 'failure sweep ran' } }; };
  const root = mkdtempSync(join(tmpdir(), 'tm-main-'));
  const dir = join(root, 'loop-agents', 'train-manager');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'lead-progress.json'), JSON.stringify({ timings: {}, skipped: ['overlap'], overruns: 1, waited: { overlap: 38 } }));
  const card = loadCard('train-manager');
  const ports: AgentPorts = { memory: fileAgentMemory(root, card.id, card.supervisor), post: () => null, beat: () => {}, speak: () => {}, llm: null };
  await tickAgent(card, createBody({ stateRoot: root, card }, w.deps), ports, T0);
  expect(checks).toBe(1);
  expect(readFileSync(join(dir, 'train-supervision.json'), 'utf8')).toContain('failure sweep ran');
});

describe('train-manager → land-steward train manager (delegated body)', () => {
  test('a churning hot-file lane → one pin proposal mail to TC with the YAML line · nothing written', async () => {
    const w = world(); const h = harness(w);
    const r = await tickAgent(h.card, h.body, h.ports, T0);
    expect(r.kpi).toBe(2);
    expect(r.acted).toEqual(['propose-pin:lane:src/hot.ts']);
    expect(w.mails.map(m => m.to)).toEqual(['TC']);
    expect(w.mails[0]!.body).toContain('lane_order.pins');
    expect(w.mails[0]!.body).toContain('file: src/hot.ts');
  });
  test('a lane already pinned in the pack is left alone', async () => {
    const w = world({ pinned: true }); const h = harness(w);
    const r = await tickAgent(h.card, h.body, h.ports, T0);
    expect(r.acted).toEqual([]);
    expect(w.mails).toEqual([]);
  });
  test('gh down: the KPI still comes from the land ledger (never hidden) · no lane action', async () => {
    const w = world({ ghDown: true }); const h = harness(w);
    const r = await tickAgent(h.card, h.body, h.ports, T0);
    expect(r.kpi).toBe(2);
    expect(r.acted).toEqual([]);
  });
  test('a mail that could not be sent is a failure, not «sent»', async () => {
    const w = world({ mailDown: true }); const h = harness(w);
    const r = await tickAgent(h.card, h.body, h.ports, T0);
    expect(r.failed).toEqual(['propose-pin:lane:src/hot.ts']);
  });
});

describe('train-manager DETECT-TO-ACTION: a pin already proposed for this order is not planned again', () => {
  test('11-27 journal «행동 0/3 · 거절 3»: the sent lane leaves the plan, the next lane gets the slot · a new order is proposed again', async () => {
    const w = world(); const h = harness(w);
    const t1 = await tickAgent(h.card, h.body, h.ports, T0);
    expect(t1.acted).toEqual(['propose-pin:lane:src/hot.ts']);
    const t2 = await tickAgent(h.card, h.body, h.ports, new Date(T0.getTime() + 5 * 60_000));
    expect(t2.planned).toBe(0);
    expect(t2.deferred).toBeUndefined();
    expect(t2.refused).toEqual([]);
    expect(w.mails.length).toBe(1);
  });
});

describe('HOMEOSTASIS-MEASURE-TO-ACTION-1: a 20-minute stall is checked, then restarted with no mail', () => {
  test('real tick over the live edges (temp files only): queue-lock → serve-event → restart facts in order · one request row · no mail', async () => {
    const w = world();
    const root = mkdtempSync(join(tmpdir(), 'tm-stall-'));
    mkdirSync(join(root, 'land-graph', 'train'), { recursive: true });
    const paths = trainStallPaths(root, {} as NodeJS.ProcessEnv);
    writeFileSync(paths.ledger, JSON.stringify({ at: new Date(T0.getTime() - 20 * 60_000).toISOString(), pr: 1, head: 'a', mode: 'live', event: 'landing' }) + '\n');
    writeFileSync(paths.queue, '40501|a\n40502|b\n');
    writeFileSync(paths.trainLedger, JSON.stringify({ at: new Date(T0.getTime() - 21 * 60_000).toISOString(), event: 'train.serve-done' }) + '\n');
    // only the outer boundary is swapped: the live readers/door, pointed at the temp state root (no process is touched)
    w.deps.trainStall = () => liveTrainStall(root, paths);
    w.deps.restartTrain = () => requestTrainRestart(root, T0, paths);
    const h = harness(w);
    // first: the body's own observe under the card policies (stall_min from agent.yaml) — the three facts in order
    const obs = await withPolicies(h.card.policies, async () => h.body.observe({ now: T0, card: h.card } as Parameters<typeof h.body.observe>[0]));
    const facts = obs.facts ?? [];
    const order = ['queue-lock ', 'serve-event ', 'restart '].map(p => facts.findIndex(f => f.startsWith(p)));
    expect(order.every(i => i >= 0)).toBe(true);
    expect([...order].sort((x, y) => x - y)).toEqual(order);
    const reqRows = (): number => readFileSync(paths.trainLedger, 'utf8').trim().split('\n').filter(l => l.includes('"train.stall-restart-request"')).length;
    expect(reqRows()).toBe(1);
    // then a full tick: its own request row is the newest serve event (inside the window) → held · no second request · no mail
    await tickAgent(h.card, h.body, h.ports, T0);
    expect(reqRows()).toBe(1);
    expect(w.mails.every(m => !m.body.includes('restart'))).toBe(true);
  });

  test('liveDeps connects actual queue, event, and restart paths while restart eligibility stays fail-closed', async () => {
    const prevQueue = process.env.LAND_TRAIN_QUEUE;
    const prevLock = process.env.LAND_TRAIN_QUEUE_LOCK;
    delete process.env.LAND_TRAIN_QUEUE;
    delete process.env.LAND_TRAIN_QUEUE_LOCK;
    try {
      const root = mkdtempSync(join(tmpdir(), 'tm-live-stall-'));
      mkdirSync(join(root, 'land-graph', 'train'), { recursive: true });
      const paths = trainStallPaths(root, {} as NodeJS.ProcessEnv);
      const ago = (min: number): string => new Date(T0.getTime() - min * 60_000).toISOString();
      const w = world();
      const live = liveDeps(root);
      w.deps.trainStall = live.trainStall;
      w.deps.restartTrain = live.restartTrain;
      const h = harness(w);
      const observeLive = () => withPolicies(h.card.policies, async () =>
        h.body.observe({ now: T0, card: h.card } as Parameters<typeof h.body.observe>[0]));
      const reqRows = (): Array<{ at: string; event: string }> =>
        readFileSync(paths.trainLedger, 'utf8').trim().split('\n').filter(Boolean)
          .map(l => JSON.parse(l) as { at: string; event: string })
          .filter(r => r.event === 'train.stall-restart-request');

      writeFileSync(paths.queue, '40501|a\n');
      writeFileSync(paths.trainLedger, JSON.stringify({ at: ago(25), event: 'train.serve-done' }) + '\n');
      // 1. missing elapsed-time evidence (no progress row) → defers restart
      await observeLive();
      expect(reqRows()).toHaveLength(0);

      // 2. unreadable serve timestamp → blocks restart
      writeFileSync(paths.ledger, JSON.stringify({ at: ago(22), pr: 1, head: 'a', mode: 'live', event: 'landing' }) + '\n');
      writeFileSync(paths.trainLedger, JSON.stringify({ at: 'not-a-date', event: 'train.serve-done' }) + '\n');
      await observeLive();
      expect(reqRows()).toHaveLength(0);

      // 3. recent serve movement even when inFlight is false → blocks restart
      writeFileSync(paths.trainLedger, JSON.stringify({ at: ago(3), event: 'train.serve-done' }) + '\n');
      expect(live.trainStall?.(T0)?.serve).toMatchObject({ event: 'train.serve-done', inFlight: false });
      await observeLive();
      expect(reqRows()).toHaveLength(0);

      // 4. demonstrably stalled train → restart-eligible via liveDeps request row at T0, no mail
      writeFileSync(paths.trainLedger, JSON.stringify({ at: ago(21), event: 'train.serve-done' }) + '\n');
      const obs = await observeLive();
      const facts = obs.facts ?? [];
      expect(facts.some(f => f.startsWith('queue-lock '))).toBe(true);
      expect(facts.some(f => f.startsWith('serve-event '))).toBe(true);
      expect(facts.some(f => f.startsWith('restart '))).toBe(true);
      expect(reqRows()).toMatchObject([{ at: T0.toISOString(), event: 'train.stall-restart-request' }]);
      await tickAgent(h.card, h.body, h.ports, T0);
      expect(reqRows()).toHaveLength(1);
      expect(w.mails.every(m => !m.body.includes('restart'))).toBe(true);
    } finally {
      if (prevQueue !== undefined) process.env.LAND_TRAIN_QUEUE = prevQueue;
      if (prevLock !== undefined) process.env.LAND_TRAIN_QUEUE_LOCK = prevLock;
    }
  });
});

describe('train-manager card', () => {
  test('card loads · address = id upper · knowhow parses', () => {
    const c = loadCard('train-manager');
    expect(c).toMatchObject({ id: 'train-manager', address: 'TRAIN-MANAGER', supervisor: 'TC', name: '기차 매니저', kpi: { name: 'hot_file_churn_refusals', dir: 'at_most', target: 0 } });
    // FEATURE-OVERLAP-MAP: the overlap map's actions are card rights too (kit/feature-overlap act.ts)
    expect(c.rights.actions).toEqual(['apply-pin', 'release-pin', 'propose-pin', 'serialize-pair', 'clash-card', 'abandon-feature', 'overlap-settle']);
    const kh = readFileSync(resolve(import.meta.dir, '../../../graphs/loop-agents/train-manager/knowhow.md'), 'utf8');
    expect(parseKnowhowItems(kh, 'TRAIN-MANAGER').length).toBeGreaterThanOrEqual(3);
  });
});
