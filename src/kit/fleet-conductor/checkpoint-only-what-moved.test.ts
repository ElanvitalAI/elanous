import { expect, test } from 'bun:test';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { liveFetchCheckpoints } from './spot-checkpoint-hq.js';
import { loadSpotCheckpointPolicy, spotCheckpointPolicyPath } from '../../worker/spot-checkpoint.js';

test('a server whose saves did not move is asked but not fetched; what moved, what is new and what went is taken over', () => {
  const REPO = resolve(import.meta.dir, '../../..'), root = mkdtempSync(join(tmpdir(), 'ckpt-moved-')), spot = join(root, 'spot'), log = join(root, 'log');
  const real = String(spawnSync('which', ['git'], { encoding: 'utf8' }).stdout).trim(), path = process.env.PATH;
  const git = (...args: string[]) => { const r = spawnSync(real, ['-C', spot, '-c', 'user.name=t', '-c', 'user.email=t@example.test', ...args], { encoding: 'utf8' }); expect(r.stderr + String(r.status)).toBe('0'); return r.stdout.trim(); };
  const policy = loadSpotCheckpointPolicy(spotCheckpointPolicyPath(REPO)), P = policy.capsule.refPrefix;
  const save = (goal: string, text: string) => { git('commit', '-q', '--allow-empty', '-m', text); git('update-ref', `${P}${goal}`, 'HEAD'); return git('rev-parse', 'HEAD'); };
  mkdirSync(join(root, 'bin')); mkdirSync(spot); git('init', '-q');
  // the real git, and a line for each command it was asked
  writeFileSync(join(root, 'bin', 'git'), `#!/bin/sh\nfor a in "$@"; do case "$a" in ls-remote|fetch) echo "$a" >> '${log}'; break;; esac; done\nexec '${real}' "$@"\n`); chmodSync(join(root, 'bin', 'git'), 0o755);
  process.env.PATH = `${join(root, 'bin')}:${path}`;
  const pull = () => {
    rmSync(log, { force: true });
    const r = liveFetchCheckpoints('spot-a', { policy, storeAbs: join(root, 'store'), objectsFromAbs: spot, remoteRepo: '', url: () => spot });
    const asked = existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n') : [];
    return { heads: r.ok ? Object.fromEntries(r.refs.map(x => [x.goal, x.head])) : r.detail, fetched: asked.filter(x => x === 'fetch').length };
  };
  try {
    const one = save('GOAL-1', 'one'), two = save('GOAL-2', 'two');
    expect(pull()).toEqual({ heads: { 'GOAL-1': one, 'GOAL-2': two }, fetched: 1 });
    expect(pull()).toEqual({ heads: { 'GOAL-1': one, 'GOAL-2': two }, fetched: 0 });
    const again = save('GOAL-1', 'one again'), three = save('GOAL-3', 'three');
    expect(pull()).toEqual({ heads: { 'GOAL-1': again, 'GOAL-2': two, 'GOAL-3': three }, fetched: 1 });
    git('update-ref', '-d', `${P}GOAL-2`);
    expect(pull()).toEqual({ heads: { 'GOAL-1': again, 'GOAL-3': three }, fetched: 0 });   // a name that went needs no fetch
    expect(pull().fetched).toBe(0);
    git('update-ref', '-d', `${P}GOAL-1`); git('update-ref', '-d', `${P}GOAL-3`);
    expect(pull()).toEqual({ heads: {}, fetched: 0 });
    rmSync(spot, { recursive: true, force: true });
    expect(String(pull().heads)).toContain('fetch');
  } finally { process.env.PATH = path; rmSync(root, { recursive: true, force: true }); }
});
