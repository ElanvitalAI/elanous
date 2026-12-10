import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { stringify } from 'yaml';
import { simCli } from '../../in-process-cli.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'HQ-MOVE-CARRIES-ELS-HOSTS',
  title: 'Federation lint detects stale ELS peers after an HQ move',
  async run(ctx) {
    const root = ctx.universeRoot;
    const declaration = join(root, 'federation.yaml');
    const registry = join(root, 'els', 'hosts.json');
    mkdirSync(join(root, 'els'), { recursive: true });
    writeFileSync(declaration, stringify({
      version: 1, hq: { authorityLocation: 'new-hq' },
      hosts: { 'new-hq': { ssh: 'new-hq' }, 'old-hq': { ssh: 'old-hq' }, worker: { ssh: 'worker' } },
    }));
    ctx.recorder.event('hq.move', { from: 'old-hq', to: 'new-hq' });
    const cases = [
      { event: 'registry-missing', hosts: null, expected: 'missing peers: old-hq, worker' },
      { event: 'registry-empty', hosts: [], expected: 'missing peers: old-hq, worker' },
      { event: 'registry-stale', hosts: ['new-hq', 'retired'], expected: 'missing peers: old-hq, worker | unexpected peers: new-hq, retired' },
      { event: 'registry-corrected', hosts: ['old-hq', 'worker'], expected: null },
    ];
    for (const { event, hosts, expected } of cases) {
      if (hosts) writeFileSync(registry, JSON.stringify({
        hosts: hosts.map(name => ({ name, baseUrl: `http://${name}.sandbox.ts.net:8790` })),
      }));
      const result = await simCli(['federation', 'lint', '--file', declaration, '--json'], {
        stateRoot: root,
        cwd: root,
        allowPaths: [['federation', 'lint']],
      });
      const rows = JSON.parse(result.stdout || 'null') as { code: string; level: string; message: string }[] | null;
      const drift = rows?.filter(row => row.code === 'els-hosts-drift');
      ctx.recorder.event(event, { exitCode: result.exitCode, drift });
      const matched = expected === null ? drift?.length === 0
        : result.exitCode === 1 && drift?.length === 1 && drift[0]?.level === 'error'
          && drift[0].message === `els/hosts.json differs from federation.yaml remote hosts (${expected})`;
      if (!matched) return { ok: false, diff: `${event}: unexpected lint result (${result.exitCode}) ${result.stderr}` };
    }
    return { ok: true };
  },
}];
