import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { countPrePatrolAntigens } from '../../../kit/immune/queue-patrol.js';
import { readRetiredBodyIds, runBodyLineageCycle } from '../../../kit/elan-stem/body-lineage-live.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const NOW = Date.parse('2026-12-23T14:40:00Z');
const MIN = 60_000;
const PR = 52001;
const RESET_STEPS = ['clean-worktree', 'revoke-credentials', 'release-actor'];

/** Runtime shape of the hsc bodies policy (loadBodyPolicy's contract), narrowed to the hand-tab kind the census maps. */
const POLICY = {
  owner: 'GUARDIAN',
  weights: { queue: 1, stale: 1, review: 1, must_fix: 1, antigens: 0 },
  immune_min: 1,
  immune_recipe: 'patrol-queue',
  general_recipe: 'general-help',
  idle_zero_minutes: 30,
  bodies: [{
    kind: 'hand-tab', owner: 'GUARDIAN', min: 1, max: 4, hosts: ['h1'], refuse_hosts: [] as string[],
    reuse_max: 40, reset: RESET_STEPS, warm: ['provision', 'seed'],
    residue: { orphan_minutes: 30, worktree: false, credentials: false },
  }],
};

const body = (id: string, over: Record<string, unknown>) => ({
  id, kind: 'hand-tab', host: 'h1', lineage: 'none',
  reuse_count: 0, contaminated: false, orphan_minutes: 0, worktree: false, credentials: false, ...over,
});

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-POST-LAND-CORE-51893-PROOF',
  title: 'Through the real pulse→HSC entrance: pre-patrol antigens drive an executed immune differentiation, retired corpses are never re-observed, and the reset port runs the real steps or fails closed to OP',
  async run(ctx) {
    const root = mkdtempSync(join(tmpdir(), 'sim-51893-'));
    const alerts: Array<{ to: string; body: string; key: string }> = [];
    const resetCalls3: string[] = [];
    try {
      // The antigen fixture: one un-treated lost car (its latest serve-done requeued it, no case yet) — the demand must
      // carry THIS cycle's antigen count, computed before any patrol runs (the landed #51893 read the previous cycle's q).
      mkdirSync(join(root, 'cases'), { recursive: true });
      mkdirSync(join(root, 'land-graph'), { recursive: true });
      const ledger = join(root, 'land-graph', 'train.jsonl');
      const queue = join(root, 'land-graph', 'train-queue');
      writeFileSync(ledger, JSON.stringify({ at: new Date(NOW - 10 * MIN).toISOString(), event: 'train.serve-done', cars: [PR], requeued: [PR] }) + '\n');
      writeFileSync(queue, `${PR}|seed\n`);
      const demand = (antigens: number) => ({ queue: 0, stale: 0, review: 0, must_fix: 0, antigens, zero_since: NOW });
      const patrol = { trainLedger: ledger, queueFile: queue, by: 'GUARDIAN' };

      const preAntigens = countPrePatrolAntigens({ stateRoot: root, now: new Date(NOW), trainLedger: ledger });

      // Cycle 1 — the reset port unwired (the landed world): the finished body fails closed (apoptosis + OP escalation,
      // never a synthetic success), the immune body differentiates on THIS cycle's antigens and its lineage is engraved
      // because the patrol recipe actually executed; the corpse lands in the persisted retire registry.
      const hsc1 = runBodyLineageCycle({
        stateRoot: root, now: new Date(NOW), supervisor: 'OP', policy: POLICY as never, demand: demand(preAntigens),
        observed: [
          body('b-zombie', { status: 'finished', reset: 'success' }),
          body('b-im', { status: 'idle', reset: 'success' }),
          body('b-done', { status: 'busy', reset: 'none' }),
        ] as never,
        queuePatrol: patrol,
        alert: (to, text, key) => { alerts.push({ to, body: text, key }); },
      });
      const corpse = hsc1.retired.find(r => r.id === 'b-zombie');
      const engraved = hsc1.bodies.find(b => b.id === 'b-im');

      // Cycle 2 — the repaired census: the same corpse is re-injected and MUST be dropped via the persisted retire
      // registry (readRetiredBodyIds — the filter pulse.ts runs before observing), never re-observed or reused.
      const retiredIds = readRetiredBodyIds(root);
      const reInjected = [
        body('b-zombie', { status: 'idle', reset: 'success' }),
        body('b-done', { status: 'idle', reset: 'success' }),
        body('b-im', { status: 'idle', reset: 'success' }),
      ].filter(w => !retiredIds.has(w.id));
      const hsc2 = runBodyLineageCycle({
        stateRoot: root, now: new Date(NOW + MIN), supervisor: 'OP', policy: POLICY as never, demand: demand(0),
        observed: reInjected as never, queuePatrol: patrol,
        alert: (to, text, key) => { alerts.push({ to, body: text, key }); },
      });

      // Cycle 3 — the port wired (the repaired pulse): the real steps execute on a finished warm body — reuse is earned,
      // never assumed; the corpse stays excluded by the fresh registry.
      const retiredIds3 = readRetiredBodyIds(root);
      const hsc3 = runBodyLineageCycle({
        stateRoot: root, now: new Date(NOW + 2 * MIN), supervisor: 'OP', policy: POLICY as never, demand: demand(0),
        observed: [
          body('b-warm', { status: 'finished', reset: 'success' }),
          body('b-done', { status: 'idle', reset: 'success' }),
        ].filter(w => !retiredIds3.has(w.id)) as never,
        resetStep: (b, step) => { resetCalls3.push(`${b.id}:${step}`); },
        queuePatrol: patrol,
        alert: (to, text, key) => { alerts.push({ to, body: text, key }); },
      });
      const warmed = hsc3.bodies.find(b => b.id === 'b-warm');

      ctx.recorder.event('post-land-51893-pinned', {
        preAntigens,
        c1: {
          differentiated: hsc1.differentiated.map(d => `${d.id}:${d.lineage}`),
          retired: hsc1.retired.map(r => `${r.id}:${r.reason}`),
          escalatedTo: hsc1.escalatedTo,
          corpseInRegistry: retiredIds.has('b-zombie'),
        },
        c2: { observedIds: reInjected.map(w => w.id), zombieAbsent: !hsc2.bodies.some(b => b.id === 'b-zombie') },
        c3: { resetSteps: resetCalls3, bWarm: warmed ? { status: warmed.status, reset: warmed.reset, reuse: warmed.reuse_count } : null },
      });

      const ok =
        preAntigens === 1 &&
        hsc1.differentiated.length === 1 && hsc1.differentiated[0]!.id === 'b-im' && hsc1.differentiated[0]!.lineage === 'immune' &&
        engraved?.lineage === 'immune' &&
        corpse?.reason === 'reset-failed' &&
        hsc1.escalatedTo.includes('OP') &&
        alerts.some(a => a.to === 'OP' && a.body.includes('b-zombie')) &&
        retiredIds.has('b-zombie') &&
        reInjected.length === 2 && !reInjected.some(w => w.id === 'b-zombie') &&
        !hsc2.bodies.some(b => b.id === 'b-zombie') &&
        !retiredIds3.has('b-warm') &&
        resetCalls3.join(',') === RESET_STEPS.map(s => `b-warm:${s}`).join(',') &&
        warmed?.status === 'idle' && warmed.reset === 'success' && warmed.reuse_count === 1;
      if (!ok) {
        return simWorldFailure(
          JSON.stringify({
            preAntigens,
            c1: { differentiated: hsc1.differentiated, retired: hsc1.retired, escalatedTo: hsc1.escalatedTo, engraved: engraved ?? null },
            corpseInRegistry: retiredIds.has('b-zombie'),
            c2observed: reInjected.map(w => w.id), c2bodies: hsc2.bodies.map(b => b.id),
            c3reset: resetCalls3, bWarm: warmed ?? null,
          }),
          'the repaired pulse→HSC entrance contract regressed (pre-patrol antigens, honest engraving, corpse re-injection, or the reset port)',
        );
      }
      return { ok: true };
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  },
}];
