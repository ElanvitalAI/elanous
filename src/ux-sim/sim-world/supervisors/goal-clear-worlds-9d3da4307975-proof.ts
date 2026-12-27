// GOAL-CLEAR-WORLDS-9D3DA4307975-PROOF — C1 E1 U1 · webchat-grounding worlds check and fleet-conductor capsule retry/PR harvest for CLEAR-WORLDS-9D3DA4307975
import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { nodeAutopsy, nodeHarvest, nodePlace, readLedger } from '../../../kit/fleet-conductor/graph-nodes.js';
import { splitFixture } from '../ops/fleet-decompose-launch-via-conductor.js';
import { runSimWorldPackInProcess } from '../kernel.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const id = 'GOAL-CLEAR-WORLDS-9D3DA4307975-PROOF';
const cellId = 'CLEAR-WORLDS-9D3DA4307975';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id,
    title: 'C1 E1 U1 · webchat-grounding worlds check and fleet-conductor capsule retry/PR harvest for CLEAR-WORLDS-9D3DA4307975',
    async run(ctx) {
      try {
        // C1: verify the webchat-grounding worlds pack passes in this test universe.
        // Under `bun test`, NODE_ENV=test defaults LLM selection to test-fake-llm unless ELANOUS_LLM_MODE=real.
        const packRoot = resolve(import.meta.dir, '../../worlds');
        const worldsRunDir = join(ctx.universeRoot, 'webchat-grounding-run');
        mkdirSync(worldsRunDir, { recursive: true });
        const savedLlmMode = process.env.ELANOUS_LLM_MODE;
        process.env.ELANOUS_LLM_MODE = 'real';
        let worldsOut: Awaited<ReturnType<typeof runSimWorldPackInProcess>>;
        try {
          worldsOut = await runSimWorldPackInProcess({
            world: 'webchat-grounding',
            seed: 1,
            engine: 'both',
            only: null,
            runDir: worldsRunDir,
            packRoot,
            expectFile: join(packRoot, 'expect', 'webchat-grounding.json'),
            expectBaseFile: null,
          });
        } finally {
          if (savedLlmMode === undefined) delete process.env.ELANOUS_LLM_MODE;
          else process.env.ELANOUS_LLM_MODE = savedLlmMode;
        }
        assert.equal(worldsOut.rows.length, 6, `expected 6 rows (3 scenes x 2 engines), got ${worldsOut.rows.length}`);
        for (const row of worldsOut.rows) {
          assert.equal(row.actual, 'pass', `expected ${row.scenario} (${row.engine}) actual=pass, got ${row.actual}`);
          assert.equal(row.verdict, 'pass', `expected ${row.scenario} (${row.engine}) verdict=pass, got ${row.verdict}`);
        }

        // E1 & U1: place CLEAR-WORLDS-9D3DA4307975 again after first capsule fails (pinned) and harvest with PR open.
        const sub = {
          id: cellId,
          title: `${cellId} verification and repair`,
          doneWhen: 'Reproduce the finding on main and verify the fix in a test universe.',
          files: ['src/ux-sim/sim-world/webchat-grounding/scenarios.ts'],
          dependsOn: [],
          sim: 'eln sim new supervisors/' + id,
        };
        const parent = { id: 'CLEAR-WORLDS', goal: sub.title };
        const plan = { subcells: [sub] };
        const envelope = (state: string, summary: string) => JSON.stringify({
          plan: { slots: { slots: 1 } },
          envelopes: [{ id: cellId, state, summary }],
        });

        let pinned = false;
        const { worker, d, trace } = await splitFixture(ctx.universeRoot, async () => {
          const first = readLedger(d).goals[cellId]!;
          nodeHarvest({ ...d, ports: { ...d.ports, readBatch: () => envelope('failed', 'mission startup failed before receipt') } });
          nodeAutopsy(d);
          nodePlace(d);
          const retry = readLedger(d).goals[cellId]!;
          // Empty poll and a concurrent placement tick must leave the second capsule pinned.
          nodeHarvest({ ...d, ports: { ...d.ports, readBatch: () => null } });
          nodePlace(d);
          const current = readLedger(d).goals[cellId]!;
          pinned = retry.status === 'placed' && !!retry.batch && retry.batch !== first.batch
            && current.batch === retry.batch && current.host === retry.host;
          return envelope('done', 'CHILD_RESULT ' + cellId + ' pr=56363 head=cccccccccccc');
        });

        await worker.register(sub, parent, plan);
        const result = await worker.runSubCell(sub, 1, parent, plan);
        const ledger = readLedger(d);
        const row = ledger.goals[cellId];
        const observed = {
          worldsRows: worldsOut.rows.length,
          worldsPass: worldsOut.rows.filter((r) => r.verdict === 'pass').length,
          pinned,
          batches: Object.keys(ledger.batches).length,
          status: row?.status,
          pr: row?.pr,
        };

        assert.equal(pinned, true, `expected capsule retry to stay pinned: ${JSON.stringify({ observed, trace })}`);
        assert.equal(observed.batches, 2);
        assert.equal(row?.status, 'done');
        assert.equal(row?.pr, 56363);
        assert.equal(result.pr, 56363);

        ctx.recorder.event('clear-worlds.verified', observed);
        ctx.recorder.event('simkit.metric', { tasks: 3, completed: 3, hints: 0, calls: 2, costUsd: 0, timeMs: 1 });
        return { ok: true };
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        return simWorldFailure('GOAL-CLEAR-WORLDS-9D3DA4307975-PROOF verification failed', msg);
      }
    },
  },
];
