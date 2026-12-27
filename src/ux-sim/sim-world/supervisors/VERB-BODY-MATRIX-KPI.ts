import { spawnElanousBun } from '../../../instance/spawn-elanous.js';
import { withRunWriteLock, persistGraphRun } from '../../../graph-runner/runner/state-store.js';
import type { GraphRunState } from '../../../graph-runner/runner-types.js';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { shippedVerbCatalog, standaloneVerbUnit } from '../../../graph-runner/verb-catalog.js';
import { handRuntimeNames } from '../../../graph-v2/hand-runtime-selection.js';
import { loadElanWorkdirPolicy } from '../../../worker/workdir-contract.js';
import { writeVerbUnitReceipt } from '../../../worker/child-work-graph.js';
import type { verbBodyMatrix } from '../../../graph-runner/verb-body-matrix.js';
import type { SimWorldScenario } from '../types.js';

export function verbBodyMatrixScenario(
  id = 'VERB-BODY-MATRIX-KPI',
  commandPath = ['graph', 'runs', 'verb-matrix'],
): SimWorldScenario { return {
  id,
  title: 'Only verified live verb receipts count, once per run and execution path',
  async run(ctx) {
    const root = ctx.universeRoot;
    const runtime = handRuntimeNames()[0]!;
    const brain = { provider: ctx.engine, model: String(ctx.seed) };
    const graphId = 'verb-watch';
    function save(graph: string, runId: string, startedAt: string, outputs: unknown[], dryRun = false) {
      const dir = join(root, 'graph-runs', graph);
      mkdirSync(dir, { recursive: true });
      const statePath = join(dir, runId + '.json');
      withRunWriteLock(statePath, () => persistGraphRun({ statePath,
        graphId: graph, runId, startedAt, dryRun, status: 'done', path: [graph, 'done'], executed: outputs.length,
        nodes: outputs.map(output => ({ nodeId: graph, ok: true, executed: true, output: JSON.stringify(output) })),
      } as GraphRunState));
    }
    const early = '2026-12-20T00:00:00Z';
    const late = '2026-12-21T00:00:00Z';
    const answer = { result: { met: true }, evidence: { brain } };
    save(graphId, 'a-new', late, [answer]);
    save(graphId, 'z-old', early, [answer]);
    save(graphId, 'preview', late, [answer], true);
    save(graphId, 'capsule', early, [{ result: true, evidence: {} }]);
    const hand = (childRunId: string) => ({ evidence: {
      verb: 'watch', body: { kind: 'hand-tab', id: 'pane' }, runtime, childRunId,
      actualBrain: brain, reason: 'verified-child-receipt',
    } });
    save('verb-on-hand-tab', 'parent', late,
      [...['a-new', 'z-old', 'a-new', 'preview', 'absent'].map(hand),
        { evidence: { ...hand('a-new').evidence, verb: 'collect' } }]);
    const { dirs } = loadElanWorkdirPolicy();
    const artifactsDir = join(root, dirs.runs, 'scene', 'bodies', 'child', dirs.artifacts);
    if (!writeVerbUnitReceipt({ stateRoot: root, artifactsDir, bodyId: 'child', graphId, graphRunId: 'capsule', verb: 'watch' })) {
      throw new Error('valid child watch receipt was not written');
    }
    writeFileSync(join(artifactsDir, 'verb.verify.json'), '{');

    async function runMatrix(stateRoot: string, path: readonly string[]): Promise<ReturnType<typeof verbBodyMatrix>> {
      const child = spawnElanousBun([...path, '--json'], {
        stateDir: stateRoot,
        env: { ...process.env, ELANOUS_STATE_DIR: stateRoot, ELANOUS_STATE_DIR_SOURCE: 'explicit' },
        stdin: 'pipe', stdout: 'pipe', stderr: 'pipe',
      });
      const [out, err, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
      if (code !== 0) throw new Error(`${path.join(' ')} expected exit 0, observed ${code}: ${err}`);
      return JSON.parse(out);
    }
    const report = await runMatrix(root, commandPath);
    const { cells, rejected, unreadable } = report;
    const tab = cells.find(c => c.verb === 'watch' && c.runtime === runtime);
    const child = cells.find(c => c.verb === 'watch' && c.body === 'child-harness');
    ctx.recorder.event('verb.matrix', { tab, child, rejected, unreadable });
    const verbsCount = shippedVerbCatalog().catalog?.verbs.length ?? 0;
    const expectedCells = verbsCount * (handRuntimeNames().length + 2);
    const ok = cells.length === expectedCells && new Set(cells.map(c => [c.verb, c.body, c.runtime].join('/'))).size === expectedCells
      && cells.filter(c => !c.runs && c.lastRunId === null && !c.brains.length).length === expectedCells - 2
      && cells.filter(c => c.body === 'subagent').length === verbsCount
      && tab?.runs === 2 && tab.lastRunId === 'a-new' && tab.brains.length === 1
      && tab.brains[0]?.provider === brain.provider && tab.brains[0]?.model === brain.model && tab.brains[0]?.runs === 2
      && child?.runs === 1 && child.lastRunId === 'capsule' && child.brains[0]?.provider === null
      && rejected === 3 && unreadable === 1;
    if (!ok) return { ok: false, diff: `Legacy matrix expected ${expectedCells} cells, 3 rejected, 1 unreadable, hand a-new twice and child capsule once, observed ${cells.length} cells, ${rejected} rejected, ${unreadable} unreadable, hand ${JSON.stringify(tab)}, child ${JSON.stringify(child)}.` };
    for (const path of [['graph', 'runs', 'verb-matrix'], ['graph', 'verb-matrix']]) {
      const actual = await runMatrix(root, path);
      if (JSON.stringify(actual) !== JSON.stringify(report)) {
        const expectedHand = report.cells.find(c => c.verb === 'watch' && c.runtime === runtime);
        const observedHand = actual.cells.find(c => c.verb === 'watch' && c.runtime === runtime);
        return { ok: false, diff: `${path.join(' ')} expected ${report.cells.length} legacy cells and watch/${runtime} id ${expectedHand?.lastRunId}, observed ${actual.cells.length} cells and id ${observedHand?.lastRunId ?? 'missing'}.` };
      }
    }
    for (const { verb } of shippedVerbCatalog().catalog!.verbs) for (const name of handRuntimeNames()) {
      const cell = cells.find(c => c.verb === verb && c.body === 'hand-tab' && c.runtime === name);
      const expectedId = verb === 'watch' && name === runtime ? 'a-new' : null;
      if (!cell || cell.lastRunId !== expectedId) return { ok: false, diff: `Legacy ${verb}/${name} expected last run id ${expectedId}, observed ${cell ? cell.lastRunId : 'missing cell'}.` };
    }
    const bodyResult = await runMatrix(root, ['graph', 'verb-matrix', '--by-body']);
    if (bodyResult.cells.length !== 35 || bodyResult.outsideView !== 2 || bodyResult.rejected !== 3) return { ok: false, diff: `Body view expected 35 cells, outsideView 2 and rejected 3, observed ${bodyResult.cells.length} cells, outsideView ${bodyResult.outsideView} and rejected ${bodyResult.rejected}.` };
    const catalog = shippedVerbCatalog().catalog!;
    const bodies = ['main-thread', 'child-harness', 'subagent', 'mission', 'elan'];
    for (const [row, full] of [['C1', false], ['E1', false], ['U1', true]] as const) {
      const matrixRoot = join(root, row);
      const expected = new Map<string, { runs: number; lastRunId: string | null }>();
      for (const [vi, { verb }] of catalog.verbs.entries()) for (const [bi, body] of bodies.entries()) {
        const n = full ? 2 : (vi === 0 && bi === 0 ? 2 : 0);
        expected.set(`${verb}/${body}`, { runs: n, lastRunId: n ? `${row}-${vi}-${bi}-new` : null });
        for (let i = 0; i < n; i++) {
          const runId = `${row}-${vi}-${bi}-${i ? 'new' : 'old'}`;
          const unitGraph = standaloneVerbUnit(catalog, verb)!.call.split('@')[0]!;
          const statePath = join(matrixRoot, 'graph-runs', unitGraph, `${runId}.json`);
          withRunWriteLock(statePath, () => persistGraphRun({ statePath, graphId: unitGraph, runId,
            startedAt: i ? late : early, dryRun: false, status: 'done', path: [unitGraph, 'done'], executed: 1,
            nodes: [{ nodeId: unitGraph, ok: true, executed: true, output: JSON.stringify(answer) }] } as GraphRunState));
          const id = `${row}-${vi}-${bi}-${i}`;
          const art = join(matrixRoot, dirs.runs, id, 'bodies', id, dirs.artifacts);
          mkdirSync(art, { recursive: true });
          writeFileSync(join(art, `verb.${verb}.json`), JSON.stringify({ verb, graphId: unitGraph, runId,
            body: { kind: body, id }, actualBrain: full && !i ? { provider: 'second-provider', model: 'second-model' } : brain }));
        }
      }
      const result = await runMatrix(matrixRoot, ['graph', 'verb-matrix', '--by-body']);
      if (row === 'U1') {
        const proc = spawnElanousBun(['graph', 'verb-matrix', '--by-body'], {
          stateDir: matrixRoot,
          env: { ...process.env, ELANOUS_STATE_DIR: matrixRoot, ELANOUS_STATE_DIR_SOURCE: 'explicit' },
          stdin: 'pipe', stdout: 'pipe', stderr: 'pipe',
        });
        const [text, err, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
        if (code !== 0) return { ok: false, diff: `Text matrix expected exit 0, observed ${code}: ${err}` };
        const verb = catalog.verbs[0]!.verb;
        const line = text.split('\n').find(s => s.startsWith(`${verb}\tmain-thread\t`));
        const columns = line?.split('\t') ?? [];
        const expectedCellTime = late;
        const expectedBrains = [`second-provider/second-model (1, U1-0-0-old, ${early})`, `${brain.provider}/${brain.model} (1, U1-0-0-new, ${late})`];
        if (columns[5] !== expectedCellTime || expectedBrains.some(b => !columns[6]?.includes(b)))
          return { ok: false, diff: `Text ${verb}/main-thread expected cell time ${expectedCellTime} and brains ${JSON.stringify(expectedBrains)}, observed ${JSON.stringify(line ?? 'missing row')}.` };
      }
      if (result.cells.length !== 35) return { ok: false, diff: `${row} expected 35 body cells, observed ${result.cells.length}.` };
      const seen = new Set<string>();
      for (const c of result.cells) {
        const key = `${c.verb}/${c.body}`, want = expected.get(key);
        if (!want || seen.has(key) || c.runs !== want.runs || c.lastRunId !== want.lastRunId)
          return { ok: false, diff: `${row} expected ${key} ${JSON.stringify(want ?? 'absent')}, observed ${JSON.stringify({ runs: c.runs, lastRunId: c.lastRunId })}.` };
        seen.add(key);
        if (full) for (const b of [
          { provider: 'second-provider', model: 'second-model', runs: 1, lastRunId: want.lastRunId!.replace(/-new$/, '-old') },
          { ...brain, runs: 1, lastRunId: want.lastRunId },
        ]) {
          const actual = c.brains.find(x => x.provider === b.provider && x.model === b.model);
          if (!actual || actual.runs !== b.runs || actual.lastRunId !== b.lastRunId || c.brains.length !== 2)
            return { ok: false, diff: `${row} expected ${key} two brains including ${JSON.stringify(b)}, observed ${JSON.stringify(c.brains)}.` };
        }
      }
      if (seen.size !== 35) return { ok: false, diff: `${row} expected 35 unique combinations, observed ${seen.size}.` };
    }
    return { ok: true };
  },
}; }

export const simWorldScenarios: readonly SimWorldScenario[] = [verbBodyMatrixScenario()];
