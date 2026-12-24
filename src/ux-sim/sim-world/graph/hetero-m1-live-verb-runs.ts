import { Command } from 'commander';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { registerGraphCommands } from '../../../graph-runner/graph-cli.js';
import { shippedVerbCatalog, standaloneVerbUnit } from '../../../graph-runner/verb-catalog.js';
import { handRuntimeNames } from '../../../graph-v2/hand-runtime-selection.js';
import { loadElanWorkdirPolicy } from '../../../worker/workdir-contract.js';
import { writeVerbUnitReceipt } from '../../../worker/child-work-graph.js';
import type { m1VerbBodyView } from '../../../graph-runner/verb-body-matrix.js';
import type { SimWorldScenario } from '../types.js';

type View = ReturnType<typeof m1VerbBodyView>;

// The M1 done-when reads `graph runs verb-matrix --m1`: 7 verbs × (hand tab, child harness) with one distinct
// completed run each. Hand runtimes fold into one hand-tab cell. A dry run or a missing child stays MISSING.
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-HETERO-M1-LIVE-VERB-RUNS-PROOF',
  title: 'The M1 view lists 21 verb × body cells, folds hand runtimes and names every missing cell',
  async run(ctx) {
    const root = ctx.universeRoot;
    const { catalog } = shippedVerbCatalog();
    if (!catalog) return { ok: false, diff: 'no shipped verb catalog' };
    const verbs = catalog.verbs.map(v => v.verb);
    const runtimes = handRuntimeNames();
    const at = (n: number) => new Date(Date.UTC(2026, 11, 22, 0, n)).toISOString();
    const graphOf = (verb: string) => standaloneVerbUnit(catalog, verb)!.call.split('@')[0]!;
    function save(graph: string, runId: string, startedAt: string, outputs: unknown[], dryRun = false) {
      const dir = join(root, 'graph-runs', graph);
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, runId + '.json'), JSON.stringify({
        graphId: graph, runId, startedAt, dryRun, status: 'done', path: [graph, 'done'], executed: outputs.length,
        nodes: outputs.map(output => ({ nodeId: graph, ok: true, executed: true, output: JSON.stringify(output) })),
      }));
    }
    const hands: unknown[] = [];
    const tab = (verb: string, runtime: string, childRunId: string) => ({ evidence: {
      verb, body: { kind: 'hand-tab', id: 'pane-' + childRunId }, runtime, childRunId, reason: 'verified-child-receipt' } });
    const { dirs } = loadElanWorkdirPolicy();
    const child = (verb: string, runId: string) => {
      save(graphOf(verb), runId, at(30), [{ result: { ok: true }, evidence: { source: 'simulation' }, undo: { action: 'none' } }]);
      const receipt = writeVerbUnitReceipt({ stateRoot: root, artifactsDir: join(root, dirs.runs, 'm1-' + runId, 'bodies', runId, dirs.artifacts),
        bodyId: runId, graphId: graphOf(verb), graphRunId: runId, verb });
      if (!receipt) throw new Error(`Could not write ${verb} child receipt`);
    };
    const read = async (): Promise<View> => {
      let stdout = '';
      const program = new Command().configureOutput({ writeOut: text => { stdout += text; } });
      registerGraphCommands(program, { root });
      const exit = process.exitCode;
      try {
        await program.parseAsync(['graph', 'runs', 'verb-matrix', '--m1', '--json'], { from: 'user' });
        return JSON.parse(stdout);
      } finally {
        process.exitCode = exit ?? 0;
      }
    };

    // Every verb ran on a hand tab, spread across runtimes. Children ran for all but the last verb.
    verbs.forEach((verb, i) => {
      const id = `tab-${verb}`;
      save(graphOf(verb), id, at(i), [{ result: { ok: true } }]);
      hands.push(tab(verb, runtimes[i % runtimes.length]!, id));
      if (i < verbs.length - 1) child(verb, `child-${verb}`);
      const sub = `subagent-${verb}`;
      save(graphOf(verb), sub, at(i), [{ result: { ok: true } }]);
      const artifacts = join(root, dirs.runs, 'm1-' + sub, 'bodies', sub, dirs.artifacts);
      mkdirSync(artifacts, { recursive: true });
      writeFileSync(join(artifacts, `verb.${verb}.json`), JSON.stringify({ verb, graphId: graphOf(verb),
        runId: sub, body: { kind: 'subagent', id: sub } }));
    });
    const last = verbs.at(-1)!;
    save(graphOf(last), 'preview', at(40), [{ result: { ok: true } }], true);
    hands.push(tab(last, runtimes[0]!, 'preview'));
    save('verb-on-hand-tab', 'parent', at(50), hands);
    const partial = await read();
    // The missing child arrives. Its run ID equals nothing else.
    child(last, `child-${last}`);
    const full = await read();
    // A later hand run of the same verb replaces its last ID but adds no cell.
    const again = `tab-${verbs[0]}-again`;
    save(graphOf(verbs[0]!), again, at(59), [{ result: { ok: true } }]);
    save('verb-on-hand-tab', 'parent-2', at(59), [tab(verbs[0]!, runtimes.at(-1)!, again)]);
    const later = await read();
    ctx.recorder.event('verb.m1', { partial: partial.missing, full: full.complete, cells: full.cells.length, later: later.cells[0] });

    const ok = verbs.length === 7 && partial.cells.length === 21 && !partial.complete
      && partial.missing.length === 1 && partial.missing[0] === `${last}/child-harness`
      && full.complete && full.distinct && !full.missing.length && full.cells.every(c => c.lastRunId && c.runs === 1)
      && new Set(full.cells.map(c => c.lastRunId)).size === 21
      && later.complete && later.cells[0]?.body === 'hand-tab' && later.cells[0].runs === 2 && later.cells[0].lastRunId === again;
    return ok ? { ok: true } : { ok: false, diff: JSON.stringify({ partial, full, later }) };
  },
}];
