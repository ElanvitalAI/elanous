// CAUSE-ELSEWHERE-1C843ADF32 — distinguish action descriptors from PowerShell scripts.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { runAction } from '../../../win-actions/run.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CAUSE-ELSEWHERE-1C843ADF32',
  title: 'Windows action adoption preserves descriptors and the PowerShell writer guard',
  async run(ctx) {
    const repo = resolve(import.meta.dir, '../../../..');
    const test = spawnSync('bun', ['test', 'test/ps1-encoding.test.ts', '-t', 'runtime .ps1 writes go through writePs1File'], { cwd: repo, encoding: 'utf8' });
    assert.equal(test.status, 0, `PowerShell writer guard failed: ${test.stdout}\n${test.stderr}`);

    const configRoot = join(ctx.universeRoot, 'config');
    mkdirSync(configRoot, { recursive: true });
    const script = join(ctx.universeRoot, 'example.ps1');
    writeFileSync(script, 'Write-Output hello\n');
    const result = await runAction('scripts.adopt', { path: script, readOnly: true }, {
      root: repo, configRoot, yes: true, log: () => {},
      spawn: () => ({ status: 0, stdout: JSON.stringify({ ok: true, result: { name: 'example', synopsis: 'Example', input: {} } }) }),
    });
    assert.equal(result.ok, true);
    const descriptor = JSON.parse(readFileSync(join(configRoot, 'win-actions', 'example.yaml'), 'utf8'));
    assert.equal(descriptor.name, 'example');
    assert.equal(descriptor.kind, 'read');
    assert.equal(descriptor.run.personal.path, script);
    ctx.recorder.event('ps1.guard_and_adoption', { guard: 'passed', descriptor: descriptor.name });
    return { ok: true };
  },
}];
