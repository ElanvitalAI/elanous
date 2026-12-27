import { expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { compiledCliPolicy } from './compiled-cli-build.js';

const root = resolve(import.meta.dir, '../..');
const read = (file: string) => readFileSync(join(root, file), 'utf8');
const run = (...args: string[]) => spawnSync(process.execPath, args, { cwd: root, encoding: 'utf8', env: { ...process.env, ELANOUS_COMPILED_CLI: '0' } });

test('NODE-SCRIPTS-START-COMPILED: every script a graph starts this way runs its main and is in the compiled file', () => {
  const files = new Set(['graphs/triggers/recipes.yaml', 'graphs/ops/recipes.yaml'].flatMap(f => [...read(f).matchAll(/ node-script (\S+?\.ts)/gu)].map(m => m[1]!)));
  expect([...files]).toContain('src/kit/fleet-conductor/graph-nodes.ts');
  const { entries, roots } = compiledCliPolicy(root, join(root, 'no-ledger'));
  expect(roots).toContain('node-script');
  for (const file of files) {
    expect([file, entries.includes(file)]).toEqual([file, true]);
    expect([file, /\bstartedHere\(import\.meta\)/u.test(read(file)), /\bimport\.meta\.main\b/u.test(read(file))]).toEqual([file, true, false]);
  }
});

// Code can start a script through the CLI as well (`green-collect.ts`). One that is not in the compiled file ends at its import, and the whole file is put aside for every command.
test('NODE-SCRIPTS-START-COMPILED: a script of ours that can start through the CLI is in the compiled file', () => {
  const { entries } = compiledCliPolicy(root, join(root, 'no-ledger'));
  const able = [...new Bun.Glob('src/**/*.ts').scanSync(root)].filter(f => !f.endsWith('.test.ts') && /^if \(startedHere\(import\.meta\)/mu.test(read(f)));
  expect(able).toContain('src/kit/grid/green-verify-live.ts');
  // lend-main is started as a plain file and never through the CLI.
  expect(able.filter(f => !entries.includes(f))).toEqual(['src/kit/fleet-conductor/lend-main.ts']);
});

test('a script answers the same when it is started through the CLI, and only a file under src/ is started', () => {
  const file = 'src/res-graphs/res-nodes.ts', plain = run(file, 'no-such-node'), through = run('bin/elanous.mjs', 'node-script', file, 'no-such-node');
  expect(plain.stdout).toContain('no-such-node');
  expect([through.status, through.stdout]).toEqual([plain.status, plain.stdout]);
  for (const bad of ['../x.ts', 'src/../bin/x.ts', '/etc/x.ts', '']) {
    const refused = run('bin/elanous.mjs', 'node-script', bad);
    expect(refused.status).not.toBe(0);
    expect(refused.stderr).toContain('is not a script under src/');
  }
});

test('NODE-SCRIPT-SAYS-UNSTARTED: a file that was read but did not start ends with an error, not with nothing and rc 0', () => {
  const silent = run('bin/elanous.mjs', 'node-script', 'src/version/node-script.ts');
  expect([silent.status === 0, silent.stdout]).toEqual([false, '']);
  expect(silent.stderr).toContain('src/version/node-script.ts was read but did not start');
});
