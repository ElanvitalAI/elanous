// A partial proof: the shipped cleaner must not list a landing-check folder before six hours.
import { existsSync, mkdirSync, readFileSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { testFoldersCommand, testFolderReceiptPath } from '../../../kit/reap/test-folders.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'PROMISE-KEPT-CHECK-FOLDER-GOES-WHEN-DONE',
  title: 'Landing check folders have a six-hour minimum',
  async run({ universeRoot, recorder }) {
    const root = join(universeRoot, 'tmp'), stateRoot = join(universeRoot, 'state');
    mkdirSync(root, { recursive: true });
    const now = Date.parse('2030-12-25T12:00:00Z');
    const repo = join(universeRoot, 'repo');
    const git = (...args: string[]) => {
      const r = spawnSync('git', args, { cwd: universeRoot, encoding: 'utf8', env: { NODE_ENV: 'test', PATH: process.env.PATH ?? '', HOME: universeRoot, GIT_CONFIG_NOSYSTEM: '1', GIT_AUTHOR_NAME: 'Sim', GIT_AUTHOR_EMAIL: 'sim@example.invalid', GIT_COMMITTER_NAME: 'Sim', GIT_COMMITTER_EMAIL: 'sim@example.invalid' } });
      if (r.status !== 0) throw Error(`git fixture: ${r.stderr}`);
      return r.stdout.trim();
    };
    git('init', '-q', repo);
    writeFileSync(join(repo, 'base'), 'base'); git('-C', repo, 'add', 'base'); git('-C', repo, 'commit', '-qm', 'base');
    const base = git('-C', repo, 'rev-parse', 'HEAD');
    writeFileSync(join(repo, 'one'), 'one'); git('-C', repo, 'add', 'one'); git('-C', repo, 'commit', '-qm', 'one');
    const one = git('-C', repo, 'rev-parse', 'HEAD');
    git('-C', repo, 'checkout', '-q', '--detach', base);
    writeFileSync(join(repo, 'two'), 'two'); git('-C', repo, 'add', 'two'); git('-C', repo, 'commit', '-qm', 'two');
    const two = git('-C', repo, 'rev-parse', 'HEAD');
    git('-C', repo, 'merge', '-q', '--no-ff', '--no-edit', one);
    const merge = git('-C', repo, 'rev-parse', 'HEAD');
    const make = (name: string, age: number, head = one, given = one) => {
      const dir = join(root, `elanous-gate-remote-${name}`), tree = join(dir, 't');
      git('clone', '-q', repo, tree); git('-C', tree, 'checkout', '-q', '--detach', head);
      writeFileSync(join(dir, 'commits'), `${given}\n`);
      const stamp = new Date(now - age * 3_600_000);
      const touch = (path: string) => { const r = spawnSync('find', [path, '-exec', 'touch', '-h', '-t', stamp.toISOString().replace(/[-:TZ]/gu, '').slice(0, 12), '{}', '+'], { env: { NODE_ENV: 'test', PATH: process.env.PATH ?? '', TZ: 'UTC' } }); if (r.status !== 0) throw Error('touch failed'); };
      touch(dir);
      return dir;
    };
    const young = make('five-hours', 5), old = make('six-hours', 6), unknown = make('unknown', 7, base, base);
    const merged = make('merge', 7, merge, `${one}\n${two}`);
    const missingParent = make('merge-missing-parent', 7, merge, `${one}\n${base}`);
    const changed = make('changed', 7);
    writeFileSync(join(changed, 't', 'one'), 'changed');
    const missing = join(root, 'elanous-gate-remote-no-checkout');
    mkdirSync(missing); utimesSync(missing, new Date(now - 7 * 3_600_000), new Date(now - 7 * 3_600_000));
    const policy = { roots: [root], name_prefixes: ['elanous-gate-remote-'], idle_hours: 4, max_seconds: 60, batch: 10 };
    let clock = now;
    const deps = { now: () => clock, uid: process.getuid!(), inUse: () => '', freeBytes: () => 0, durable: (sha: string) => sha === one || sha === two };
    await testFoldersCommand({ apply: true, json: true }, { stateRoot, policy, deps });
    const receipt = JSON.parse(readFileSync(testFolderReceiptPath(stateRoot), 'utf8')) as { kept: Record<string, number>; waiting: number; removed: number };
    const first = receipt.kept['used lately'] === 1 && receipt.kept['commit durability not verified'] === 2 && receipt.kept['changed or added files'] === 1 && receipt.kept['checkout or commit missing'] === 1 && receipt.waiting === 2 && receipt.removed === 0;
    clock += 3_600_000;
    await testFoldersCommand({ apply: true, json: true }, { stateRoot, policy, deps });
    const after = JSON.parse(readFileSync(testFolderReceiptPath(stateRoot), 'utf8')) as { removed: number; kept: Record<string, number> };
    const pass = first && after.removed === 2 && !existsSync(old) && !existsSync(merged) && existsSync(young) && existsSync(unknown) && existsSync(missingParent) && existsSync(changed) && existsSync(missing);
    recorder.event('durability-and-age', { pass, receipt, after });
    return pass ? { ok: true } : { ok: false, diff: `durability and age: ${JSON.stringify({ receipt, after })}` };
  },
}];
