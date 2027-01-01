// PREGATE-RAIL-KNOWS-HQ: the ledger names headquarters otherwise than its system does, so no rail kept its pregate copy up to date.
import { expect, test } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { railLedgerRun } from '../../cli/rail-ledger-cli.js';
import { RUNTIME_TOOLS_REPO_DIR } from './drift.js';
import { watchPregate } from './watch.js';

const root = mkdtempSync(join(tmpdir(), 'pregate-rail-hq-'));
process.on('exit', () => rmSync(root, { recursive: true, force: true }));

test('this machine is headquarters by its own name in the ledger, and no other machine is', () => {
  const asked = (name: string, host = '') => {
    const home = mkdtempSync(join(root, 'home-')); const state = join(home, 'state');
    mkdirSync(state);
    writeFileSync(join(state, 'config.json'), JSON.stringify({ hq: { hostName: name } }));
    writeFileSync(join(state, 'federation.yaml'), 'version: 1\nhosts:\n  named-hq: { ssh: named-hq }\nhq:\n  authorityLocation: named-hq\n');
    return execFileSync(process.execPath, ['-e', `const m = await import(${JSON.stringify(join(import.meta.dir, 'install.ts'))}); console.log(!!(await m.hqPregateTarget(${host && JSON.stringify(host)})))`],
      { encoding: 'utf8', env: { ...process.env, HOME: home, ELANOUS_STATE_DIR: state, ELANOUS_CONFIG_DIR: state } }).trim();
  };
  expect([asked('named-hq'), asked('a-server'), asked('named-hq', 'a-server')]).toEqual(['true', 'false', 'false']);
}, 60_000);

test('a copy put there by hand stops no rail and is said once; once taken over, the rail keeps it up to date', async () => {
  const repo = join(root, 'repo'), runtimeDir = join(root, 'runtime'), stateRoot = join(root, 'state');
  const tools = join(repo, RUNTIME_TOOLS_REPO_DIR), copy = join(runtimeDir, 'pregate.py');
  for (const dir of [tools, runtimeDir, join(stateRoot, 'land-rail')]) mkdirSync(dir, { recursive: true });
  const git = (...args: string[]) => execFileSync('git', args, { cwd: repo, encoding: 'utf8' }).trim();
  const commit = (text: string) => {
    writeFileSync(join(tools, 'pregate.py'), text); git('add', '.');
    git('-c', 'user.name=Sim', '-c', 'user.email=sim@example.org', 'commit', '-qm', text);
    return git('rev-parse', 'HEAD');
  };
  git('init', '-q');
  const now = new Date('2026-12-29T00:00:00Z');
  const first = commit('first'), second = commit('second');
  const said: string[] = []; let installs = 0;
  const target = { repo, runtimeDir, notify: (s: string) => { said.push(s); } };
  const rail = (sha: string, to = target) => {
    writeFileSync(join(stateRoot, 'land-rail/main-status.json'), JSON.stringify({ status: 'green', head: sha, checkedAt: now.toISOString() }));
    return railLedgerRun(['fixture'], { stateRoot, now: () => now, host: 'fixture', out: () => {}, err: () => {},
      env: { ELANOUS_ACTOR: 'OP', ELANOUS_WHY: 'test' }, spawn: () => { installs++; return 0; }, pregate: to });
  };
  writeFileSync(copy, 'by hand');
  expect([await rail(second), installs, readFileSync(copy, 'utf8')]).toEqual([0, 1, 'by hand']);
  expect([watchPregate(target, stateRoot, second).ok, watchPregate(target, stateRoot, first).ok, said.length]).toEqual([true, true, 1]);
  // the switch: main's file with its revision beside it
  writeFileSync(copy, 'first'); writeFileSync(copy + '.revision', first + '\n');
  expect([await rail(second), readFileSync(copy, 'utf8'), readFileSync(copy + '.revision', 'utf8').trim()]).toEqual([0, 'second', second]);
  expect(watchPregate(target, stateRoot, second)).toEqual({ ok: true });
  // somebody edits it: the next rail goes on, says so once and keeps the edit beside the new file
  writeFileSync(copy, 'edited'); said.length = 0; const third = commit('third');
  expect([await rail(third), readFileSync(copy, 'utf8'), said.length]).toEqual([0, 'third', 1]);
  const kept = readdirSync(runtimeDir).filter(name => name.includes('.edited.'));
  expect(kept.map(name => readFileSync(join(runtimeDir, name), 'utf8'))).toEqual(['edited']);
  expect(said[0]).toContain(kept[0]!);
  // main cannot be read: said, and the rail goes on
  const broken = { ...target, repo: join(root, 'nowhere') }; said.length = 0;
  expect([await rail(second, broken), readFileSync(copy, 'utf8'), said.length]).toEqual([0, 'third', 1]);
  // nor does an inbox that takes no mail stop it
  expect(await rail(second, { ...broken, notify: () => { throw new Error('busy'); } })).toBe(0);
}, 60_000);
