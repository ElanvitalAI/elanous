// Exercise the real organ body door using synthetic input workbooks in the isolated universe.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import * as XLSX from 'xlsx';
import { parse } from 'yaml';
import { liveGraphBody } from '../../../loop-agent/v5/elan-template-run.js';
import type { ElanWorld } from '../../../loop-agent/v5/world.js';
import type { ElanWorkdirContract } from '../../../worker/workdir-contract.js';
import { readArtifactEnvelopes } from '../../../kit/elan-organ/artifact.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'PLUGIN-INTERNAL-JOBS-LEAVE-REST-W2',
  title: 'Weekly R&D weave calls its components',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'weekly-rnd');
    const source = join(root, 'project', 'context', 'rnd');
    mkdirSync(source, { recursive: true });
    const book = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet([
      ['과제ID', '과제명', '상태', '예산(백만원)', '집행(백만원)'],
      ['PA-1', 'Example', '지연', 10, 4],
    ]), '과제');
    XLSX.writeFile(book, join(source, 'physical-ai-rnd-tasks.xlsx'));
    const graph = parse(readFileSync(resolve('plugins/weekly-rnd-rollup/graphs/weekly-rnd-package.yaml'), 'utf8')) as { apiVersion?: string };
    if (graph.apiVersion !== 'elanous.dev/graph/v2') return simWorldFailure('not a weave', String(graph.apiVersion));
    const body = liveGraphBody(root, join(root, 'project'), 'weekly-rnd-rollup', { role: 'physical-ai', upstream: [] }, 'weekly-rnd-rollup');
    const result = await body({ elan: 'sim', unit: 'example', ask: 'Collect the weekly tasks', graph: 'plugin:weekly-rnd-package',
      world: { name: 'sim', organs: [], locations: {}, secrets: [] } as unknown as ElanWorld,
      workdir: { runDir: join(root, 'run') } as ElanWorkdirContract, attempt: 1 });
    if (!result.ok || JSON.stringify(result.path) !== JSON.stringify(['compute', 'render-pdf', 'ko-book', 'verify', 'done']))
      return simWorldFailure('weave path incorrect: ' + JSON.stringify(result), JSON.stringify(result));
    const ledgerPath = join(root, 'elans', 'sim', 'graph-runs', 'weekly-rnd-package', 'sim-example-a1.json');
    const ledger = JSON.parse(readFileSync(ledgerPath, 'utf8')) as { nodes: { nodeId: string; ok: boolean; executed: boolean }[] };
    for (const id of ['compute', 'render-pdf', 'ko-book', 'verify']) {
      if (!ledger.nodes.some(node => node.nodeId === id && node.ok && node.executed))
        return simWorldFailure('component not executed', id);
    }
    const artifacts = readArtifactEnvelopes(join(root, 'run', 'bodies', 'package-1', 'artifacts'));
    const part = artifacts.envelopes.find(e => e.id === 'rnd.division.physical-ai');
    if (!part || part.facts.task_count !== 1 || part.facts.delayed_count !== 1 || part.facts.budget_total !== 10 || part.facts.spent_total !== 4)
      return simWorldFailure('collector changed', JSON.stringify(artifacts));
    const rows = JSON.parse(readFileSync(part.path, 'utf8')) as { cells: Record<string, unknown> }[];
    if (rows.length !== 1 || rows[0]?.cells['과제ID'] !== 'PA-1') return simWorldFailure('collector content changed', JSON.stringify(rows));
    // A malformed workbook must route through autopsy, never report success.
    writeFileSync(join(source, 'physical-ai-rnd-tasks.xlsx'), 'not an xlsx');
    const failure = await body({ elan: 'sim-failure', unit: 'broken', ask: 'Collect the weekly tasks', graph: 'plugin:weekly-rnd-package',
      world: { name: 'sim', organs: [], locations: {}, secrets: [] } as unknown as ElanWorld,
      workdir: { runDir: join(root, 'broken') } as ElanWorkdirContract, attempt: 1 });
    if (failure.ok || JSON.stringify(failure.path) !== JSON.stringify(['compute', 'autopsy', 'failed']))
      return simWorldFailure('broken input accepted', JSON.stringify(failure));
    ctx.recorder.event('weekly-rnd.weave', { path: result.path, failurePath: failure.path, taskCount: part.facts.task_count });
    return { ok: true };
  },
}];
