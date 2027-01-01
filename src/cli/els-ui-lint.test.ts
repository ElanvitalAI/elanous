import { expect, test } from 'bun:test';
import { resolve } from 'node:path';

const cli = resolve(import.meta.dir, 'els-cli.ts');
const script = `import { Command } from 'commander'; import { registerElsCommands } from ${JSON.stringify(cli)}; const p = new Command(); registerElsCommands(p); await p.parseAsync(process.argv.slice(1), { from: 'user' });`;

test('side ui lint returns the lint verdict as its process status', () => {
  const run = (file: string) => Bun.spawnSync([process.execPath, '-e', script, 'side', 'ui', 'lint', file], { cwd: resolve(import.meta.dir, '../..'), stdout: 'pipe', stderr: 'pipe' });
  const good = run('graphs/ui/screens/elan-sim.yaml');
  expect(good.exitCode).toBe(0);
  expect(good.stdout.toString()).toContain('elan-sim');
  const bad = run('this-file-does-not-exist.yaml');
  expect(bad.exitCode).toBe(1);
  expect(bad.stderr.toString()).toContain('[template-read-failed]');
}, 30000);
