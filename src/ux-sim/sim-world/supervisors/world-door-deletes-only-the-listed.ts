// Guardian door, real git worktrees and deletion-list; only process observations are simulated.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, lstatSync, mkdirSync, readFileSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Command } from 'commander';
import { registerGuardianCommands } from '../../../guardian-agent/guardian-cli.js';
import { deletionListPath } from '../../../kit/reap/listed-first.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'WORLD-DOOR-DELETES-ONLY-THE-LISTED', title: 'Guardian reclaim deletes only listed worktrees',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'guardian-door');
    const state = join(root, 'state'), repo = join(root, 'repo.git'), seed = join(root, 'seed'), bin = join(root, 'bin');
    const oldEnv = { ...process.env };
    try {
      mkdirSync(seed, { recursive: true }); mkdirSync(bin, { recursive: true });
      const git = (...args: string[]) => execFileSync('git', args, { encoding: 'utf8', env: { ...process.env, GIT_AUTHOR_NAME: 'sim', GIT_AUTHOR_EMAIL: 'sim@example.test', GIT_COMMITTER_NAME: 'sim', GIT_COMMITTER_EMAIL: 'sim@example.test' }, stdio: ['ignore', 'pipe', 'pipe'] }).trim();
      git('init', '-q', seed); writeFileSync(join(seed, 'file'), 'content'); git('-C', seed, 'add', 'file'); git('-C', seed, 'commit', '-qm', 'seed');
      git('clone', '-q', '--bare', seed, repo); git('-C', repo, 'update-ref', 'refs/remotes/origin/main', git('-C', seed, 'rev-parse', 'HEAD'));
      for (const [name, script] of [['ps', '#!/bin/sh\necho "1 observer"\n'], ['lsof', '#!/bin/sh\nexit 0\n']]) { const file = join(bin, name!); writeFileSync(file, script!); chmodSync(file, 0o755); }
      process.env.PATH = `${bin}:${oldEnv.PATH}`; process.env.ELANOUS_SEAT_STATE = join(root, 'seat-state'); process.env.ELANOUS_STATE_DIR = state;
      const tree = (name: string) => {
        const path = join(root, name); git('-C', repo, 'worktree', 'add', '-q', '--detach', path);
        const gd = readFileSync(join(path, '.git'), 'utf8').trim().slice('gitdir: '.length), old = new Date(Date.now() - 48 * 3600000);
        for (const f of [path, join(gd, 'index'), join(gd, 'HEAD')]) if (existsSync(f)) utimesSync(f, old, old);
        return path;
      };
      const unlisted = tree('unlisted'), recent = tree('recent'), old = tree('old'), boundary = tree('boundary'), locked = tree('locked');
      git('-C', repo, 'worktree', 'lock', locked);
      const file = deletionListPath(state); mkdirSync(join(state, 'loops'), { recursive: true });
      const row = (path: string, age: number) => { const s = lstatSync(path); return { at: new Date(Date.now() - age).toISOString(), id: `${s.dev}:${s.ino}:${Math.round(s.birthtimeMs)}` }; };
      const writeRows = (rows: object) => writeFileSync(file, JSON.stringify({ rows }));
      writeRows({ [recent]: row(recent, 10 * 60000), [old]: row(old, 61 * 60000), [boundary]: row(boundary, 59 * 60000 + 50000), [locked]: row(locked, 61 * 60000) });
      const door = async () => { const program = new Command(); registerGuardianCommands(program); await program.parseAsync(['node', 'sim', 'guardian', 'worktree-reclaim', '--apply', '--json']); };
      await door();
      assert.deepEqual([existsSync(unlisted), existsSync(recent), existsSync(old)], [true, true, false], 'C1 only the 61-minute tree is removed');
      assert.equal(existsSync(boundary), true, 'W1 under 60 minutes remains');
      assert.equal(existsSync(locked), true, 'W2 listed locked tree remains');
      writeRows({ [unlisted]: row(unlisted, 61 * 60000), [recent]: row(recent, 61 * 60000), [boundary]: row(boundary, 60 * 60000), [locked]: row(locked, 61 * 60000) });
      writeFileSync(file, '{broken'); await door();
      assert.deepEqual([existsSync(unlisted), existsSync(recent), existsSync(boundary), existsSync(locked)], [true, true, true, true], 'C1 unreadable list removes nothing');
      writeRows({ [boundary]: row(boundary, 60 * 60000), [locked]: row(locked, 61 * 60000) }); await door();
      assert.equal(existsSync(boundary), false, 'W1 at 60 minutes may be removed');
      assert.equal(existsSync(locked), true, 'W2 locked remains after expiry');
      const source = readFileSync(new URL('../../../guardian-agent/guardian-cli.ts', import.meta.url), 'utf8');
      // The list is opened in one place since #57095: the door calls the shared reclaim, and that opens the list and passes it on.
      const shared = readFileSync(new URL('../../../kit/res-organs/world-rows-live.ts', import.meta.url), 'utf8');
      const reclaim = shared.slice(shared.indexOf('export function runPolicyWorktreeReclaim(')).split('\n}\n')[0]!;
      assert.ok(source.includes('wl.runPolicyWorktreeReclaim(stateRoot()') && reclaim.includes("require('../reap/listed-first.js')") && reclaim.includes('openDeletionList(') && /\blist\b/.test(reclaim), 'W3 guardian uses existing list guard');
      ctx.recorder.event('guardian-door', { checks: 'C1 W1 W2 W3' });
      return { ok: true };
    } catch (error) { return simWorldFailure(String(error)); }
    finally { process.env = oldEnv; }
  },
}];