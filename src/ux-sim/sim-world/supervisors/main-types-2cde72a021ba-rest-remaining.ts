import assert from 'node:assert/strict';
import { join, resolve } from 'node:path';
import { spawnElanousSync } from '../../../instance/spawn-elanous.js';
import { simWorldScenarios as originalProof } from './goal-main-types-2cde72a021ba-proof.js';
import type { SimWorldScenario } from '../types.js';

const repo = resolve(import.meta.dir, '../../../..');

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'MAIN-TYPES-2CDE72A021BA-REST-REMAINING',
  title: 'Preserve the Windows demo type repair on main',
  async run(ctx) {
    const original = originalProof[0];
    if (!original) throw new Error('Original Windows demo proof is missing');
    assert.deepEqual(await original.run(ctx), { ok: true });

    const root = join(ctx.universeRoot, 'empty-demo');
    const child = spawnElanousSync(['--config-dir', root, 'recipe', 'win-demo'], {
      stateDir: root, cwd: repo,
      input: JSON.stringify({ goal: 'Open form', targetApp: 'OfficePortal', events: [] }),
      encoding: 'utf8', timeout: 60000,
      env: { PATH: process.env.PATH, HOME: ctx.universeRoot, TMPDIR: ctx.universeRoot, NODE_ENV: 'test', ELANOUS_STATE_DIR: root, ELANOUS_STATE_DIR_SOURCE: 'explicit' },
    });
    assert.equal(child.status, 0, `CLI failed: ${child.error?.message ?? child.stderr}`);
    const result = JSON.parse(child.stdout.toString());
    assert.equal(result.status, 'rejected');
    assert.equal(result.reason, 'Empty or oversized UIA event stream');
    assert.equal(result.recipeSaved, false);
    ctx.recorder.event('win-demo.empty', { status: result.status, saved: result.recipeSaved });
    return { ok: true };
  },
}];
