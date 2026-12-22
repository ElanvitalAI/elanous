// Lifecycle setsid/double-fork/sync-busy/reaper/Windows/inherited-fd: N/A; no new process ownership.
import assert from 'node:assert/strict';
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createBody, liveDeps } from '../../../loop-agent/bodies/train-manager.js';
import { readLandTickSnapshot } from '../../../cli/land-graph-cli.js';
import { snapshotPath } from '../../../kit/gh-governor/open-pr-snapshot.js';
import { writeJsonAtomic } from '../../../kit/homeostasis/ledger.js';
import { loadCard } from '../../../loop-agent/card.js';
import { fileAgentMemory } from '../../../loop-agent/memory.js';
import { tickAgent } from '../../../loop-agent/runtime.js';
import { loadTickBudgetPolicy } from '../../../kit/loop-tick-budget/index.js';
import { managerTailBytes, liveManagerDoors } from '../../../land-graph/train/manager-act.js';
import { openMsgStore, defaultMsgStorePath } from '../../../msg/msg-store.js';
import type { SimWorldScenario, SimWorldScenarioContext } from '../types.js';

const epoch = Date.parse('2026-12-22T00:25:00Z');
const head = 'a'.repeat(40);
export async function boundedScene(ctx: SimWorldScenarioContext) {
  const root = ctx.universeRoot;
  const card = loadCard('train-manager');
  let clock = epoch;
  const budgetMs = loadTickBudgetPolicy(card.id).budgetMs;
  const prs = Array.from({ length: 180 }, (_, i) => ({ number: i + 1, head, base: 'main', draft: false,
    state: 'OPEN' as const, title: 'synthetic', author: 'fixture', files: ['src/shared.ts'] }));
  const openPrs = prs.map(p => ({ number: p.number, headRefOid: p.head, files: p.files.map(path => ({ path })) }));
  mkdirSync(join(root, 'land-graph'), { recursive: true });
  writeFileSync(join(root, 'land-graph/ledger.jsonl'), prs.map(p => JSON.stringify({
    at: new Date(epoch).toISOString(), event: 'refused', cls: 'no-receipt', pr: p.number, head, mode: 'live',
  })).join('\n'));
  const target = { root, slug: 'sim/project' };
  writeJsonAtomic(snapshotPath(root, target), { v: 1, fetchedAt: epoch, prs: openPrs });
  let fetches = 0;
  const cached = readLandTickSnapshot(root, {}, target, { cachedOnly: true, now: () => epoch,
    git: () => { fetches++; return { status: 1, stdout: '', stderr: 'slow network' }; } });
  assert.equal(cached.prs.length, 180); assert.equal(fetches, 0, 'shared snapshot needs no network round trip');
  const calls: string[] = [];
  const deps = liveDeps(root, card, { snapshot: () => ({ repo: root, prs, openPrs, complete: true, gitSnapshot: null }), now: () => clock,
    managerDoors: { execute: async t => { calls.push('act'); return t.id; }, escalate: () => 'fixture' } });
  deps.registerDevTaskGap = undefined; deps.trainStall = undefined; deps.sense = undefined;
  const record = () => JSON.parse(readFileSync(join(root, 'loop-agents/train-manager/last-tick.json'), 'utf8'));
  deps.mainRed = async () => {
    assert(record().lead.decision.decisions.length > 0, 'decision must precede slow network');
    assert(calls.includes('act'), 'real refusal planner must execute its door first');
    assert(Date.parse(record().at) - epoch < budgetMs, 'decision checkpoint inside wall');
    calls.push('main'); clock += budgetMs; return { measured: true };
  };
  deps.overlap = async () => { calls.push('overlap'); clock += budgetMs; return null; };
  const ports = { memory: fileAgentMemory(root, card.id, card.supervisor), post: () => null, beat: () => {}, llm: null };
  const tick = () => tickAgent(card, createBody({ stateRoot: root, card }, deps), ports, new Date(clock));
  await tick();
  assert.deepEqual(calls, ['act', 'main']);
  assert.deepEqual(record().lead.skipped, ['overlap']);
  assert.equal(record().lead.timings['main-verification'], budgetMs);
  await tick();
  assert.deepEqual(calls, ['act', 'main', 'overlap']);
  assert.equal(record().lead.overruns, 2);
  assert.equal(record().lead.slowest, 'overlap');
  assert.equal(record().lead.skipped[0], 'overlap');
  deps.overlap = async () => { calls.push('resumed-overlap'); return null; };
  await tick();
  assert.equal(calls.at(-1), 'resumed-overlap');
  assert.deepEqual(record().lead.skipped, ['main-verification']);
  ctx.recorder.event('lead.checkpoints', { calls, lead: record().lead });
}

export async function ledgerScene(ctx: SimWorldScenarioContext) {
  const root = ctx.universeRoot;
  mkdirSync(join(root, 'land-graph'), { recursive: true });
  const file = join(root, 'land-graph/ledger.jsonl');
  // Mission fixture: 60 MiB; stream fixture creation so it is not charged to the reader.
  const row = JSON.stringify({ event: 'refused', pr: 1, cls: 'no-receipt', at: new Date(epoch).toISOString(), padding: 'x'.repeat(900) }) + '\n';
  const chunk = row.repeat(1000);
  writeFileSync(file, '');
  for (let bytes = 0; bytes < 60 * 1024 * 1024; bytes += Buffer.byteLength(chunk)) appendFileSync(file, chunk);
  const before = process.memoryUsage().rss;
  const rows = liveDeps(root).readLedger()!;
  const delta = Math.max(0, process.memoryUsage().rss - before);
  assert(rows.length > 0);
  assert(rows.length <= Math.ceil(managerTailBytes(root) / Buffer.byteLength(row)), 'reader must read only the tail');
  // Acceptance bound for this 60 MiB fixture: <96 MiB incremental RSS, including parsed objects.
  assert(delta < 96 * 1024 * 1024, `reader RSS delta ${delta}`);
  ctx.recorder.event('lead.ledger-memory', { ledgerMiB: 60, tailBytes: managerTailBytes(root), rssDelta: delta, boundMiB: 96 });
}

export async function missingScene(ctx: SimWorldScenarioContext) {
  const root = ctx.universeRoot;
  const doors = liveManagerDoors(root, new Date(epoch), async pr => pr === 2 ? null : head);
  const act = { act: 'repair' as const, code: 'no-receipt', category: 'receipt', to: 'GATE-DESK', step: 0,
    count: 3, prs: 3, prIds: [1, 2, 3], hosts: [], reason: 'synthetic missing ref' };
  await assert.rejects(doors.execute({ act, id: 'missing', door: 're-pregate', owner: 'GATE-DESK', reason: act.code,
    count: 3, deadline: new Date(epoch).toISOString() }), /Unmeasured PR heads: 2/);
  const store = openMsgStore(defaultMsgStorePath(root));
  try {
    assert(store.findByProvenanceKey('missing:1'));
    assert.equal(store.findByProvenanceKey('missing:2'), null);
    assert(store.findByProvenanceKey('missing:3'), 'missing head must not stop the batch');
  } finally { store.close(); }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  { id: 'GOAL-LAND-LEAD-TICK-BOUNDED-PROOF', title: '180 PRs, slow network, checkpoint and resume after two overruns', run: async ctx => { await boundedScene(ctx); return { ok: true }; } },
  { id: 'LAND-LEAD-TICK-BOUNDED-LEDGER', title: 'Oversized ledger uses a bounded tail', run: async ctx => { await ledgerScene(ctx); return { ok: true }; } },
  { id: 'LAND-LEAD-TICK-BOUNDED-MISSING', title: 'Missing PR head does not stop other PRs', run: async ctx => { await missingScene(ctx); return { ok: true }; } },
];
