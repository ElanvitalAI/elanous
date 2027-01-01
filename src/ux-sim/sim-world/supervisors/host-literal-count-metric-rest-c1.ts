import { hostLiteralTestRegistry } from './host-literal-test-registry.js';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { runHostLiteralMetricsGate } from '../../../../scripts/ci-host-path-literal-gate.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'HOST-LITERAL-COUNT-METRIC-REST-C1',
  title: 'Report host name literals without counting the registry',
  async run(ctx) {
    const ledgerPath = hostLiteralTestRegistry(join(ctx.universeRoot, "registry-" + "host-literal-count-metric-rest-c1"));
    const root = join(ctx.universeRoot, 'host-count');
    const put = (file: string, text: string) => {
      const path = join(root, file);
      mkdirSync(join(path, '..'), { recursive: true });
      writeFileSync(path, text);
    };
    put('graphs/policies/host-registry.yaml', 'hosts: [gcp921, gcp922]\n');
    put('graphs/policies/example.yaml', 'host: gcp921\n');
    put('src/example.ts', "const host = 'gcp922'; // gcp923\n");
    put('scripts/example.sh', 'echo gcp924\n');
    put('apps/desktop/app.ts', "const host = 'gcp925';\n");
    put('docker/runner/run.sh', 'ssh gcp926\n');
    put('catalog/policy.yaml', 'host: gcp927\n');
    put('.rules/policy.md', 'route to elanainuc-wsl\n');
    put('.github/workflows/worker.yaml', 'runs-on: elanainuc-wsl\n');
    put('apps/mobile/main.dart', "const host = 'elanainuc-wsl';\n");
    put('src/config.properties', 'host=elanainuc-wsl\n');
    put('src/growth.ts', '');
    put('scripts/host-name-literal-baseline.json', '{"metric":"v10-f74eb86596af","count":10,"owner":"GUARDIAN"}');
    const output: string[] = [];
    const rc = runHostLiteralMetricsGate({ cwd: root, ledgerPath, log: s => output.push(s), error: s => output.push(s) });
    if (rc !== 0 || !output.includes('registered-host-name-literal-count: 10')) return simWorldFailure(`expected hostname count 10 and rc 0; got ${rc}: ${output.join('; ')}`);
    const metric = output.find(line => line.startsWith('registered-host-name-literal-metric: '));
    put('graphs/policies/host-registry.yaml', 'host: gcp999\n');
    const repeated: string[] = [];
    const repeatedRc = runHostLiteralMetricsGate({ cwd: root, ledgerPath, log: m => repeated.push(m), error: m => repeated.push(m) });
    if (!metric || repeatedRc !== 0 || !repeated.includes(metric) || !repeated.includes('registered-host-name-literal-count: 10')) {
      return simWorldFailure(`registry change affected metric: ${repeated.join('; ')}`);
    }
    put('src/growth.ts', "const host = 'gcp928';\n");
    const growth: string[] = [];
    const growthRc = runHostLiteralMetricsGate({ cwd: root, ledgerPath, log: m => growth.push(m), error: m => growth.push(m) });
    if (growthRc !== 1 || !growth.includes('host-name-literal-increase: owner=GUARDIAN baseline=10 current=11 increase=1')) {
      return simWorldFailure(`missing owner row for increased count: ${growth.join('; ')}`);
    }
    put('src/growth.ts', '');
    put('src/path.ts', "const home = '/home/simuser/work';\n");
    const errors: string[] = [];
    const pathRc = runHostLiteralMetricsGate({ cwd: root, ledgerPath, log: () => {}, error: s => errors.push(s) });
    if (pathRc !== 1 || !errors.some(s => s.includes('src/path.ts:1'))) return simWorldFailure('existing host-path gate did not flag the new path');
    ctx.recorder.event('host-name-literal-count', { count: 10, pathGate: pathRc });
    return { ok: true };
  },
}];
