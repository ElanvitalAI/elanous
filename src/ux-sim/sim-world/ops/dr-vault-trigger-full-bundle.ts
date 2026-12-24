import { mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const root = resolve(import.meta.dir, '../../../..');
const cases = [
  { id: 'C1', name: 'a missing entry cannot replace either LATEST' },
  { id: 'C2', name: 'keychain 3 to 0 preserves LATEST and 3 to 3 advances it' },
  { id: 'E1', name: 'a named removal with a reason is recorded and may advance LATEST' },
  { id: 'U1', name: 'keychain 3 to 0 is rejected even if other files keep the entry count' },
] as const;

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'DR-VAULT-TRIGGER-FULL-BUNDLE',
  title: 'DR vault rejects partial bundles and reads keychain in a GUI session',
  async run(ctx) {
    const deviceRoot = join(ctx.universeRoot, 'dr-vault-devices');
    mkdirSync(deviceRoot, { recursive: true });
    for (const item of cases) {
      const result = spawnSync(process.execPath, ['test', 'scripts/dr/cred-vault.test.ts', '-t', item.name], {
        cwd: root,
        env: { ...process.env, TMPDIR: deviceRoot },
        encoding: 'utf8',
        timeout: 60_000,
      });
      // Never put child output in the recorder: even a failing external tool could print credentials.
      const output = `${result.stdout ?? ''}\n${result.stderr ?? ''}`;
      const passed = result.status === 0 && /(?:^|\n)\s*1 pass\s*(?:\n|$)/u.test(output)
        && /(?:^|\n)\s*0 fail\s*(?:\n|$)/u.test(output);
      ctx.recorder.event('dr-vault.condition', { condition: item.id, passed });
      if (!passed) return simWorldFailure(`${item.id} failed`, 'Focused device-path check failed or did not run.');
    }
    return { ok: true };
  },
}];
