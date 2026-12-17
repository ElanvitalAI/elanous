// Evidence over the actual direct-land graph node bodies and receipt-identity, using a local synthetic git history.
import { mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { parse } from 'yaml';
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
    const doc = parse(readFileSync(join(runtime, 'graphs/ops/direct-land.yaml'), 'utf8')) as { nodes: Array<{ node_id: string; input?: { run?: string } }>; edges: Array<{ from: string; map: Record<string, string> }> };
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
}];
