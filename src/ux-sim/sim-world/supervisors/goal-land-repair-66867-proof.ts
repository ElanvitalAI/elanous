import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { discover, runAction } from '../../../win-actions/run.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-66867-PROOF',
  title: 'Disk response validation and personal action discovery work together',
  async run(ctx) {
    const configRoot = join(ctx.universeRoot, 'win-action-config');
    mkdirSync(join(configRoot, 'win-actions'), { recursive: true });
    const personalPath = join(configRoot, 'example.ps1');
    writeFileSync(join(configRoot, 'win-actions', 'example.yaml'), `name: example.personal\ndescription: personal example\nkind: read\nrun:\n  personal:\n    path: ${JSON.stringify(personalPath)}\n    sha256: aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa\n`);
    const root = process.cwd();
    const found = discover(root, configRoot);
    if (found.errors.length || !found.actions.some(a => a.name === 'example.personal' && a.run.personal?.path === personalPath) || !found.actions.some(a => a.name === 'disk.look' && a.response === 'envelope')) {
      return { ok: false, diff: `Discovery failed: ${JSON.stringify(found)}` };
    }
    const options = { root, configRoot, log: () => {}, spawn: () => ({ status: 0, stdout: '{}' }) };
    try {
      await runAction('disk.look', {}, options);
      return { ok: false, diff: 'Malformed disk response was accepted' };
    } catch (error) {
      if (!(error instanceof Error) || !error.message.includes('invalid JSON result envelope')) return { ok: false, diff: `Unexpected error: ${String(error)}` };
    }
    const result = await runAction('disk.look', {}, { ...options, spawn: () => ({ status: 0, stdout: '{"ok":true,"result":{"folders":[]}}' }) });
    if (!result.ok) return { ok: false, diff: `Valid disk response failed: ${JSON.stringify(result)}` };
    ctx.recorder.event('land-repair-66867', { personalDiscovery: 'available', malformedEnvelope: 'rejected', validEnvelope: 'accepted' });
    return { ok: true };
  },
}];
