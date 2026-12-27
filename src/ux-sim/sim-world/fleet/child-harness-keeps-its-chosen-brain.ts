// A synthetic batch goes through the shipped plan parser, supply door, batch, fleet and child driver.
// Only the child process and its git/relay devices are synthetic.
import { EventEmitter } from 'node:events';
import type { ChildProcess } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parseGoalsText } from '../../../cli/fleet-cli.js';
import { brainReceiptFor, loadSupplyContract, type BrainSupplyPort } from '../../../kit/brain-supply/index.js';
import { inheritedRelayPin, liveRelayBodyEnv } from '../../../llm/brain-relay/body-door.js';
import { loadRelayPolicy } from '../../../llm/brain-relay/policy.js';
import { WorkerRegistryStore } from '../../../nexus/worker-registry/store.js';
import { createChildHarnessFleetDriver } from '../../../worker/fleet-child-harness.js';
import { withBrainReceipt, runFleetBatch } from '../../../worker/fleet-batch.js';
import { host, POLICY } from '../../../worker/fixtures/fleet-batch-policy.js';
import { createWorkerFleet } from '../../../worker/fleet.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CHILD-HARNESS-KEEPS-ITS-CHOSEN-BRAIN',
  title: 'A batch child keeps the brain chosen by its plan',
  async run(ctx) {
    const policy = loadRelayPolicy(resolve(import.meta.dir, '../../../../graphs/policies/llm/mix.yaml')).policy;
    const pinEnv = { ELANOUS_LLM_MODEL: 'hq:codex', ELANOUS_LLM_PROVIDER: 'openrouter', ELANOUS_BRAIN_RELAY_URL: 'http://relay.test:7841', ELANOUS_BRAIN_RELAY_FALLBACK_MODEL: 'fallback/model-x' };
    const pin = inheritedRelayPin(pinEnv, policy, ['fleet-capsule'], true);
    if (!pin.env) return { ok: false, reason: pin.why, diff: pin.why };
    const port: BrainSupplyPort = {
      resolve: name => name === 'default' ? { name, model: 'default-model', provider: 'openai-codex', billing: 'subscription' } : null,
      seed: b => ({ ELANOUS_LLM_MODEL: b.model, ...(b.provider ? { ELANOUS_LLM_PROVIDER: b.provider } : {}) }),
      ping: async () => ({ ok: true, toolCalls: 1 }), now: () => Date.parse('2026-12-11T02:15:00Z'),
    };
    const loaded = loadSupplyContract();
    const contract = { ...loaded, shapes: { ...loaded.shapes, code: { ...loaded.shapes.code!, ladder: ['default'] } } };
    const starts: Record<string, string>[] = [];
    const repo = join(ctx.universeRoot, 'chosen-brain-repo');
    mkdirSync(repo, { recursive: true });
    const store = new WorkerRegistryStore(':memory:');
    const driver = createChildHarnessFleetDriver({
      git: (_cwd, args) => { if (args[0] === 'worktree' && args[1] === 'add') mkdirSync(args[4]!, { recursive: true }); return args[0] === 'rev-parse' ? '0123456789abcdef0123456789abcdef01234567\n' : ''; },
      start: (_argv, _cwd, env) => {
        starts.push({ ...env });
        const child = Object.assign(new EventEmitter(), { stdout: new EventEmitter(), stderr: new EventEmitter(), kill: () => true });
        setTimeout(() => { child.stdout.emit('data', Buffer.from('{"sessionId":"s1","reply":"CHILD_HARNESS_END blocked synthetic"}\n')); child.emit('close', 0); }, 0);
        return child as unknown as ChildProcess;
      }, rssBytes: () => null,
    });
    const fleet = createWorkerFleet({ store, drivers: [driver] });
    const failures: string[] = [];
    try {
      for (const choice of ['hq:codex', 'hq:unknown-backend', undefined]) {
        const [goal] = parseGoalsText(JSON.stringify([{ id: choice ?? 'default', goal: 'fix the synthetic batch', ...(choice ? { brain: choice } : {}) }]));
        const before = starts.length;
        const req = { who: 'fleet@sim', what: goal!.id!, shape: 'code', how_many: 1, ...(goal!.brain ? { brain: goal!.brain } : {}) };
        const receipt = await brainReceiptFor(req, contract, port, choice ? { env: pin.env, backend: pin.backend, why: pin.why } : null);
        if (choice === 'hq:unknown-backend') {
          const invalidPin = inheritedRelayPin({ ...pinEnv, ELANOUS_LLM_MODEL: choice }, policy, ['fleet-capsule'], true);
          if (invalidPin.env || !invalidPin.why.includes(choice) || receipt.ok || !receipt.refused.includes(choice) || starts.length !== before) failures.push('unknown choice was not refused by name before start');
          continue;
        }
        if (!receipt.ok) { failures.push(receipt.refused); continue; }
        // This synthetic plan has no goal contract; do not pass the parser's unvalidated unknown across the batch boundary.
        const { contract: parsedContract, ...batchGoal } = goal!;
        if (parsedContract !== undefined) { failures.push('unexpected goal contract'); continue; }
        const batch = await runFleetBatch({ goals: [withBrainReceipt(batchGoal, receipt.receipt)], kind: 'child-harness', fleet,
          host: host(16), policy: POLICY, params: { repo, budget: JSON.stringify({ turns: 1 }) }, sleep: () => new Promise(r => setTimeout(r, 5)) });
        const started = starts[before];
        const recorded = batch.envelopes[0]?.selectedBrain?.model;
        const expected = choice ?? 'default-model';
        if (!started || started.ELANOUS_LLM_MODEL !== expected || recorded !== expected) failures.push(`start/record ${expected}: ${started?.ELANOUS_LLM_MODEL}/${recorded} (${batch.envelopes[0]?.summary ?? 'no envelope'})`);
        if (choice && started) {
          const door = liveRelayBodyEnv('self-implement', 'gpt-codex-test', { policy: () => policy, placement: () => ({ onHq: null, why: 'unknown' }), env: started, advertisedUrl: () => null, hasToken: () => true });
          if (door.ELANOUS_LLM_MODEL !== choice) failures.push(`child door changed ${choice} to ${door.ELANOUS_LLM_MODEL}`);
        }
      }
      ctx.recorder.event('fleet.chosen-brain', { starts: starts.map(e => e.ELANOUS_LLM_MODEL), failures });
      return failures.length ? { ok: false, reason: failures.join('; '), diff: failures.join('; ') } : { ok: true };
    } finally { store.close(); }
  },
}];
