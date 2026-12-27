// STAGE-CEILING-RAISES-ITSELF — A stage ceiling rises only while hosts have room and checks improve
// Scaffolded by `eln sim new` (내부 문서 `SIMKIT` §4). Fill in run(): drive the real code under test against fake
// devices in ctx.universeRoot, record what it did (ctx.recorder.event / step) and `simkit.metric` numbers for A/B,
// and compare against literals (never values read back from the product). Then flip the expect row to green.
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { setOpsValue } from '../../../kit/ops-values/live.js';
import { liveDeskStageSlots, stageSlotsSnapshotPath } from '../../../kit/stage-slots/live.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'STAGE-CEILING-RAISES-ITSELF',
    title: "A stage ceiling rises only while hosts have room and checks improve",
    async run(ctx) {
      try {
        const root = ctx.universeRoot;
        const now = new Date('2026-12-21T00:00:00Z');
        const until = now.getTime() + 60_000;
        const path = stageSlotsSnapshotPath(root);
        mkdirSync(dirname(path), { recursive: true });
        writeFileSync(path, JSON.stringify({ at: now.toISOString(), stages: { 'cheap-check': { cap: 11, why: 'simulated demand' } } }));
        const key = 'stage-slots.yaml#stages.cheap-check.ceiling';
        assert.equal((await setOpsValue({ key, value: 10, by: 'OP', why: 'simulated operator ceiling' }, { stateRoot: root, now })).ok, true);
        assert.equal((await setOpsValue({ key, value: 11, by: 'GUARDIAN', why: 'simulated temporary ceiling', untilMs: until, restorePrevious: true }, { stateRoot: root, now })).ok, true);
        assert.equal(liveDeskStageSlots('cheap-check', { stateRoot: root, now: until - 1 })?.cap, 11);
        assert.equal(liveDeskStageSlots('cheap-check', { stateRoot: root, now: until })?.cap, 10);
        ctx.recorder.event('ceiling.expiry', { beforeExpiry: 11, afterExpiry: 10 });
        return simWorldFailure('Automatic raise and rollback remain unimplemented', 'scaffold: scene not implemented');
      } catch (error) {
        return simWorldFailure(error instanceof Error ? error.message : String(error), 'expiry check failed');
      }
    },
  },
];
