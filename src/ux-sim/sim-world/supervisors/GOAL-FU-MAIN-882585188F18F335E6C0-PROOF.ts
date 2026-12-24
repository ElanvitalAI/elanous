import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, readdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { SimWorldScenario } from '../types.js';

const id = 'GOAL-FU-MAIN-882585188F18F335E6C0-PROOF';
const repo = resolve(import.meta.dir, '../../../..');
const file = 'src/ux-sim/sim-world/supervisors/union-live-cli-door.test.ts';
const name = 'union CLI scene: GOAL-UNION-LIVE-CLI-DOOR-RECEIPTS';
const fixed = "await cli(liveUnionImplementation)(['receipts']);";
const broken = "await cli(liveUnionImplementation, join(root, 'PROOF'))(['receipts']);";

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id,
  title: 'Union receipt scene rejects the old root and the named test runs green',
  async run(ctx) {
    const source = readFileSync(join(import.meta.dir, 'union-live-cli-door.ts'), 'utf8');
    assert.equal(source.split(fixed).length, 2, 'Expected exactly one corrected receipt lookup');
    const scratch = join(ctx.universeRoot, 'mutation');
    const parts = ['src', 'ux-sim', 'sim-world', 'supervisors'];
    let from = repo, to = scratch;
    for (const part of parts) {
      mkdirSync(to, { recursive: true });
      for (const entry of readdirSync(from)) if (entry !== part) symlinkSync(join(from, entry), join(to, entry));
      from = join(from, part); to = join(to, part);
    }
    mkdirSync(to, { recursive: true });
    for (const entry of readdirSync(from)) if (entry !== 'union-live-cli-door.ts') symlinkSync(join(from, entry), join(to, entry));
    const mutant = join(to, 'union-live-cli-door.ts');
    writeFileSync(mutant, source.replace(fixed, broken));
    const scenes = (await import(pathToFileURL(mutant).href)).simWorldScenarios as readonly SimWorldScenario[];
    const receiptScene = scenes.find(scene => scene.id === 'GOAL-UNION-LIVE-CLI-DOOR-RECEIPTS');
    assert.ok(receiptScene, 'Mutant receipt scene missing');
    const mutantRoot = join(ctx.universeRoot, 'mutant-universe');
    mkdirSync(mutantRoot, { recursive: true });
    await assert.rejects(receiptScene.run({ ...ctx, universeRoot: mutantRoot }), /members/);

    const result = spawnSync(process.execPath, ['test', file, '--test-name-pattern', name], {
      cwd: repo, encoding: 'utf8', timeout: 120_000, env: { ...process.env, FORCE_COLOR: '0' },
    });
    const output = `${result.stdout ?? ''}\n${result.stderr ?? ''}`;
    assert.equal(result.error, undefined, `Test failed to execute: ${result.error}`);
    assert.equal(result.signal, null, `Test interrupted: ${result.signal}`);
    assert.equal(result.status, 0, output);
    assert.match(output, /^\s*1 pass\s*$/m);
    assert.match(output, /^\s*0 fail\s*$/m);
    ctx.recorder.event('union.recovery', { name, mutant: 'old root rejected', test: output.slice(-1000) });
    return { ok: true };
  },
}];
