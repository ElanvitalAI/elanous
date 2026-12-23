import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { mirrorTargets, runNode } from '../../../../graphs/loop-agents/guardian/nodes/codex-mirror.js';
import { resolveFacts } from '../../../kit/resource-facts/facts.js';
import { loadHostTagSchema } from '../../../kit/resource-facts/host-tags.js';
import { SIMKIT_METRIC_EVENT } from '../../simkit/receipt.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CODEX-MIRROR-HQ-SKIPPED',
  title: 'Tagged HQ host is excluded with skipped reason hq',
  run: async (ctx) => {
    const liveSchema = loadHostTagSchema();
    const schema = { ...liveSchema, topics: { ...liveSchema.topics, 'codex-mirror': { ...liveSchema.topics['codex-mirror']!, select: 'role:codex-mirror' } } };
    const hosts = Object.fromEntries(['mirror-a', 'mirror-b', 'mirror-hq'].map(host => [host, {
      roles: ['gate'], health: 'healthy', tags: ['role:codex-mirror'],
    }]));
    const facts = resolveFacts({ actors: null, ledger: null, policy: { hosts } as never, tagSchema: schema, hqHost: 'mirror-hq' });
    const root = mkdtempSync(join(ctx.universeRoot, 'codex-mirror-hq-'));
    try {
      // These made-up hosts are fixed servers; do not consult the live spot ledger.
      const spotHost = () => false;
      const direct = mirrorTargets(facts, schema, spotHost);
      const node = runNode('targets', { stateRoot: root, now: () => new Date('2026-12-09T08:00:00Z'), facts: () => facts, schema: () => schema, spotHost, push: () => { throw new Error('unexpected push'); }, renewRelay: () => [] });
      const expected = { selector: 'role:codex-mirror', targets: ['mirror-a', 'mirror-b'], skipped: [{ host: 'mirror-hq', reason: 'hq' }] };
      ctx.recorder.event('guardian.codex-mirror.hq-skipped', { direct, node });
      ctx.recorder.event(SIMKIT_METRIC_EVENT, { tasks: 2, completed: 2, hints: 0, calls: 2, timeMs: 15 });
      return isDeepStrictEqual(direct, expected) && isDeepStrictEqual(node, { outcome: 'ok', ...expected })
        ? { ok: true }
        : { ok: false, reason: 'codex-mirror-hq-skipped-mismatch', diff: `expected=${JSON.stringify(expected)} direct=${JSON.stringify(direct)} node=${JSON.stringify(node)}` };
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  },
}];
