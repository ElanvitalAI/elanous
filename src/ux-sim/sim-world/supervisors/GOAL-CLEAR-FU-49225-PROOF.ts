// CLEAR-FU-49225 (#49225): a tick that throws on one graph is recorded on that graph and does not
// stop the rest. Re-placed after a failed capsule (E1). The fleet conductor harvests this cell
// while its PR is open (U1) — the scene is the harvest proof, not a live fleet measurement.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Database } from 'bun:sqlite';
import { openTriggerRegistry, registerTrigger, tickTriggers, type TickEvent, type TriggerDecl, type TriggerTickDeps } from '../../../loops/trigger-registry.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const NOW = new Date('2026-12-23T01:00:00.000Z');
const BAD_GRAPH = 'bad';
const GOOD_GRAPH = 'good';

function decl(graphId: string): TriggerDecl {
  return {
    graphId, file: `graphs/triggers/${graphId}.yaml`, owner: 'OP', cron: '0 * * * *',
    goal: { kind: 'ledger-line', path: '{stateRoot}/loops/proof/none.jsonl', contains: 'never' },
    goalDeadlineMin: 30, maxAttempts: 1, backoffSec: [60], cutoverAfter: 0, staleAfterMin: 120, scope: 'host',
  };
}

function deps(root: string, runGraph: TriggerTickDeps['runGraph']): TriggerTickDeps {
  return {
    now: () => NOW,
    runGraph,
    postCard: async () => 'card-proof',
    scheduleAction: async () => {},
    vars: { seatState: join(root, 'seat'), stateRoot: root },
  };
}

async function tick(root: string, runGraph: TriggerTickDeps['runGraph']): Promise<{ events: TickEvent[]; threw: string | null }> {
  mkdirSync(root, { recursive: true });
  const db = openTriggerRegistry(root);
  try {
    for (const id of [BAD_GRAPH, GOOD_GRAPH]) registerTrigger(db, decl(id), { now: NOW });
    const events = await tickTriggers(db, deps(root, runGraph));
    return { events, threw: null };
  } catch (error) {
    return { events: [], threw: error instanceof Error ? error.message : String(error) };
  } finally { db.close(); }
}

/** C1: one graph throws; the other still fires. The tick itself does not throw. */
async function runCore(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const root = join(ctx.universeRoot, 'clear-fu');
  const seen: string[] = [];
  const { events, threw } = await tick(root, async (row) => {
    seen.push(row.graphId);
    if (row.graphId === BAD_GRAPH) throw new Error('CLEAR-FU-49225 one graph failed');
    return { status: 'done', runId: 'run-good' };
  });
  const fired = events.filter(e => e.event === 'fired').map(e => e.graphId);
  const bad = events.find(e => e.graphId === BAD_GRAPH && (e.event === 'exception' || e.event === 'retry-scheduled' || e.event === 'retry-write-error'));
  ctx.recorder.event('clear-fu.tick', { seen, fired, threw, bad: bad?.event ?? null });
  if (threw) return { ok: false, diff: `tick threw: ${threw}`, reason: 'one graph ended the tick' };
  if (!seen.includes(BAD_GRAPH) || !seen.includes(GOOD_GRAPH)) return { ok: false, diff: `ran ${seen.join(',')}`, reason: 'both graphs were not walked' };
  if (!fired.includes(GOOD_GRAPH)) return { ok: false, diff: `fired ${fired.join(',') || 'none'}`, reason: 'the other graph did not fire' };
  if (!bad) return { ok: false, diff: events.map(e => `${e.graphId}:${e.event}`).join(' '), reason: 'the failed graph was not recorded' };
  return { ok: true };
}

/** E1: the same finding is placed again after the first capsule failed — a second tick still isolates the one failure. */
async function runAgain(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const root = join(ctx.universeRoot, 'clear-fu-again');
  const first = await tick(root, async () => { throw new Error('first capsule failed'); });
  const second = await tick(join(ctx.universeRoot, 'clear-fu-again-2'), async (row) => {
    if (row.graphId === BAD_GRAPH) throw new Error('placed again');
    return { status: 'done', runId: 'run-again' };
  });
  ctx.recorder.event('clear-fu.again', { firstThrew: first.threw, secondThrew: second.threw, fired: second.events.filter(e => e.event === 'fired').map(e => e.graphId) });
  if (first.threw || second.threw) return { ok: false, diff: `first=${first.threw} second=${second.threw}`, reason: 'a re-placed tick still threw' };
  if (!second.events.some(e => e.graphId === GOOD_GRAPH && e.event === 'fired')) return { ok: false, diff: 'second tick did not fire the healthy graph', reason: 're-place did not continue' };
  return { ok: true };
}

/**
 * U1: harvest with the PR open. This universe records the tick result the conductor harvests.
 * It does not call the live fleet (that measurement is not imitated).
 */
async function runHarvest(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const root = join(ctx.universeRoot, 'clear-fu-harvest');
  const { events, threw } = await tick(root, async (row) => row.graphId === BAD_GRAPH
    ? Promise.reject(new Error('harvest row'))
    : { status: 'done', runId: 'run-harvest' });
  const receipt = { cell: 'CLEAR-FU-49225', pr: 'open', threw, events: events.map(e => ({ graphId: e.graphId, event: e.event })) };
  writeFileSync(join(root, 'harvest.json'), JSON.stringify(receipt));
  ctx.recorder.event('clear-fu.harvest', receipt);
  const good = events.some(e => e.graphId === GOOD_GRAPH && e.event === 'fired');
  if (threw || !good) return { ok: false, diff: JSON.stringify(receipt), reason: 'harvest tick did not keep the other graph' };
  return { ok: true };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  { id: 'GOAL-CLEAR-FU-49225-PROOF', title: 'One graph failure is recorded and the rest of the tick continues', run: runCore },
  { id: 'CLEAR-FU-49225-PLACED-AGAIN', title: 'CLEAR-FU-49225 placed again after its first capsule failed', run: runAgain },
  { id: 'CLEAR-FU-49225-HARVEST-PR-OPEN', title: 'Fleet conductor harvests CLEAR-FU-49225 with its PR open', run: runHarvest },
];

export function _proofDb(root: string): Database { return openTriggerRegistry(root); }
