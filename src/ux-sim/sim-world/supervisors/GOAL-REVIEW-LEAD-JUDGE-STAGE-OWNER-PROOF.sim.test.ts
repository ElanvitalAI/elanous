import { expect, test, spyOn } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runFedKpiCli } from '../../../fed-state/fed-cli.js';
import { LogStore } from '../../../mss/logging/log-store.js';
import { world } from './GOAL-JUDGE-BUTLER-SHARD-ELASTIC-PROOF.js';
import { judgeFleet } from '../../../kit/gate-desk/judge-fleet.js';
import { decideJudgeStage, finishJudgeStage, readJudgeStage, judgeStageLine, judgeCostLastHour } from '../../../kit/judge-queue/stage-owner.js';
import { opsNumber } from '../../../kit/ops-values/reader.js';

// Synthetic arrivals enter the production runTick; body allocation reads its persisted decision.
test('GOAL-REVIEW-LEAD-JUDGE-STAGE-OWNER-PROOF: spike, next-tick allocation, drain and release', async () => {
  const root = mkdtempSync(join(tmpdir(), 'review-stage-'));
  try {
    const w = world(root, 0, 0);
    const mails: Array<{ to: string; body: string }> = [];
    let evidenceBacklog = 0, availableBodies = 4;
    const inputs = () => ({ evidenceBacklog, availableBodies, busyBodies: 0, cacheHitRatio: 0.8, costLastHour: 6 });
    const ports = { stageInputs: inputs, post: (_key: string, to: string, body: string) => { mails.push({ to, body }); return mails.length; } };
    const quiet = await w.tick(ports);
    w.advance(60_000);
    evidenceBacklog = 120;
    const burst = await w.tick(ports);
    const fleet = () => judgeFleet(root, w.now(), () => [], new Set());
    expect(burst.shards!.k).toBeGreaterThan(quiet.shards!.k);
    expect(burst.stageDecision!.bodyShare).toBeGreaterThan(quiet.stageDecision!.bodyShare);
    expect(fleet().cap).toBe(burst.stageDecision!.bodyLimit);
    expect(burst.stageDecision!.conversion.desired).toBe(opsNumber('judge-butler-shards.yaml#fixed_conversion_max'));
    // Fulfilled conversions remain requested while the same backlog persists.
    w.advance(60_000); availableBodies = 16;
    const fulfilled = await w.tick(ports);
    expect(fulfilled.stageDecision!.conversion.desired).toBe(burst.stageDecision!.conversion.desired);
    expect(fleet().cap).toBe(fulfilled.stageDecision!.bodyLimit);
    w.advance(60_000); evidenceBacklog = 0; availableBodies = 4;
    const clear = await w.tick(ports);
    expect(clear.shards!.k).toBe(1);
    expect(fleet().cap).toBe(0);
    expect(clear.stageDecision!.bodyShare).toBe(0);
    expect(clear.stageDecision!.conversion).toEqual({ to: 'GUARDIAN', desired: 0, action: 'release' });
    const requests = mails.filter(m => m.body.includes('judge-stage-fixed-vm-conversion'));
    // GUARDIAN hears only changes of the fixed-VM request: the burst asks, the drain releases (the steady ticks stay quiet).
    expect(requests.map(m => JSON.parse(m.body).conversion.action)).toEqual(['request', 'release']);
    expect(requests.every(m => m.to === 'GUARDIAN')).toBe(true);
    const ledger = readFileSync(join(w.memory.root, 'stage-decisions.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
    expect(ledger).toHaveLength(4);
    expect(ledger.map(row => row.owner)).toEqual(Array(4).fill('REVIEW-LOOP'));
    expect(ledger[1].inputs).toEqual({ waitingCells: 0, ...inputs(), evidenceBacklog: 120 });
    expect(w.writes).toEqual([]); // Worker demand cannot authorize a signature.
    const decision = { ...clear.stageDecision!, inputs: { ...clear.stageDecision!.inputs, busyBodies: 4 } };
    finishJudgeStage(w.memory.root, decision, [w.now() - 1, w.now() - 1000], [10, 30]);
    const saved = readJudgeStage(w.memory.root, w.now())!;
    expect(saved.kpis).toEqual({ signsPerHour: 2, waitP50Min: 20, factsCacheHitRatio: 0.8, judgeBodyUtilisation: 0.5, costPerSign: 3 });
    expect(judgeStageLine(saved)).toContain('cost/sign 3');
    const oldRoot = process.env.ELANOUS_STATE_DIR;
    const log = spyOn(console, 'log').mockImplementation(() => {});
    try {
      process.env.ELANOUS_STATE_DIR = root;
      const deps = { now: () => new Date(w.now()), observeIdle: async () => null, readHands: async () => [] };
      await runFedKpiCli({ json: true }, deps);
      expect(JSON.parse(String(log.mock.calls.at(-1)![0])).judgeStage.kpis).toEqual(saved.kpis);
      await runFedKpiCli({}, deps);
      expect(String(log.mock.calls.at(-1)![0])).toContain(judgeStageLine(saved));
    } finally { log.mockRestore(); if (oldRoot === undefined) delete process.env.ELANOUS_STATE_DIR; else process.env.ELANOUS_STATE_DIR = oldRoot; }
    expect(readJudgeStage(w.memory.root, w.now() + opsNumber('judge-butler-shards.yaml#stage_max_age_min') * 60_000 + 1)).toBeNull();
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('invalid demand is bounded, missing cost and empty samples remain unmeasured', () => {
  const root = mkdtempSync(join(tmpdir(), 'review-stage-unknown-'));
  try {
    const d = decideJudgeStage({ waitingCells: Infinity, evidenceBacklog: -1, availableBodies: NaN, busyBodies: -1, cacheHitRatio: 3, costLastHour: null }, new Date().toISOString());
    expect(d.k).toBe(1); expect(d.bodyLimit).toBe(0); expect(d.inputs.cacheHitRatio).toBe(1);
    expect(finishJudgeStage(root, d, [], [])).toEqual({ signsPerHour: 0, waitP50Min: null, factsCacheHitRatio: 1, judgeBodyUtilisation: null, costPerSign: null });
    expect(judgeCostLastHour(root, Date.now())).toBeNull();
  } finally { rmSync(root, { recursive: true, force: true }); }
});


test('cost/sign reads attributed rolling-hour USD, excluding other stages and unknown billing', () => {
  const root = mkdtempSync(join(tmpdir(), 'review-stage-cost-'));
  const store = new LogStore(join(root, 'logs', 'logs.db'));
  const now = Date.parse('2026-12-21T12:00:00Z');
  const put = (stage: string, cost: Record<string, unknown>, age = 0) => store.insertBatch([{ surface: 'harness', rec: {
    ts: new Date(now - age).toISOString(), category: 'llm.usage', event: 'llm-usage', data: { stage, cost },
  } }]);
  try {
    put('judge', { kind: 'actual', usd: 6 });
    put('judge', { kind: 'included' });
    put('judge', { kind: 'actual', usd: 100 }, 3_600_001);
    put('impl', { kind: 'actual', usd: 100 });
    expect(judgeCostLastHour(root, now)).toBe(6);
    put('judge', { kind: 'unknown' });
    expect(judgeCostLastHour(root, now)).toBeNull();
  } finally { store.close(); rmSync(root, { recursive: true, force: true }); }
});
