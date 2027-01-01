import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { loadHostTagSchema, ratchetGateHosts } from '../../../kit/resource-facts/host-tags.js';
import type { HostFact } from '../../../kit/resource-facts/types.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GATE-HOSTS-EFFECTIVE-TAGS',
  title: 'Ratchet keeps msb1 eligible when registry tags omit its gate role',
  async run(ctx) {
    // Supply raw facts. resolveFacts would already have added role:gate before dispatch.
    const ready = { health: 'healthy', source: 'ledger', paid: false, paidApproved: false,
      hq: false, priority: 1, ncpu: null, note: null } as const;
    const registry = join(ctx.universeRoot, 'hosts.json');
    writeFileSync(registry, JSON.stringify([
      { ...ready, host: 'msb1', roles: ['gate'], tags: ['body:codex=ok', 'shell:keys', 'body:codex=ok'] },
      { ...ready, host: 'other', roles: ['test'], tags: ['shell:keys'] },
      { ...ready, host: 'empty', roles: ['gate'], tags: [] },
      { ...ready, host: 'legacy', roles: ['gate'] },
      { ...ready, host: 'explicit', roles: [], tags: ['role:gate'] },
      { ...ready, host: 'reserved', health: 'reserved', roles: ['gate'], tags: ['role:gate'] },
      { ...ready, host: 'retired', state: 'retired', roles: ['gate'], tags: ['role:gate'] },
    ] satisfies HostFact[]));
    const rows: HostFact[] = JSON.parse(readFileSync(registry, 'utf8'));
    const schema = loadHostTagSchema();
    const observed = {
      incident: ratchetGateHosts(rows.slice(0, 2), schema),
      requested: ratchetGateHosts(rows, schema, ['explicit', 'other', 'legacy', 'empty', 'reserved', 'retired', 'msb1', 'msb1']),
    };
    const expected = { incident: ['msb1'], requested: ['explicit', 'legacy', 'empty', 'msb1'] };
    ctx.recorder.event('ratchet-gate-hosts', { observed, expected });
    if (!isDeepStrictEqual(observed, expected)) {
      return simWorldFailure(JSON.stringify({ observed, expected }), 'Ratchet selected the wrong gate hosts');
    }
    return { ok: true };
  },
}];
