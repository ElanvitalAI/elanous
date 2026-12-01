import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createPack } from '../knowledge/kgs/pack.js';
import { KgsSqliteStore } from '../knowledge/kgs/sqlite-store.js';
import type { KnowledgeCard } from '../knowledge/kgs/types.js';
import { createKgsStorePackBinding, type KgsPackNodeContext } from './kgs-pack-binding.js';
import { readGraphRun, runGraph } from './runner.js';

function makeTempWorkspace(prefix: string): { root: string; cleanup: () => void } {
  const root = mkdtempSync(join(tmpdir(), prefix));
  writeFileSync(join(root, 'recipes.yaml'), '{}\n');
  return { root, cleanup: () => rmSync(root, { recursive: true, force: true }) };
}

function makeCard(id: string, title: string, body: string, at: string): KnowledgeCard {
  return {
    schema_version: 2,
    id,
    author: 'tc',
    nature: 'principle',
    kind: 'playbook',
    title,
    body,
    reliability: 'verified',
    source: { kind: 'manual', author: 'tc' },
    tags: ['ops'],
    createdAt: at,
    updatedAt: at,
  };
}

test('GRAPH-KGS-PACK-RUNNER-BINDING-FU: allowed pack version, cardId, and select/exclude reasons match in judge context and durable receipt while stale/disallowed packs are never injected', async () => {
  const { root, cleanup } = makeTempWorkspace('kgs-runner-binding-');
  try {
    const graphPath = join(root, 'judge-graph.yaml');
    writeFileSync(graphPath, `graph_id: kgs-pack-judge
version: 1
entry_node: judge
terminal_nodes: [done, failed]
nodes:
  - node_id: judge
    kind: judge
    recipe: handler:judge-decision
    max_visits: 1
  - node_id: done
    kind: gate
    recipe: none
    max_visits: 1
  - node_id: failed
    kind: gate
    recipe: none
    max_visits: 1
edges:
  - { from: judge, on: outcome, map: { ok: done, fail: failed } }
`);

    const fixedNow = Date.parse('2026-12-01T00:00:00.000Z');
    let observedContext: KgsPackNodeContext | undefined;

    const state = await runGraph(graphPath, {
      runId: 'run-binding-happy',
      quiet: true,
      deps: {
        root: join(root, 'state'),
        kgsPackBinding: {
          allowedPacks: ['pack:flight-rules@2.0.0'],
          nowMs: () => fixedNow,
          readPacks: () => [
            {
              packId: 'pack:flight-rules@2.0.0',
              cards: [
                { cardId: 'card:fresh-1', title: 'Landing Rule', body: 'Verify receipt before landing.', selectReason: 'policy-match' },
                { cardId: 'card:fresh-skip', title: 'Unrelated Rule', body: 'Unrelated topic.' },
              ],
            },
            {
              packId: 'pack:flight-rules@1.0.0',
              stale: true,
              cards: [
                { cardId: 'card:stale-1', title: 'Old Rule', body: 'STALE_BODY_MUST_NOT_INJECT' },
              ],
            },
            {
              packId: 'pack:flight-rules@1.5.0',
              expiresAt: new Date(fixedNow - 86_400_000).toISOString(),
              cards: [
                { cardId: 'card:expired-1', title: 'Expired Rule', body: 'EXPIRED_BODY_MUST_NOT_INJECT' },
              ],
            },
            {
              packId: 'pack:unapproved@1.0.0',
              cards: [
                { cardId: 'card:unapproved-1', title: 'External Rule', body: 'UNAPPROVED_BODY_MUST_NOT_INJECT' },
              ],
            },
          ],
          evaluateCard: (_candidate, card) => card.cardId === 'card:fresh-1'
            ? { allow: true, reason: 'policy-match' }
            : { allow: false, reason: 'card-out-of-scope' },
        },
        inProcessHandlers: {
          'judge-decision': (context) => {
            observedContext = context.kgsPacks;
            return { ok: true, outcome: 'ok', result: { decision: 'approve', cardIds: context.kgsPacks?.cards.map(c => c.cardId) ?? [] } };
          },
        },
      },
    });

    expect(state.status).toBe('done');
    expect(observedContext).toBeDefined();

    const expectedSelected = [
      { packId: 'pack:flight-rules@2.0.0', version: '2.0.0', cardId: 'card:fresh-1', reason: 'policy-match' },
    ];
    const expectedExcluded = [
      { packId: 'pack:flight-rules@2.0.0', version: '2.0.0', cardId: 'card:fresh-skip', reason: 'card-out-of-scope' },
      { packId: 'pack:flight-rules@1.0.0', version: '1.0.0', cardId: 'card:stale-1', reason: 'stale-pack' },
      { packId: 'pack:flight-rules@1.5.0', version: '1.5.0', cardId: 'card:expired-1', reason: 'expired-pack' },
      { packId: 'pack:unapproved@1.0.0', version: '1.0.0', cardId: 'card:unapproved-1', reason: 'pack-not-allowed' },
    ];

    // 1. Judge node context carries exact selected/excluded provenance and ONLY fresh allowed cards.
    expect(observedContext).toMatchObject({
      nodeId: 'judge',
      visit: 1,
      status: 'bound',
      allowedPacks: ['pack:flight-rules@2.0.0'],
      selected: expectedSelected,
      excluded: expectedExcluded,
    });
    expect(observedContext!.cards).toEqual([
      {
        packId: 'pack:flight-rules@2.0.0',
        version: '2.0.0',
        cardId: 'card:fresh-1',
        reason: 'policy-match',
        title: 'Landing Rule',
        body: 'Verify receipt before landing.',
      },
    ]);
    expect(JSON.stringify(observedContext!.cards)).not.toContain('STALE_BODY_MUST_NOT_INJECT');
    expect(JSON.stringify(observedContext!.cards)).not.toContain('EXPIRED_BODY_MUST_NOT_INJECT');
    expect(JSON.stringify(observedContext!.cards)).not.toContain('UNAPPROVED_BODY_MUST_NOT_INJECT');

    // 2. Durable run receipt on disk matches judge node context 1:1.
    const persisted = readGraphRun('kgs-pack-judge', 'run-binding-happy', join(root, 'state'));
    expect(persisted.packBindings).toEqual([
      {
        nodeId: 'judge',
        visit: 1,
        at: '2026-12-01T00:00:00.000Z',
        allowedPacks: ['pack:flight-rules@2.0.0'],
        selected: expectedSelected,
        excluded: expectedExcluded,
        status: 'bound',
      },
    ]);
    const judgeRecord = persisted.nodes.find(n => n.nodeId === 'judge');
    expect(judgeRecord?.packBinding).toEqual(persisted.packBindings![0]);
    expect(observedContext!.selected).toEqual(persisted.packBindings![0]!.selected);
    expect(observedContext!.excluded).toEqual(persisted.packBindings![0]!.excluded);
  } finally {
    cleanup();
  }
});

test('GRAPH-KGS-PACK-RUNNER-BINDING-FU: pack read failure fails closed without invoking judge node and surfaces failure in run receipt', async () => {
  const { root, cleanup } = makeTempWorkspace('kgs-runner-binding-fail-');
  try {
    const graphPath = join(root, 'judge-fail.yaml');
    writeFileSync(graphPath, `graph_id: kgs-pack-read-fail
version: 1
entry_node: judge
terminal_nodes: [done, failed]
nodes:
  - node_id: judge
    kind: judge
    recipe: handler:judge-decision
    max_visits: 1
  - node_id: done
    kind: gate
    recipe: none
    max_visits: 1
  - node_id: failed
    kind: gate
    recipe: none
    max_visits: 1
edges:
  - { from: judge, on: outcome, map: { ok: done, fail: failed } }
`);

    let handlerInvocations = 0;
    const state = await runGraph(graphPath, {
      runId: 'run-binding-read-fail',
      quiet: true,
      deps: {
        root: join(root, 'state'),
        kgsPackBinding: {
          allowedPacks: ['pack:flight-rules@2.0.0'],
          nowMs: () => Date.parse('2026-12-01T00:00:00.000Z'),
          readPacks: () => { throw new Error('kgs store unavailable'); },
        },
        inProcessHandlers: {
          'judge-decision': () => {
            handlerInvocations += 1;
            return { ok: true, outcome: 'ok' };
          },
        },
      },
    });

    expect(handlerInvocations).toBe(0);
    expect(state.status).toBe('failed');
    const persisted = readGraphRun('kgs-pack-read-fail', 'run-binding-read-fail', join(root, 'state'));
    const judgeRecord = persisted.nodes.find(n => n.nodeId === 'judge');
    expect(judgeRecord?.ok).toBe(false);
    expect(judgeRecord?.error).toContain('kgs-pack-read-failed');
    expect(judgeRecord?.error).toContain('kgs store unavailable');
    expect(judgeRecord?.failure).toMatchObject({
      errorCode: 'KGS_PACK_READ_FAILED',
      stage: 'pack-binding',
    });
    expect(persisted.packBindings).toEqual([
      {
        nodeId: 'judge',
        visit: 1,
        at: '2026-12-01T00:00:00.000Z',
        allowedPacks: ['pack:flight-rules@2.0.0'],
        selected: [],
        excluded: [],
        status: 'read-failed',
        error: 'kgs store unavailable',
      },
    ]);
    expect(judgeRecord?.packBinding).toEqual(persisted.packBindings![0]);
  } finally {
    cleanup();
  }
});

test('GRAPH-KGS-PACK-RUNNER-BINDING-FU: empty candidate list injects zero stale packs and records consistent empty format in context and receipt', async () => {
  const { root, cleanup } = makeTempWorkspace('kgs-runner-binding-empty-');
  try {
    const graphPath = join(root, 'judge-empty.yaml');
    writeFileSync(graphPath, `graph_id: kgs-pack-empty
version: 1
entry_node: judge
terminal_nodes: [done, failed]
nodes:
  - node_id: judge
    kind: judge
    recipe: handler:judge-decision
    max_visits: 1
  - node_id: done
    kind: gate
    recipe: none
    max_visits: 1
  - node_id: failed
    kind: gate
    recipe: none
    max_visits: 1
edges:
  - { from: judge, on: outcome, map: { ok: done, fail: failed } }
`);

    let observedContext: KgsPackNodeContext | undefined;
    const state = await runGraph(graphPath, {
      runId: 'run-binding-empty',
      quiet: true,
      deps: {
        root: join(root, 'state'),
        kgsPackBinding: {
          allowedPacks: ['pack:flight-rules@2.0.0'],
          nowMs: () => Date.parse('2026-12-01T00:00:00.000Z'),
          readPacks: () => [],
        },
        inProcessHandlers: {
          'judge-decision': (context) => {
            observedContext = context.kgsPacks;
            return { ok: true, outcome: 'ok', result: { cards: context.kgsPacks?.cards.length ?? -1 } };
          },
        },
      },
    });

    expect(state.status).toBe('done');
    expect(observedContext).toEqual({
      nodeId: 'judge',
      visit: 1,
      at: '2026-12-01T00:00:00.000Z',
      allowedPacks: ['pack:flight-rules@2.0.0'],
      selected: [],
      excluded: [],
      status: 'empty',
      cards: [],
    });

    const persisted = readGraphRun('kgs-pack-empty', 'run-binding-empty', join(root, 'state'));
    expect(persisted.packBindings).toEqual([
      {
        nodeId: 'judge',
        visit: 1,
        at: '2026-12-01T00:00:00.000Z',
        allowedPacks: ['pack:flight-rules@2.0.0'],
        selected: [],
        excluded: [],
        status: 'empty',
      },
    ]);
  } finally {
    cleanup();
  }
});

test('GRAPH-KGS-PACK-RUNNER-BINDING-FU: real KgsSqliteStore adapter filters superseded packs and injects only fresh allowed cards into prompt node', async () => {
  const { root, cleanup } = makeTempWorkspace('kgs-runner-binding-store-');
  const store = new KgsSqliteStore(join(root, 'kgs.db'));
  try {
    const ts = '2026-12-01T00:00:00.000Z';
    const oldPack = createPack({
      id: { slug: 'ops-guide', version: '1.0.0' },
      title: 'Ops Guide v1',
      intent: 'Legacy rules',
      audience: 'team',
      kind: 'generic',
      author: 'tc',
      cards: [makeCard('card:old-rule', 'Old Rule', 'SUPERSEDED_LEGACY_GUIDANCE', ts)],
    });
    const newPack = createPack({
      id: { slug: 'ops-guide', version: '2.0.0' },
      title: 'Ops Guide v2',
      intent: 'Current rules',
      audience: 'team',
      kind: 'generic',
      author: 'tc',
      supersedes: { slug: 'ops-guide', version: '1.0.0' },
      cards: [makeCard('card:new-rule', 'New Rule', 'CURRENT_APPROVED_GUIDANCE', ts)],
    });
    store.writePack(oldPack);
    store.writePack(newPack);

    writeFileSync(join(root, 'recipes.yaml'), `judge-prompt:
  prompt: "Decide next step for $ARGUMENTS"
`);
    const graphPath = join(root, 'prompt-graph.yaml');
    writeFileSync(graphPath, `graph_id: kgs-pack-prompt
version: 1
entry_node: judge
terminal_nodes: [done, failed]
nodes:
  - node_id: judge
    kind: prompt
    recipe: prompt:judge-prompt
    max_visits: 1
  - node_id: done
    kind: gate
    recipe: none
    max_visits: 1
  - node_id: failed
    kind: gate
    recipe: none
    max_visits: 1
edges:
  - { from: judge, on: outcome, map: { ok: done, fail: failed } }
`);

    let capturedPrompt = '';
    const state = await runGraph(graphPath, {
      runId: 'run-binding-store',
      input: 'release-check',
      quiet: true,
      deps: {
        root: join(root, 'state'),
        kgsPackBinding: createKgsStorePackBinding(store, {
          allowedPacks: ['pack:ops-guide@2.0.0'],
          nowMs: () => Date.parse(ts),
        }),
        callLLM: async (promptText) => {
          capturedPrompt = promptText;
          return JSON.stringify({ outcome: 'ok', summary: 'followed v2' });
        },
      },
    });

    expect(state.status).toBe('done');
    expect(capturedPrompt).toContain('pack:ops-guide@2.0.0#card:new-rule');
    expect(capturedPrompt).toContain('CURRENT_APPROVED_GUIDANCE');
    expect(capturedPrompt).not.toContain('SUPERSEDED_LEGACY_GUIDANCE');
    expect(capturedPrompt).not.toContain('card:old-rule');

    const persisted = readGraphRun('kgs-pack-prompt', 'run-binding-store', join(root, 'state'));
    expect(persisted.packBindings).toEqual([
      {
        nodeId: 'judge',
        visit: 1,
        at: ts,
        allowedPacks: ['pack:ops-guide@2.0.0'],
        selected: [
          { packId: 'pack:ops-guide@2.0.0', version: '2.0.0', cardId: 'card:new-rule', reason: 'allowed-pack-version' },
        ],
        excluded: [
          { packId: 'pack:ops-guide@1.0.0', version: '1.0.0', cardId: 'card:old-rule', reason: 'superseded-by:pack:ops-guide@2.0.0' },
        ],
        status: 'bound',
      },
    ]);
  } finally {
    store.close();
    cleanup();
  }
});

test('GRAPH-KGS-PACK-RUNNER-BINDING-FU: cap:llm-judge capability node receives identical kgsPacks context and durable receipt', async () => {
  const { root, cleanup } = makeTempWorkspace('kgs-runner-binding-cap-');
  try {
    const graphPath = join(root, 'cap-judge.yaml');
    writeFileSync(graphPath, `graph_id: kgs-pack-cap-judge
version: 1
entry_node: judge
terminal_nodes: [done, failed]
nodes:
  - node_id: judge
    kind: capability
    recipe: cap:llm-judge
    max_visits: 1
    input: {"question":"Proceed?","choices":["yes","no"],"provider":"jev"}
  - node_id: done
    kind: gate
    recipe: none
    max_visits: 1
  - node_id: failed
    kind: gate
    recipe: none
    max_visits: 1
edges:
  - { from: judge, on: outcome, map: { judged: done, handoff: failed } }
`);

    let capContext: KgsPackNodeContext | undefined;
    const state = await runGraph(graphPath, {
      runId: 'run-binding-cap',
      quiet: true,
      deps: {
        root: join(root, 'state'),
        kgsPackBinding: {
          allowedPacks: ['pack:review-rules@3.0.0'],
          nowMs: () => Date.parse('2026-12-01T00:00:00.000Z'),
          readPacks: () => [
            {
              packId: 'pack:review-rules@3.0.0',
              cards: [{ cardId: 'card:r3', title: 'R3', body: 'Check tests.' }],
            },
            {
              packId: 'pack:review-rules@2.0.0',
              stale: true,
              cards: [{ cardId: 'card:r2', title: 'R2', body: 'STALE_R2' }],
            },
          ],
        },
        capabilityProviders: {
          'llm-judge': (ctx) => {
            capContext = ctx.kgsPacks;
            return { ok: true, outcome: 'judged', result: { choice: 'yes', probability: 0.9 } };
          },
        },
      },
    });

    expect(state.status).toBe('done');
    expect(capContext?.selected).toEqual([
      { packId: 'pack:review-rules@3.0.0', version: '3.0.0', cardId: 'card:r3', reason: 'allowed-pack-version' },
    ]);
    expect(capContext?.excluded).toEqual([
      { packId: 'pack:review-rules@2.0.0', version: '2.0.0', cardId: 'card:r2', reason: 'stale-pack' },
    ]);
    expect(capContext?.cards.map(c => c.cardId)).toEqual(['card:r3']);

    const persisted = readGraphRun('kgs-pack-cap-judge', 'run-binding-cap', join(root, 'state'));
    expect(persisted.packBindings?.[0]?.selected).toEqual(capContext!.selected);
    expect(persisted.packBindings?.[0]?.excluded).toEqual(capContext!.excluded);
  } finally {
    cleanup();
  }
});
