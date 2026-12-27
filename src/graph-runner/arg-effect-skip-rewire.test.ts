// ARG-EFFECT-SKIP-REWIRE (0.4.3 P2) —
//   - Two ARG effect kinds: `skip-node` (with rationale + impactScope) & `rewire-edge` (edge target replacement)
//   - Included in card authority verbs · cap:L2 run-scoped
//   - Sim scenes:
//       1) 휴장 측정 건너뜀 (skip-node bypasses `measure-market` → `publish-report`)
//       2) diverging → 심화 조사 재배선 (rewire-edge replaces `diverging -> quick-summary` with `deep-investigate`)
//       3) 상한 밖 거부 (cap L0 / L1 refused with input_required, 0 mutations)
//       4) verification failure rollback + missing card authority refusal
import { afterEach, describe, expect, test } from 'bun:test';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { parseGraphTemplateYaml, type GraphTemplateSpec } from '../self-implement/graph-yaml.js';
import {
  applyAdaptiveSkipAndRewire,
  runArgSupervisorTick,
  type ArgEffect,
  type ArgMutationState,
  type ArgSupervisorPorts,
} from './arg-supervisor.js';
import { runGraph } from './runner.js';

const temps: string[] = [];
afterEach(() => {
  while (temps.length) rmSync(temps.pop()!, { recursive: true, force: true });
});

const ok = () => ({ outcome: 'ok' as const, evidence: 'simulated' });

function serializeTemplate(t: GraphTemplateSpec): string {
  const nodes = t.nodes.map((n) => `  - { node_id: ${n.nodeId}, kind: ${n.kind}, recipe: '${n.recipe}', max_visits: ${n.maxVisits} }`).join('\n');
  const edges = t.edges.map((e) => {
    if (e.map) {
      const entries = Object.entries(e.map).map(([k, v]) => `${k}: ${v}`).join(', ');
      return `  - { from: ${e.from}, on: ${e.on}, map: { ${entries} } }`;
    }
    return `  - { from: ${e.from}, to: ${e.to}, on: ${e.on} }`;
  }).join('\n');
  return [
    `graph_id: ${t.graphId}`,
    `version: ${t.version}`,
    `entry_node: ${t.entryNode}`,
    `terminal_nodes: [${t.terminalNodes.join(', ')}]`,
    'nodes:',
    nodes,
    'edges:',
    edges,
    '',
  ].join('\n');
}

function buildSimFixture(label: string, targetGraphYaml: string, targetGraphId: string, cardAuthority: readonly string[]) {
  const root = mkdtempSync(join(tmpdir(), label));
  temps.push(root);
  const loopDir = join(root, 'loop');
  mkdirSync(loopDir, { recursive: true });
  const rlaDir = resolve(import.meta.dir, '../../graphs/release/rla');
  const releaseDir = resolve(import.meta.dir, '../../graphs/release');
  copyFileSync(join(rlaDir, 'supervisor.yaml'), join(loopDir, 'supervisor.yaml'));
  copyFileSync(join(releaseDir, 'release-edge-vocabulary.yaml'), join(root, 'release-edge-vocabulary.yaml'));
  copyFileSync(join(releaseDir, 'macrophage-subscriber.yaml'), join(root, 'macrophage-subscriber.yaml'));
  const targetPath = join(root, `${targetGraphId}.yaml`);
  writeFileSync(join(root, 'recipes.yaml'), '{}\n', 'utf8');
  copyFileSync(join(rlaDir, 'recipes.yaml'), join(loopDir, 'recipes.yaml'));
  writeFileSync(targetPath, targetGraphYaml, 'utf8');
  const loopPath = join(loopDir, 'loop.yaml');
  writeFileSync(loopPath, [
    'apiVersion: elanous.dev/loop/v1',
    `id: 'loop:market-arg@1'`,
    'card:',
    '  title: Market ARG Supervisor',
    `  supervises: [${targetGraphId}]`,
    '  role: primary',
    '  extensions: [elanous.dev/arg]',
    `authority: [${cardAuthority.join(', ')}]`,
    'policy:',
    '  scope: run',
    '  proposal: validate-before-apply',
    '  verificationFailure: rollback',
    '  approval: { resultType: input_required, requestState: required }',
    'knowledgePacks: [../release-edge-vocabulary.yaml, ../macrophage-subscriber.yaml]',
    `templateMemory: { graph: ../${targetGraphId}.yaml, ledger: graph-supervisors/actions.jsonl }`,
    'graph: ./supervisor.yaml',
    '',
  ].join('\n'), 'utf8');
  return { root, loopPath, targetPath };
}

const singleVisit = 1; // 출처: 내부 문서 `RFC-ONE-RUNTIME`
const MARKET_GRAPH_YAML = [
  'graph_id: market-monitor',
  'version: 1',
  'entry_node: open-check',
  'terminal_nodes: [done]',
  'supervisors:',
  `  - { ref: 'loop:market-arg@1', role: primary, scope: run, authority: [reroute, rewire-edge, add-node, repair, hitl, skip-node], requires: ['elanous.dev/arg'] }`,
  'nodes:',
  `  - { node_id: open-check, kind: gate, recipe: 'handler:open-check', max_visits: ${singleVisit} }`,
  `  - { node_id: measure-market, kind: gate, recipe: 'handler:measure-market', max_visits: ${singleVisit} }`,
  `  - { node_id: check-signal, kind: gate, recipe: 'handler:check-signal', max_visits: ${singleVisit} }`,
  `  - { node_id: quick-summary, kind: gate, recipe: 'handler:quick-summary', max_visits: ${singleVisit} }`,
  `  - { node_id: deep-investigate, kind: gate, recipe: 'handler:deep-investigate', max_visits: ${singleVisit} }`,
  `  - { node_id: publish-report, kind: gate, recipe: 'handler:publish-report', max_visits: ${singleVisit} }`,
  `  - { node_id: done, kind: gate, recipe: none, max_visits: ${singleVisit} }`,
  'edges:',
  '  - { from: open-check, on: outcome, map: { ok: measure-market } }',
  '  - { from: measure-market, on: outcome, map: { ok: check-signal } }',
  '  - { from: check-signal, on: outcome, map: { ok: quick-summary, diverging: quick-summary } }',
  '  - { from: quick-summary, on: outcome, map: { ok: publish-report } }',
  '  - { from: deep-investigate, on: outcome, map: { ok: publish-report } }',
  '  - { from: publish-report, on: outcome, map: { ok: done } }',
  '',
].join('\n');

const makePorts = (effect: ArgEffect, verify: ArgSupervisorPorts['verify'] = ok): ArgSupervisorPorts => ({
  observe: ok,
  propose: () => ({ ...ok(), effect }),
  validate: ok,
  verify,
});

describe('ARG-EFFECT-SKIP-REWIRE', () => {
  test('sim scene 1 (휴장 측정 건너뜀): skip-node with rationale & impactScope bypasses measure-market under cap L2', async () => {
    const fx = buildSimFixture('arg-skip-holiday-', MARKET_GRAPH_YAML, 'market-monitor', [
      'reroute', 'rewire-edge', 'add-node', 'repair', 'hitl', 'skip-node',
    ]);
    const effect: ArgEffect = {
      kind: 'skip-node',
      nodeId: 'measure-market',
      bypassTo: 'publish-report',
      rationale: 'KRX/NYSE market holiday closed — no live quotes to measure',
      impactScope: ['measure-market', 'check-signal', 'publish-report'],
    };
    const mutable: ArgMutationState = { graphRevision: 1, adaptiveGraphEdges: [], adaptiveGraphVocabulary: [], effectiveCap: 2 }; // 출처: 내부 문서 `RFC-ONE-RUNTIME` (cap L2)
    const tick = await runArgSupervisorTick({
      loopPath: fx.loopPath,
      root: fx.root,
      targetGraphId: 'market-monitor',
      targetRunId: 'run-holiday-1',
      gateEventId: 'evt-holiday',
      graphRevision: 1,
      operation: 'skip-node',
      mutableState: mutable,
      ports: makePorts(effect),
    });

    expect(tick.resultType).toBe('complete');
    expect(tick.graphRevision).toBe(2); // 출처: 내부 문서 `RFC-ONE-RUNTIME`
    expect(mutable.adaptiveSkippedNodes).toHaveLength(1);
    expect(mutable.adaptiveSkippedNodes![0]).toMatchObject({
      nodeId: 'measure-market',
      bypassTo: 'publish-report',
      impactScope: ['measure-market', 'check-signal', 'publish-report'],
    });

    // Execute transformed graph via real runGraph: measure-market is completely skipped.
    const parsed = parseGraphTemplateYaml(readFileSync(fx.targetPath, 'utf8'), fx.targetPath);
    const transformed = applyAdaptiveSkipAndRewire(parsed.template!, mutable);
    const transformedPath = join(fx.root, 'transformed-skip.yaml');
    writeFileSync(transformedPath, serializeTemplate(transformed), 'utf8');

    const executed: string[] = [];
    const run = await runGraph(transformedPath, {
      deps: {
        root: join(fx.root, 'runs'),
        inProcessHandlers: {
          'open-check': () => { executed.push('open-check'); return { ok: true, outcome: 'ok' }; },
          'measure-market': () => { executed.push('measure-market'); return { ok: true, outcome: 'ok' }; },
          'check-signal': () => { executed.push('check-signal'); return { ok: true, outcome: 'ok' }; },
          'quick-summary': () => { executed.push('quick-summary'); return { ok: true, outcome: 'ok' }; },
          'deep-investigate': () => { executed.push('deep-investigate'); return { ok: true, outcome: 'ok' }; },
          'publish-report': () => { executed.push('publish-report'); return { ok: true, outcome: 'ok' }; },
        },
      },
      quiet: true,
    });
    expect(run.status).toBe('done');
    expect(run.path).toEqual(['open-check', 'publish-report', 'done']);
    expect(executed).not.toContain('measure-market');
  });

  test('sim scene 2 (diverging → 심화 조사 재배선): rewire-edge replaces edge target from quick-summary to deep-investigate under cap L2', async () => {
    const fx = buildSimFixture('arg-rewire-div-', MARKET_GRAPH_YAML, 'market-monitor', [
      'reroute', 'rewire-edge', 'add-node', 'repair', 'hitl', 'skip-node',
    ]);
    const effect: ArgEffect = {
      kind: 'rewire-edge',
      from: 'check-signal',
      on: 'diverging',
      previousTo: 'quick-summary',
      to: 'deep-investigate',
      rationale: 'signal diverging across sources — rewire to deep-investigate',
    };
    const mutable: ArgMutationState = { graphRevision: 1, adaptiveGraphEdges: [], adaptiveGraphVocabulary: [], effectiveCap: 2 }; // 출처: 내부 문서 `RFC-ONE-RUNTIME` (cap L2)
    const tick = await runArgSupervisorTick({
      loopPath: fx.loopPath,
      root: fx.root,
      targetGraphId: 'market-monitor',
      targetRunId: 'run-div-1',
      gateEventId: 'evt-diverging',
      graphRevision: 1,
      operation: 'rewire-edge',
      mutableState: mutable,
      ports: makePorts(effect),
    });

    expect(tick.resultType).toBe('complete');
    expect(tick.graphRevision).toBe(2); // 출처: 내부 문서 `RFC-ONE-RUNTIME`
    expect(mutable.adaptiveRewiredEdges).toHaveLength(1);
    expect(mutable.adaptiveRewiredEdges![0]).toMatchObject({
      from: 'check-signal',
      on: 'diverging',
      previousTo: 'quick-summary',
      to: 'deep-investigate',
    });

    const parsed = parseGraphTemplateYaml(readFileSync(fx.targetPath, 'utf8'), fx.targetPath);
    const transformed = applyAdaptiveSkipAndRewire(parsed.template!, mutable);
    const transformedPath = join(fx.root, 'transformed-rewire.yaml');
    writeFileSync(transformedPath, serializeTemplate(transformed), 'utf8');

    const executed: string[] = [];
    const run = await runGraph(transformedPath, {
      deps: {
        root: join(fx.root, 'runs'),
        inProcessHandlers: {
          'open-check': () => { executed.push('open-check'); return { ok: true, outcome: 'ok' }; },
          'measure-market': () => { executed.push('measure-market'); return { ok: true, outcome: 'ok' }; },
          'check-signal': () => { executed.push('check-signal'); return { ok: true, outcome: 'diverging' }; },
          'quick-summary': () => { executed.push('quick-summary'); return { ok: true, outcome: 'ok' }; },
          'deep-investigate': () => { executed.push('deep-investigate'); return { ok: true, outcome: 'ok' }; },
          'publish-report': () => { executed.push('publish-report'); return { ok: true, outcome: 'ok' }; },
        },
      },
      quiet: true,
    });
    expect(run.status).toBe('done');
    expect(run.path).toEqual(['open-check', 'measure-market', 'check-signal', 'deep-investigate', 'publish-report', 'done']);
    expect(executed).toContain('deep-investigate');
    expect(executed).not.toContain('quick-summary');
  });

  test('sim scene 3 (상한 밖 거부): cap L0 and L1 refuse both skip-node and rewire-edge with 0 mutations', async () => {
    const skipEffect: ArgEffect = {
      kind: 'skip-node',
      nodeId: 'measure-market',
      bypassTo: 'publish-report',
      rationale: 'holiday',
      impactScope: ['measure-market'],
    };
    const rewireEffect: ArgEffect = {
      kind: 'rewire-edge',
      from: 'check-signal',
      on: 'diverging',
      previousTo: 'quick-summary',
      to: 'deep-investigate',
      rationale: 'diverging',
    };

    for (const cap of [0, 1] as const) {
      // Each refusal is independent: consecutive refusals open the graph's weave breaker.
      const skipFx = buildSimFixture('arg-cap-skip-', MARKET_GRAPH_YAML, 'market-monitor', [
        'reroute', 'rewire-edge', 'add-node', 'repair', 'hitl', 'skip-node',
      ]);
      const rewireFx = buildSimFixture('arg-cap-rewire-', MARKET_GRAPH_YAML, 'market-monitor', [
        'reroute', 'rewire-edge', 'add-node', 'repair', 'hitl', 'skip-node',
      ]);
      const skipState: ArgMutationState = { graphRevision: 1, adaptiveGraphEdges: [], adaptiveGraphVocabulary: [], effectiveCap: cap };
      const skipTick = await runArgSupervisorTick({
        loopPath: skipFx.loopPath,
        root: skipFx.root,
        targetGraphId: 'market-monitor',
        targetRunId: `run-cap-skip-${cap}`,
        gateEventId: `evt-cap-skip-${cap}`,
        graphRevision: 1,
        operation: 'skip-node',
        mutableState: skipState,
        ports: makePorts(skipEffect),
      });
      expect(skipTick.resultType).toBe('input_required');
      expect(skipState.graphRevision).toBe(1);
      expect(skipState.adaptiveSkippedNodes ?? []).toEqual([]);

      const rewireState: ArgMutationState = { graphRevision: 1, adaptiveGraphEdges: [], adaptiveGraphVocabulary: [], effectiveCap: cap };
      const rewireTick = await runArgSupervisorTick({
        loopPath: rewireFx.loopPath,
        root: rewireFx.root,
        targetGraphId: 'market-monitor',
        targetRunId: `run-cap-rewire-${cap}`,
        gateEventId: `evt-cap-rewire-${cap}`,
        graphRevision: 1,
        operation: 'rewire-edge',
        mutableState: rewireState,
        ports: makePorts(rewireEffect),
      });
      expect(rewireTick.resultType).toBe('input_required');
      expect(rewireState.graphRevision).toBe(1);
      expect(rewireState.adaptiveRewiredEdges ?? []).toEqual([]);
    }
  });

  test('verification failure rolls back skip-node/rewire-edge cleanly and missing authority refuses', async () => {
    const fx = buildSimFixture('arg-rollback-', MARKET_GRAPH_YAML, 'market-monitor', [
      'reroute', 'rewire-edge', 'add-node', 'repair', 'hitl', 'skip-node',
    ]);
    const effect: ArgEffect = {
      kind: 'rewire-edge',
      from: 'check-signal',
      on: 'diverging',
      previousTo: 'quick-summary',
      to: 'deep-investigate',
      rationale: 'verify failure rollback check',
    };
    const mutable: ArgMutationState = { graphRevision: 1, adaptiveGraphEdges: [], adaptiveGraphVocabulary: [], effectiveCap: 2 }; // 출처: 내부 문서 `RFC-ONE-RUNTIME`
    const tick = await runArgSupervisorTick({
      loopPath: fx.loopPath,
      root: fx.root,
      targetGraphId: 'market-monitor',
      targetRunId: 'run-rb-1',
      gateEventId: 'evt-rb-1',
      graphRevision: 1,
      operation: 'rewire-edge',
      mutableState: mutable,
      ports: makePorts(effect, () => ({ outcome: 'fail', evidence: 'deep-investigate timed out' })),
    });
    expect(tick.graphRun.path).toContain('rollback');
    expect(mutable.graphRevision).toBe(1);
    expect(mutable.adaptiveRewiredEdges).toEqual([]);

    // Card without `skip-node` authority must be refused.
    const noSkipFx = buildSimFixture('arg-no-skip-auth-', MARKET_GRAPH_YAML, 'market-monitor', [
      'reroute', 'add-node', 'repair', 'hitl',
    ]);
    await expect(runArgSupervisorTick({
      loopPath: noSkipFx.loopPath,
      root: noSkipFx.root,
      targetGraphId: 'market-monitor',
      targetRunId: 'run-no-auth',
      gateEventId: 'evt-no-auth',
      graphRevision: 1,
      operation: 'skip-node',
      mutableState: { graphRevision: 1, adaptiveGraphEdges: [], adaptiveGraphVocabulary: [], effectiveCap: 2 }, // 출처: 내부 문서 `RFC-ONE-RUNTIME`
      ports: makePorts({ kind: 'skip-node', nodeId: 'measure-market', bypassTo: 'publish-report', rationale: 'r', impactScope: ['measure-market'] }),
    })).rejects.toThrow('target graph has no matching ARG supervisor declaration');
  });
});
