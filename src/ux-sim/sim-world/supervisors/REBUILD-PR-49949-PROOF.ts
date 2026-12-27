// PR #49949: replay the existing migration and boundary scenes against the real entry points.
import { strict as assert } from 'node:assert';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { getElanousConfigDirOverride, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { issueBrainReceipt, type SupplyContract } from '../../../kit/brain-supply/index.js';
import { resolveBrain, seedBrainEnv } from '../../../kit/brain-supply/live.js';
import { simWorldScenarios as migration } from './agy-relay-quota-legacy-marker-migrate.js';
import { simWorldScenarios as pools } from '../ops/agy-pool-payer-split.js';
import { RelayAdmission } from '../../../llm/brain-relay/admission.js';
import { loadRelayPolicy, relayBrainFor } from '../../../llm/brain-relay/policy.js';
import { llmMixPath } from '../../../kit/resource-facts/llm-mix.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'REBUILD-PR-49949-PROOF', title: 'Legacy quota migration, relay boundaries and ad-hoc ACP receipt',
  async run(ctx) {
    const config = getElanousConfigDirOverride(), source = getElanousConfigDirOverrideSource();
    try {
      for (const scene of [...migration, ...pools]) {
        const universeRoot = join(ctx.universeRoot, scene.id);
        mkdirSync(universeRoot, { recursive: true });
        setElanousConfigDir(universeRoot);
        const outcome = await scene.run({ ...ctx, universeRoot });
        assert.equal(outcome.ok, true, `${scene.id}: ${outcome.ok ? '' : outcome.diff}`);
      }
    } finally {
      if (config === undefined) resetElanousConfigDir(); else setElanousConfigDir(config, source);
    }
    // The old session scene includes Claude in automatic order, but main now
    // explicitly keeps it by-name only. Pin the current relay boundary instead.
    const relay = loadRelayPolicy(llmMixPath()).policy;
    assert.deepEqual(relay.order, ['agy', 'codex', 'grok']);
    assert.equal(relayBrainFor(relay, 'spot-capsule', false).model, 'hq:agy');
    const admission = new RelayAdmission(relay, { payerFactor: payer => payer === relay.backends.agy!.payer ? 0 : null });
    const denied = await admission.admit('agy', 'probe', undefined, { queue: false });
    assert.equal(denied.ok, false);
    if (!denied.ok) assert.equal(denied.refusal, 'payer-at-cap');
    assert.equal(relayBrainFor(relay, 'spot-capsule', false, payer => payer === relay.backends.agy!.payer ? 0 : null).model, 'hq:codex');
    const name = 'agy:future-vendor-model';
    const contract: SupplyContract = { shapes: { sim: { needs: ['tools'], ladder: [], receiptTtlMin: 10 } }, defaultShape: 'sim', pingTimeoutS: 1 };
    const pinged: string[] = [];
    const receipt = await issueBrainReceipt({ who: 'sim', what: 'ad-hoc', shape: 'sim', how_many: 1, brain: name }, contract, {
      resolve: resolveBrain, seed: seedBrainEnv, now: () => Date.now(),
      ping: async brain => { pinged.push(brain.model); return { ok: true, toolCalls: 1 }; },
    });
    assert.equal(receipt.ok, true);
    assert.deepEqual(pinged, [name]);
    if (receipt.ok) assert.equal(receipt.receipt.brain.poolKey, undefined);
    ctx.recorder.event('rebuild.49949', { migration: migration.length, pools: pools.length, relayOrder: relay.order, pinged });
    return { ok: true };
  },
}];
