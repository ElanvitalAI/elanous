// GOAL-WEAVE-PLAY-ERROR-PATH-FU-PROOF — follow-up of #48681 (COEVO-WEAVE-LEDGER-TO-NODE): the four review findings, each a scene
// that drives the real entry (`runEdgeScenarios` · `playLedgerEdges` · the GET play door · the screen ledger) and fails when
// its repair is switched off.
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createScreenLedger } from '../../../../apps/desktop/src/computer-use-ledger.js';
import { playLedgerEdges, readEdgeFailure, runEdgeScenarios } from '../../../graph-v2/play/edges.js';
import { loadPlayGraph, playDir, readPlay } from '../../../graph-v2/play/play.js';
import { loadWeavePlayPolicy } from '../../../graph-v2/play/policy.js';
import { parseScreenRecordings } from '../../../graph-v2/play/screen-recording.js';
import { handleWeavePlay } from '../../../nexus/api/weave-play-api.js';
import { parseAssumptions, pickSet } from '../../simkit/assumptions.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const FIX = join(import.meta.dir, '../../../graph-v2/play/fixtures');
const demo = readFileSync(join(FIX, 'weave-play-demo.yaml'), 'utf8');
const demoSet = pickSet(parseAssumptions(readFileSync(join(FIX, 'weave-play-demo.play.yaml'), 'utf8')));
const policy = loadWeavePlayPolicy();
const getPlay = async (root: string, graphId: string, playId: string) => {
  const res = await handleWeavePlay('GET', `/v1/graphs/${graphId}/play/${playId}`, new Request('http://sim.invalid'), { root });
  return { status: res.status, body: await res.json() as { ok: boolean; error?: string } };
};

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-WEAVE-PLAY-ERROR-PATH-FU-PROOF',
  title: 'A refused edge Play keeps its reason under the Play id the badge stores',
  async run(ctx) {
    const graphId = loadPlayGraph(demo).graphId;
    // A policy that lists no universe refuses every Play before it writes anything.
    const report = await runEdgeScenarios({ yaml: demo, root: ctx.universeRoot, set: demoSet, count: 3, seed: ctx.seed, batch: 'r1',
      policy: { ...policy, universes: [] } });
    ctx.recorder.event('weave.edges.refused', { rows: report.rows });
    for (const row of report.rows) {
      const failure = readEdgeFailure(ctx.universeRoot, row.playId);
      const got = await getPlay(ctx.universeRoot, graphId, row.playId);
      if (row.status !== 'failed' || !row.error?.startsWith('universe-refused') || readPlay(ctx.universeRoot, row.playId) !== undefined
          || failure?.error !== row.error || got.status !== 400 || got.body.ok || got.body.error !== row.error)
        return simWorldFailure(`Refused Play ${row.playId} cannot be traced to its reason`);
    }
    return report.rows.length === 3 ? { ok: true } : simWorldFailure('A refused row was dropped');
  },
}, {
  id: 'GOAL-WEAVE-PLAY-ERROR-PATH-FU-THROW-PROOF',
  title: 'One Play that throws becomes a failed row; the other rows and their Plays survive',
  async run(ctx) {
    const graphId = loadPlayGraph(demo).graphId;
    const playId = (n: number) => `edge-${graphId}-${ctx.seed}-t1-${n}`.replace(/[^A-Za-z0-9._-]/g, '-').slice(0, 128);
    // The second Play's directory is occupied by a file, so playWeave's own mkdir throws.
    mkdirSync(join(ctx.universeRoot, 'weave-play'), { recursive: true });
    writeFileSync(playDir(ctx.universeRoot, playId(2)), 'not a directory');
    let report;
    try { report = await runEdgeScenarios({ yaml: demo, root: ctx.universeRoot, set: demoSet, count: 4, seed: ctx.seed, batch: 't1', policy }); }
    catch (error) { return simWorldFailure(`One Play's throw aborted the batch: ${String(error)}`); }
    ctx.recorder.event('weave.edges.throw', { rows: report.rows });
    const thrown = report.rows[1];
    const rest = report.rows.filter((_, i) => i !== 1);
    if (report.count !== 4 || thrown?.status !== 'failed' || !thrown.error?.startsWith('play-threw') || thrown.pass
        || readEdgeFailure(ctx.universeRoot, playId(2))?.error !== thrown.error
        || rest.some(row => !readPlay(ctx.universeRoot, row.playId) || row.error !== undefined))
      return simWorldFailure('A throwing Play was not settled as one failed row beside intact rows');
    return { ok: true };
  },
}, {
  id: 'GOAL-WEAVE-PLAY-ERROR-PATH-FU-FIVE-ROWS-PROOF',
  title: 'A ledger badge keeps its five rows however the axis list changes',
  async run(ctx) {
    const [recording] = parseScreenRecordings(readFileSync(join(FIX, 'weave-screen-action.screen.json'), 'utf8'));
    const yaml = readFileSync(join(FIX, 'weave-screen-action.yaml'), 'utf8');
    const rowsFor = async (axes: typeof policy.edges.axes, tag: string) => (await playLedgerEdges(yaml, join(ctx.universeRoot, tag), [recording!],
      { ...policy, edges: { ...policy.edges, axes } })).rows.length;
    const counts = [await rowsFor(policy.edges.axes, 'all'), await rowsFor(['node-fail', 'clock-skew'], 'two'), await rowsFor(['empty-trigger'], 'one')];
    ctx.recorder.event('weave.ledger.rows', { counts, ledgerCount: policy.edges.ledgerCount });
    return policy.edges.ledgerCount === 5 && counts.every(n => n === 5) ? { ok: true } : simWorldFailure(`Ledger badge rows ${counts.join('/')} are not 5`);
  },
}, {
  id: 'GOAL-WEAVE-PLAY-ERROR-PATH-FU-LEGACY-REOPEN-PROOF',
  title: 'A ledger written before runId existed keeps its completed rows when reopened by its run id',
  async run(ctx) {
    const dir = join(ctx.universeRoot, 'legacy-run');
    mkdirSync(dir, { recursive: true });
    // The pre-runId row shape: no runId on any row.
    appendFileSync(join(dir, 'ledger.jsonl'), `${JSON.stringify({ seq: 1, at: 1, kind: 'action', app: 'FixtureSettings', line: 'observe', result: 'done' })}\n`);
    const enabled = (runId?: string) => createScreenLedger({ dir, ...(runId ? { runId } : {}) }).runRow().makeWeave.enabled;
    const reopened = createScreenLedger({ dir, runId: 'legacy-run' });
    const proposal = reopened.runRow().makeWeave.click();
    ctx.recorder.event('desktop.ledger.legacy', { byDir: enabled(), byRunId: enabled('legacy-run'), other: enabled('other') });
    // Old callers (no runId) and the explicit id naming the same store both see the run; a different run id does not adopt it.
    return enabled() && proposal?.runId === 'legacy-run' && enabled('legacy-run') && !enabled('other') ? { ok: true }
      : simWorldFailure('Legacy completed rows were lost on an explicit runId reopen');
  },
}];
