import { copyFileSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { parse, stringify } from 'yaml';
import { loadAgentHomeostasis } from '../../../kit/homeostasis/spec.js';
import { liveAgentDefs, livePhasePolicy } from '../../../kit/op-phase/live.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'HOT-FILE-SPLIT-AGENT-7AB6BC',
  title: 'Train Manager loads phase and duty modules with inline YAML parity',
  async run(ctx) {
    const repo = resolve(import.meta.dir, '../../../..');
    const agentPath = 'graphs/loop-agents/train-manager';
    const source = join(repo, agentPath);
    const text = readFileSync(join(source, 'agent.yaml'), 'utf8');
    const doc = parse(text) as Record<string, unknown>;
    const inline = { ...doc };
    const splitRoot = join(ctx.universeRoot, 'split');
    const inlineRoot = join(ctx.universeRoot, 'inline');
    const splitDir = join(splitRoot, agentPath);
    const inlineDir = join(inlineRoot, agentPath);
    for (const root of [splitRoot, inlineRoot]) {
      mkdirSync(join(root, agentPath), { recursive: true });
      const triggers = join(root, 'graphs/triggers');
      mkdirSync(triggers, { recursive: true });
      const { registered_as: trigger } = doc.wake as { registered_as: string };
      copyFileSync(join(repo, 'graphs/triggers', `${trigger}.yaml`), join(triggers, `${trigger}.yaml`));
    }
    for (const field of ['phase', 'homeostasis']) {
      const ref = doc[field];
      if (typeof ref !== 'string') return { ok: false, diff: `expected sibling module for ${field}`, reason: `inline-${field}` };
      const fragment = readFileSync(join(source, ref), 'utf8');
      writeFileSync(join(splitDir, ref), fragment);
      inline[field] = parse(fragment);
    }
    writeFileSync(join(splitDir, 'agent.yaml'), text);
    writeFileSync(join(inlineDir, 'agent.yaml'), stringify(inline));

    const policy = livePhasePolicy(join(repo, 'graphs/policies/op-phase.yaml'));
    const splitPhase = liveAgentDefs(policy, splitRoot);
    const inlinePhase = liveAgentDefs(policy, inlineRoot);
    const policyPath = join(repo, 'graphs/policies/homeostasis.yaml');
    const splitDuty = loadAgentHomeostasis('train-manager', { repo: splitRoot, policyPath });
    const inlineDuty = loadAgentHomeostasis('train-manager', { repo: inlineRoot, policyPath });
    // A fragment can disappear while agent.yaml keeps the same mtime.
    unlinkSync(join(splitDir, String(doc.phase)));
    const missingPhase = liveAgentDefs(policy, splitRoot);
    unlinkSync(join(splitDir, String(doc.homeostasis)));
    const missingDuty = loadAgentHomeostasis('train-manager', { repo: splitRoot, policyPath });
    const observed = {
      phase: splitPhase.subs.length === 1 && splitPhase.errors.length === 0 &&
        isDeepStrictEqual(splitPhase.subs, inlinePhase.subs) && isDeepStrictEqual(splitPhase.bases, inlinePhase.bases),
      duties: splitDuty.spec !== null && isDeepStrictEqual(splitDuty, inlineDuty),
      missingModules: missingPhase.subs.length === 0 && missingPhase.errors.length === 1 &&
        missingDuty.adopted && missingDuty.spec === null && missingDuty.errors.length === 1,
    };
    ctx.recorder.event('train-manager.split', observed);
    return observed.phase && observed.duties && observed.missingModules
      ? { ok: true }
      : { ok: false, reason: 'split-inline-mismatch', diff: JSON.stringify(observed) };
  },
}];
