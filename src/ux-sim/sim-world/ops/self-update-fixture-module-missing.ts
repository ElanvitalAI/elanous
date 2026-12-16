// Exercise the actual real-install test fixture and the existing desktop auto-update scene.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { simWorldScenarios as desktopScenes } from '../desktop/win-self-update-prev-cleanup.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SELF-UPDATE-FIXTURE-MODULE-MISSING',
  title: 'Real-install catch-up fixture includes packer dependencies',
  async run(ctx) {
    const temp = join(ctx.universeRoot, 'test-tmp');
    mkdirSync(temp, { recursive: true });
    const repo = resolve(import.meta.dir, '../../../..');
    const result = spawnSync(process.execPath, ['test', 'src/cli/self-update-catch-up.test.ts'], {
      cwd: repo, env: { ...process.env, TMPDIR: temp }, encoding: 'utf8', timeout: 120_000,
    });
    const output = result.stdout + result.stderr;
    assert.equal(result.status, 0, output);
    assert.match(output, /\b0 fail\b/);
    assert.match(output, /\b39 pass\b/);
    assert.doesNotMatch(output, /\b[1-9]\d* skip\b/);
    ctx.recorder.event('catch-up.real-install', { pass: 39, fail: 0, skip: 0 });
    const desktop = desktopScenes.find(scene => scene.id === 'WIN-SELF-UPDATE-PREV-CLEANUP');
    assert.ok(desktop);
    const outcome = await desktop.run(ctx);
    assert.equal(outcome.ok, true, JSON.stringify(outcome));
    ctx.recorder.event('desktop.auto-update', { ok: true });
    return { ok: true };
  },
}];
