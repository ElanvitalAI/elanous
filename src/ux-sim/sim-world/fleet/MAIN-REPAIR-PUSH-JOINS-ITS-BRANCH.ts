// Real local git repositories and HQ ship door; GitHub's PR list and creation are synthetic.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { liveShipToHq, loadFleetConductorPolicy } from '../../../kit/fleet-conductor/graph-nodes.js';
import type { SimWorldScenario } from '../types.js';

const git = (dir: string, ...args: string[]) => execFileSync('git', ['-C', dir, '-c', 'user.name=sim', '-c', 'user.email=sim@example.invalid', '-c', 'commit.gpgsign=false', ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const key = 'abcdef0123456789abcdef01';
const branch = `fleet/main-red-${key}`;
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'MAIN-REPAIR-PUSH-JOINS-ITS-BRANCH', title: 'Finished main repairs join or preserve earlier branches',
  async run({ universeRoot, seed }) {
    for (const kind of ['open', 'leftover', 'clash', 'race']) {
      const root = join(universeRoot, `${seed}-${kind}`), origin = join(root, 'origin.git'), host = join(root, 'host'), hq = join(root, 'hq'), hop = join(root, 'hop');
      mkdirSync(root, { recursive: true }); git(root, 'init', '-q', '--bare', '-b', 'main', origin); git(root, 'clone', '-q', origin, host);
      writeFileSync(join(host, 'base'), 'base\n'); git(host, 'add', '.'); git(host, 'commit', '-qm', 'base'); git(host, 'push', '-q', 'origin', 'main');
      git(host, 'checkout', '-qb', 'earlier'); writeFileSync(join(host, kind === 'clash' ? 'base' : 'earlier'), 'earlier\n'); git(host, 'add', '.'); git(host, 'commit', '-qm', 'earlier');
      const old = git(host, 'rev-parse', 'HEAD'); git(host, 'push', '-q', 'origin', `HEAD:refs/heads/${branch}`);
      git(host, 'checkout', '-qb', 'finished', 'main'); writeFileSync(join(host, kind === 'clash' ? 'base' : 'finished'), 'finished\n'); git(host, 'add', '.'); git(host, 'commit', '-qm', 'finished');
      const finished = git(host, 'rev-parse', 'HEAD'); git(root, 'clone', '-q', origin, hq);
      writeFileSync(hop, '#!/bin/sh\nfor cmd do :; done\nexec sh -c "$cmd"\n', { mode: 0o700 });
      const body = `<!-- main-repair:${key} -->\nold`, prior = { number: 42, branch, head: old, draft: true, body };
      let checks = 0, moved = old;
      const created: { branch: string; body: string }[] = [];
      const gh = (args: readonly string[]) => {
        let out = '';
        if (args[0] === 'api' && args.some(x => x.includes('/pulls?'))) out = kind === 'leftover' ? '' : JSON.stringify(prior);
        else if (args[0] === 'api' && args[1]?.endsWith('/pulls/42')) {
          checks++;
          if (kind === 'race' && checks === 2) {
            git(host, 'checkout', '-q', 'earlier'); writeFileSync(join(host, 'raced'), 'raced\n'); git(host, 'add', '.'); git(host, 'commit', '-qm', 'raced');
            moved = git(host, 'rev-parse', 'HEAD'); git(host, 'push', '-q', 'origin', `HEAD:refs/heads/${branch}`); prior.head = moved;
            // Return the old view: the branch moves after the check, before the push.
            out = JSON.stringify({ state: 'open', head: { sha: old, ref: branch }, base: { ref: 'main' }, draft: true, body });
          } else out = JSON.stringify({ state: 'open', head: { sha: prior.head, ref: branch }, base: { ref: 'main' }, draft: true, body });
        }
        else if (args[0] === 'pr' && args[1] === 'create') { created.push({ branch: args[args.indexOf('--head') + 1]!, body: args[args.indexOf('--body') + 1]! }); out = 'https://github.com/example/repo/pull/43'; }
        else throw Error(`unexpected gh ${args.join(' ')}`);
        return { ok: true, status: 0, stdout: Buffer.from(out), stderr: Buffer.from('') };
      };
      const p = loadFleetConductorPolicy();
      const result = liveShipToHq({ host: 'sim', branch: 'finished', goalId: 'MAIN-RED-SIM', title: 'Read first: DIRECTOR', body: 'new work', repairKey: key }, { ...p, placement: { ...p.placement, remoteRepo: host }, ship: { ...p.ship, cwd: hq, gitSsh: hop } }, hq, gh as never);
      assert.equal(result.ok, true, JSON.stringify(result));
      const tip = git(root, '--git-dir', origin, 'rev-parse', `refs/heads/${kind === 'open' || kind === 'race' ? branch : created[0]!.branch}`);
      assert.equal(result.head, tip);
      if (kind === 'open' || kind === 'race') { assert.equal(result.pr, 42); assert.equal(git(hq, 'merge-base', moved, tip), moved); if (kind === 'race') assert.equal(git(hq, 'show', `${tip}:raced`), 'raced'); assert.equal(git(hq, 'show', `${tip}:finished`), 'finished'); assert.equal(created.length, 0); }
      else { assert.equal(git(root, '--git-dir', origin, 'rev-parse', `refs/heads/${branch}`), old); assert.equal(created.length, 1); assert.notEqual(created[0]!.branch, branch); assert.equal(tip, finished); if (kind === 'clash') assert.match(created[0]!.body, /#42/); }
    }
    return { ok: true };
  },
}];
