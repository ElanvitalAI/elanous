import { deepStrictEqual, equal, throws } from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { parse } from 'yaml';
import { loadRepairTargetPolicy } from '../../../worker/capsule-repair-target.js';
import { loadSalvagePushPolicy } from '../../../worker/capsule-salvage-push.js';
import { workerFleetPolicyPath } from '../../../worker/fleet-policy.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'HOT-FILE-SPLIT-WORKER-FLEET-72008B',
  title: 'Worker fleet loads independent salvage and PR repair policies',
  async run(ctx) {
    const root = workerFleetPolicyPath(ctx.universeRoot);
    const dir = dirname(root);
    mkdirSync(dir, { recursive: true });
    const source = readFileSync(workerFleetPolicyPath(), 'utf8');
    writeFileSync(root, source);
    const lines = source.split('\n').length - 1;
    // Baseline from wc -l at 608996769372.
    equal(lines < 349, true);
    const driver = parse(source).drivers['child-harness'];
    for (const [key, file] of [['repair_target', 'capsule-repair-target.yaml'], ['salvage_push', 'capsule-salvage-push.yaml']] as const) {
      equal(driver[key], file);
      const text = readFileSync(join(dirname(workerFleetPolicyPath()), file), 'utf8');
      deepStrictEqual(Object.keys(parse(text)), [key]);
      writeFileSync(join(dir, file), text);
    }
    const repair = loadRepairTargetPolicy(root);
    equal(repair.runtime, 'graph-repair');
    equal(repair.remote, 'origin');
    deepStrictEqual(repair.pushOnTerminal, ['gate-failed']);
    equal(repair.commitMessage, 'repair #{pr}: capsule work on {branch} (from {head})');
    deepStrictEqual(loadSalvagePushPolicy(root), { remote: 'origin', branchPrefix: 'capsule/', titlePrefix: 'capsule salvage:' });
    ctx.recorder.event('fleet-policy', { lines, runtime: repair.runtime, terminal: repair.pushOnTerminal });

    // A back-reference must fail validation without recursion or disabling the other policy.
    writeFileSync(join(dir, 'capsule-salvage-push.yaml'), 'salvage_push: worker-fleet.yaml\n');
    throws(() => loadSalvagePushPolicy(root), /salvage_push.remote: a non-empty string is required/);
    equal(loadRepairTargetPolicy(root).runtime, 'graph-repair');
    writeFileSync(root, 'drivers:\n  child-harness:\n    salvage_push: {remote: local, branch_prefix: tmp/, title_prefix: saved}\n');
    equal(loadSalvagePushPolicy(root).remote, 'local');
    return { ok: true };
  },
}];
