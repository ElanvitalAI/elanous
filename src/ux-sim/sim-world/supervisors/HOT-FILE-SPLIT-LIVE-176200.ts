import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { diagnoseBottleneck } from '../../../cli/op-elan-bottleneck-doctor.js';
import { judgeStageKpi as readJudgeKpi } from '../../../kit/bottleneck-doctor/judge-kpi.js';
import { brain as routeBrain } from '../../../kit/bottleneck-doctor/live-brain.js';
import { loadDoctor as loadPolicy } from '../../../kit/bottleneck-doctor/live-policy.js';
import { brain, judgeStageKpi, loadDoctor, reviewHealth } from '../../../kit/bottleneck-doctor/live.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const DOCTOR_DIR = join(import.meta.dir, '../../../kit/bottleneck-doctor');
const SPLIT_MODULES = ['live-policy.ts', 'live-brain.ts', 'judge-kpi.ts'] as const;
const GRAPH_MODULES = ['live.ts', ...SPLIT_MODULES, 'index.ts'] as const;

function localImports(source: string): string[] {
  const deps = new Set<string>();
  const re = /(?:from|import)\s+['"]\.\/([^'"]+)\.(?:js|ts)['"]/gu;
  for (const match of source.matchAll(re)) deps.add(`${match[1]}.ts`);
  return [...deps];
}

function findCycle(edges: Record<string, string[]>): string[] | null {
  const state = new Map<string, 'visiting' | 'done'>();
  const stack: string[] = [];
  const visit = (node: string): string[] | null => {
    state.set(node, 'visiting');
    stack.push(node);
    for (const next of edges[node] ?? []) {
      const s = state.get(next);
      if (s === 'visiting') return [...stack.slice(stack.indexOf(next)), next];
      if (!s) {
        const hit = visit(next);
        if (hit) return hit;
      }
    }
    stack.pop();
    state.set(node, 'done');
    return null;
  };
  for (const node of Object.keys(edges)) {
    if (!state.has(node)) {
      const hit = visit(node);
      if (hit) return hit;
    }
  }
  return null;
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'HOT-FILE-SPLIT-LIVE-176200',
  title: 'Live policy and review observation feed the doctor diagnosis with zero reference cycles',
  async run({ recorder, universeRoot }) {
    const missingModules = SPLIT_MODULES.filter(file => !existsSync(join(DOCTOR_DIR, file)));
    if (missingModules.length > 0) {
      return simWorldFailure(`Split module missing: ${missingModules.join(', ')}`);
    }
    const lines: Record<string, number> = {};
    const edges: Record<string, string[]> = {};
    for (const file of GRAPH_MODULES) {
      const path = join(DOCTOR_DIR, file);
      if (!existsSync(path)) continue;
      const text = readFileSync(path, 'utf8');
      lines[file] = text.split('\n').length;
      edges[file] = localImports(text).filter(dep => GRAPH_MODULES.includes(dep as typeof GRAPH_MODULES[number]));
    }
    const cycle = findCycle(edges);
    if (cycle) {
      return simWorldFailure(`Reference cycle detected: ${cycle.join(' -> ')}`);
    }
    const liveDeps = edges['live.ts'] ?? [];
    const unlinked = SPLIT_MODULES.filter(file => !liveDeps.includes(file));
    if (unlinked.length > 0 || loadDoctor !== loadPolicy || brain !== routeBrain || judgeStageKpi !== readJudgeKpi) {
      return simWorldFailure(`Split module not re-exported from live.ts: ${unlinked.join(', ') || 'identity mismatch'}`);
    }
    recorder.event('live-structure-receipt', { lines, edges, splitModules: SPLIT_MODULES, cycles: 0 });

    const root = join(import.meta.dir, '../../../..');
    const suite = spawnSync('bun', ['test', 'src/kit/feature-overlap/hot-split.test.ts', 'src/kit/bottleneck-doctor/live.test.ts'],
      { cwd: root, encoding: 'utf8', timeout: 120_000 });
    const output = `${suite.stdout ?? ''}\n${suite.stderr ?? ''}`;
    recorder.event('live-split-test-run', { status: suite.status, output });
    if (suite.status !== 0) {
      const details = output.split('\n').filter(line => /^(error:|Expected:|Received:|\(fail\))/.test(line)).join(' | ');
      return simWorldFailure(`Expected hot-split and live doctor tests to pass; observed exit ${suite.status}: ${details || suite.error?.message || 'no test diagnostics'}`);
    }

    const config = loadDoctor();
    const at = Date.now();
    const health = reviewHealth(null, null, config.policy.review.backoff_sec, config.policy);
    const missing = reviewHealth(null, null, null, config.policy);
    const tickDir = join(universeRoot, 'loop-agents', 'judge-butler');
    mkdirSync(tickDir, { recursive: true });
    writeFileSync(join(tickDir, 'last-tick.json'), JSON.stringify({
      at: new Date(at).toISOString(),
      kpi: { greensLastHour: 3, judgeQueueMedianWaitMin: 12 },
    }));
    const kpi = judgeStageKpi(universeRoot, at, 15);
    const result = diagnoseBottleneck({ at, throughputAt: null, overloadedHosts: [],
      metrics: { review_tick_health: health },
      risk: { at: new Date(at).toISOString(), schema: config.risk.schema, phase: 'test', sources: {} } }, config);
    const actual = { health, missing, kpi, metric: result.prescription?.metric };
    recorder.event('live-doctor-diagnosis', actual);
    return health === 1 && missing === null && kpi.greens === 3 && kpi.queueWaitMin === 12
      && result.prescription?.metric === 'review_tick_health'
      ? { ok: true } : { ok: false, reason: 'Live diagnosis or unmeasured input changed', diff: JSON.stringify(actual) };
  },
}];
