import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseLandTrainPolicy } from '../../../land-graph/train/plan.js';
import { proofOnly, type ProofFacts } from '../../../land-graph/train/proof-only.js';
import type { SimWorldScenario } from '../types.js';

const id = 'GOAL-FU-MAIN-4E2622A5CF08F83DF079-PROOF';
const cell = 'ELAN-ASK-RUN-B616CBCB-80BB-4023-9532-FE6925869D64-6-REST-E1';
const repo = resolve(import.meta.dir, '../../../..');
const testFile = 'src/ux-sim/sim-world/graph/elan-ask-run-b616cbcb-80bb-4023-9532-fe6925869d64-6-rest-e1.test.ts';
const testName = 'PR #57318 graph proof keeps old-form and Weave weekly-lesson behavior and clears proof-only';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id,
  title: 'Recovery: PR 57318 exact proof-only refusal and real graph proof on this checkout',
  async run(ctx) {
    const policy = parseLandTrainPolicy(readFileSync(join(repo, 'graphs/policies/land-train.yaml'), 'utf8'));
    assert.ok(policy.proofOnly && policy.systemLands);
    const facts: ProofFacts = { ...policy.proofOnly, kinds: policy.systemLands.kinds, body: `칸: ${cell}`, names: [cell], cells: [{ id: cell, kind: 'code', owner: 'TC' }] };
    const files = [
      { path: 'src/ux-sim/sim-world/graph/elan-ask-run-b616cbcb-80bb-4023-9532-fe6925869d64-6-rest-e1.test.ts', removed: '0' },
      { path: 'src/ux-sim/sim-world/graph/elan-ask-run-b616cbcb-80bb-4023-9532-fe6925869d64-6-rest-e1.ts', removed: '0' },
      { path: 'src/ux-sim/worlds/expect/graph/elan-ask-run-b616cbcb-80bb-4023-9532-fe6925869d64-6-rest-e1.json', removed: '0' },
    ];
    const expected = { cell, owner: 'TC', reason: `proof only: ${cell} asks for a repair and this changes no product line. Add it, or write «Changes: tests only — <why>» in the body.` };
    assert.deepEqual(proofOnly(files, facts), expected);
    assert.equal(proofOnly(files, { ...facts, body: 'Changes: tests only — exercises the graph proof' }), null);

    // This is a synthetic regression, not removal of a repair: main was already green.
    const source = readFileSync(join(repo, 'src/land-graph/train/proof-only.ts'), 'utf8');
    const original = 'noProduct(files, facts) ? proofAsks(facts) : null';
    assert.equal(source.split(original).length, 2);
    const scratch = join(ctx.universeRoot, 'mutation');
    mkdirSync(scratch, { recursive: true });
    symlinkSync(join(repo, 'src/land-graph/train/system-share.ts'), join(scratch, 'system-share.ts'));
    const mutant = join(scratch, 'proof-only.ts');
    writeFileSync(mutant, source.replace(original, 'null'));
    const broken = await import(pathToFileURL(mutant).href) as typeof import('../../../land-graph/train/proof-only.js');
    assert.throws(() => assert.deepEqual(broken.proofOnly(files, facts), expected), assert.AssertionError, 'the exact-refusal check must fail when the refusal is removed');

    const run = spawnSync(process.execPath, ['test', testFile, '--test-name-pattern', testName], { cwd: repo, encoding: 'utf8', timeout: 120_000, env: { ...process.env, FORCE_COLOR: '0' } });
    const output = `${run.stdout ?? ''}\n${run.stderr ?? ''}`;
    assert.equal(run.error, undefined, String(run.error));
    assert.equal(run.signal, null, output);
    assert.equal(run.status, 0, output);
    assert.match(output, /^\s*1 pass\s*$/m);
    assert.match(output, /^\s*0 fail\s*$/m);
    ctx.recorder.event('proof-only-recovery', { test: testName, syntheticMutation: 'missing refusal rejected', output: output.slice(-1000) });
    return { ok: true };
  },
}];
