import assert from 'node:assert/strict';
import { mkdirSync, readdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { SimWorldScenario } from '../types.js';

const name = 'resolves auto through the active provider while retaining the selected tier';
const root = resolve(import.meta.dir, '../../../..');
const file = 'src/user-config.test.ts';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-MAIN-06073B5D7EAB0D7AF198-PROOF',
  title: 'Role tier recovery and fixture mutation',
  async run(ctx) {
    const run = (cwd: string) => {
      const child = Bun.spawnSync([process.execPath, 'test', file, '-t', name], { cwd, stdout: 'pipe', stderr: 'pipe' });
      return { exit: child.exitCode, output: new TextDecoder().decode(child.stdout) + new TextDecoder().decode(child.stderr) };
    };
    const good = run(root);
    assert.equal(good.exit, 0, good.output);
    assert.match(good.output, /\b1 pass\b/);
    assert.match(good.output, /\b0 fail\b/);

    // Keep the real modules; mutate only the external subscription fixture in an isolated source tree.
    const scratch = join(ctx.universeRoot, 'role-tier-mutation');
    const src = join(scratch, 'src');
    mkdirSync(src, { recursive: true });
    for (const item of readdirSync(join(root, 'src'))) {
      if (item !== 'user-config.test.ts') symlinkSync(join(root, 'src', item), join(src, item));
    }
    symlinkSync(join(root, 'node_modules'), join(scratch, 'node_modules'));
    const original = readFileSync(join(root, file), 'utf8');
    const fixture = /  if \(defaultProvider === 'grok'\) \{\n    mkdirSync\(join\(home, '\.grok'\), \{ recursive: true \}\);\n    writeFileSync\(join\(home, '\.grok', 'auth\.json'\), JSON\.stringify\(\{\n      'https:\/\/auth\.x\.ai::test': \{ key: 'synthetic-subscription-token', expires_at: '2099-01-01T00:00:00Z' \},\n    \}\)\);\n  \}\n/;
    assert.match(original, fixture, 'mutation must remove the actual fixture');
    writeFileSync(join(scratch, file), original.replace(fixture, ''));
    const broken = run(scratch);
    assert.notEqual(broken.exit, 0, 'fixture removal must fail');
    assert.match(broken.output, /\b1 fail\b/);
    assert.ok(broken.output.includes(name), broken.output);
    ctx.recorder.event('role-tier-recovery', { repaired: 'pass', fixtureRemoved: 'fail' });
    return { ok: true };
  },
}];
