import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { runGraph } from '../../../graph-runner/runner.js';
import { listTriggers, openTriggerRegistry, readTriggerDecl, registerTrigger, tickTriggers } from '../../../loops/trigger-registry.js';
import { getElanousConfigDirOverride, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { liveReviewIo } from '../../../kit/stage-ledger/review-live.js';
import { projectReviewLedger, recordReviewResult } from '../../../kit/stage-ledger/review.js';
import { readLedger } from '../../../kit/fleet-conductor/graph-nodes.js';
import { appendLedger } from '../../../land-graph/land-graph.js';
import { checkResults, clearNode, confirmFailures, readPiece, readSuiteRun, type Piece } from '../../../land-graph/train/clear-sweep.js';
import { SUITE_PROCESS_KILLED } from '../../../kit/gate-desk/failure-compare.js';
import { setBoard } from '../../../release-loop/current-board.js';
import { listChecklist } from '../../../release-loop/checklist.js';

// Existing graph and gate runners own process lifecycle. setsid, double-fork, sync-busy, reaper, Windows, inherited fd N/A.
for (const red of [false, true]) test('live sweep in test universe · core repair and edge FU · suite RED=' + red, async () => {
  const repo = resolve(import.meta.dir, '../../../..');
  const root = mkdtempSync('/tmp/clear-sweep-');
  const prev = getElanousConfigDirOverride(), source = getElanousConfigDirOverrideSource();
  const db = openTriggerRegistry(root);
  const now = new Date('2026-12-21T00:00:00Z');
  try {
    setElanousConfigDir(root, 'flag');
    setBoard({ to: '0.4.23', by: 'OP', cause: 'sim' });
    const decl = readTriggerDecl('graphs/triggers/four-hour-clear-sweep.yaml', repo);
    expect(registerTrigger(db, decl, { now }).row).toMatchObject({ stage: 'live', cron: '*/5 * * * *' });
    const main = 'a'.repeat(40);
    const heads = [1, 2, 3].map(pr => ({ pr, head: String(pr).repeat(40) }));
    for (const h of heads) appendLedger(root, { ...h, event: 'landed', mode: 'live', at: new Date(+now - 1000).toISOString() });
    const seen: string[] = [];
    const report = (failing: string[]) => ({ kind: 'ran' as const, rc: 0, commit: main, host: 'synthetic', ms: 1, stderr: Buffer.from(''),
      stdout: Buffer.from('noise\n__CLEAR_PIECE__=' + JSON.stringify({ ran: 1, failing }) + '\n') });
    const alarms: string[] = [];
    let time = now; let ready = false;
    const ports = {
      pin: () => main,
      hosts: () => ['h1', 'h2', 'h3', 'h4'],
      launch(p: Piece) {
        if (p.check === 'typecheck') {
          const read = liveReviewIo(root)!.store.read();
          expect(projectReviewLedger(read.rows).list.map(e => [e.pr, e.state, e.via])).toEqual(
            heads.map(h => [h.pr, 'requested', 'land-train']));
          for (const h of heads.slice(0, 2)) {
            const core = h.pr === 1;
            const r = recordReviewResult(liveReviewIo(root)!, { ...h, actor: 'REVIEW-LOOP', via: 'review-loop',
              reviewed: true, reviewer: 'synthetic', verdict: core ? 'fail' : 'warn',
              findings: [{ class: core ? 'core' : 'edge', text: core ? 'Lost saved data' : 'Missing empty state' }] }, now);
            if (!r.ok) throw Error(r.reason);
          }
        }
        seen.push(p.check);
        return { state: 'running' as const };
      },
      poll: (p: Piece) => ready ? report(red && p.check === 'suite' && p.index === 0 ? ['src/a.test.ts > saves'] : []) : { kind: 'pending' as const, why: 'running' },
      collected() {}, alarm: (b: string) => { alarms.push(b); },
      async judge() { seen.push('judge'); return { outcome: 'ok', signed: ['LANDED'], why: 'sim evidence' }; },
    };
    // a finished sweep of the older main, so the new failure can be told from the old ones
    const none = { outcome: 'ok', failing: [], unknown: [] };
    mkdirSync(join(root, 'land-graph'), { recursive: true });
    writeFileSync(join(root, 'land-graph/clear.jsonl'), JSON.stringify({ status: 'clear', measured: true, outputs: { typecheck: none, suite: none, worlds: none } }) + '\n');
    const tick = () => tickTriggers(db, { now: () => time, vars: { stateRoot: root, seatState: root }, postCard: async () => 'card', scheduleAction: async () => {},
      runGraph: async (graph, input, runId) => runGraph(resolve(repo, graph.file), { input, runId, quiet: true, deps: {
        root, runBash: async (command, opts) => {
          const operation = command.trim().split(/\s+/).at(-1)!;
          const ctx = JSON.parse(readFileSync(opts!.env!.ELANOUS_GRAPH_CONTEXT!, 'utf8'));
          return { stdout: JSON.stringify(await clearNode(operation, ctx, ports, time)), stderr: '', exitCode: 0 };
        },
      } }),
    });
    // Every tick only starts or collects pieces and gives its slot back; the pieces finish between ticks.
    const run = () => JSON.parse(readFileSync(join(root, 'land-graph/clear-run.json'), 'utf8')) as { done?: boolean; pieces: Piece[] };
    await tick();
    expect(run().pieces.filter(p => p.state === 'running')).toHaveLength(8);
    ready = true;
    for (let i = 1; !run().done; i++) { time = new Date(+now + i * 300_000); await tick(); }
    expect(seen.filter(x => x === 'suite')).toHaveLength(run().pieces.filter(p => p.check === 'suite').length);
    expect(seen.includes('judge')).toBe(!red);
    const rows = readFileSync(join(root, 'land-graph/clear.jsonl'), 'utf8').trim().split('\n');
    expect(rows).toHaveLength(2);
    const row = JSON.parse(rows[1]!);
    expect([row.status, row.measured]).toEqual(['red', true]); // the core review finding is a repair either way
    expect(row.outputs.suite.fresh).toEqual(red ? ['src/a.test.ts > saves'] : []);
    expect(alarms).toEqual([]);
    expect(row.outputs.review.pending).toEqual(heads.slice(2));
    expect(row.outputs.review.repairs).toHaveLength(1);
    const goals = Object.values(readLedger({ dir: join(root, 'loop-agents/fleet-conductor') }).goals);
    expect(goals).toHaveLength(1);
    expect(goals[0]?.goal).toContain('Lost saved data');
    const cells = listChecklist('0.4.23').items;
    expect(cells.find(c => c.id === 'CLEAR-FU-2')?.body).toContain('Missing empty state');
    expect(cells.some(c => c.id.startsWith('CLEAR-SUITE-'))).toBe(red);
    // A delayed result is picked up once on the next pass, without re-dispatching the settled repair.
    const later = new Date(+now + 4 * 3600_000);
    expect(recordReviewResult(liveReviewIo(root)!, { ...heads[2]!, actor: 'REVIEW-LOOP', via: 'review-loop',
      reviewer: 'synthetic', reviewed: true, verdict: 'pass' }, later).ok).toBe(true);
    const input = { vars: { stateRoot: root } };
    expect(await clearNode('batch', { input, outputs: {} }, ports, new Date(+now + 3 * 3600_000))).toEqual({ outcome: 'idle' });
    const batch = await clearNode('batch', { input, outputs: {} }, ports, later);
    expect(batch).toMatchObject({ count: 1 });
    expect(await clearNode('review', { input, outputs: { batch } }, ports, later)).toMatchObject({
      outcome: 'ok', repairs: [], pending: [], cells: [],
    });
  } finally {
    db.close();
    if (prev) setElanousConfigDir(prev, source); else resetElanousConfigDir();
    rmSync(root, { recursive: true, force: true });
  }
}, 30000);

test('a cut run, a dead host or no host is «unknown», never red; two sweeps in a row without a full measurement send one alarm', async () => {
  const root = mkdtempSync('/tmp/clear-unknown-');
  try {
    const alarms: string[] = []; const used: string[] = [];
    const infra = { kind: 'infra' as const, reason: 'ssh rc=97: (fail) some test of a cut run' };
    const ports = { pin: () => 'b'.repeat(40), hosts: () => ['h1', 'h2', 'h3', 'h4'], collected() {}, alarm: (b: string) => { alarms.push(b); }, judge: async () => { throw Error('no judge on an unknown run'); },
      launch: (p: Piece) => { if (p.check === 'typecheck') used.push(p.host!); return { state: 'running' as const }; }, poll: () => infra };
    const input = { vars: { stateRoot: root } };
    let t = Date.parse('2026-12-22T00:00:00Z');
    for (const sweep of [1, 2]) {
      expect((await clearNode('batch', { input, outputs: {} }, ports, new Date(t))).outcome).toBe('ok');
      let out = 'pending';
      for (let i = 0; out === 'pending' && i < 100; i++) out = (await clearNode('checks', { input, outputs: {} }, ports, new Date(t += 300_000))).outcome;
      expect(out).toBe('ok');
      await clearNode('report', { input, outputs: { batch: { outcome: 'ok' }, review: { outcome: 'ok' } } }, ports, new Date(t));
      const row = JSON.parse(readFileSync(join(root, 'land-graph/clear.jsonl'), 'utf8').trim().split('\n').at(-1)!);
      expect([row.status, row.measured, row.outputs.suite.outcome, row.cells]).toEqual(['unknown', false, 'unknown', []]);
      expect(alarms).toHaveLength(sweep - 1);
      t += 5 * 3600_000;
    }
    expect(used.slice(0, 3).sort()).toEqual(['h1', 'h2', 'h3']); // each try goes to another host
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('only a run that reached its summary gives a verdict', () => {
  const log = 'src/a.test.ts:\n(pass) one\n(fail) saves the file [12.30ms]\nsrc/b.test.ts:\n(fail) opens [1ms]\n 1 pass\n 2 fail\nRan 3 tests across 2 files. [9ms]\n';
  const row = (file: string, name: string) => `<testsuite name="${file}"><testcase name="${name}" file="${file}"><failure type="AssertionError"/></testcase></testsuite>`;
  const junit = `<testsuites>${row('src/a.test.ts', 'saves the file')}${row('src/b.test.ts', 'opens')}</testsuites>\n`;
  expect(readSuiteRun({ log, junit })).toEqual({ ran: 3, failing: ['src/a.test.ts > saves the file', 'src/b.test.ts > opens'] });
  expect(readSuiteRun({ log, junit: null }).cut).toContain('before it wrote its result');
  // 12-22: the big process of a piece was killed for memory, the small ones finished, and the piece was called «fail».
  expect(readSuiteRun({ log: `${SUITE_PROCESS_KILLED} (exit 137): process 1 of 4\n${log}`, junit }).cut).toContain('exit 137');
  // A cut piece saw a failure once: the check is unknown, not failing. A finished piece beside it still makes it fail.
  const cut = { check: 'suite', index: 0, of: 2, state: 'unknown', failing: ['src/a.test.ts > saves the file'] };
  const run = (second: object) => ({ main: 'm', pieces: [cut, { check: 'suite', index: 1, of: 2, ...second }] }) as unknown as Parameters<typeof checkResults>[0];
  expect(checkResults(run({ state: 'ok' }), undefined).suite).toMatchObject({ outcome: 'unknown', failing: [] });
  expect(checkResults(run({ state: 'fail', failing: ['src/b.test.ts > opens'] }), undefined).suite).toMatchObject({ outcome: 'fail', failing: ['src/b.test.ts > opens'] });
  // The confirming run was killed: nothing was confirmed.
  const first = { ran: 2, failing: ['x', 'y'] };
  expect(confirmFailures(first, { ran: 0, failing: [], cut: 'exit 137' }).cut).toContain('exit 137');
  expect(confirmFailures(first, { ran: 2, failing: ['y'] })).toEqual({ ran: 2, failing: ['y'] });
  const ran = (stdout: string) => readPiece({ kind: 'ran', rc: 0, stdout: Buffer.from(stdout), stderr: Buffer.from(''), commit: 'c', host: 'h', ms: 1 });
  expect(ran('bun: killed\n').state).toBe('unknown');
  expect(ran('__CLEAR_PIECE__={"ran":3,"failing":["x"]}\n').state).toBe('fail');
  expect(ran('__CLEAR_PIECE__={"ran":0,"failing":["x"],"cut":"ended early"}\n').state).toBe('unknown');
});
