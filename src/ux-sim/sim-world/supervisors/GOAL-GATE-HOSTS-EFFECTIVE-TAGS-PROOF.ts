import { isDeepStrictEqual } from 'node:util';
import { resolveFacts } from '../../../kit/resource-facts/facts.js';
import { loadHostTagSchema, ratchetGateHosts } from '../../../kit/resource-facts/host-tags.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-GATE-HOSTS-EFFECTIVE-TAGS-PROOF',
  title: 'Ratchet keeps gate roles through registry tag updates and respects reservations',
  async run({ seed, recorder }) {
    const schema = loadHostTagSchema();
    const gate = `gate-${seed}`;
    const shard = `shard-${seed}`;
    const { hosts } = resolveFacts({ ledger: null, actors: [], tagSchema: schema, policy: { hosts: {
      [gate]: { roles: ['gate'], health: 'healthy' },
      [shard]: { roles: ['test'], health: 'healthy' },
    } } });
    // Replace precomputed tags with raw registry updates at the dispatch boundary.
    const worker = hosts.find(h => h.host === gate)!;
    const tagged = { ...worker, tags: ['role:hand'] };
    const declared = { ...hosts.find(h => h.host === shard)!, tags: [schema.purposeTags.tsc!] };
    const pool = ratchetGateHosts([tagged], schema);
    recorder.event('ratchet.registry-update', { tags: tagged.tags, roles: tagged.roles, pool });

    const requested = [shard, gate, shard];
    const placement = ratchetGateHosts([{ ...worker, tags: [] }, declared], schema, requested);
    const reserved = ratchetGateHosts([{ ...tagged, health: 'reserved' }, declared], schema, requested);
    recorder.event('ratchet.placement', { requested, placement, reserved });
    const actual = { pool, placement, reserved };
    const expected = { pool: [gate], placement: [shard, gate], reserved: [shard] };
    if (!isDeepStrictEqual(actual, expected))
      return simWorldFailure(`Expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
    return { ok: true };
  },
}];
