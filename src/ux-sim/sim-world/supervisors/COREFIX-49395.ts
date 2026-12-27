import { resolve } from 'node:path';
import type { SimWorldScenario } from '../types.js';

// These tests enter the shipped CLI, or drFailoverDoorMain with the existing fake control host.
async function run() {
  const root = resolve(import.meta.dir, '../../../..');
  const checks = [
    ['bundled-policy', 'src/hq/dr-failover-bundled-repair.test.ts'],
    ['authorization', 'src/hq/dr-failover-authorization-repair.test.ts'],
    ['offline-holder', 'src/hq/dr-failover-name-repair.test.ts'],
    ['legacy-and-replay', 'src/hq/dr-failover-repair.test.ts'],
  ] as const;
  const failures: string[] = [];
  for (const [part, file] of checks) {
    const proc = Bun.spawnSync(['bun', 'test', file], { cwd: root, env: process.env, stdout: 'pipe', stderr: 'pipe' });
    if (proc.exitCode !== 0) {
      const output = proc.stderr.toString() + proc.stdout.toString();
      const detail = output.match(/error: ([^\n]+)/)?.[1] ?? `expected test exit 0, observed ${proc.exitCode}`;
      failures.push(`${part}: ${detail}`);
    }
  }
  return failures.length ? { ok: false as const, reason: failures.join('\u2028'), diff: failures.join('\u2028') } : { ok: true as const };
}
export const simWorldScenarios: readonly SimWorldScenario[] = [{ id: 'COREFIX-49395', title: 'DR liveness shipped entry point regressions', run }];
