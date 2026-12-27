import { execFileSync, spawnSync } from 'node:child_process';
import { readGraphFile } from '../../../graph-v2/graph-document.js';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { appendLedger, classifyLandExit, readLedger } from '../../../land-graph/land-graph.js';
import type { SimWorldScenario, SimWorldScenarioContext } from '../types.js';

export function guardFixture(ctx: SimWorldScenarioContext) {
    const root = resolve(import.meta.dir, '../../../..');
    const run = mkdtempSync(join(ctx.universeRoot, 'land-'));
    const repo = join(run, 'repo');
    mkdirSync(repo);
    const git = (...args: string[]) => execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8' }).trim();
    function write(file: string, body: string) {
      mkdirSync(dirname(join(repo, file)), { recursive: true });
      writeFileSync(join(repo, file), body);
    }
    function commit(message: string) {
      git('add', '-A');
      git('-c', 'user.name=fixture', '-c', 'user.email=test@example.org', 'commit', '-qm', message);
      return git('rev-parse', 'HEAD');
    }
    git('init', '-qb', 'main');
    git('remote', 'add', 'origin', repo);
    write('src/git-smart/old.ts', 'old\n');
    write('owned.txt', 'base\n');
    commit('before migration');
    git('rm', '-qr', 'src/git-smart');
    for (const file of ['src/land-guard/stale-base-revert.ts', 'src/kit/smart-merge/merge-tree.ts', 'src/git-fs/origin-url.ts']) {
      write(file, readFileSync(join(root, file), 'utf8'));
    }
    write('src/kit/customer-name-guard/index.ts', '');
    commit('move merge helper');
    write('owned.txt', 'base\none\ntwo\nthree\nfour\nfive\nsix\nseven\neight\nnine\nten\n');
    commit('main owns ten lines (#9001)');

    return { root, run, repo, git, write, commit };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'LAND-RUN-STALE-BASE-REVERT-RC128',
  title: 'Addition-only PRs pass after main removes src/git-smart',
  async run(ctx) {
    const { root, run, repo, git, write, commit } = guardFixture(ctx);
    // Run the archive too. Calling detectStaleBaseRevert alone misses a bad archive pathspec.
    const graph = readGraphFile(join(root, 'graphs/ops/direct-land.yaml')) as {
      nodes: Array<{ node_id: string; input?: { run: string } }>;
    };
    function node(id: string, pr: number, head: string) {
      const command = graph.nodes.find(n => n.node_id === id)!.input!.run;
      const result = spawnSync('bash', ['-c', command], { cwd: repo, encoding: 'utf8', env: {
        ...process.env, OPS_RUNTIME: root, OPS_RUN_DIR: run, OPS_IN_PR: String(pr), OPS_IN_HEAD: head,
        OPS_VISIT: '1', NODE_PATH: resolve(dirname(require.resolve('yaml')), '../..'),
      } });
      const text = result.stdout + result.stderr;
      ctx.recorder.event(id, { pr, rc: result.status, text });
      if (result.status === null || (id === 'fetch-main' && result.status !== 0)) throw new Error(text);
      return { rc: result.status, text };
    }
    // Nine single-lane and one train refusal in the local mirror. Complete the 21-case cohort with synthetic IDs.
    const cases = [40799, 40799, 40799, 39535, 40799, 40799, 40799, 41219, 41397, 43651,
      101, 102, 103, 104, 105, 106, 107, 108, 109, 110, 111];
    for (const [i, pr] of cases.entries()) {
      git('checkout', '-q', '--detach', 'main');
      write(`notes/${i}.txt`, 'addition\n');
      const head = commit('add unrelated note');
      git('update-ref', `refs/pull/${pr}/head`, head);
      if (i === 0) node('fetch-main', pr, head);
      const { rc, text } = node('stale-base-revert', pr, head);
      const cls = classifyLandExit(rc, text);
      appendLedger(run, { at: new Date().toISOString(), mode: 'live', synthetic: true, pr, head,
        event: cls ? 'refused' : 'decision', why: text, ...(cls ? { cls } : {}) });
    }
    const rows = readLedger(run);
    const passed = rows.filter(r => r.event === 'decision' && r.why?.includes('OK stale-base-revert: none')).length;
    const refused128 = rows.filter(r => r.event === 'refused' && r.why?.includes('rc=128')).length;
    ctx.recorder.event('ledger', { passed, refused128 });
    write('owned.txt', 'base\n');
    const stale = commit('restore stale copy');
    git('update-ref', 'refs/pull/9002/head', stale);
    const edge = node('stale-base-revert', 9002, stale);
    return passed === 21 && refused128 === 0 && edge.rc === 11 && edge.text.includes('REFUSE stale-base-revert:')
      && edge.text.includes('owned.txt') && edge.text.includes('#9001')
      ? { ok: true } : { ok: false, reason: 'Unexpected landing guard verdict', diff: JSON.stringify({ passed, refused128, edge }) };
  },
}];
