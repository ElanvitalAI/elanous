import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { dispatchOnce, fileDeskStore, matchesHostTags, submit } from '../../../kit/gate-desk/index.js';
import { loadJobKinds } from '../../../kit/gate-desk/live.js';
import { gatePlacement } from '../../../kit/gate-desk/placement.js';
import { resetResourceFactsCache } from '../../../kit/resource-facts/facts.js';

test.each(['e4-evidence', 'sim-scene'])('%s waits for confirmed capability without guardian load', kind => {
  const root = mkdtempSync('/tmp/desk-caps-');
  const saved = process.env.RESOURCE_FACTS_LEDGER;
  process.env.RESOURCE_FACTS_LEDGER = join(root, 'missing.jsonl');
  try {
    const store = fileDeskStore(root);
    const kinds = loadJobKinds();
    const spec = kinds.kinds.get(kind)!;
    const tags = [spec.requiredHostTag!];
    const host = crypto.randomUUID();
    const events: Record<string, unknown>[] = [];
    const place = gatePlacement(Date.now(), { event: row => events.push(row) });
    const request = { kind, purpose: 'test-run' as const, allows: (t?: readonly string[]) => matchesHostTags(spec, t) };
    // Exercise fallback independently of dispatch's earlier room filter.
    expect(place({ ...request, candidates: [{ host }] })).toEqual([]);
    expect(events.at(-1)).toMatchObject({ chosen: null, why: expect.stringContaining('queued') });
    expect(place({ ...request, candidates: [{ host, tags: [...tags, spec.excludedHostTag!] }] })).toEqual([]);
    expect(place({ ...request, candidates: [{ host, tags }] })).toEqual([host]);

    const params = { cell: 'proof', build: 'abc', world: 'supervisors', scene: 'proof', pr: '1', head: 'abc' };
    const { job } = submit(store, kinds, { kind, by: 'OP', params }, 0);
    const deps = { nowMs: 1, runnerHost: root, alive: () => true, kill() {}, launch: () => 1,
      registryHosts: () => new Set([host]), room: () => [{ host, free: spec.slots }] };
    for (const placement of [undefined, place]) {
      const report = dispatchOnce(store, kinds, { ...deps, place: placement });
      expect(report.launched).toEqual([]);
      expect(report.queued[kind]?.count).toBe(1);
      expect(report.capabilityWaiting?.[0]).toMatchObject({ key: job.key, why: expect.stringContaining(tags[0]!) });
    }
    const recovered = dispatchOnce(store, kinds, { ...deps, place, room: () => [{ host, free: spec.slots, tags }] });
    expect(recovered.launched.map(j => j.host)).toEqual([host]);
  } finally {
    if (saved === undefined) delete process.env.RESOURCE_FACTS_LEDGER;
    else process.env.RESOURCE_FACTS_LEDGER = saved;
    resetResourceFactsCache();
    rmSync(root, { recursive: true, force: true });
  }
});
