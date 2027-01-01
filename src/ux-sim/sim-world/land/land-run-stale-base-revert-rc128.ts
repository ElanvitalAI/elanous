import { execFileSync, spawnSync } from 'node:child_process';
import { readGraphFile } from '../../../graph-v2/graph-document.js';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { appendLedger, classifyLandExit, readLedger } from '../../../land-graph/land-graph.js';
import { archivedPaths, mainSrcEntries, outside, relativeClosure, type Files } from '../../../land-guard/archive-deps.js';
import { oldFormText } from '../../../graph-v2/graph-document.js';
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

/** What the landing graph unpacks from main must hold every file its guards import. Null = it does. */
function archiveProblem(root: string): string | null {
  const text = oldFormText(readFileSync(join(root, 'graphs/ops/direct-land.yaml'), 'utf8'), join(root, 'graphs/ops/direct-land.yaml'));
  const disk: Files = { exists: p => existsSync(join(root, p)), read: p => readFileSync(join(root, p), 'utf8') };
  const paths = archivedPaths(text), entries = mainSrcEntries(text);
  if (!paths.length || !entries.length) return `no archived path or no guard was read: ${paths.length} paths, ${entries.length} guards`;
  for (const entry of entries) {
    const { files, unresolved } = relativeClosure(disk, entry);
    const missing = outside(paths, files);
    if (missing.length || unresolved.length) return `${entry} imports files the archive does not hold: ${[...missing, ...unresolved].join(', ')}`;
  }
  // The list of 12-18 (three paths) left src/git-fs out and every landing stopped: the same reading must name that file.
  const old = ['src/land-guard', 'src/kit/smart-merge', 'src/kit/customer-name-guard'];
  const left = outside(old, relativeClosure(disk, 'src/land-guard/stale-base-revert.ts').files);
  if (!left.includes('src/git-fs/origin-url.ts')) return `the old three-path list must miss src/git-fs/origin-url.ts, it missed: ${left.join(', ') || 'nothing'}`;
  return null;
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'LAND-RUN-STALE-BASE-REVERT-RC128',
  title: 'Addition-only PRs pass after main removes src/git-smart',
  async run(ctx) {
    const { root, run, repo, git, write, commit } = guardFixture(ctx);
    const archive = archiveProblem(root);
    ctx.recorder.event('archive-closure', { archive });
    if (archive !== null) return { ok: false, reason: 'The landing archive lacks a file its guards import', diff: archive };
    // Exercise the shipped ratchet both as-is and with the historical missing path,
    // in a private checkout so the negative control never edits the live graph.
    const ratchetRoot = join(run, 'ratchet');
    mkdirSync(ratchetRoot);
    for (const dir of ['src/land-guard', 'src/graph-v2', 'src/kit', 'src/git-fs', 'graphs', 'policies']) {
      cpSync(join(root, dir), join(ratchetRoot, dir), { recursive: true });
    }
    // Include any future main-src entry closures, not just today's guard directories.
    // A copy of the remaining source makes the ratchet's inputs match the checkout.
    for (const name of readdirSync(join(root, 'src'))) {
      if (!existsSync(join(ratchetRoot, 'src', name))) cpSync(join(root, 'src', name), join(ratchetRoot, 'src', name), { recursive: true });
    }
    symlinkSync(join(root, 'node_modules'), join(ratchetRoot, 'node_modules'), 'dir');
    const ratchet = () => spawnSync('bun', ['test', 'src/land-guard/archive-deps.test.ts'], { cwd: ratchetRoot, encoding: 'utf8' });
    const good = ratchet();
    const goodText = good.stdout + good.stderr;
    ctx.recorder.event('archive-ratchet', { rc: good.status, text: goodText });
    if (good.status !== 0 || !goodText.includes('0 fail') || !goodText.includes('3 pass'))
      return { ok: false, reason: 'Archive ratchet should pass', diff: `expected 3 pass, 0 fail; observed rc=${good.status}: ${goodText}` };
    const graphPath = join(ratchetRoot, 'graphs/ops/direct-land.yaml');
    const graphText = readFileSync(graphPath, 'utf8');
    const broken = graphText.replace(/(git archive "\$M" [^|>\n]*?) src\/git-fs(?=\s|[|>])/, '$1');
    if (broken === graphText) return { ok: false, reason: 'Cannot prepare missing archive path', diff: 'expected src/git-fs in git archive path list; observed none' };
    writeFileSync(graphPath, broken);
    const bad = ratchet();
    const badText = bad.stdout + bad.stderr;
    ctx.recorder.event('archive-ratchet-missing-path', { rc: bad.status, text: badText });
    if (bad.status === null || bad.status === 0 || !badText.includes('src/git-fs/origin-url.ts') || !badText.includes('(fail) direct-land fetch-main archives every module'))
      return { ok: false, reason: 'Archive ratchet should reject missing dependency', diff: `expected failing closure test naming src/git-fs/origin-url.ts; observed rc=${bad.status}: ${badText}` };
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
