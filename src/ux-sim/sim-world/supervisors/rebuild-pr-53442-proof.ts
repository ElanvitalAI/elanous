// Bounded registry fallback through the real facts and routing paths; only the ledger and clock are synthetic.
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { recordWorldEvents } from '../../../resource-ledger/resource-ledger.js';
import { resetResourceFactsCache, resourceFacts } from '../../../kit/resource-facts/facts.js';
import { hostsFor } from '../../../kit/resource-facts/route.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'REBUILD-PR-53442-PROOF',
  title: 'Bounded last registry reading',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'registry-proof');
    mkdirSync(root, { recursive: true });
    const oldState = process.env.ELANOUS_STATE_DIR;
    process.env.ELANOUS_STATE_DIR = join(root, 'state');
    const ledger = join(root, 'events.jsonl');
    const policy = join(root, 'missing-policy.json');
    const at = '2026-12-01T00:00:00.000Z';
    const read = (when: string, path = ledger, allowFallback = true) => {
      resetResourceFactsCache();
      return resourceFacts({ ledgerPath: path, policyFile: policy, now: new Date(when), fresh: true, closedWorld: true, allowFallback });
    };
    try {
      recordWorldEvents([{ event: 'world-actor', at, by: 'loop:guardian', actor: {
        id: 'host:proof-worker', kind: 'host', mode: 'owner', registered: true, host: 'proof-worker', owner: 'RES',
        meta: { registryHealth: 'ready', roles: ['test', 'gate'] },
      } }], ledger);
      const live = read(at);
      rmSync(ledger);
      const bounded = read('2026-12-01T01:00:00.000Z');
      const expired = read('2026-12-01T01:00:00.001Z');
      const future = read('2026-11-30T23:59:59.999Z');
      const disabled = read('2026-12-01T00:01:00.000Z', ledger, false);
      const other = read('2026-12-01T00:01:00.000Z', join(root, 'other.jsonl'));
      writeFileSync(ledger, 'broken json\n');
      const broken = read('2026-12-01T00:01:00.000Z');
      const seen = {
        live: hostsFor('tsc', { facts: live }).includes('proof-worker'),
        bounded: hostsFor('tsc', { facts: bounded }).includes('proof-worker'),
        age: bounded.fallbackAgeMin,
        warning: bounded.warnings.some(w => w.includes('using cached world ledger from 60 min ago')),
        expired: expired.registryRead,
        future: future.registryRead,
        disabled: disabled.registryRead,
        other: other.registryRead,
        broken: broken.fallbackAgeMin,
      };
      ctx.recorder.event('registry-fallback', seen);
      // source: graphs/policies/host-availability.yaml · the 60-minute limit is inclusive.
      if (JSON.stringify(seen) !== JSON.stringify({ live: true, bounded: true, age: 60, warning: true, expired: false, future: false, disabled: false, other: false, broken: 1 })) {
        return { ok: false, diff: `bounded registry selection: ${JSON.stringify(seen)}` };
      }
      return { ok: true };
    } finally {
      if (oldState === undefined) delete process.env.ELANOUS_STATE_DIR; else process.env.ELANOUS_STATE_DIR = oldState;
      resetResourceFactsCache();
    }
  },
}];
