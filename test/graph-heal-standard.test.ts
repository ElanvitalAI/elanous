// 힐 표준 템플릿(graphs/heal/heal-loop.yaml)이 «선언으로서» 온전한가 — 파싱 · 카탈로그 역할 · 결과 간선 · 도달성.
// 설계 = 내부 문서 `RFC-the-heal-loop-is-a-graph-that-raises-its-own-resolution-2026-09-26` §3.1 · 우산 RFC one-loop-engine §3
import { describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { decideGraphApproval, runGraph } from '../src/graph-runner/runner.js';
import { roleResult } from '../scripts/heal/run-role.js';
import { recordFailureEvent, startHealLoop } from '../src/self-implement/heal-intake.js';
import { edgeMapOf, parseGraphTemplateYaml } from '../src/self-implement/graph-yaml.js';
import { inspectRecipesAgainstCatalog, loadNodeCatalog } from '../src/self-implement/graph-catalog.js';

const ROOT = join(import.meta.dir, '..');
const parsed = parseGraphTemplateYaml(readFileSync(join(ROOT, 'graphs/heal/heal-loop.yaml'), 'utf8'), 'heal-loop.yaml', join(ROOT, 'graphs/heal/heal-loop.yaml'));
const catalog = loadNodeCatalog();

describe('heal-loop standard template', () => {
  test('파싱 오류가 없고 종결은 done·failed 둘이다(③ runner 어휘)', () => {
    expect(parsed.errors).toEqual([]);
    expect([...parsed.template!.terminalNodes].sort()).toEqual(['done', 'failed']);
  });

  test('모든 노드 recipe 가 카탈로그 역할이고 종류가 맞는다', () => {
    expect(inspectRecipesAgainstCatalog(parsed.template!, catalog)).toEqual([]);
  });

  test('관측·인지·힐링 3구조가 다 있다 — observe 노드 · triage(judge) · 힐링 노드', () => {
    const kinds = new Map(parsed.template!.nodes.map((n) => [n.nodeId, n.kind]));
    expect(kinds.get('collect')).toBe('observe');
    expect(kinds.get('observe-deeper')).toBe('observe');
    expect(kinds.get('ground-external')).toBe('observe');
    expect(kinds.get('triage')).toBe('judge');
    for (const heal of ['heal-harness', 'acknowledge', 'rework-note', 'replan', 'verify-evidence']) expect(kinds.has(heal)).toBe(true);
  });

  test('간선의 결과 키는 그 노드 역할이 낼 수 있는 결과다', () => {
    const recipeOf = new Map(parsed.template!.nodes.map((n) => [n.nodeId, n.recipe]));
    const nodeOf = new Map(parsed.template!.nodes.map((n) => [n.nodeId, n]));
    const bad: string[] = [];
    for (const edge of parsed.template!.edges) {
      if (!edge.map) continue;
      const recipe = recipeOf.get(edge.from) ?? '';
      const role = catalog.roles.get(recipe);
      const outcomes = recipe === 'handler:classify-failure'
        ? ['recover', 're-author', 'split', 'land-repair', 'needs-human', 'no-action'] : role?.outcomes ?? [];
      for (const key of Object.keys(edge.map)) {
        const runnerFailure = key === 'fail' || key === 'error';
        const approvalDecision = nodeOf.get(edge.from)?.kind === 'hitl' && ['ok', 'fail', 'error'].includes(key);
        if (!runnerFailure && !approvalDecision && !outcomes.includes(key)) bad.push(`${edge.from}:${key}`);
      }
    }
    expect(bad).toEqual([]);
  });

  test('triage consumes the successful retry observation rather than the failed first attempt', () => {
    const result = roleResult('triage', { input: {}, outputs: {
      'observe-deeper': { outcome: 'fail' },
      'observe-deeper-retry': { outcome: 'ok', signature: { importerUnrunTests: 2 } },
    } });
    expect(result.outcome).toBe('harness-fixable');
  });

  test('collect 와 triage 결과는 선언과 양방향으로 맞고 runner error 도 간선이 있다', () => {
    for (const nodeId of ['collect', 'triage']) {
      const node = parsed.template!.nodes.find((item) => item.nodeId === nodeId)!;
      const edge = parsed.template!.edges.find((item) => item.from === nodeId)!;
      const declared = catalog.roles.get(node.recipe)!.outcomes;
      expect(Object.keys(edge.map!).filter((outcome) => outcome !== 'error').sort()).toEqual([...declared].sort());
    }
    const collectEdge = parsed.template!.edges.find((item) => item.from === 'collect')!;
    expect(collectEdge.map).toMatchObject({ fail: 'observe-deeper-human', error: 'observe-deeper-human' });
  });

  test('모든 노드가 entry 에서 닿고, 모든 비종결 노드가 종결에 닿는다', () => {
    const edges = edgeMapOf(parsed.template!);
    const reach = (from: string): Set<string> => {
      const seen = new Set<string>([from]);
      const stack = [from];
      while (stack.length) for (const t of edges[stack.pop()!] ?? []) if (!seen.has(t)) { seen.add(t); stack.push(t); }
      return seen;
    };
    const fromEntry = reach(parsed.template!.entryNode);
    expect(parsed.template!.nodes.map((n) => n.nodeId).filter((id) => !fromEntry.has(id))).toEqual([]);
    const terminals = new Set(parsed.template!.terminalNodes);
    const stuck = parsed.template!.nodes.map((n) => n.nodeId)
      .filter((id) => !terminals.has(id) && ![...reach(id)].some((t) => terminals.has(t)));
    expect(stuck).toEqual([]);
  });

  test('failed includes exhausted observation retries and unclassified failures without a close-approval', () => {
    const toFailed = parsed.template!.edges.flatMap((e) => Object.entries(e.map ?? {}).filter(([, t]) => t === 'failed').map(([k]) => `${e.from}:${k}`));
    expect(toFailed.sort()).toEqual(['observe-deeper-doctor:needs-human', 'observe-deeper-doctor:no-action', 'observe-deeper-human:error', 'observe-deeper-human:fail', 'observe-deeper-human:ok', 'observe-deeper-retry:error', 'observe-deeper-retry:fail', 'replan:fail', 'triage:exhausted']);
    const observeFailure = parsed.template!.edges.find((e) => e.from === 'observe-deeper')!;
    expect(observeFailure.map).toMatchObject({ fail: 'observe-deeper-doctor', error: 'observe-deeper-doctor' });
    expect(parsed.template!.nodes.find((n) => n.nodeId === 'observe-deeper-human')).toMatchObject({ kind: 'hitl', recipe: 'approval:observe-deeper-failure' });
  });
});

describe('heal collect saved failure replay', () => {
  test('dependency preflight rejects a broken graph before claiming a saved event', async () => {
    const root = mkdtempSync(join(tmpdir(), 'heal-collect-preflight-'));
    try {
      const graph = join(root, 'broken.yaml');
      writeFileSync(graph, 'graph_id: broken\nentry_node: missing\nnodes: []\n');
      const event = { source: 'release-run' as const, kind: 'graph-run', ref: 'saved-failure',
        summary: 'saved failure', at: '2026-11-14T00:00:00.000Z' };
      recordFailureEvent(event, root);
      let called = false;
      await expect(startHealLoop(graph, { runId: 'saved-preflight', input: { failureEvent: event }, deps: { root } }, {},
        async () => { called = true; })).rejects.toThrow('heal dependency preflight failed');
      expect(called).toBe(false);
      expect(existsSync(join(root, 'heal', 'starts'))).toBe(false);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  test('missing selector is explicit fail and the real runner pauses at the declared observer', async () => {
    const root = mkdtempSync(join(tmpdir(), 'heal-collect-edge-'));
    try {
      const state = await runGraph(join(ROOT, 'graphs/heal/heal-loop.yaml'), {
        runId: 'saved-collect-fail', input: { failureEvent: { source: '', ref: 'saved' } }, deps: { root },
      });
      expect(state.status).toBe('awaiting-approval');
      expect(state.path).toEqual(['collect', 'observe-deeper-human']);
      expect(state.pending?.nodeId).toBe('observe-deeper-human');
      expect(state.nodes.find((node) => node.nodeId === 'collect')?.output).toContain('invalid-failure-event-selector');
      const stillPaused = await runGraph(join(ROOT, 'graphs/heal/heal-loop.yaml'), { resumeRunId: state.runId, deps: { root } });
      expect(stillPaused.status).toBe('awaiting-approval');
      expect(stillPaused.path).toEqual(state.path);
      decideGraphApproval(state.graphId, state.runId, 'rejected', 'fake-reviewer', root);
      const resumed = await runGraph(join(ROOT, 'graphs/heal/heal-loop.yaml'), { resumeRunId: state.runId, deps: { root } });
      expect(resumed.status).toBe('failed');
      expect(resumed.path).toEqual(['collect', 'observe-deeper-human', 'failed']);
      expect(resumed.path.filter((node) => node === 'collect')).toHaveLength(1);
    } finally { rmSync(root, { recursive: true, force: true }); }
  }, 120_000);

  test('runner error at collect reaches the same saved observer pause', async () => {
    const root = mkdtempSync(join(tmpdir(), 'heal-collect-runner-error-'));
    try {
      const state = await runGraph(join(ROOT, 'graphs/heal/heal-loop.yaml'), {
        runId: 'saved-collect-error', input: { failure: { failedTests: 1 } },
        deps: { root, runBash: async () => { throw new Error('fake collect runner error'); } },
      });
      expect(state.status).toBe('awaiting-approval');
      expect(state.path).toEqual(['collect', 'observe-deeper-human']);
      expect(state.nodes.find((node) => node.nodeId === 'collect')?.error).toContain('fake collect runner error');
    } finally { rmSync(root, { recursive: true, force: true }); }
  }, 120_000);

  test('ledger read failure is a failed observation, while confirmed absence stays empty', () => {
    const root = mkdtempSync(join(tmpdir(), 'heal-collect-ledger-'));
    try {
      const event = { source: 'release-run' as const, kind: 'graph-run', ref: 'saved-failure',
        summary: 'saved failure', at: '2026-11-14T00:00:00.000Z' };
      recordFailureEvent(event, root);
      const input = { failureEvent: { source: event.source, ref: event.ref } };
      expect(roleResult('observe-ledger', { input }, { stateRoot: root, loadLedger: () => { throw new Error('read denied'); } }))
        .toMatchObject({ outcome: 'fail', reason: 'failure-evidence-read-error' });
      expect(roleResult('observe-ledger', { input: { failureEvent: { source: event.source, ref: 'absent' } } }, { stateRoot: root }))
        .toMatchObject({ outcome: 'empty', reason: 'inbox-event-not-found' });
    } finally { rmSync(root, { recursive: true, force: true }); }
  });
});

describe('launch-head standard subgraph', () => {
  const head = parseGraphTemplateYaml(readFileSync(join(ROOT, 'graphs/launch/launch-head.yaml'), 'utf8'), 'launch-head.yaml', join(ROOT, 'graphs/launch/launch-head.yaml'));
  test('파싱 · 카탈로그 역할·종류 일치 · 결과 키 ⊆ 역할 결과 · 모든 노드가 종결에 닿는다', () => {
    expect(head.errors).toEqual([]);
    expect(inspectRecipesAgainstCatalog(head.template!, catalog)).toEqual([]);
    const recipeOf = new Map(head.template!.nodes.map((n) => [n.nodeId, n.recipe]));
    const bad: string[] = [];
    for (const e of head.template!.edges) for (const k of Object.keys(e.map ?? {})) {
      if (!catalog.roles.get(recipeOf.get(e.from) ?? '')?.outcomes.includes(k)) bad.push(`${e.from}:${k}`);
    }
    expect(bad).toEqual([]);
    const edges = edgeMapOf(head.template!);
    const terminals = new Set(head.template!.terminalNodes);
    const reach = (from: string) => { const seen = new Set([from]); const st = [from]; while (st.length) for (const t of edges[st.pop()!] ?? []) if (!seen.has(t)) { seen.add(t); st.push(t); } return seen; };
    expect(head.template!.nodes.map((n) => n.nodeId).filter((id) => !terminals.has(id) && ![...reach(id)].some((t) => terminals.has(t)))).toEqual([]);
  });
  test('예산 게이트의 네 판정을 전부 갈래로 받는다', () => {
    const e = head.template!.edges.find((x) => x.from === 'budget')!;
    expect(Object.keys(e.map!).sort()).toEqual([...catalog.roles.get('budget-gate')!.outcomes].sort());
  });
});
