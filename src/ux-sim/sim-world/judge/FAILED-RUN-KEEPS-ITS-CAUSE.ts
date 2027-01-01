import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { runTick, type ButlerPorts } from '../../../judge-butler/body.js';
import type { CellIn, PrFacts } from '../../../judge-butler/done-when.js';
import { fileMemory } from '../../../judge-butler/memory.js';
import { latestGraphRun, runGraph } from '../../../graph-runner/runner.js';
import { simCli } from '../../in-process-cli.js';
import { collectPrFacts } from '../../../judge-butler/collector.js';
import { unreadPrReporter } from '../../../kit/pr-facts/unread-report.js';
import { loadLiaisonMap } from '../../../kit/liaison/index.js';
import { accountableOf } from '../../../kit/liaison/rnr.js';
import { openMsgStore } from '../../../msg/msg-store.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: SimWorldScenario[] = [{ id: 'FAILED-RUN-KEEPS-ITS-CAUSE', title: 'A bad cell does not hide its cause or stop its neighbors', async run(ctx) {
  const root = mkdtempSync(join(ctx.universeRoot, 'failed-cause-'));
  const errors: string[] = [];
  const check = (condition: boolean, message: string) => { if (!condition) errors.push(message); };
  const now = new Date('2026-12-26T14:00:00Z');
  const cells = new Map<string, CellIn>();
  const facts = new Map<number, PrFacts>();
  for (let i = 1; i <= 3; i++) {
    const id = `CELL-${i}`, pr = 43300 + i, head = i.toString(16).padStart(2, '0').repeat(20);
    cells.set(id, { id, title: id, status: 'yellow', owner: 'SIM-H-01', evidence: `#${pr} merged`, doneCriterion: 'focused tests pass on the landed head', updatedAt: now.toISOString(), updatedBy: 'SIM-H-01' });
    facts.set(pr, { pr, merged: true, landedHead: head, files: [`src/f${pr}.ts`, `src/f${pr}.test.ts`], securityFindings: [],
      binding: { declared: [id], title: [], branch: [], pipeline: [], selfDeclared: true, evidence: [] },
      receipt: { head, dir: `PREGATE-GREEN/${pr}-${head.slice(0, 12)}-simhost`, focusedFiles: 1, focused: { pass: 9, fail: 0 }, grade: 'L2', focusedExit: 0 } });
  }
  let broken = true;
  const attempted: string[] = [];
  const ports: ButlerPorts = { memory: fileMemory(join(root, 'memory')), merged: new Set(facts.keys()),
    readCell: id => cells.get(id) ?? null,
    freshFacts: c => { attempted.push(c.id); if (broken && c.id === 'CELL-2') throw new Error('locked source record'); return new Map([...facts].filter(([pr]) => c.evidence?.includes(`#${pr}`))); },
    sign: (id, evidence, _expected, attribution) => { const c = cells.get(id)!; cells.set(id, { ...c, status: 'green', evidence, updatedBy: attribution.decidedBy }); },
    decomposeCriterion: async (_id, text) => ({ trusted: true, requirements: [{ id: 'R1', text, classification: 'must' }] }),
    judgeCriterion: async input => ({ trusted: true, policyVersion: 'sim', requirements: input.requirements.map(q => ({ id: q.id, classification: 'must' as const, fulfilled: true, evidenceIds: [input.evidence[0]!.id], reason: 'measured' })) }),
    expireHolds: () => [], post: () => null, answerHand: () => null, escalateHand: () => null };
  const tick = () => runTick({ now, version: '0.4.7', cells: [...cells.values()], prFacts: facts, holds: [], blocks: [], hands: [] }, ports);
  const first = await tick();
  check(first.signed.includes('CELL-1') && first.signed.includes('CELL-3') && !first.signed.includes('CELL-2'), `first signatures ${JSON.stringify(first.signed)}`);
  check(first.notSigned.some(row => row.cell === 'CELL-2' && row.why.includes('locked source record')), `missing cause ${JSON.stringify(first.notSigned)}`);
  broken = false; attempted.length = 0;
  const second = await tick();
  check(attempted[0] === 'CELL-2' && second.signed.includes('CELL-2'), `retry ${JSON.stringify({ attempted, signed: second.signed })}`);
  const graph = join(root, 'graph.yaml');
  writeFileSync(graph, `graph_id: failed-cause-scene\nversion: 1\nentry_node: collect\nterminal_nodes: [done, failed]\nnodes:\n  - { node_id: collect, kind: observe, recipe: 'cmd:collect', max_visits: 1 }\n  - { node_id: done, kind: gate, recipe: none, max_visits: 1 }\n  - { node_id: failed, kind: gate, recipe: none, max_visits: 1 }\nedges:\n  - { from: collect, on: outcome, map: { ok: done, fail: failed } }\n`);
  writeFileSync(join(root, 'recipes.yaml'), `collect:\n  command: 'echo locked-record >&2; exit 7'\n`);
  const run = await runGraph(graph, { runId: 'scene', quiet: true, deps: { root: join(root, 'state') } });
  check(run.status === 'failed' && !!run.reason?.includes('locked-record') && !!run.reason?.includes('7'), `run ${JSON.stringify({status: run.status, reason: run.reason})}`);
  check(latestGraphRun('failed-cause-scene', join(root, 'state'))?.reason === run.reason, 'stored run must retain the reason');
  const status = await simCli(['graph', 'status', 'failed-cause-scene'], { stateRoot: join(root, 'state'), allowPaths: [['graph', 'status']] });
  check(status.exitCode === 0 && status.stdout.includes('locked-record') && status.stdout.includes('7'), `status ${JSON.stringify(status)}`);
  const token = 'ghp_abcdefghijklmnopqrstuvwxyz1234567890';
  writeFileSync(join(root, 'recipes.yaml'), `collect:\n  command: 'echo ${token} >&2; exit 9'\n`);
  const secretRun = await runGraph(graph, { runId: 'secret', quiet: true, deps: { root: join(root, 'secret-state') } });
  check(!!secretRun.reason && !secretRun.reason.includes(token), `secret leaked ${secretRun.reason}`);
  writeFileSync(join(root, 'recipes.yaml'), `collect:\n  command: 'kill -TERM $$'\n`);
  const signalRun = await runGraph(graph, { runId: 'signal', quiet: true, deps: { root: join(root, 'signal-state') } });
  check(signalRun.status === 'failed' && !!signalRun.reason?.includes('SIGTERM'), `signal ${signalRun.reason}`);
  const lostRoot = join(root, 'unwritable-state');
  let recordError = '';
  try { await runGraph(graph, { runId: 'lost', quiet: true, deps: { root: lostRoot, runBash: async () => {
    rmSync(join(lostRoot, 'graph-runs', 'failed-cause-scene', 'lost.json'), { force: true });
    return { exitCode: 7, stdout: '', stderr: 'record write failure' };
  } } }); } catch (error) { recordError = String(error); }
  check(recordError.includes('run was removed or unreadable'), `unwritable record ${recordError}`);
  // The live report: one mail per PR and cause, to the seat accountable for judging.
  const report = unreadPrReporter(root), pid = ['4711', '9022'];
  const read = (what: string) => collectPrFacts([1, 2], { merged: new Map([[1, 'a'], [2, 'b']]), landedHead: pr => { if (pr === 1) throw new Error(what); return 'b'; }, prMeta: () => null, receipt: () => null, security: () => [], onSourceError: report });
  const mails = () => {
    const store = openMsgStore(join(root, 'msg', 'messages.db'));
    try { return (store.db.query("SELECT recipient AS receiver, body FROM msg_messages WHERE body LIKE '%cannot be read%' ORDER BY id").all() as { receiver: string; body: string }[]); } finally { store.close(); }
  };
  const collected = read(`locked by process ${pid[0]} ${token}`);
  check(!collected.has(1) && collected.has(2), `collector ${JSON.stringify([...collected.keys()])}`);
  read(`locked by process ${pid[1]} ${token}`);
  const once = mails(), owner = accountableOf(loadLiaisonMap()!.rnr, '판정');
  check(once.length === 1 && !!owner && once[0]!.receiver === owner && once[0]!.body.includes('#1') && once[0]!.body.includes('locked by process') && !once[0]!.body.includes(token), `one mail to its owner ${JSON.stringify({ owner, once })}`);
  read('the receipt folder is gone');
  check(mails().length === 2, `another cause is said too ${JSON.stringify(mails())}`);
  return errors.length ? { ok: false, diff: errors.join('\u2028') } : { ok: true };
} }];
