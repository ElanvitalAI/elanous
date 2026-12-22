import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createSubagentFleetDriver, type SubagentPort, type SubagentRun } from '../../../worker/fleet-subagent.js';
import { loadWorkerFleetPolicy } from '../../../worker/fleet.js';
import { writeCheckpoint, type SubagentCheckpoint } from '../../../worker/subagent-checkpoint.js';
import type { RelayRisk } from '../../../worker/subagent-relay.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const cases = ['context', 'host', 'quota', 'storm', 'corrupt', 'park-failure', 'concurrent'] as const;
export async function relayScene(root: string, kind: typeof cases[number]) {
  const cell = 'RELAY-CELL', events: string[] = [], completions: unknown[] = [];
  const runners = new Map<string, (r: { ok: boolean; text: string }) => void>();
  const watches = new Map<string, (r: RelayRisk) => Promise<void>>();
  let active = '', serial = 0, restored: SubagentCheckpoint | undefined;
  let brain = 'brain-a', host = 'host-a'; // Synthetic world facts, never deployment defaults.
  const spawn = (): SubagentRun => {
    active = `leg-${++serial}`; events.push('start:' + active);
    return { id: active, done: new Promise(resolve => { runners.set(active, resolve); }) };
  };
  const baton: SubagentCheckpoint = { schema: 'subagent-checkpoint@1', cell, goal: 'Finish the existing cell',
    acceptance: ['one GREEN result'], definition: '{"name":"sim"}', base: 'synthetic-base', workspace: root, branch: 'OP/sim-cell', savedAt: 60_000,
    plan: { done: ['implement'], remaining: ['test'] }, decisions: [{ decision: 'keep branch', why: 'one PR' }],
    files: ['work.ts'], snapshot: { patch: '+ current work' }, tests: [{ file: 'work.test.ts', status: 'RED' }],
    questions: [], history: [{ brain, body: host }] };
  const old = join(root, 'last.json');
  writeCheckpoint(old, { ...baton, savedAt: 0, plan: { done: ['design'], remaining: ['implement', 'test'] }, snapshot: { patch: '+ checkpoint work' } });
  if (kind === 'corrupt') {
    const w95 = JSON.parse(readFileSync(old, 'utf8')); w95.conversation = '1. design';
    writeFileSync(old, JSON.stringify(w95)); // Unextended W95 checkpoint, not a relay-only fallback.
  }
  const receiptPath = join(root, 'subagent-relay', 'cell-' + cell, 'receipt.json');
  const port: SubagentPort = { spawn, steer: id => id,
    abort(id) { events.push('reap:' + id); runners.get(id)?.({ ok: false, text: 'parked' }); return true; },
    relay: { root, now: () => 120_000,
      watch(id, f) { watches.set(id, f); return () => { watches.delete(id); }; },
      async freeze(id) { events.push('freeze:' + id); },
      async capture() { return baton; }, lastCheckpoint: () => old,
      async park(id) {
        const stored = JSON.parse(readFileSync(join(root, 'subagent-relay', 'cell-' + cell, 'baton.json'), 'utf8'));
        if (stored.done[0] !== 'implement') throw Error('Baton not durable before park');
        if (kind === 'park-failure') throw Error('synthetic park refusal');
        if (kind === 'corrupt') writeFileSync(join(root, 'subagent-relay', 'cell-' + cell, 'baton.json'), '{broken');
        port.abort(id);
      },
      async restore(b) { restored = b; events.push('restore'); },
      start(b, reason) {
        if (b.cell !== cell || b.branch !== 'OP/sim-cell' || !events.at(-2)?.startsWith('reap:')) throw Error('Unfenced start');
        if (reason.startsWith('host:')) host = 'host-b';
        if (reason === 'quota_used_pct') brain = 'brain-b';
        return spawn();
      },
      escalate() { events.push('escalate'); return spawn(); },
    },
  };
  const policy = loadWorkerFleetPolicy(), driver = createSubagentFleetDriver(port), p = policy.drivers.subagent!;
  const handle = await driver.spawn({ goal: baton.goal, cellId: cell, owner: 'OP' }, p, e => completions.push(e), policy);
  if (kind === 'concurrent') {
    let refused = false;
    try { await driver.spawn({ goal: baton.goal, cellId: cell, owner: 'OP' }, p, e => completions.push(e), policy); }
    catch { refused = true; }
    if (!refused || serial !== 1) throw Error('Concurrent cell runner escaped lease');
  }
  const risk: RelayRisk = kind === 'host' ? { host: 'interrupt' } : kind === 'quota' ? { quota_used_pct: 95 } : { context_pct: 85 };
  const count = kind === 'storm' ? 3 : 1;
  for (let i = 0; i < count; i++) {
    const f = watches.get(active);
    if (!f) throw Error('Live fleet driver did not subscribe to relay risk');
    await f(risk);
    await f(risk); // A queued risk event from the retired leg must not relay its replacement.
  }
  if (kind !== 'park-failure') {
    if (await driver.steer!(handle.ref, 'continue') !== active) throw Error('Steer reached the old leg');
    runners.get(active)!({ ok: true, text: 'GREEN existing PR' });
  }
  // Completion has two promise continuations, no wall-clock assertions.
  for (let i = 0; i < 6; i++) await Promise.resolve();
  const out = await driver.collect(handle.ref, p, 'done');
  const receipt = JSON.parse(readFileSync(receiptPath, 'utf8'));
  if (completions.length !== 1 || out.result?.ok !== (kind !== 'park-failure')) throw Error('Expected exactly one terminal result');
  if (kind === 'park-failure') { if (serial !== 1) throw Error('Started after failed park'); }
  else {
    if (serial !== count + 1 || restored?.plan.done[0] !== (kind === 'corrupt' ? 'design' : 'implement')) throw Error('Continuation lost');
    if (receipt.relayCount !== count || receipt.legs[0].lostMinutes !== (kind === 'corrupt' ? 2 : 1)) throw Error('Receipt mismatch');
    if ((kind === 'host' && host !== 'host-b') || (kind === 'quota' && brain !== 'brain-b')) throw Error('Placement not changed');
    if ((kind === 'storm') !== events.includes('escalate')) throw Error('Storm guard mismatch');
  }
  let replayRefused = false;
  try { await driver.spawn({ goal: baton.goal, cellId: cell, owner: 'OP' }, p, () => {}, policy); }
  catch { replayRefused = true; }
  if (!replayRefused) throw Error('Completed receipt replayed');
  return { events, receipt, result: out.result };
}
export const simWorldScenarios: readonly SimWorldScenario[] = cases.map(kind => ({
  id: kind === 'context' ? 'GOAL-SUBAGENT-RELAY-BATON-PROOF' : `SUBAGENT-RELAY-${kind}`,
  title: `Subagent relay: ${kind}`,
  async run(ctx) {
    try { ctx.recorder.event('subagent.relay', await relayScene(ctx.universeRoot, kind)); return { ok: true }; }
    catch (e) { return simWorldFailure(String(e)); }
  },
}));
