import assert from 'node:assert/strict';
import { existsSync, mkdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { runBodyWrap, type WrapRow, type WrapStep } from '../../../worker/body-wrap.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'BODY-WRAP-FRONT-FOLDER',
  title: 'A folder preparation refusal is repaired once and work continues',
  async run(ctx) {
    const dir = join(ctx.universeRoot, 'folder-front');
    mkdirSync(dir, { recursive: true });
    const lock = join(dir, 'config.lock');
    writeFileSync(lock, 'synthetic lock');
    const steps: WrapStep[] = [], rows: WrapRow[] = [], repairs: string[] = [];
    const result = await runBodyWrap({
      acts: ['prepare'],
      step: async step => {
        steps.push(step);
        return step === 'prepare' && existsSync(lock) ? 'error: could not lock config file .git/config: File exists' : null;
      },
      repair: async refusal => {
        repairs.push(`${refusal.step}:${refusal.code}:${refusal.act}`);
        if (refusal.step === 'prepare' && refusal.code === 'folder' && refusal.act === 'prepare') unlinkSync(lock);
        return null;
      },
      record: row => rows.push(row),
    });
    ctx.recorder.event('folder-front', { steps, rows, repairs, ok: result.ok, end: result.run.path.at(-1), lockExists: existsSync(lock) });
    assert.deepEqual(repairs, ['prepare:folder:prepare']);
    assert.deepEqual(steps, ['pick', 'place', 'prepare', 'prepare', 'author', 'start', 'work', 'check', 'commit', 'push', 'pr']);
    assert.deepEqual(rows.filter(row => row.step === 'prepare').map(row => [row.outcome, row.code ?? null]), [['refused', 'folder'], ['ok', null]]);
    assert.deepEqual(rows.filter(row => row.step === 'repair').map(row => [row.outcome, row.code, row.why]), [['ok', 'folder', 'prepare']]);
    assert.equal(existsSync(lock), false);
    assert.equal(result.repairs, 1);
    assert.equal(result.ok, true);
    assert.equal(result.run.path.at(-1), 'done');
    return { ok: true };
  },
}];