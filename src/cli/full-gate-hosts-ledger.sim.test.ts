// FULL-GATE-HOSTS-LEDGER — an empty full-gate ledger list is honest unmeasured, with no literal host fallback.
import { expect, test } from 'bun:test';
import { mkdtempSync } from 'node:fs';
import { join } from 'node:path';
import { ensurePrLandHeavyRemote, fullGateHosts } from './pr-land-heavy-remote.js';
import { recordWorldEvents } from '../resource-ledger/resource-ledger.js';
import { resetResourceFactsCache } from '../kit/resource-facts/facts.js';
import { GATE_REMOTE_DEFAULTS } from '../self-implement/gate-remote.js';

const HEAD = 'd'.repeat(40);
const MAIN = 'e'.repeat(40);

test('an empty full-gate ledger is unmeasured and tries no literal host', () => {
  const root = mkdtempSync(join('/tmp', 'full-gate-hosts-ledger-'));
  const ledger = join(root, 'events.jsonl');
  const saved = { ledger: process.env.RESOURCE_FACTS_LEDGER, policy: process.env.RESOURCE_FACTS_POLICY };
  process.env.RESOURCE_FACTS_LEDGER = ledger;
  process.env.RESOURCE_FACTS_POLICY = join(root, 'absent-policy.json');
  try {
    for (const host of ['minim5', 'mbp', 'msb1', 'minih', 'mshq', 'aws1', 'aws2', 'gcp1', 'elanainuc-wsl']) {
      recordWorldEvents([{ event: 'world-actor', at: '2026-12-13T00:00:00.000Z', by: 'loop:guardian',
        actor: { id: `host:${host}`, kind: 'host', mode: 'owner', registered: true, host, owner: 'RES',
          meta: { registryState: 'retired' } } }], ledger);
    }
    resetResourceFactsCache();
    expect(fullGateHosts()).toEqual([]);
    let called = false;
    const result = ensurePrLandHeavyRemote({ pr: 91, head: HEAD, main: MAIN, repo: '/repo', evidenceDir: join(root, 'evidence') }, {
      settings: { ...GATE_REMOTE_DEFAULTS, host: 'msb1', slotWaitSeconds: 0 },
      observe: () => {},
      runRemote: () => { called = true; return { kind: 'busy' }; },
    });
    expect(called).toBe(false);
    expect(result).toMatchObject({ ok: false, source: 'unmeasured', reason: 'no-full-gate-host', elapsedMs: 0 });
  } finally {
    if (saved.ledger === undefined) delete process.env.RESOURCE_FACTS_LEDGER; else process.env.RESOURCE_FACTS_LEDGER = saved.ledger;
    if (saved.policy === undefined) delete process.env.RESOURCE_FACTS_POLICY; else process.env.RESOURCE_FACTS_POLICY = saved.policy;
    resetResourceFactsCache();
  }
});
