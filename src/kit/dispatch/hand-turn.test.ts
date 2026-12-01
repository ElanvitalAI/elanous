// HAND-DSP-WIRE synthetic E4: shipped dispatch.yaml hand_turn axis → graph-runner `hand.turn` node →
// atomic SQLite instance claim, contention fencing, terminal transitions, and selection receipt.
import { afterEach, expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runGraph } from '../../graph-runner/runner.js';
import type { HandTurnTerminal } from '../../graph-runner/hand-turn.js';
import { loadDispatchPolicy } from './index.js';
import { HandInstanceClaimStore, registerDispatchHandTurn, type HandInstanceClaim } from './hand-turn.js';

const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

function makeGraphFixture(): { root: string; graphPath: string; store: HandInstanceClaimStore } {
  const root = mkdtempSync(join(tmpdir(), 'hand-dsp-wire-'));
  dirs.push(root);
  writeFileSync(join(root, 'recipes.yaml'), '{}\n');
  const graphPath = join(root, 'hand-dsp-graph.yaml');
  writeFileSync(graphPath, `graph_id: hand-dsp-wire-e4
version: 1
entry_node: hand
terminal_nodes: [done, failed]
nodes:
  - { node_id: hand, kind: agent, recipe: 'handler:hand-turn', max_visits: 1 }
  - { node_id: completed, kind: agent, recipe: 'handler:finish', max_visits: 1 }
  - { node_id: broken, kind: agent, recipe: 'handler:finish', max_visits: 1 }
  - { node_id: usage-limit, kind: agent, recipe: 'handler:finish', max_visits: 1 }
  - { node_id: unavailable, kind: gate, recipe: none, max_visits: 1 }
  - { node_id: done, kind: gate, recipe: none, max_visits: 1 }
  - { node_id: failed, kind: gate, recipe: none, max_visits: 1 }
edges:
  - { from: hand, on: outcome, map: { completed: completed, broken: broken, usage_limit: usage-limit, unavailable: failed, invalid: failed } }
  - { from: completed, on: outcome, map: { ok: done } }
  - { from: broken, on: outcome, map: { ok: done } }
  - { from: usage-limit, on: outcome, map: { ok: done } }
`);
  const store = new HandInstanceClaimStore(join(root, 'claims.sqlite'));
  return { root, graphPath, store };
}

test('shipped dispatch.yaml declares hand_turn axis with active worker kinds and external CLI runtimes', () => {
  const { policy, errors } = loadDispatchPolicy();
  expect(errors).toEqual([]);
  expect(policy?.handTurn).toEqual({
    handler: 'hand-turn',
    capability: 'hand.turn',
    workerKinds: ['claude-hand', 'hand-tab', 'remote-hand'],
    externalCliRuntimes: ['claude-code', 'codex', 'agy'],
    claimTtlSec: 900,
  });
});

test('E4: synthetic cells route through dispatch.yaml → hand.turn graph node → atomic instance selection receipt', async () => {
  const { policy } = loadDispatchPolicy();
  const { root, graphPath, store } = makeGraphFixture();
  try {
    store.registerInstance({ instanceId: 'SIM-CLAUDE-1', workerKind: 'claude-hand', runtime: 'claude-code', host: 'sim-local' });
    store.registerInstance({ instanceId: 'SIM-TAB-1', workerKind: 'hand-tab', runtime: 'eln', host: 'sim-local' });
    store.registerInstance({ instanceId: 'SIM-REMOTE-1', workerKind: 'remote-hand', runtime: 'agy', host: 'sim-remote' });

    const seenClaims: HandInstanceClaim[] = [];
    const handlers = registerDispatchHandTurn(
      { finish: async () => ({ ok: true, outcome: 'ok' }) },
      {
        policy: policy!,
        claudeDispatchKinds: ['code'],
        claimStore: store,
        execute: async (claim) => {
          seenClaims.push(claim);
          return { status: 'completed', disposition: 'reusable' };
        },
      },
    );

    // 1) Hard code cell selects claude-hand instance via dispatch.yaml route.tiers.hard + mix weights
    const hardRun = await runGraph(graphPath, {
      input: { cell: { id: 'SIM-ELS-SERVER', paths: ['src/els/server.ts'], dispatchKind: 'code' } },
      deps: { root, inProcessHandlers: handlers },
    });
    expect(hardRun.status).toBe('done');
    expect(hardRun.path).toEqual(['hand', 'completed', 'done']);
    expect(seenClaims[0]).toMatchObject({ instanceId: 'SIM-CLAUDE-1', workerKind: 'claude-hand', tier: 'hard', fenceToken: 1 });

    // 2) Easy docs cell selects hand-tab (never claude-hand) and writes its selection receipt
    const easyRun = await runGraph(graphPath, {
      input: { cell: { id: 'SIM-DOCS-FIX', paths: ['docs/a.md'], dispatchKind: 'docs' } },
      deps: { root, inProcessHandlers: handlers },
    });
    expect(easyRun.status).toBe('done');
    expect(seenClaims[1]).toMatchObject({ instanceId: 'SIM-TAB-1', workerKind: 'hand-tab', tier: 'easy', fenceToken: 1 });

    // Receipts persisted in SQLite with exact selection + terminal outcome
    const receipts = store.listReceipts();
    expect(receipts.map(r => [r.cellId, r.instanceId, r.workerKind, r.outcome, r.terminalStatus, r.fenceToken])).toEqual([
      ['SIM-ELS-SERVER', 'SIM-CLAUDE-1', 'claude-hand', 'completed', 'completed', 1],
      ['SIM-DOCS-FIX', 'SIM-TAB-1', 'hand-tab', 'completed', 'completed', 1],
    ]);
    // Both reusable instances returned cleanly to idle
    expect(store.getInstance('SIM-CLAUDE-1')?.state).toBe('idle');
    expect(store.getInstance('SIM-TAB-1')?.state).toBe('idle');
  } finally { store.close(); }
});

test('E4: atomic SQLite contention yields exactly 1 winner; broken, usage_limit cooldown, and thrown execution fail closed', async () => {
  const { policy } = loadDispatchPolicy();
  const { root, graphPath, store } = makeGraphFixture();
  try {
    store.registerInstance({ instanceId: 'SIM-ONLY-1', workerKind: 'hand-tab', runtime: 'codex', host: 'sim-local' });
    const cell = { id: 'SIM-CONTEND', paths: ['docs/x.md'] };

    // 1) 8 contenders race for the single instance → exactly 1 wins, 7 unavailable
    const contenders = Array.from({ length: 8 }, (_, idx) =>
      store.claim({ runId: `run-${idx}`, nodeId: 'hand', cell, policy: policy!, claudeDispatchKinds: ['code'] }),
    );
    const winners = contenders.filter(c => c.ok);
    const losers = contenders.filter(c => !c.ok);
    expect(winners).toHaveLength(1);
    expect(losers).toHaveLength(7);
    const firstWin = winners[0] as { ok: true; claim: HandInstanceClaim };
    expect(firstWin.claim.fenceToken).toBe(1);
    // Complete first claim so instance returns to idle (fence increments to 2 on next claim)
    store.recordOutcome({ claim: firstWin.claim, outcome: 'completed', terminal: { status: 'completed', disposition: 'reusable' } });

    // 2) usage_limit puts instance in cooldown until resetAt; unavailable before resetAt, claimable after resetAt
    let clock = new Date('2026-12-01T00:00:00Z');
    const resetAt = '2026-12-01T00:30:00Z';
    const nextTerminal: HandTurnTerminal[] = [
      { status: 'failed', disposition: 'broken', failure: { class: 'usage_limit', resetAt } },
      { status: 'failed', disposition: 'broken', failure: { class: 'crash' } },
    ];
    let execCount = 0;
    const handlers = registerDispatchHandTurn(
      { finish: async () => ({ ok: true, outcome: 'ok' }) },
      {
        policy: policy!,
        claudeDispatchKinds: ['code'],
        claimStore: store,
        now: () => clock,
        execute: async () => {
          execCount++;
          const next = nextTerminal.shift();
          if (!next) throw new Error('unknown side effect');
          return next;
        },
      },
    );

    const limitRun = await runGraph(graphPath, { input: { cell }, deps: { root, inProcessHandlers: handlers } });
    expect(limitRun.path).toEqual(['hand', 'usage-limit', 'done']);
    expect(store.getInstance('SIM-ONLY-1')?.state).toBe('cooldown');

    // Before resetAt → unavailable, execute NOT called
    clock = new Date('2026-12-01T00:15:00Z');
    const blockedRun = await runGraph(graphPath, { input: { cell }, deps: { root, inProcessHandlers: handlers } });
    expect(blockedRun.path).toEqual(['hand', 'failed']);
    expect(execCount).toBe(1);

    // After resetAt → cooldown lifts, crash marks instance broken
    clock = new Date('2026-12-01T00:31:00Z');
    const brokenRun = await runGraph(graphPath, { input: { cell }, deps: { root, inProcessHandlers: handlers } });
    expect(brokenRun.path).toEqual(['hand', 'broken', 'done']);
    expect(store.getInstance('SIM-ONLY-1')?.state).toBe('broken');
    expect(execCount).toBe(2);

    // 3) Thrown execution on a fresh instance fails closed (claim stays reserved, NOT returned to idle)
    store.registerInstance({ instanceId: 'SIM-THROW-1', workerKind: 'hand-tab', runtime: 'eln', host: 'sim-local' });
    const throwRun = await runGraph(graphPath, { input: { cell }, deps: { root, inProcessHandlers: handlers } });
    expect(throwRun.path).toEqual(['hand', 'failed']);
    expect(store.getInstance('SIM-THROW-1')?.state).toBe('claimed');
    expect(execCount).toBe(3);

    // 4) Unregistered handler fails closed without running
    await expect(runGraph(graphPath, { input: { cell }, deps: { root, inProcessHandlers: {} } })).rejects.toThrow('unknown in-process handler');
  } finally { store.close(); }
});
