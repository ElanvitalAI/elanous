// FULL-GATE-HOSTS-LEDGER — full-gate candidates come from hostsFor('full-gate') over the world ledger.
// The scene drives the real landing entry (ensurePrLandHeavyRemote) against a ledger written under
// ctx.universeRoot. Expected hosts are literals in this file, never values read back from the product.
import { join } from 'node:path';
import { readFileSync } from 'node:fs';
import { ensurePrLandHeavyRemote, fullGateHosts } from '../../../cli/pr-land-heavy-remote.js';
import { resetResourceFactsCache } from '../../../kit/resource-facts/facts.js';
import { recordWorldEvents } from '../../../resource-ledger/resource-ledger.js';
import { GATE_REMOTE_DEFAULTS, type RemoteRunOptions } from '../../../self-implement/gate-remote.js';
import type { SimWorldScenario, SimWorldScenarioContext } from '../types.js';

const HEAD = 'a'.repeat(40);
const MAIN = 'b'.repeat(40);
const RETIRED = ['minim5', 'mbp', 'msb1', 'minih', 'mshq', 'aws1', 'aws2', 'gcp1', 'elanainuc-wsl'];
const KEPT = ['ledger-gate-1', 'ledger-gate-2'];
const NEW_HOST = 'ledger-gate-3';

function writeHost(ledger: string, host: string, meta: Record<string, unknown>): void {
  recordWorldEvents([{ event: 'world-actor', at: '2026-12-13T00:00:00.000Z', by: 'loop:guardian',
    actor: { id: `host:${host}`, kind: 'host', mode: 'owner', registered: true, host, owner: 'RES', meta } }], ledger);
}

function seed(ledger: string, hosts: readonly string[]): void {
  for (const host of RETIRED) writeHost(ledger, host, { registryState: 'retired' });
  hosts.forEach((host, i) => writeHost(ledger, host, {
    roles: ['gate'], health: 'healthy', priority: i + 1, registryHealth: 'ready',
  }));
  resetResourceFactsCache();
}

/** Hosts the real entry tried, in order, against the ledger currently pointed at. */
function tried(evidenceDir: string, pr: number, configured: string): string[] {
  const hosts: string[] = [];
  ensurePrLandHeavyRemote({ pr, head: HEAD, main: MAIN, repo: '/repo', evidenceDir }, {
    settings: { ...GATE_REMOTE_DEFAULTS, host: configured, slotWaitSeconds: 0 },
    observe: () => {},
    runRemote: (options: RemoteRunOptions) => {
      hosts.push(options.host);
      return { kind: 'busy' };
    },
  });
  return hosts;
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'FULL-GATE-HOSTS-LEDGER',
    title: 'full-gate candidates come from the world ledger',
    async run(ctx: SimWorldScenarioContext) {
      const root = ctx.universeRoot;
      const ledger = join(root, 'events.jsonl');
      const evidenceDir = join(root, 'evidence');
      const saved = { ledger: process.env.RESOURCE_FACTS_LEDGER, policy: process.env.RESOURCE_FACTS_POLICY };
      process.env.RESOURCE_FACTS_LEDGER = ledger;
      process.env.RESOURCE_FACTS_POLICY = join(root, 'absent-policy.json');
      const diffs: string[] = [];
      try {
        // Guard the original hard-coded candidates independently of the dynamic routing checks.
        const source = readFileSync(new URL('../../../cli/pr-land-heavy-remote.ts', import.meta.url), 'utf8');
        for (const literal of ["'msb1'", "'minih'", "'elanainuc-wsl'", '"msb1"', '"minih"', '"elanainuc-wsl"']) {
          if (source.includes(literal)) diffs.push(`hard-coded full-gate host remains: ${literal}`);
        }
        seed(ledger, KEPT);
        const listed = tried(evidenceDir, 1401, 'not-in-ledger');
        if (listed.join(',') !== KEPT.join(',')) diffs.push(`candidates: expected ${KEPT.join(',')}, observed ${listed.join(',')}`);

        writeHost(ledger, KEPT[0]!, { registryState: 'retired' });
        resetResourceFactsCache();
        const afterRetire = tried(evidenceDir, 1402, KEPT[0]!);
        if (afterRetire.includes(KEPT[0]!)) diffs.push(`retired host was tried: ${afterRetire.join(',')}`);
        if (afterRetire.join(',') !== KEPT[1]) diffs.push(`after retire: expected ${KEPT[1]}, observed ${afterRetire.join(',')}`);

        writeHost(ledger, NEW_HOST, { roles: ['gate'], health: 'healthy', priority: 3, registryHealth: 'ready' });
        resetResourceFactsCache();
        const afterAdd = tried(evidenceDir, 1403, 'not-in-ledger');
        if (afterAdd.join(',') !== [KEPT[1], NEW_HOST].join(',')) diffs.push(`new host: expected ${KEPT[1]},${NEW_HOST}, observed ${afterAdd.join(',')}`);

        process.env.RESOURCE_FACTS_LEDGER = join(root, 'empty.jsonl');
        for (const host of [...RETIRED, ...KEPT, NEW_HOST]) writeHost(process.env.RESOURCE_FACTS_LEDGER, host, { registryState: 'retired' });
        resetResourceFactsCache();
        let called = false;
        const empty = ensurePrLandHeavyRemote({ pr: 1404, head: HEAD, main: MAIN, repo: '/repo', evidenceDir }, {
          settings: { ...GATE_REMOTE_DEFAULTS, host: 'msb1', slotWaitSeconds: 0 },
          observe: () => {},
          runRemote: () => { called = true; return { kind: 'busy' }; },
        });
        if (called) diffs.push('empty ledger ran a host');
        if (empty.ok || empty.source !== 'unmeasured' || empty.reason !== 'no-full-gate-host') diffs.push(`empty ledger: expected no-full-gate-host, observed ${empty.reason}`);
        if (fullGateHosts().length !== 0) diffs.push(`empty ledger list was ${fullGateHosts().join(',')}`);

        ctx.recorder.event('full-gate-hosts', { listed, afterRetire, afterAdd, empty: empty.reason });
        return diffs.length === 0 ? { ok: true } : { ok: false, reason: 'full-gate candidates did not follow the ledger', diff: diffs.join('\n') };
      } finally {
        if (saved.ledger === undefined) delete process.env.RESOURCE_FACTS_LEDGER; else process.env.RESOURCE_FACTS_LEDGER = saved.ledger;
        if (saved.policy === undefined) delete process.env.RESOURCE_FACTS_POLICY; else process.env.RESOURCE_FACTS_POLICY = saved.policy;
        resetResourceFactsCache();
      }
    },
  },
];
