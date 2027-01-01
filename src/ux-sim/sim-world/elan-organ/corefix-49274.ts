import { spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { simWorldScenarios as bodyDoor } from '../enterprise/m5-subagent-body-door.js';
import type { SimWorldScenario } from '../types.js';

// Run each boundary in its own Bun process: the spawn mock must not replace the
// real organ dependencies and the test universe must not inherit operator state.
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'COREFIX-49274',
  title: 'Selected brain and changed PR head at the live body doors',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'corefix');
    mkdirSync(root, { recursive: true });
    // The network-zero namespace has no non-loopback identity. A local-only
    // dummy interface gives the real HQ classifier an independent test host.
    spawnSync('ip', ['link', 'add', 'sim-corefix', 'type', 'dummy']);
    spawnSync('ip', ['addr', 'add', '198.51.100.1/32', 'dev', 'sim-corefix']);
    spawnSync('ip', ['link', 'set', 'sim-corefix', 'up']);
    writeFileSync(join(root, 'federation.yaml'), 'hq:\n  authorityLocation: 192.0.2.1\n');
    const failures: string[] = [];
    for (const [part, path] of [
      ['brain', 'src/kit/elan-implement/local-harness-repair.test.ts'],
      ['head', 'src/loop-agent/v5/elan-organ-head-repair.test.ts'],
    ] as const) {
      const result = spawnSync(process.execPath, ['test', resolve(path)], {
        cwd: process.cwd(), encoding: 'utf8', timeout: 60000,
        env: { ...process.env, ELANOUS_STATE_DIR: root, ELANOUS_STATE_DIR_SOURCE: 'explicit' },
      });
      if (result.status !== 0) {
        const error = `${result.stdout}\n${result.stderr}`.split('\n').find(line => line.startsWith('error: '));
        failures.push(`${part}: ${error?.slice(7) ?? `expected test exit 0, observed ${result.status} ${result.error ?? ''}`}`);
      }
    }
    try {
      const body = await bodyDoor[0]!.run({ ...ctx, universeRoot: join(root, 'body') });
      if (!body.ok) failures.push(`body: expected original body-door scene pass, observed ${body.diff ?? body.reason ?? 'failure'}`);
    } catch (error) { failures.push(`body: expected original body-door scene pass, observed ${String(error)}`); }
    if (failures.length) return { ok: false, diff: failures.flatMap(f => ['C1', 'E1', 'U1'].map(row => `${row}.${f}`)).join('\u2028') };
    return { ok: true };
  },
}];
