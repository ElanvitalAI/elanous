import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { writePs1File } from '../../../platform/win-ps1-write.js';
import { countHostNames, runHostLiteralMetricsGate } from '../../../../scripts/ci-host-path-literal-gate.js';
import { readWorldActors } from '../../../kit/resource-facts/facts.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'HOST-LITERAL-COUNT-METRIC-REST-C1-REST-REMAINING',
  title: 'Live registry hostname coverage and owner reporting',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'host-literal-remaining');
    const repo = join(root, 'repo');
    const ledger = join(root, 'world-ledger.jsonl');
    const put = (file: string, body: string) => {
      const path = join(repo, file);
      mkdirSync(dirname(path), { recursive: true });
      if (file.toLowerCase().endsWith('.ps1')) writePs1File(path, body);
      // ps1-encoding: not-ps1 the other fixture paths are not PowerShell scripts
      else writeFileSync(path, body);
    };
    const rows = ['violet-node', 'azure-node'].map(host => JSON.stringify({
      event: 'world-actor', at: '2026-12-29T00:00:00.000Z', by: 'GUARDIAN',
      actor: { id: `host:${host}`, kind: 'host', mode: 'owner', registered: true, host, declaredState: 'live', meta: { registryState: 'active' } },
    })).join('\n') + '\n';
    mkdirSync(root, { recursive: true });
    // ps1-encoding: not-ps1 host ledger JSONL
    writeFileSync(ledger, rows);
    const previous = process.env.RESOURCE_FACTS_LEDGER;
    process.env.RESOURCE_FACTS_LEDGER = ledger;
    try {
      if (readWorldActors(ledger).actors?.filter(a => a.host === 'violet-node' || a.host === 'azure-node').length !== 2) {
        return simWorldFailure('synthetic live registry was not read');
      }
      put('graphs/policies/host-registry.yaml', 'host: violet-node\n');
      put('graphs/policies/worker.yaml', 'host: violet-node\n');
      put('src/worker.ts', "const primary = 'https://violet-node:8443/health';\nconst secondary = 'azure-node';\n");
      put('scripts/deploy.sh', 'ssh azure-node\n');
      put('scripts/deploy.ps1', 'Invoke-WebRequest https://violet-node:8443/health\n# azure-node\n');
      put('.rules/fleet.md', 'route: azure-node\n');
      put('.github/workflows/check.yaml', 'runs-on: violet-node\n');
      put('apps/mobile/main.dart', "const host = 'azure-node';\n");
      put('scripts/host-name-literal-baseline.json', '{"metric":"v4-0ae1bf0b7834","count":7,"owner":"GUARDIAN"}');
      const count = countHostNames(repo);
      if (count !== 8) return simWorldFailure(`live registry coverage expected 8, got ${count}`);
      const output: string[] = [];
      const rc = runHostLiteralMetricsGate({ cwd: repo, log: s => output.push(s), error: s => output.push(s) });
      if (rc !== 1 || !output.includes('host-name-literal-increase: owner=GUARDIAN baseline=7 current=8 increase=1')) {
        return simWorldFailure(`missing owner row for live registry increase: ${output.join('; ')}`);
      }
      put('graphs/policies/worker.yaml', 'host: gcp921\n');
      put('src/worker.ts', "const host = 'gcp922';\n");
      put('scripts/deploy.sh', 'ssh gcp924\n');
      put('scripts/deploy.ps1', '');
      put('.rules/fleet.md', '');
      put('.github/workflows/check.yaml', '');
      put('apps/mobile/main.dart', '');
      if (countHostNames(repo) !== 3) return simWorldFailure('previous sample vocabulary did not retain count 3');
      const registryRow = (kind: string, host: string, state: string, alias: string) => JSON.stringify({
        event: 'world-actor', at: '2026-12-29T00:00:00.000Z', by: 'GUARDIAN',
        actor: { id: `${kind}:${host}`, kind, mode: 'owner', registered: true, host, declaredState: 'off',
          meta: { registryState: state, tags: [`cloud-name:${alias}`] } },
      });
      // ps1-encoding: not-ps1 host ledger JSONL
      writeFileSync(ledger, [
        registryRow('vm', 'old-node', 'active', 'stale-cloud'),
        registryRow('host', 'old-node', 'retired', 'retired-cloud'),
        registryRow('vm', 'live_node', 'retired', 'old-alias'),
        registryRow('host', 'live_node', 'active', 'current-alias'),
        registryRow('vm', 'vm-node', 'active', 'vm-cloud'),
        registryRow('host', 'gone-node', 'removed', 'gone-cloud'),
      ].join('\n') + '\n');
      put('src/worker.ts', "const hosts = 'old-node stale-cloud retired-cloud old-alias gone-node gone-cloud live_node current-alias vm-node vm-cloud';\n");
      put('graphs/policies/worker.yaml', '');
      put('scripts/deploy.sh', '');
      if (countHostNames(repo) !== 4) return simWorldFailure('registry owner lifecycle and aliases expected 4');
      process.env.RESOURCE_FACTS_LEDGER = join(root, 'missing-ledger.jsonl');
      const failedOutput: string[] = [];
      const failedRc = runHostLiteralMetricsGate({ cwd: repo, log: s => failedOutput.push(s), error: s => failedOutput.push(s) });
      if (failedRc !== 1 || !failedOutput.some(line => line.includes('scan failed: Host registry ledger missing:'))
        || failedOutput.some(line => line.startsWith('registered-host-name-literal-count:'))) {
        return simWorldFailure(`missing registry must fail without a count: ${failedOutput.join('; ')}`);
      }
      ctx.recorder.event('host-literal-remaining', { count, owner: 'GUARDIAN', baseline: 7 });
      return { ok: true };
    } finally {
      if (previous === undefined) delete process.env.RESOURCE_FACTS_LEDGER;
      else process.env.RESOURCE_FACTS_LEDGER = previous;
    }
  },
}];
