import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { recordWorldEvents } from '../resource-ledger/resource-ledger.js';
import { resetResourceFactsCache } from '../kit/resource-facts/facts.js';

// Supply guardian evidence independently of the caller's review-cap and SSH process samples.
export function reviewWorld(hosts: readonly { host: string }[]) {
  const root = mkdtempSync('/tmp/review-world-');
  const previous = process.env.RESOURCE_FACTS_LEDGER;
  const ledger = process.env.RESOURCE_FACTS_LEDGER = join(root, 'world');
  const at = new Date().toISOString();
  for (const { host } of hosts) recordWorldEvents([{ event: 'world-actor', at, by: 'loop:guardian',
    actor: { id: 'host:' + host, host, kind: 'host', mode: 'owner', registered: true, owner: 'RES',
      meta: { roles: ['review'], health: 'healthy', registryHealth: 'ready', factsAt: at, ncpu: 32,
        load1: 0, memAvailGb: 64 } } }], ledger);
  return () => {
    if (previous === undefined) delete process.env.RESOURCE_FACTS_LEDGER; else process.env.RESOURCE_FACTS_LEDGER = previous;
    resetResourceFactsCache();
    rmSync(root, { recursive: true, force: true });
  };
}
