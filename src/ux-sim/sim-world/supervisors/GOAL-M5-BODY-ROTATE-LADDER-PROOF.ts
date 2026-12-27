// S: The shared body handler has four execution doors but no four-rung rotation proof.
// C/Q: Can unavailable bodies hand the same work on, stopping at the first success?
// A: Inject only door responses; run the real handler, policy reader and handoff publisher.
// This is a dispatch-boundary proof, not a live CLI/process lifecycle proof.
// setsid, double-fork, sync-busy, reaper, windows, inherited-fd: n/a (no processes spawned).
import { deepStrictEqual, equal, ok } from 'node:assert';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createBodyHandler, loadBodyHandlerPolicy, type BodyDoor } from '../../../graph-runner/body-handler.js';
import type { InProcessHandlerResult } from '../../../graph-runner/in-process-registry.js';
import { loadHeteroBodyContract, parseHandoffReference, verifyHandoffManifest, type HeteroDoor } from '../../../kit/hetero-body/contract.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-M5-BODY-ROTATE-LADDER-PROOF',
  title: 'Body rotation: hand main → child harness → subagent → mission',
  async run(ctx) {
    const contract = loadHeteroBodyContract();
    const shipped = loadBodyHandlerPolicy();
    // World facts: one available body per door. Names come from the shipped YAML.
    // The ordered stages are the cell's acceptance contract, not a new production ranking.
    const stages: readonly HeteroDoor[] = ['native', 'fleet-child-harness', 'subagent', 'mission'];
    const bodies = stages.map(door => {
      const body = Object.keys(shipped.bodies).find(id => contract.doors[id] === door);
      ok(body, `Missing policy body for ${door}`);
      return body;
    });
    const policy = { ...shipped, bodies: Object.fromEntries(bodies.map(body => [body, shipped.bodies[body]!])) };
    const weights = Object.fromEntries(bodies.map((body, index) => [body, bodies.length - index]));
    const goal = 'Write the ladder result in result.md';
    try {
      // Each rung succeeds in turn; later doors must never be called. Then exhaust all rungs.
      for (const winner of [...stages, 'none'] as const) {
        for (const failure of ['unavailable', 'rate-limit', 'timeout'] as const) {
          const workdir = join(ctx.universeRoot, `${winner}-${failure}`);
          mkdirSync(workdir, { recursive: true });
          const calls: string[] = [];
          const doors = Object.fromEntries(stages.map(door => [door, (async req => {
            calls.push(req.door);
            equal(req.door, door);
            equal(req.body, bodies[stages.indexOf(door)]);
            equal(req.goal, goal);
            equal(req.workdir, workdir);
            equal(req.runId, ctx.scenarioId);
            equal(req.node, winner);
            if (door !== winner) return { ended: failure, text: `Synthetic ${failure} at ${door}` };
            writeFileSync(join(req.workdir, 'result.md'), 'Ladder work completed.\n');
            return { ended: 'ok', text: 'Wrote result.md' };
          }) satisfies BodyDoor]));
          const handler = createBodyHandler({ doors, policy: () => policy, installed: () => true, fallbackWeights: () => weights });
          const result = await handler({ graphId: ctx.scenarioId, runId: ctx.scenarioId, nodeId: winner,
            input: { body: bodies[0], ask: goal, kind: 'doc', context: { workdir } }, outputs: {} }) as InProcessHandlerResult;
          const count = winner === 'none' ? stages.length : stages.indexOf(winner) + 1;
          deepStrictEqual(calls, stages.slice(0, count));
          const tried = result.evidence?.tried as { body: string; ended: string; why?: string }[];
          deepStrictEqual(tried.map(t => t.body), bodies.slice(0, count));
          deepStrictEqual(tried.map(t => t.ended), calls.map(door => door === winner ? 'ok' : failure));
          for (const [i, row] of tried.entries()) {
            if (row.ended !== 'ok') ok(row.why?.includes(`Synthetic ${failure} at ${calls[i]}`), `Expected Synthetic ${failure} at ${calls[i]}, got ${row.why}`);
          }
          equal(result.outcome, winner === 'none' ? 'failed' : 'done');
          const receipt = result.result as Record<string, unknown> | undefined;
          if (winner === 'none') {
            equal(result.ok, false);
            ok(result.error?.includes('no body could run'));
            equal(receipt, undefined);
          } else {
            equal(receipt?.body, bodies[count - 1]);
            equal(receipt?.door, winner);
            const ref = parseHandoffReference(receipt?.handoff_ref);
            ok(ref, 'The winning body must publish a handoff');
            const handoff = verifyHandoffManifest(contract, ref.artifactsDir, ref.manifestPath, ref.manifestSha256);
            ok(handoff.ok, 'The published handoff must verify');
            equal(handoff.outcome, 'ready');
            equal(handoff.readFile('result.md')?.toString(), 'Ladder work completed.\n');
          }
          ctx.recorder.event('body-rotate-ladder', { winner, failure, calls, tried, outcome: result.outcome });
        }
      }
      return { ok: true };
    } catch (error) {
      return { ok: false, reason: 'Body rotation ladder contract failed', diff: String(error) };
    }
  },
}];
