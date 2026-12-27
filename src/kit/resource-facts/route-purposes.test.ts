import { expect, test } from 'bun:test';
import { join } from 'node:path';

const repo = join(import.meta.dir, '../../..');
const run = (args: string[]) => {
  const p = Bun.spawnSync([process.execPath, ...args], { cwd: repo, stdout: 'pipe', stderr: 'pipe' });
  return p.stdout.toString() + p.stderr.toString();
};

// Each file is loaded first in a process of its own: the order of loading is what broke the installed command.
for (const first of ['route.ts', 'get.ts', 'index.ts', 'facts.ts', 'cli.ts']) {
  test(`resource facts load when ${first} comes first`, () => {
    const out = run(['-e', `await import(${JSON.stringify(join(import.meta.dir, first))}); const g = await import(${JSON.stringify(join(import.meta.dir, 'get.ts'))}); console.log('loaded', g.factKeysHelp().includes('pregate'));`]);
    expect(out).toContain('loaded true');
  }, 30_000); // not-policy: a cold start of the whole module graph on a busy server
}

test('mission status answers through the real command', () => {
  const out = run([join(repo, 'bin/elanous.mjs'), '--test', 'mission', 'status', 'no-such-mission']);
  expect(out).not.toContain('before initialization');
  expect(out).not.toContain('ReferenceError');
}, 60_000); // not-policy: a cold start of the whole command on a busy server
