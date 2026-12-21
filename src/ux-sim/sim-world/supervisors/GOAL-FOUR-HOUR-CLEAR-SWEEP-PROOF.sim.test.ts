import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { runGraph } from '../../../graph-runner/runner.js';
import { listTriggers, openTriggerRegistry, readTriggerDecl, registerTrigger, tickTriggers } from '../../../loops/trigger-registry.js';
import { getElanousConfigDirOverride, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { setOpsValue } from '../../../kit/ops-values/door.js';
import { liveReviewIo } from '../../../kit/stage-ledger/review-live.js';
import { projectReviewLedger, recordReviewResult } from '../../../kit/stage-ledger/review.js';
import { readLedger } from '../../../kit/fleet-conductor/graph-nodes.js';
import { appendLedger } from '../../../land-graph/land-graph.js';
import { clearNode } from '../../../land-graph/train/clear-sweep.js';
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
    expect(registerTrigger(db, decl, { now }).row).toMatchObject({ stage: 'live', cron: '0 */4 * * *' });
    const main = 'a'.repeat(40);
    const heads = [1, 2, 3].map(pr => ({ pr, head: String(pr).repeat(40) }));
    for (const h of heads) appendLedger(root, { ...h, event: 'landed', mode: 'live', at: new Date(+now - 1000).toISOString() });
    const seen: string[] = [];
    const ports = {
      pin: () => main,
      remote(check: string, sha: string, stateRoot: string, argv: string[]) {
        expect(stateRoot).toBe(root);
        expect(argv).toContain(check === 'suite' ? 'test:deterministic' : check === 'typecheck' ? '--noEmit' : 'simkit');
        if (check === 'typecheck') {
          const read = liveReviewIo(root)!.store.read();
          expect(projectReviewLedger(read.rows).list.map(e => [e.pr, e.state, e.via])).toEqual(
            heads.map(h => [h.pr, 'requested', 'land-train']));
        }
        seen.push(check + '@' + sha);
        if (check === 'suite') for (const h of heads.slice(0, 2)) {
          const core = h.pr === 1;
          const r = recordReviewResult(liveReviewIo(root)!, { ...h, actor: 'REVIEW-LOOP', via: 'review-loop',
            reviewed: true, reviewer: 'synthetic', verdict: core ? 'fail' : 'warn',
            findings: [{ class: core ? 'core' : 'edge', text: core ? 'Lost saved data' : 'Missing empty state' }] }, now);
          if (!r.ok) throw Error(r.reason);
        }
        const fail = check === 'suite' && red;
        return { outcome: fail ? 'fail' : 'ok', host: 'synthetic', rc: Number(fail), why: check };
      },
      async judge() { seen.push('judge'); return { outcome: 'ok', signed: ['LANDED'], why: 'sim evidence' }; },
    };
    await tickTriggers(db, { now: () => now, vars: { stateRoot: root, seatState: root }, postCard: async () => 'card', scheduleAction: async () => {},
      runGraph: async (graph, input, runId) => runGraph(resolve(repo, graph.file), { input, runId, quiet: true, deps: {
        root, runBash: async (command, opts) => {
          const operation = command.trim().split(/\s+/).at(-1)!;
          const ctx = JSON.parse(readFileSync(opts!.env!.ELANOUS_GRAPH_CONTEXT!, 'utf8'));
          return { stdout: JSON.stringify(await clearNode(operation, ctx, ports, now)), stderr: '', exitCode: 0 };
        },
      } }),
    });
    expect(seen).toEqual([...['typecheck', 'suite', 'worlds'].map(k => k + '@' + main), ...(red ? [] : ['judge'])]);
    const rows = readFileSync(join(root, 'land-graph/clear.jsonl'), 'utf8').trim().split('\n');
    expect(rows).toHaveLength(1);
    const report = JSON.parse(rows[0]!);
    expect(report.status).toBe('red');
    expect(report.outcome).toBe(red ? 'fail' : 'ok');
    expect(report.outputs.review.pending).toEqual(heads.slice(2));
    expect(report.outputs.review.repairs).toHaveLength(1);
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
    const batch = await clearNode('batch', { input, outputs: {} }, ports, later);
    expect(batch).toMatchObject({ count: 1 });
    expect(await clearNode('review', { input, outputs: { batch } }, ports, later)).toMatchObject({
      outcome: 'ok', repairs: [], pending: [], cells: [],
    });
    expect((await setOpsValue({ key: 'clear-sweep.yaml#period_hours', value: 2, by: 'OP', why: 'test' }, { stateRoot: root, now })).ok).toBe(true);
    expect(listTriggers(db)[0]?.cron).toBe('0 */2 * * *');
  } finally {
    db.close();
    if (prev) setElanousConfigDir(prev, source); else resetElanousConfigDir();
    rmSync(root, { recursive: true, force: true });
  }
}, 30000);
