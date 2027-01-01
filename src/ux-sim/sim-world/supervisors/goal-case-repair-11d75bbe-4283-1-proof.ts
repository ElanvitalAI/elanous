import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { causeOf, loadCausePolicy, UNNAMED } from '../../../kit/fleet-conductor/failure-causes.js';
import { loadFleetConductorPolicy, nodeHarvest, readLedger, type ConductorPorts } from '../../../kit/fleet-conductor/graph-nodes.js';
import { failures } from '../../../kit/failure-inbox/index.js';
import type { SimWorldScenario } from '../types.js';

const sha = (ch: string) => ch.repeat(40);

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'GOAL-CASE-REPAIR-11D75BBE-4283-1-PROOF',
    title: 'Narrow repair-base-moved classification to pinned-base ancestry diagnostics',
    async run(ctx) {
      const policy = loadCausePolicy();

      // W1: pinned repair base non-ancestor diagnostic -> repair-base-moved
      const pinnedBaseReason = `repair-diff-refused Repair diff refused for ${sha('1')} at ${sha('2')}: Error: pinned repair base is not an ancestor of the proposed head`;
      const w1 = causeOf({ class: 'agent-fail', failureClass: 'repair-diff-refused', reason: pinnedBaseReason }, policy);
      assert.equal(w1.cause, 'repair-base-moved');

      // W2: a file-limit violation has its own name; a non-ancestor repair target and a Git ancestry-check error have none
      const fileLimitReason = `repair-diff-refused Repair diff refused for ${sha('1')} at ${sha('2')}: Error: files 7/60, outside target 4/3: a, b, c, d`;
      const targetAncestryReason = `repair-diff-refused Repair diff refused for ${sha('1')} at ${sha('2')}: Error: repair target is not an ancestor of the proposed head`;
      const gitErrorReason = `repair-diff-refused Repair diff refused for ${sha('1')} at ${sha('2')}: Error: could not check pinned repair base ancestry (git status 128)`;
      assert.equal(causeOf({ class: 'agent-fail', failureClass: 'repair-diff-refused', reason: fileLimitReason }, policy).cause, 'repair-scope-limit');
      for (const reason of [targetAncestryReason, gitErrorReason]) {
        const res = causeOf({ class: 'agent-fail', failureClass: 'repair-diff-refused', reason }, policy);
        assert.notEqual(res.cause, 'repair-base-moved');
        assert.equal(res.cause, UNNAMED);
      }

      // W3: the failed ancestry command, as older bodies print it -> repair-base-moved; the bare refusal prefix -> no name
      for (const reason of [
        `repair-diff-refused Repair diff refused for ${sha('1')} at ${sha('2')}: Error: Command failed: git merge-base --is-ancestor ${sha('3')} ${sha('2')}`,
        `git merge-base --is-ancestor ${sha('3')} ${sha('2')}`,
      ]) assert.equal(causeOf({ class: 'agent-fail', failureClass: 'repair-diff-refused', reason }, policy).cause, 'repair-base-moved');
      assert.equal(causeOf({ class: 'agent-fail', failureClass: 'repair-diff-refused', reason: 'repair-diff-refused Repair diff refused for 0000000000' }, policy).cause, UNNAMED);

      // Drive real harvest path in ctx.universeRoot for a refusal that has no name
      const dir = join(ctx.universeRoot, 'loop-agents', 'fleet-conductor');
      mkdirSync(dir, { recursive: true });
      const conductorPolicy = loadFleetConductorPolicy();
      const goalId = 'CASE-REPAIR-11D75BBE-4283-1-SIM';
      const letters = new Map<string, string>();
      const ports = {
        hosts: () => ['sim-host'],
        preemptible: () => false,
        batchHost: (hostname: string) => ({ hostname, totalRamMb: 65536, freeRamMb: 60000, cpus: 8, load1: 1 }),
        accountPin: () => ({ account: null, why: 'sim' }),
        failureFacts: () => new Map(),
        openRepairs: () => [],
        findEvidence: () => ({ files: [] }),
        readBatch: () => JSON.stringify({ plan: { slots: { slots: 1 } }, envelopes: [{ id: goalId, state: 'failed', summary: targetAncestryReason }] }),
        launch: () => ({ ok: true, detail: 'launched' }),
        mail: (key: string, _from: string, _to: string, body: string) => { letters.set(key, body); return true; },
      } as unknown as ConductorPorts;
      const deps = { dir, now: new Date('2026-12-28T00:00:00Z'), policy: conductorPolicy, ports, runId: 'proof' };
      writeFileSync(join(dir, 'ledger.json'), JSON.stringify({
        goals: { [goalId]: { id: goalId, version: 'test', kind: 'implement', world: 'ops', priority: 'P0', title: goalId, done: '', route: 'goal', why: '', status: 'placed', attempts: 0, at: '2026-12-28T00:00:00Z', triedHosts: [], batch: 'b1' } },
        batches: { b1: { id: 'b1', host: 'sim-host', goals: [goalId], executionPath: 'batch', state: 'placed', at: '2026-12-28T00:00:00Z' } },
        pregates: {},
      }));
      nodeHarvest(deps, undefined, new Set(['b1']));
      const outcome = readLedger(deps).batches.b1?.outcomes?.[0];
      assert.ok(outcome);
      assert.notEqual(outcome.cause, 'repair-base-moved');
      assert.equal(outcome.cause, UNNAMED);
      // The harvest files a refused repair in the failure inbox under what was refused; no letter goes out for each one.
      assert.deepEqual(failures(ctx.universeRoot).map(row => row.ref), ['repair-diff-refused:Error: repair target is not an ancestor of the proposed head']);
      assert.equal(letters.size, 0);

      ctx.recorder.event('repair-base-moved-narrowed', { w1: w1.cause, harvestedCause: outcome.cause });
      return { ok: true };
    },
  },
];
