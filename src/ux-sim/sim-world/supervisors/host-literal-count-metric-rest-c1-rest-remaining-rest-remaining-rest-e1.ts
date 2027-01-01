import { hostLiteralTestRegistry } from './host-literal-test-registry.js';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { runHostLiteralMetricsGate } from '../../../../scripts/ci-host-path-literal-gate.js';
import { simWorldScenarios as previous } from './host-literal-count-metric-rest-c1.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'HOST-LITERAL-COUNT-METRIC-REST-C1-REST-REMAINING-REST-REMAINING-REST-E1',
  title: 'Preserve host literal metric counts and validation',
  async run(ctx) {
    const ledgerPath = hostLiteralTestRegistry(join(ctx.universeRoot, "registry-" + "host-literal-count-metric-rest-c1-rest-remaining-rest-remaining-rest-e1"));
    const prior = await previous[0]!.run(ctx);
    if (!prior.ok) return prior;
    const root = join(ctx.universeRoot, 'compatibility');
    const put = (file: string, text: string) => {
      const path = join(root, file);
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, text);
    };
    const baseline = (text: string) => put('scripts/host-name-literal-baseline.json', text);
    const gate = (args: string[] = []) => {
      const out: string[] = [];
      const rc = runHostLiteralMetricsGate({ cwd: root, ledgerPath, args, log: s => out.push(s), error: s => out.push(s) });
      return { rc, out };
    };
    put('graphs/policies/host-registry.yaml', 'hosts: [gcp921]\n');
    put('src/hosts.ts', "const hosts = ['gcp921', 'gcp922']; // gcp923\n");
    baseline('{"metric":"v10-f74eb86596af","count":2,"owner":"GUARDIAN"}');
    for (let i = 0; i < 2; i++) {
      const result = gate();
      if (result.rc !== 0 || !result.out.includes('registered-host-name-literal-count: 2') || !result.out.includes('registered-host-name-literal-metric: v10-f74eb86596af')) return simWorldFailure(`expected count 2 and a valid metric: ${result.rc} ${result.out.join('; ')}`);
    }
    baseline('{broken');
    const broken = gate();
    if (broken.rc !== 1 || !broken.out.includes('host-name-literal-metric: baseline missing or invalid')) return simWorldFailure(`broken baseline accepted: ${broken.rc} ${broken.out.join('; ')}`);
    baseline('{"metric":"wrong","count":2,"owner":"GUARDIAN"}');
    const incompatible = gate();
    if (incompatible.rc !== 1 || !incompatible.out.includes('host-name-literal-metric: incompatible or invalid baseline')) return simWorldFailure(`incompatible baseline accepted: ${incompatible.rc} ${incompatible.out.join('; ')}`);
    baseline('{"metric":"v10-f74eb86596af","count":1,"owner":"GUARDIAN"}');
    const growth = gate();
    if (growth.rc !== 1 || !growth.out.includes('host-name-literal-increase: owner=GUARDIAN baseline=1 current=2 increase=1')) return simWorldFailure(`growth accepted: ${growth.rc} ${growth.out.join('; ')}`);
    put('src/home.ts', "const a = '/home/example/a'; const b = '/Users/example/b';\n");
    const changed = gate(['--changed-files', 'src/home.ts']);
    if (changed.rc !== 1 || !changed.out.some(s => s.includes('src/home.ts: 2 > allowlist 0'))) return simWorldFailure(`changed-file path gate failed: ${changed.rc} ${changed.out.join('; ')}`);
    ctx.recorder.event('host-literal-compatibility', { count: 2, invalidBaseline: broken.rc, growth: growth.rc, changedPaths: changed.rc });
    return { ok: true };
  },
}];
