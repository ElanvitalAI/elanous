// Evidence over the actual direct-land graph node bodies and receipt-identity, using a local synthetic git history.
import { existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { readGraphFile } from '../../../graph-v2/graph-document.js';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { FAST_CHECKS } from '../../../land-graph/train/fast-lane.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const runtime = resolve(import.meta.dir, '../../../..');
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'DIRECT-LAND-IDENTITY',
  title: 'Direct land carries receipts and HOLDs by change identity',
  async run(ctx) {
    const repo = join(ctx.universeRoot, 'repo'); const home = join(ctx.universeRoot, 'home');
    const runDir = join(ctx.universeRoot, 'run'); const holds = join(home, '.elanous/review-results');
    mkdirSync(repo, { recursive: true }); mkdirSync(runDir, { recursive: true }); mkdirSync(holds, { recursive: true });
    const git = (...args: string[]): string => {
      const p = spawnSync('git', args, { cwd: repo, encoding: 'utf8' });
      if (p.status !== 0) throw new Error(`git ${args[0]}: ${p.stderr}`);
      return p.stdout.trim();
    };
    git('init', '-q'); git('config', 'user.name', 'Sim'); git('config', 'user.email', 'sim@example.invalid');
    writeFileSync(join(repo, 'base'), 'base\n'); git('add', '.'); git('commit', '-qm', 'base');
    const base = git('rev-parse', 'HEAD');
    writeFileSync(join(repo, 'change'), 'one\n'); git('add', '.'); git('commit', '-qm', 'change');
    const old = git('rev-parse', 'HEAD');
    git('checkout', '-q', '--detach', base); writeFileSync(join(repo, 'main'), 'main\n');
    git('add', '.'); git('commit', '-qm', 'main'); const main = git('rev-parse', 'HEAD');
    git('update-ref', 'refs/remotes/origin/main', main);
    git('checkout', '-q', '--detach', old); git('merge', '-q', '--no-edit', main); const merged = git('rev-parse', 'HEAD');
    writeFileSync(join(repo, 'change'), 'two\n'); git('add', '.'); git('commit', '-qm', 'changed'); const changed = git('rev-parse', 'HEAD');
    writeFileSync(join(runDir, 'main'), main);
    const receipt = join(ctx.universeRoot, 'receipt.json');
    const saveReceipt = (head: string) => writeFileSync(receipt, JSON.stringify({ status: 'passed', epoch: Math.floor(Date.now() / 1000), main: base, prs: { '42': head } }));
    const doc = readGraphFile(join(runtime, 'graphs/ops/direct-land.yaml')) as { nodes: Array<{ node_id: string; input?: { run?: string } }>; edges: Array<{ from: string; map: Record<string, string> }> };
    const node = (id: string, head: string) => {
      const body = doc.nodes.find(n => n.node_id === id)?.input?.run;
      if (!body) throw new Error(`missing node ${id}`);
      const p = spawnSync('bash', ['-c', body], { cwd: repo, encoding: 'utf8', env: { ...process.env, HOME: home, OPS_RUNTIME: runtime, OPS_RUN_DIR: runDir, OPS_IN_PR: '42', OPS_IN_HEAD: head, OPS_IN_BATCH_RECEIPT: receipt } });
      return { rc: p.status, out: p.stdout.trim() };
    };
    saveReceipt(old);
    const carried = node('batch-receipt', merged);
    const invalid = node('batch-receipt', changed);
    saveReceipt('d'.repeat(40)); const missing = node('batch-receipt', merged);
    const file = join(holds, `hold-42-${old.slice(0, 12)}.json`);
    writeFileSync(file, JSON.stringify({ verdict: 'hold', headCommit: old }));
    const held = node('hold-check', merged);
    unlinkSync(file);
    writeFileSync(join(holds, 'hold-42-dddddddddddd.json'), JSON.stringify({ verdict: 'hold', headCommit: 'd'.repeat(40) }));
    const unknown = node('hold-check', merged);
    const edge = (from: string, outcome: string) => doc.edges.find(e => e.from === from)?.map[outcome];
    const observed = [carried.rc, carried.out.startsWith('OK batch-preflight receipt=') && carried.out.includes('via=patch-id'), invalid.rc, missing.rc,
      edge('batch-receipt', 'partial'), edge('ratchet-preflight', 'ok'), edge('tsc-preflight', 'ok'), edge('isolation', 'ok'),
      held.rc, held.out.startsWith('STOP verdict-hold-at-merge(') && held.out.includes('via=patch-id'), unknown.rc, unknown.out.includes('via=identity-unmeasured'), edge('hold-check', 'fail')];
    const expected = [0, true, 3, 3, 'ratchet-preflight', 'tsc-preflight', 'isolation', 'waiver', 10, true, 10, true, 'incident'];
    ctx.recorder.event('land:direct-land-identity', { observed });
    return JSON.stringify(observed) === JSON.stringify(expected) ? { ok: true } : simWorldFailure('identity graph mismatch', JSON.stringify({ observed, expected, carried, invalid, missing, held, unknown }));
  },
}, {
  id: 'GUARD-READS-CARRIED-MAIN',
  title: 'A passed check lands over a main that moved elsewhere, and not over one that touched the change',
  async run(ctx) {
    const repo = join(ctx.universeRoot, 'repo'), root = join(ctx.universeRoot, 'state'), receipts = join(root, 'land-graph/train-receipts');
    mkdirSync(repo, { recursive: true }); mkdirSync(receipts, { recursive: true });
    const git = (...args: string[]): string => {
      const p = spawnSync('git', args, { cwd: repo, encoding: 'utf8' });
      if (p.status !== 0) throw new Error(`git ${args[0]}: ${p.stderr}`);
      return p.stdout.trim();
    };
    const commit = (from: string, file: string, text: string): string => {
      git('checkout', '-q', '--detach', from); writeFileSync(join(repo, file), text); git('add', '.'); git('commit', '-qm', `${file} ${text.trim()}`);
      return git('rev-parse', 'HEAD');
    };
    git('init', '-q'); git('config', 'user.name', 'Sim'); git('config', 'user.email', 'sim@example.invalid');
    writeFileSync(join(repo, 'base.md'), 'base\n'); writeFileSync(join(repo, 'change.md'), 'one\n\n\n\n\nlast\n'); git('add', '.'); git('commit', '-qm', 'base');
    const checked = git('rev-parse', 'HEAD'), head = commit(checked, 'change.md', 'two\n\n\n\n\nlast\n');
    const elsewhere = commit(checked, 'other.md', 'other\n'), touched = commit(checked, 'change.md', 'one\n\n\n\n\nmain\n'), foreign = commit(head, 'x.md', 'x\n');
    const doc = readGraphFile(join(runtime, 'graphs/ops/direct-land.yaml')) as { nodes: Array<{ node_id: string; input?: { run?: string } }> };
    const guardId = 'batch-receipt', body = doc.nodes.find(n => n.node_id === guardId)!.input!.run!;
    /** The graph node itself on `main`, with the receipt of a check that passed on `on`. */
    const guard = (name: string, main: string, on = checked, forHead = head, ageSec = 0) => {
      const runDir = join(ctx.universeRoot, name); mkdirSync(runDir, { recursive: true }); writeFileSync(join(runDir, 'main'), main);
      const file = join(receipts, `${head.slice(0, 12)}.json`);
      writeFileSync(file, JSON.stringify({ status: 'passed', main: on, commit: head, epoch: Date.now() / 1000 - ageSec, prs: { '42': forHead }, checks: FAST_CHECKS, by: 'land-train' }));
      const p = spawnSync('bash', ['-c', body], { cwd: repo, encoding: 'utf8', env: { ...process.env, HOME: join(ctx.universeRoot, 'home'), OPS_STATE_ROOT: root, OPS_RUNTIME: runtime, OPS_RUN_DIR: runDir, OPS_IN_PR: '42', OPS_IN_HEAD: head, OPS_IN_BATCH_RECEIPT: file } });
      const mark = join(runDir, 'fast-verified');
      return { rc: p.status, verified: existsSync(mark) ? readFileSync(mark, 'utf8') === main : false, err: `${p.stdout}${p.stderr}`.slice(-400) };
    };
    const seen = { sameMain: guard('same', checked), movedElsewhere: guard('elsewhere', elsewhere), touchedTheChange: guard('touched', touched),
      notInMain: guard('foreign', elsewhere, foreign), otherHead: guard('head', elsewhere, checked, touched), old: guard('old', elsewhere, checked, head, 6000) };
    const observed = Object.fromEntries(Object.entries(seen).map(([k, v]) => [k, `${v.rc} ${v.verified}`]));
    ctx.recorder.event('land:guard-reads-carried-main', { observed });
    const expected = { sameMain: '0 true', movedElsewhere: '0 true', touchedTheChange: '75 false', notInMain: '75 false', otherHead: '75 false', old: '75 false' };
    return JSON.stringify(observed) === JSON.stringify(expected) ? { ok: true } : simWorldFailure('the last guard reads the receipt otherwise than the train', JSON.stringify(seen));
  },
}];
