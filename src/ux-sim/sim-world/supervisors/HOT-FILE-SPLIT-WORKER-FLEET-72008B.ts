import { deepStrictEqual, equal, throws } from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { parse, stringify } from 'yaml';
import { loadBackgroundWaitPolicy } from '../../../worker/capsule-background-wait.js';
import { loadRulesGatePolicy } from '../../../worker/capsule-rules-gate.js';
import { loadRepairTargetPolicy } from '../../../worker/capsule-repair-target.js';
import { loadSalvagePushPolicy } from '../../../worker/capsule-salvage-push.js';
import { workerFleetPolicyPath } from '../../../worker/fleet-policy.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'HOT-FILE-SPLIT-WORKER-FLEET-72008B',
  title: 'Worker fleet loads independent wait, rules gate, salvage and repair policies',
  async run(ctx) {
    const root = workerFleetPolicyPath(ctx.universeRoot);
    const dir = dirname(root);
    mkdirSync(dir, { recursive: true });
    const source = readFileSync(workerFleetPolicyPath(), 'utf8');
    writeFileSync(root, source);
    const lines = source.split('\n').length - 1;
    // Baseline from wc -l at 2202127a6a.
    equal(lines < 312, true);
    const driver = parse(source).drivers['child-harness'];
    const inline: Record<string, unknown> = {};
    for (const key of ['background_wait', 'rules_gate', 'salvage_push', 'repair_target']) {
      const file = 'capsule-' + key.replace('_', '-') + '.yaml';
      equal(driver[key], file);
      const text = readFileSync(join(dirname(workerFleetPolicyPath()), file), 'utf8');
      const block = parse(text);
      deepStrictEqual(Object.keys(block), [key]);
      inline[key] = block[key];
      writeFileSync(join(dir, file), text);
    }
    const repair = loadRepairTargetPolicy(root);
    equal(repair.runtime, 'graph-repair');
    equal(repair.remote, 'origin');
    deepStrictEqual(repair.pushOnTerminal, ['gate-failed']);
    equal(repair.commitMessage, 'repair #{pr}: capsule work on {branch} (from {head})');
    deepStrictEqual(loadSalvagePushPolicy(root), { remote: 'origin', branchPrefix: 'capsule/', titlePrefix: 'capsule salvage:' });
    ctx.recorder.event('fleet-policy', { lines, runtime: repair.runtime, terminal: repair.pushOnTerminal });

    const wait = loadBackgroundWaitPolicy(root);
    const gate = loadRulesGatePolicy(root);
    // A back-reference must fail validation without recursion or disabling the other policy.
    writeFileSync(join(dir, 'capsule-salvage-push.yaml'), 'salvage_push: worker-fleet.yaml\n');
    throws(() => loadSalvagePushPolicy(root), /salvage_push.remote: a non-empty string is required/);
    equal(loadRepairTargetPolicy(root).runtime, 'graph-repair');
    writeFileSync(root, 'drivers:\n  child-harness:\n    salvage_push: {remote: local, branch_prefix: tmp/, title_prefix: saved}\n');
    equal(loadSalvagePushPolicy(root).remote, 'local');
    writeFileSync(root, source);
    const change = (key: string, value: unknown) =>
      writeFileSync(join(dir, driver[key]), stringify({ [key]: value }));
    change('background_wait', { poll_ms: 17, max_wait_min: 2, max_rounds: 3, result_chars: 42 });
    equal(loadBackgroundWaitPolicy(root).pollMs, 17);
    deepStrictEqual(loadRulesGatePolicy(root), gate);
    change('rules_gate', { ...(inline.rules_gate as object), timeout_min: 0 });
    throws(() => loadRulesGatePolicy(root), /rules_gate.timeout_min/);
    change('background_wait', driver.background_wait);
    throws(() => loadBackgroundWaitPolicy(root), /background_wait.poll_ms/);
    writeFileSync(root, stringify({ drivers: { 'child-harness': inline } }));
    deepStrictEqual(loadBackgroundWaitPolicy(root), wait);
    deepStrictEqual(loadRulesGatePolicy(root), gate);
    ctx.recorder.event('capsule-policy', { pollMs: wait.pollMs, timeoutMin: gate.timeoutMin });
    return { ok: true };
  },
}];
