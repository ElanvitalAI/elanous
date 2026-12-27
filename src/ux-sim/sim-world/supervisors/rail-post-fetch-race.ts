import { strict as assert } from 'node:assert';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { railLedgerRun } from '../../../cli/rail-ledger-cli.js';
import { resolveFacts } from '../../../kit/resource-facts/facts.js';
import { createRailInstallDevice, RAIL_EDGE_CHECKOUT } from '../../../kit/stage-ledger/rail-world-install.js';

/** Real git stores and real rail CLI/device; only package installation and the concurrent updater are external boundaries. */
export async function postFetchRace(parent: string, mode: 'descendant' | 'unrelated' | 'unavailable' = 'descendant') {
  const root = mkdtempSync(join(parent, 'rail-post-fetch-'));
  const source = join(root, 'source'), origin = join(root, 'origin.git'), pin = join(root, 'pin'), checkout = join(root, 'checkout');
  const env = { ...process.env, GIT_AUTHOR_NAME: 'Sim', GIT_AUTHOR_EMAIL: 'sim@example.invalid', GIT_COMMITTER_NAME: 'Sim', GIT_COMMITTER_EMAIL: 'sim@example.invalid', GIT_TERMINAL_PROMPT: '0' };
  const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-C', cwd, ...args], { env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  try {
    mkdirSync(source); git(source, 'init', '-b', 'main'); git(source, 'commit', '--allow-empty', '-m', 'base');
    execFileSync('git', ['clone', '--bare', source, origin], { env, stdio: 'pipe' });
    for (const dir of [pin, checkout]) execFileSync('git', ['clone', origin, dir], { env, stdio: 'pipe' });
    git(source, 'remote', 'add', 'origin', origin);
    git(source, 'commit', '--allow-empty', '-m', 'expected');
    const expected = git(source, 'rev-parse', 'HEAD');
    git(source, 'push', 'origin', 'main');
    for (const dir of [pin, checkout]) git(dir, 'fetch', 'origin', 'main');
    const has = (dir: string, sha: string) => spawnSync('git', ['-C', dir, 'cat-file', '-e', `${sha}^{commit}`], { env, stdio: 'ignore' }).status === 0;
    let descendant = '', fetchedAtInstall = false;
    const device = createRailInstallDevice('hq', pin, { origin: async () => origin, run: async (_host, argv) => {
      if (argv[0] === 'git') return execFileSync('git', argv.slice(1).map(a => a === RAIL_EDGE_CHECKOUT ? checkout : a), { env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
      if (argv[0] === 'bun') return '';
      if (argv[0] === 'env') {
        // Both repositories have fetched the expected commit; the descendant does not yet exist.
        assert.equal(git(pin, 'rev-parse', 'origin/main'), expected);
        assert.equal(git(checkout, 'rev-parse', 'origin/main'), expected);
        if (mode === 'unrelated') { git(source, 'checkout', '--orphan', 'other'); }
        git(source, 'commit', '--allow-empty', '-m', 'concurrent update');
        descendant = git(source, 'rev-parse', 'HEAD');
        if (mode === 'descendant') git(source, 'push', 'origin', 'main');
        if (mode === 'unrelated') git(source, 'push', 'origin', 'other');
        for (const dir of [pin, checkout]) assert.equal(has(dir, descendant), false);
        fetchedAtInstall = true;
        return '';
      }
      if (argv[0] === 'eln') return `1.0 ${descendant}`;
      if (argv[0] === 'cat') return JSON.stringify({ commit: descendant });
      throw new Error(`unexpected external command ${argv[0]}`);
    } });
    const facts = resolveFacts({ policy: null, actors: [{ id: 'host:hq', kind: 'host', host: 'hq', declaredState: 'on', state: 'on', reason: null,
      meta: { tags: ['os:linux', 'role:hand'], registryHealth: 'ready', health: 'healthy' } }] });
    const errors: string[] = [];
    const rc = await railLedgerRun([], { stateRoot: join(root, 'state'), host: 'hq', installedCommit: () => null,
      env: { ELANOUS_ACTOR: 'OP', ELANOUS_WHY: 'rail:race' }, out: () => {}, err: s => errors.push(s),
      railAllowed: () => true, readWorldFacts: () => facts, installHost: device, restartHQ: async () => {}, releaseStep: async () => null,
    }, { worldHosts: true, railDir: join(root, 'rail'), pinRepo: pin, expectedSha: expected });
    return { rc, fetchedAtInstall, hostHas: has(checkout, descendant),
      pinHas: has(pin, descendant), errors };
  } finally { rmSync(root, { recursive: true, force: true }); }
}
