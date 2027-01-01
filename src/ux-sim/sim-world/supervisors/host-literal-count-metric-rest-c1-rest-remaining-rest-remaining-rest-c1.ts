import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { runHostLiteralMetricsGate } from '../../../../scripts/ci-host-path-literal-gate.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'HOST-LITERAL-COUNT-METRIC-REST-C1-REST-REMAINING-REST-REMAINING-REST-C1',
  title: 'Explicit ledger cloud aliases are counted',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'alias-metric');
    const put = (file: string, text: string) => { const p = join(root, file); mkdirSync(dirname(p), { recursive: true }); writeFileSync(p, text); };
    put('ledger.jsonl', JSON.stringify({ event: 'world-actor', at: '2026-12-24T00:00:00Z', by: 'SIM', actor: { id: 'host:orchid-node', kind: 'host', mode: 'owner', registered: true, host: 'orchid-node', meta: { tags: ['cloud-name:indigo-cloud'] } } }) + '\n');
    put('graphs/policies/worker.yaml', 'host: indigo-cloud\n');
    put('src/worker.ts', "const host = 'indigo-cloud';\n");
    put('scripts/deploy.sh', 'ssh indigo-cloud\n');
    put('scripts/host-name-literal-baseline.json', '{"metric":"v10-77d45d3a6e2c","count":2,"owner":"GUARDIAN"}');
    const output: string[] = [];
    runHostLiteralMetricsGate({ cwd: root, ledgerPath: join(root, 'ledger.jsonl'), log: s => output.push(s), error: s => output.push(s) });
    if (!output.includes('registered-host-name-literal-count: 3') || !output.includes('host-name-literal-increase: owner=GUARDIAN baseline=2 current=3 increase=1')) return simWorldFailure(`expected alias count and owner row: ${output.join('; ')}`);
    const row = (kind: string, host: string, state: string, alias: string) => JSON.stringify({ event: 'world-actor', at: '2026-12-24T00:00:00Z', by: 'SIM', actor: { id: `${kind}:${host}`, kind, mode: 'owner', registered: true, host, meta: { registryState: state, tags: [`cloud-name:${alias}`] } } });
    put('ledger.jsonl', [row('vm', 'old-node', 'active', 'stale-cloud'), row('host', 'old-node', 'retired', 'old-cloud'), row('vm', 'live-node', 'retired', 'stale-alias'), row('host', 'live-node', 'active', 'current-alias'), row('vm', 'vm-node', 'active', 'vm-cloud')].join('\n') + '\n');
    put('graphs/policies/worker.yaml', '');
    put('scripts/deploy.sh', '');
    put('src/worker.ts', "const hosts = 'old-node stale-cloud old-cloud stale-alias live-node current-alias vm-node vm-cloud';\n");
    const lifecycle: string[] = [];
    runHostLiteralMetricsGate({ cwd: root, ledgerPath: join(root, 'ledger.jsonl'), log: s => lifecycle.push(s), error: s => lifecycle.push(s) });
    if (!lifecycle.includes('registered-host-name-literal-count: 4')) return simWorldFailure(`expected active owner vocabulary count 4: ${lifecycle.join('; ')}`);
    put('ledger.jsonl', JSON.stringify({ event: 'world-actor', at: '2026-12-24T00:00:00Z', by: 'SIM', actor: { id: 'host:atlas-box', kind: 'host', mode: 'owner', registered: true, host: 'admin@atlas-box:2222', meta: { tags: ['cloud-name:blue-box'] } } }) + '\n');
    put('src/worker.ts', "const hosts = 'atlas-box blue-box';\n");
    const explicit: string[] = [], environment: string[] = [];
    const ledger = join(root, 'ledger.jsonl');
    runHostLiteralMetricsGate({ cwd: root, ledgerPath: ledger, log: s => explicit.push(s), error: s => explicit.push(s) });
    const prior = process.env.RESOURCE_FACTS_LEDGER;
    try {
      process.env.RESOURCE_FACTS_LEDGER = ledger;
      runHostLiteralMetricsGate({ cwd: root, log: s => environment.push(s), error: s => environment.push(s) });
    } finally {
      if (prior === undefined) delete process.env.RESOURCE_FACTS_LEDGER; else process.env.RESOURCE_FACTS_LEDGER = prior;
    }
    if (!explicit.includes('registered-host-name-literal-count: 2') || !environment.includes('registered-host-name-literal-count: 2')) return simWorldFailure(`expected path parity: ${explicit.join('; ')} / ${environment.join('; ')}`);
    put('ledger.jsonl', [row('vm', 'Mixed-node', 'active', 'stale-cloud'), row('host', 'mixed-node', 'retired', 'old-cloud'), row('host', 'fresh-node', 'active', 'fresh-cloud')].join('\n') + '\n');
    put('src/worker.ts', "const hosts = 'stale-cloud old-cloud fresh-node fresh-cloud';\n");
    const caseExplicit: string[] = [], caseEnvironment: string[] = [];
    runHostLiteralMetricsGate({ cwd: root, ledgerPath: ledger, log: s => caseExplicit.push(s), error: s => caseExplicit.push(s) });
    try {
      process.env.RESOURCE_FACTS_LEDGER = ledger;
      runHostLiteralMetricsGate({ cwd: root, log: s => caseEnvironment.push(s), error: s => caseEnvironment.push(s) });
    } finally {
      if (prior === undefined) delete process.env.RESOURCE_FACTS_LEDGER; else process.env.RESOURCE_FACTS_LEDGER = prior;
    }
    if (!caseExplicit.includes('registered-host-name-literal-count: 2') || !caseEnvironment.includes('registered-host-name-literal-count: 2')) return simWorldFailure(`expected case-insensitive owner parity: ${caseExplicit.join('; ')} / ${caseEnvironment.join('; ')}`);
    ctx.recorder.event('alias-count', { count: 3, activeOwnerCount: 4 });
    return { ok: true };
  },
}];
