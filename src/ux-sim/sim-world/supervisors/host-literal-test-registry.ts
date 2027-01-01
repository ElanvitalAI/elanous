import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

/** A private world registry for host literal simulation scenarios. */
export function hostLiteralTestRegistry(root: string): string {
  mkdirSync(root, { recursive: true });
  const ledger = join(root, 'host-literal-world.jsonl');
  const rows = ['gcp921', 'gcp922'].map(host => JSON.stringify({
    event: 'world-actor', at: '2026-01-01T00:00:00Z', by: 'GUARDIAN',
    actor: { id: `host:${host}`, kind: 'host', mode: 'owner', registered: true, host, declaredState: 'live', meta: { registryState: 'active' } },
  }));
  writeFileSync(ledger, rows.join('\n') + '\n');
  return ledger;
}
