// HARVEST-SETTLED-KEYED-BY-HEAD — the settled marker of an unread PR remembered the PR number only, so a new attempt that
// reported another head was skipped forever: one failed HQ view sealed the new head away (12-23, #51479).
// Fake device = the fleet's ledger with one failed goal whose summary names PR 12345 at head A, and a prView that answers
// OPEN at head B or fails to answer. Real code = runConductorNode('harvest') with its unreadPrSettled marker and
// reclaimUnreadPrs ⊕ the real fleet-conductor.yaml.
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { readLedger, runConductorNode, type ConductorPorts } from '../../../kit/fleet-conductor/graph-nodes.js';
import { goal, world } from './fleet-place-in-two-minutes.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'HARVEST-SETTLED-KEYED-BY-HEAD',
  title: 'a settled unread-PR marker is keyed by pr and head, so a new attempt at another head is asked again and reclaimed even after one failed HQ view',
  async run(ctx) {
    const fail = (why: string, x?: unknown) => simWorldFailure(x === undefined ? why : `${why} · ${JSON.stringify(x).slice(0, 500)}`);
    const A = 'a'.repeat(40), B = 'b'.repeat(40), PR = 12345, id = 'G-SETTLE';
    const summary = (head: string) => `mission PR/head could not be verified: CHILD_RESULT ${id} pr=${PR} head=${head}`;
    let mode: 'b' | 'unread' = 'b';
    let reads = 0;
    const readCount = (): number => reads;
    const openB = { state: 'OPEN', isDraft: false, head: B, labels: [] as string[] };
    const g = { ...goal(id, 'failed'), summary: summary(A) };
    const w = world(ctx.universeRoot, 'c1', { goals: [g], batches: [] });
    Object.assign(w.d('wire').ports as { -readonly [K in keyof ConductorPorts]: ConductorPorts[K] }, {
      prView: () => { reads++; return mode === 'unread' ? null : openB; },
    });
    const settled = () => readLedger({ dir: w.dir }).goals[id]!.unreadPrSettled;
    const change = (to: Record<string, unknown>) => { const l = readLedger({ dir: w.dir }); Object.assign(l.goals[id]!, to); writeFileSync(join(w.dir, 'ledger.json'), JSON.stringify(l)); };

    // A · head A cannot be read and the PR now stands at another head: the goal is settled once for A
    await runConductorNode('harvest', w.d('a1'));
    if (settled() !== `${PR}@${A}` || reads !== 1) return fail('head A was not settled by one read', { settled: settled(), reads });

    // B · the same head A is not asked again on later checks
    await runConductorNode('harvest', w.d('a2'));
    if (reads !== 1) return fail('a settled head was asked again', { reads });

    // C · a new attempt reports head B and the HQ view fails once: B is not settled, and stays askable
    change({ summary: summary(B) });
    mode = 'unread';
    await runConductorNode('harvest', w.d('b1'));
    const mid = readLedger({ dir: w.dir }).goals[id]!;
    if (readCount() !== 2 || mid.unreadPrSettled !== `${PR}@${A}` || mid.pr !== undefined) return fail('a failed HQ view settled or hid the new head', { reads, settled: mid.unreadPrSettled, pr: mid.pr });

    // D · the view recovers and B stands: the next check reclaims B for its pregate
    mode = 'b';
    await runConductorNode('harvest', w.d('b2'));
    const end = readLedger({ dir: w.dir }).goals[id]!;
    const ev = w.events('unread-pr-reclaimed');
    if (readCount() !== 3 || end.pr !== PR) return fail('the next check did not reclaim the new head', { reads, pr: end.pr });
    if (ev.length !== 1 || ev[0]!.pr !== PR || ev[0]!.head !== B || ev[0]!.cell !== id) return fail('the reclaim was not told', ev);
    ctx.recorder.event('unread-pr-reclaimed', { settled: `${PR}@${A}`, reclaimed: `${PR}@${B}`, reads });
    return { ok: true };
  },
}];
