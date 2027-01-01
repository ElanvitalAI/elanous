import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { parse, stringify } from 'yaml';
import { readGraphFile } from '../../../graph-v2/graph-document.js';
import { runGraph } from '../../../graph-runner/runner.js';
import { situationDir } from '../../../kit/liaison/live.js';
import { refreshSituation, runStageMeterNode, situationDue, stageMeterLogPath } from '../../../kit/stage-meter/node.js';
import type { SimWorldScenario } from '../types.js';

/** Run the shipped graph with only external observations and the writer replaced. */
export async function stageMeterCases(ctx: Parameters<SimWorldScenario['run']>[0]) {
  const source = join(import.meta.dir, '../../../../graphs/triggers/stage-meter.yaml');
  const graph = readGraphFile(source) as any;
  const old = structuredClone(graph);
  old.edges.find((e: any) => e.from === 'measure').map = { ok: 'situation', due: 'situation', fail: 'failed', error: 'failed' };
  const refresh = graph.nodes.find((n: any) => n.input?.operation === 'situation').input.refresh_min;
  if (refresh !== graph.nodes.find((n: any) => n.input?.operation === 'measure').input.refresh_min) throw Error('refresh_min differs between nodes');
  const evidence = [];
  const freshAt = new Date().toISOString();
  const oldAt = new Date(Date.now() - 60 * 60_000).toISOString();
  for (const scenario of ['fresh', 'old', 'missing', 'unreadable', 'measure-fails', 'write-fails', 'write-stays-old'] as const) {
    const results = [];
    for (const [shape, g] of [['old', old], ['new', graph]] as const) {
      const dir = join(ctx.universeRoot, `stage-${scenario}-${shape}`), root = join(dir, 'state');
      const file = join(situationDir(root), 'situation.json');
      mkdirSync(dirname(file), { recursive: true });
      if (scenario !== 'missing') writeFileSync(file, scenario === 'unreadable' ? '{' : JSON.stringify({ at: scenario === 'fresh' ? freshAt : oldAt }));
      writeFileSync(join(dir, 'graph.yaml'), stringify(g));
      const recipes = parse(readFileSync(join(dirname(source), 'recipes.yaml'), 'utf8'));
      writeFileSync(join(dir, 'recipes.yaml'), stringify({ 'stage-meter-node': recipes['stage-meter-node'] }));
      const calls: string[] = [];
      const io = {
        observe: (async (_root: string, now: number) => {
          if (scenario === 'measure-fails') throw Error('measure failed');
          return { at: now, metrics: { lands_per_hour: 12 }, risk: {}, overloadedHosts: [], throughputAt: null };
        }) as never,
        situation: { write: async (_root: string, _now: Date) => {
          if (scenario === 'write-fails') throw Error('write failed');
          if (scenario !== 'write-stays-old') writeFileSync(file, JSON.stringify({ at: freshAt }));
        } },
      };
      const run = await runGraph(join(dir, 'graph.yaml'), { quiet: true, input: { vars: { stateRoot: root } }, deps: { root, runBash: async (_command, opts) => {
        const context = JSON.parse(readFileSync(opts.env!.ELANOUS_GRAPH_CONTEXT!, 'utf8'));
        calls.push(context.nodeInput.operation);
        try { return { exitCode: 0, stderr: '', stdout: JSON.stringify(await runStageMeterNode(context, io)) }; }
        catch (error) { return { exitCode: 1, stderr: String(error), stdout: JSON.stringify({ outcome: 'error' }) }; }
      } } });
      const rowPath = stageMeterLogPath(root);
      const rows = existsSync(rowPath) ? readFileSync(rowPath, 'utf8').trim().split('\n').map(line => { const row = JSON.parse(line); delete row.at; delete row.tick_id; return row; }) : [];
      results.push({ status: run.status, calls, rows, file: existsSync(file) ? readFileSync(file, 'utf8') : null });
    }
    const [before, after] = results;
    const failed = ['measure-fails', 'write-fails', 'write-stays-old'].includes(scenario);
    const expectedProcesses = scenario === 'measure-fails' ? [1, 1] : scenario === 'fresh' ? [2, 1] : [2, 2];
    if (before!.status !== (failed ? 'failed' : 'done') || after!.status !== before!.status ||
        JSON.stringify(before!.rows) !== JSON.stringify(after!.rows) || before!.file !== after!.file ||
        before!.calls.length !== expectedProcesses[0] || after!.calls.length !== expectedProcesses[1] ||
        before!.rows.length !== 1 || (before!.rows[0].event === 'observation-failure') !== (scenario === 'measure-fails'))   // a look that failed is written down as one
      throw Error(`stage meter ${scenario}: ${JSON.stringify(results)}`);
    evidence.push({ scenario, before, after });
  }
  // Every look just before the threshold skips; the next scheduled tick must still be readable.
  let written = 1_000_000, maxAge = 0;
  for (let i = 0; i < 20; i++) {
    const look = written + refresh * 60_000 - 1;
    if (situationDue(written, look, refresh)) throw Error('boundary should be fresh');
    const next = look + 5 * 60_000;
    maxAge = Math.max(maxAge, next - written);
    if (maxAge >= 30 * 60_000) throw Error(`situation reached reader expiry: ${maxAge}`);
    await refreshSituation('unused', next, refresh, { writtenAt: () => written, write: async (_root, now) => { written = now.getTime(); } });
    if (written !== next) throw Error('next tick failed to refresh');
  }
  ctx.recorder.event('stage-meter.serial', { evidence, maxAgeMs: maxAge });
}
