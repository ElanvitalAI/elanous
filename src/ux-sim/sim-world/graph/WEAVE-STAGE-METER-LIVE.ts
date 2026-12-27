import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parse } from 'yaml';
import { isDeepStrictEqual } from 'node:util';
import { readGraphRun, runGraph, type GraphRunState } from '../../../graph-runner/runner.js';
import { graphDocument } from '../../../graph-v2/graph-document.js';
import { sameEngineInput } from '../../../graph-v2/same-engine-input.js';
import { runStageMeterNode } from '../../../kit/stage-meter/node.js';
import type { Facts } from '../../../kit/bottleneck-doctor/index.js';
import { listFires, openTriggerRegistry, readTriggerDecl, registerTrigger, tickTriggers } from '../../../loops/trigger-registry.js';
import type { SimWorldScenario } from '../types.js';
import { oldStageMeter } from './stage-meter-old.js';

const graph = resolve('graphs/triggers/stage-meter.yaml');
const facts = (at: number): Facts => ({ at, metrics: { lands_per_hour: 12 }, risk: {} as Facts['risk'], overloadedHosts: [], throughputAt: null });

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'WEAVE-STAGE-METER-LIVE', title: 'Stage meter fires as Weave on its clock',
  async run(ctx) {
    const weave = readFileSync(graph, 'utf8');
    const differences = sameEngineInput(oldStageMeter, weave, { trustedRecipes: true });
    if (differences.length) throw new Error(`engine input differs: ${JSON.stringify(differences[0])}`);
    const original = parse(oldStageMeter) as { loop: unknown };
    const converted = graphDocument(weave, graph) as { loop: unknown };
    if (!isDeepStrictEqual(original.loop, converted.loop)) throw new Error('trigger declaration differs');
    const root = join(ctx.universeRoot, 'stage-meter-scene'); mkdirSync(root, { recursive: true });
    const run = async (source: string, stateRoot: string, fail: boolean, runId: string, due = false): Promise<GraphRunState> => {
      let situationAt: number | null = due ? null : Date.now();
      mkdirSync(stateRoot, { recursive: true });
      return runGraph(graph, { graphSource: source, runId, quiet: true, input: { vars: { stateRoot } }, deps: { root: stateRoot,
        runBash: async (_command, opts) => {
          try {
            const context = JSON.parse(readFileSync(opts.env!.ELANOUS_GRAPH_CONTEXT!, 'utf8'));
            const result = await runStageMeterNode(context, {
              observe: (async (_root: string, now: number) => { if (fail) throw new Error('measure failed'); return facts(now); }) as never,
              situation: { writtenAt: () => situationAt, write: async (_root, now) => { situationAt = now.getTime(); } },
            });
            return { stdout: JSON.stringify(result), stderr: '', exitCode: 0 };
          } catch (e) { return { stdout: JSON.stringify({ outcome: 'error' }), stderr: String(e), exitCode: 1 }; }
        },
      } });
    };
    const oldRun = await run(oldStageMeter, join(root, 'old'), false, 'old');
    const oldDue = await run(oldStageMeter, join(root, 'old-due'), false, 'old-due', true);
    const weaveDue = await run(weave, join(root, 'weave-due'), false, 'weave-due', true);
    if (oldDue.status !== 'done' || JSON.stringify(oldDue.path) !== JSON.stringify(['measure', 'situation', 'done']) || JSON.stringify(oldDue.path) !== JSON.stringify(weaveDue.path) || weaveDue.status !== oldDue.status) throw new Error('situation path differs');
    const now = new Date(Math.floor(Date.now() / 300_000) * 300_000 + 1_000);
    let clock = now; let fail = false; const runs: GraphRunState[] = [];
    const stateRoot = join(root, 'registry'); mkdirSync(stateRoot, { recursive: true });
    const db = openTriggerRegistry(stateRoot);
    try {
      const decl = readTriggerDecl(graph, resolve('.'));
      if (decl.cron !== '*/5 * * * *' || decl.maxAttempts !== 1) throw new Error('clock or attempt policy changed');
      registerTrigger(db, decl, { now });
      const deps = { now: () => clock, vars: { stateRoot, seatState: join(root, 'seat') }, postCard: async () => 'card', scheduleAction: async () => {},
        runGraph: async (_decl: unknown, _input: unknown, runId: string) => { const result = await run(weave, stateRoot, fail, runId); runs.push(result); return { status: result.status, runId }; } };
      await tickTriggers(db, deps, { only: 'stage-meter' });
      if (!existsSync(join(stateRoot, 'stage-meter', 'last-tick.json'))) throw new Error('last-tick missing');
      const summarize = (r: GraphRunState) => ({ status: r.status, path: r.path, nodes: r.nodes.map(n => {
        let outcome: unknown = null; try { outcome = JSON.parse(String(n.output)).outcome ?? null; } catch { /* terminal has no JSON outcome */ }
        return { id: n.nodeId, ok: n.ok, outcome };
      }) });
      if ([...runs].length !== 1 || JSON.stringify(summarize(runs[0]!)) !== JSON.stringify(summarize(oldRun))) throw new Error('old and Weave runs differ');
      const saved = readGraphRun('stage-meter', runs[0]!.runId, stateRoot);
      if (JSON.stringify(summarize(saved)) !== JSON.stringify(summarize(oldRun))) throw new Error('saved record differs');
      clock = new Date(now.getTime() + 300_000); fail = true;
      await tickTriggers(db, deps, { only: 'stage-meter' });
      if ([...runs].length !== 2 || runs[1]!.status !== 'failed' || runs[1]!.path.at(-1) !== 'failed') throw new Error('failed measure did not fail');
      const failed = listFires(db, 'stage-meter');
      if (!failed.some(row => row.status === 'exception' && row.attempt === 1)) throw new Error('single attempt was not exhausted');
      clock = new Date(now.getTime() + 600_000);
      await tickTriggers(db, deps, { only: 'stage-meter' });
      if ([...runs].length !== 3 || runs[2]!.status !== 'failed') throw new Error('next clock did not retry the measure');
      const outside = join(root, 'outside.yaml'); writeFileSync(outside, weave);
      try { graphDocument(weave, outside); throw new Error('outside graph accepted'); }
      catch (error) { if (!String(error).includes('only allowed in verified shipped graphs')) throw error; }
      const runnerRefused = await runGraph(outside, { quiet: true, deps: { root: stateRoot } }).then(() => false, error => String(error).includes('only allowed in verified shipped graphs'));
      if (!runnerRefused) throw new Error('runner accepted the outside graph');
      ctx.recorder.event('stage-meter', { old: oldRun.path, weave: runs[0]!.path, statuses: runs.map(r => r.status), fires: listFires(db, 'stage-meter').map(f => ({ status: f.status, attempt: f.attempt })) });
      return { ok: true };
    } finally { db.close(); }
  },
}];
