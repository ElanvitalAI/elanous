import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { diagnoseBottleneck } from '../../../cli/op-elan-bottleneck-doctor.js';
import { loadSplitReceiptPolicy, splitStructureReceipt } from '../../../kit/feature-overlap/hot-split.js';
import { judgeStageKpi as readJudgeKpi } from '../../../kit/bottleneck-doctor/judge-kpi.js';
import { brain as routeBrain } from '../../../kit/bottleneck-doctor/live-brain.js';
import { loadDoctor as loadPolicy } from '../../../kit/bottleneck-doctor/live-policy.js';
import { ADDRESS as portsAddress, livePorts as portsLivePorts, liveReceiver as portsLiveReceiver, writeTcLeverRow as portsWriteTcLeverRow } from '../../../kit/bottleneck-doctor/live-ports.js';
import { ADDRESS, brain, judgeStageKpi, livePorts, liveReceiver, loadDoctor, reviewHealth, writeTcLeverRow } from '../../../kit/bottleneck-doctor/live.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const DOCTOR_DIR = join(import.meta.dir, '../../../kit/bottleneck-doctor');
const SPLIT_MODULES = ['live-policy.ts', 'live-brain.ts', 'judge-kpi.ts', 'live-ports.ts'] as const;
const GRAPH_MODULES = ['live.ts', ...SPLIT_MODULES, 'index.ts'] as const;

function localImports(source: string): string[] {
  const deps = new Set<string>();
  const re = /(?:from|import)\s+['"]\.\/([^'"]+)\.(?:js|ts)['"]/gu;
  for (const match of source.matchAll(re)) deps.add(`${match[1]}.ts`);
  return [...deps];
}

type ResolvedGraph = {
  lines: Record<string, number>;
  edges: Record<string, string[]>;
  external: Array<{ from: string; spec: string; resolved: string | null }>;
  unresolved: Array<{ from: string; spec: string }>;
};

const RESOLVED_IMPORT = /\b(?:from|import|export)\s*(?:\(\s*)?["']([^"']+)["']/gu;
const SOURCE_EXTENSIONS = ['.ts', '.tsx', '.js', '.jsx'] as const;

function isWithin(root: string, candidate: string): boolean {
  const boundary = relative(resolve(root), resolve(candidate));
  return boundary === '' || (boundary !== '..' && !boundary.startsWith(`..${sep}`) && !boundary.startsWith(sep));
}

function resolveSourceImport(from: string, spec: string): string | null {
  const base = resolve(dirname(from), spec);
  const candidates: string[] = [];
  const extension = SOURCE_EXTENSIONS.find(value => base.endsWith(value));
  if (extension) {
    candidates.push(base);
    if (extension === '.js' || extension === '.jsx') candidates.push(`${base.slice(0, -extension.length)}${extension === '.js' ? '.ts' : '.tsx'}`);
  } else {
    for (const value of SOURCE_EXTENSIONS) candidates.push(`${base}${value}`);
    for (const value of SOURCE_EXTENSIONS) candidates.push(join(base, `index${value}`));
  }
  return candidates.find(candidate => existsSync(candidate)) ?? null;
}

function label(root: string, file: string): string {
  return relative(root, file).split(sep).join('/');
}

function collectResolvedGraph(
  rootFiles: readonly string[],
  scopeRoot: string,
  liveDependencies?: ReadonlySet<string>,
): ResolvedGraph {
  const lines: Record<string, number> = {};
  const edges: Record<string, string[]> = {};
  const external: Array<{ from: string; spec: string; resolved: string | null }> = [];
  const unresolved: Array<{ from: string; spec: string }> = [];
  const queue = rootFiles.filter(file => existsSync(file));
  const visited = new Set<string>();
  while (queue.length > 0) {
    const file = queue.pop()!;
    if (visited.has(file) || !isWithin(scopeRoot, file)) continue;
    visited.add(file);
    const from = label(scopeRoot, file);
    const source = readFileSync(file, 'utf8');
    lines[from] = source.split('\n').length;
    const dependencies = new Set<string>();
    RESOLVED_IMPORT.lastIndex = 0;
    for (const match of source.matchAll(RESOLVED_IMPORT)) {
      const spec = match[1];
      if (!spec.startsWith('.')) continue;
      const resolved = resolveSourceImport(file, spec);
      if (resolved && isWithin(scopeRoot, resolved)) {
        const dependency = label(scopeRoot, resolved);
        if ((from === 'live.ts' || SPLIT_MODULES.includes(from as typeof SPLIT_MODULES[number])) && liveDependencies && !liveDependencies.has(dependency)) {
          external.push({ from, spec, resolved: label(process.cwd(), resolved) });
          continue;
        }
        dependencies.add(dependency);
        queue.push(resolved);
        continue;
      }
      if (resolved) {
        external.push({ from, spec, resolved: label(process.cwd(), resolved) });
      } else if (
        from === 'live.ts' &&
        liveDependencies &&
        !liveDependencies.has(label(scopeRoot, resolve(dirname(file), spec)))
      ) {
        external.push({ from, spec, resolved: null });
      } else if (isWithin(scopeRoot, resolve(dirname(file), spec))) {
        unresolved.push({ from, spec });
      } else {
        external.push({ from, spec, resolved: null });
      }
    }
    edges[from] = [...dependencies].sort();
  }
  return { lines, edges, external, unresolved };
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
    const reexportChecks = [
      { symbol: 'loadDoctor', module: 'live-policy.ts', same: loadDoctor === loadPolicy },
      { symbol: 'brain', module: 'live-brain.ts', same: brain === routeBrain },
      { symbol: 'judgeStageKpi', module: 'judge-kpi.ts', same: judgeStageKpi === readJudgeKpi },
      { symbol: 'ADDRESS', module: 'live-ports.ts', same: ADDRESS === portsAddress },
      { symbol: 'livePorts', module: 'live-ports.ts', same: livePorts === portsLivePorts },
      { symbol: 'liveReceiver', module: 'live-ports.ts', same: liveReceiver === portsLiveReceiver },
      { symbol: 'writeTcLeverRow', module: 'live-ports.ts', same: writeTcLeverRow === portsWriteTcLeverRow },
    ] as const;
    const identityMismatches = reexportChecks.filter(item => !item.same).map(item => `${item.symbol} (live.ts !== ${item.module})`);
    const backEdges = SPLIT_MODULES.filter(file => (edges[file] ?? []).includes('live.ts'));
    if (unlinked.length > 0 || identityMismatches.length > 0 || backEdges.length > 0) {
      return simWorldFailure(
        `Expected live.ts to link [${SPLIT_MODULES.join(', ')}], re-export [${reexportChecks.map(item => item.symbol).join(', ')}] by identity, and have zero back-edges; observed unlinked=[${unlinked.join(', ')}] identityMismatches=[${identityMismatches.join(', ')}] backEdges=[${backEdges.join(', ')}]`,
      );
    }
    if (unlinked.length > 0 || loadDoctor !== loadPolicy || brain !== routeBrain || judgeStageKpi !== readJudgeKpi || livePorts !== portsLivePorts) {
      return simWorldFailure(`Split module not re-exported from live.ts: ${unlinked.join(', ') || 'identity mismatch'}`);
    }
    recorder.event('live-structure-receipt', { lines, edges, splitModules: SPLIT_MODULES, cycles: 0 });

    const productDir = 'src/kit/bottleneck-doctor';
    const productMods = GRAPH_MODULES.map(file => ({
      path: `${productDir}/${file}`,
      text: readFileSync(join(DOCTOR_DIR, file), 'utf8'),
    }));
    const productReceipt = splitStructureReceipt(productMods, loadSplitReceiptPolicy());
    const productLivePath = `${productDir}/live.ts`;
    const missingProductEdges = SPLIT_MODULES
      .map(file => `${productDir}/${file}`)
      .filter(target => !productReceipt.edges.some(([from, to]) => from === productLivePath && to === target));
    const productBackEdges = SPLIT_MODULES
      .map(file => `${productDir}/${file}`)
      .filter(source => productReceipt.edges.some(([from, to]) => from === source && to === productLivePath));
    const zeroLineModules = productReceipt.modules.filter(mod => mod.lines <= 0).map(mod => mod.path);
    recorder.event('live-product-structure-receipt', {
      ok: productReceipt.ok,
      reason: productReceipt.reason,
      line: productReceipt.line,
      modules: productReceipt.modules,
      edges: productReceipt.edges,
      cycles: productReceipt.cycles,
    });
    if (!productReceipt.ok || productReceipt.cycles.length > 0 || missingProductEdges.length > 0 || productBackEdges.length > 0 || zeroLineModules.length > 0) {
      return simWorldFailure(
        `Expected splitStructureReceipt ok=true with cycles=0, positive lines, all split edges from ${productLivePath}, and zero back-edges; observed ok=${productReceipt.ok} cycles=${JSON.stringify(productReceipt.cycles)} missingEdges=[${missingProductEdges.join(', ')}] backEdges=[${productBackEdges.join(', ')}] zeroLineModules=[${zeroLineModules.join(', ')}] reason=${productReceipt.reason ?? 'none'}`,
      );
    }

    const responsibilityDependencies = new Set<string>(GRAPH_MODULES);
    const resolvedGraph = collectResolvedGraph(
      GRAPH_MODULES.map(file => join(DOCTOR_DIR, file)),
      DOCTOR_DIR,
      responsibilityDependencies,
    );
    const resolvedCycle = findCycle(resolvedGraph.edges);
    if (resolvedGraph.unresolved.length > 0) {
      return simWorldFailure(`Unresolved in-scope imports: ${resolvedGraph.unresolved.map(item => `${item.from} -> ${item.spec}`).join(', ')}`);
    }
    if (resolvedCycle) {
      return simWorldFailure(`Reference cycle detected in resolved graph: ${resolvedCycle.join(' -> ')}`);
    }
    const resolvedLiveDeps = resolvedGraph.edges['live.ts'] ?? [];
    const resolvedUnlinked = SPLIT_MODULES.filter(file => !resolvedLiveDeps.includes(file));
    if (resolvedUnlinked.length > 0) {
      return simWorldFailure(`Resolved graph does not link split module from live.ts: ${resolvedUnlinked.join(', ')}`);
    }
    recorder.event('live-resolved-structure-receipt', {
      scope: 'split responsibility modules in src/kit/bottleneck-doctor; non-split live collaborators are explicit external boundary',
      lines: resolvedGraph.lines,
      edges: resolvedGraph.edges,
      externalDependencies: resolvedGraph.external,
      unresolvedInScope: resolvedGraph.unresolved,
      splitModules: SPLIT_MODULES,
      cycles: 0,
    });

    const cycleProbeRoot = join(universeRoot, 'live-graph-cycle-probe');
    rmSync(cycleProbeRoot, { recursive: true, force: true });
    mkdirSync(cycleProbeRoot, { recursive: true });
    writeFileSync(join(cycleProbeRoot, 'entry.ts'), "import './bridge.js';\n");
    writeFileSync(join(cycleProbeRoot, 'bridge.ts'), "import './leaf.js';\n");
    writeFileSync(join(cycleProbeRoot, 'leaf.ts'), "import './bridge.js';\n");
    const injectedGraph = collectResolvedGraph([join(cycleProbeRoot, 'entry.ts')], cycleProbeRoot);
    const injectedCycle = findCycle(injectedGraph.edges);
    recorder.event('live-resolved-graph-cycle-probe', {
      expected: 'bridge.ts -> leaf.ts -> bridge.ts',
      observed: injectedCycle,
    });
    if (!injectedCycle) {
      return simWorldFailure('Injected resolved dependency cycle was not detected: expected bridge.ts -> leaf.ts -> bridge.ts, observed none');
    }

    const root = join(import.meta.dir, '../../../..');
    const suite = spawnSync('bun', ['test', 'src/kit/feature-overlap/hot-split.test.ts', 'src/kit/bottleneck-doctor/live.test.ts'],
      { cwd: root, encoding: 'utf8', timeout: 120_000 });
    const output = `${suite.stdout ?? ''}\n${suite.stderr ?? ''}`;
    recorder.event('live-split-test-run', { status: suite.status, output });
    if (suite.status !== 0) {
      const details = output.split('\n').filter(line => /^(error:|Expected:|Received:|\(fail\))/.test(line)).join(' | ');
      return simWorldFailure(`Expected hot-split and live doctor tests to pass; observed exit ${suite.status}: ${details || suite.error?.message || 'no test diagnostics'}`);
    }

    const rollbackRoot = join(universeRoot, 'live-split-rollback');
    rmSync(rollbackRoot, { recursive: true, force: true });
    mkdirSync(rollbackRoot, { recursive: true });
    for (const file of Object.keys(resolvedGraph.lines)) {
      const target = join(rollbackRoot, file);
      mkdirSync(dirname(target), { recursive: true });
      writeFileSync(target, readFileSync(join(DOCTOR_DIR, file), 'utf8'));
    }
    const rollbackLive = join(rollbackRoot, 'live.ts');
    const rollbackSource = readFileSync(rollbackLive, 'utf8').split('\n')
      .filter(line => !SPLIT_MODULES.some(file => line.includes(`./${file.replace('.ts', '.js')}`)))
      .join('\n');
    writeFileSync(rollbackLive, rollbackSource);
    const rollbackGraph = collectResolvedGraph([rollbackLive], rollbackRoot, responsibilityDependencies);
    const rollbackUnlinked = SPLIT_MODULES.filter(file => !(rollbackGraph.edges['live.ts'] ?? []).includes(file));
    const rollbackFailure = rollbackUnlinked.length > 0
      ? `Split module not re-exported from live.ts: ${rollbackUnlinked.join(', ')}`
      : null;
    const rollbackObserved = {
      baselineRunnable: suite.status === 0,
      splitRemoved: rollbackUnlinked,
      failure: rollbackFailure,
      structuralRed: rollbackFailure !== null && rollbackUnlinked.length === SPLIT_MODULES.length && rollbackGraph.unresolved.length === 0,
    };
    recorder.event('live-split-rollback-check', {
      expected: {
        baselineRunnable: true,
        structuralRed: true,
        failure: 'Split module not re-exported from live.ts: live-policy.ts, live-brain.ts, judge-kpi.ts, live-ports.ts',
        splitRemoved: [...SPLIT_MODULES],
      },
      observed: rollbackObserved,
    });
    if (!rollbackObserved.baselineRunnable || !rollbackObserved.structuralRed) {
      return simWorldFailure(`Rollback did not distinguish responsibility split: expected runnable baseline plus red split check, observed ${JSON.stringify(rollbackObserved)}`);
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
    const freshReceiver = liveReceiver(universeRoot, 'JUDGE-BUTLER', config.policy, at);
    const missingReceiver = liveReceiver(universeRoot, 'REVIEW-LOOP', config.policy, at);
    recorder.event('live-ports-receiver-check', { address: ADDRESS, freshReceiver, missingReceiver });
    if (
      ADDRESS !== 'BOTTLENECK-DOCTOR' ||
      freshReceiver.to !== 'JUDGE-BUTLER' ||
      freshReceiver.detour !== null ||
      missingReceiver.to !== config.policy.stand_in ||
      !missingReceiver.detour
    ) {
      return simWorldFailure(
        `Expected live-ports via live.ts to keep ADDRESS='BOTTLENECK-DOCTOR', fresh JUDGE-BUTLER receiver {to:'JUDGE-BUTLER', detour:null}, and missing REVIEW-LOOP detour to ${config.policy.stand_in}; observed address=${ADDRESS} freshReceiver=${JSON.stringify(freshReceiver)} missingReceiver=${JSON.stringify(missingReceiver)}`,
      );
    }
    return health === 1 && missing === null && kpi.greens === 3 && kpi.queueWaitMin === 12
      && result.prescription?.metric === 'review_tick_health'
      ? { ok: true } : { ok: false, reason: 'Live diagnosis or unmeasured input changed', diff: JSON.stringify(actual) };
  },
}];
