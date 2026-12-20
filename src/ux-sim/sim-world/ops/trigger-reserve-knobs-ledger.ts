import { mkdirSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { appendKnob, knobChange, knobPath, loadElanLedgerPolicy } from '../../../kit/elan-ledger/index.js';
import { classifyReserve, listLaunches, loadRunTimeoutPolicy } from '../../../loops/trigger-launch.js';
import { openTriggerRegistry, registerTrigger, tickTriggers, type TriggerTickDeps } from '../../../loops/trigger-registry.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'TRIGGER-RESERVE-KNOBS-LEDGER',
  title: 'Trigger admission reads GUARDIAN caps and reserve slots on each tick',
  async run(ctx) {
    const root = ctx.universeRoot;
    const stateRoot = join(root, 'state');
    mkdirSync(join(root, 'graphs/triggers'), { recursive: true });
    const ledgerPolicy = loadElanLedgerPolicy();
    const file = knobPath(stateRoot, 'GUARDIAN', ledgerPolicy);
    const policy = loadRunTimeoutPolicy();
    const db = openTriggerRegistry(stateRoot);
    let time = Date.parse('2026-12-18T00:00:00Z');
    let pid = 0;
    const now = () => new Date(time);
    const deps: TriggerTickDeps = {
      now, vars: { stateRoot, seatState: root },
      runGraph: async () => { throw new Error('Unexpected inline launch'); },
      postCard: async () => 'sim-card', scheduleAction: async () => {},
      launcher: { root, timeouts: policy, start: async () => ({ pid: ++pid, pidStartedAt: now().toISOString() }),
        alive: () => true, stop: () => 'sim-stop', load: () => ({ load1: 0, ncpu: 1 }) },
    };
    const set = (knob: string, from: number, to: number) => appendKnob(file, [knobChange({
      elan: 'GUARDIAN', knob, from, to, clamp: [-100, 10000], reason: 'Simulate a wider writer range',
      verify_at: '2026-12-19T00:00:00Z', revert_if: 'waiting > 0',
    }, [], now(), ledgerPolicy.knob.freezeTtlMin)]);
    const tick = async (graphId: string, register = true) => {
      const path = `graphs/triggers/${graphId}.yaml`;
      if (register) {
        writeFileSync(join(root, path), `graph_id: ${graphId}\n`);
        registerTrigger(db, { graphId, file: path, owner: 'SIM', cron: '* * * * *', timeZone: 'UTC',
          goal: { kind: 'file-mtime', path: '{stateRoot}/goal' }, goalDeadlineMin: 20,
          maxAttempts: 1, backoffSec: [30], cutoverAfter: 0, staleAfterMin: 30 }, { now: new Date(time - 60000) });
      }
      const events = await tickTriggers(db, deps, { only: graphId });
      ctx.recorder.event('tick', { graphId, events });
      time += 60000;
      return events.find(e => e.event === 'deferred')?.detail ?? events[0]?.event;
    };
    const slots = 'trigger.supervisor_reserve.slots';
    const candidate = 'latest-refresh';
    const cap = `trigger.per_graph.${candidate}`;
    const inspect = () => classifyReserve(policy, [{ graphId: candidate }], stateRoot);
    try {
      for (const id of ['admin-agent', 'brd-agent', 'dsp-agent', 'guardian', 'fleet-conductor', 'op-pulse',
        'op-ceo-tick', 'op-landing-auditor', 'supervisor-auditor-agent', 'train-manager-agent', 'judge-butler']) {
        if (await tick(id) !== 'launched') return { ok: false, diff: `Could not fill reserve with ${id}` };
      }
      const full = await tick('land-graph');
      set(slots, 11, 12);
      const twelfth = await tick('land-graph', false);
      const stillFull = await tick(candidate);
      set(cap, 600, 2100);
      const batch = await tick(candidate, false);
      const timeout = listLaunches(db).find(l => l.graphId === candidate)?.timeoutSec;
      set(slots, 12, 99);
      set(cap, 2100, -1);
      const clamped = inspect();
      renameSync(file, file + '.saved');
      mkdirSync(file); // EISDIR, distinct from an empty ledger
      const fallback = inspect();
      const observed = { full, twelfth, stillFull, batch, timeout, clamps: clamped.knobNotices, warnings: fallback.knobNotices };
      ctx.recorder.event('trigger-knobs', observed);
      const ok = full?.includes('11/11') && twelfth === 'launched' && stillFull?.includes('12/12') &&
        batch === 'launched' && timeout === 2100 && clamped.reserve?.slots === 14 && clamped.perGraph[candidate] === 300 &&
        clamped.knobNotices?.some(n => n.event === 'trigger-knob-clamped' && n.knob === slots && n.requested === 99 && n.effective === 14) &&
        clamped.knobNotices.some(n => n.event === 'trigger-knob-clamped' && n.knob === cap && n.requested === -1 && n.effective === 300) &&
        fallback.reserve?.slots === 11 && fallback.perGraph[candidate] === 600 &&
        fallback.knobNotices?.some(n => n.event === 'trigger-knob-read-failed' && n.level === 'warn');
      return ok ? { ok: true } : { ok: false, diff: JSON.stringify(observed) };
    } finally { db.close(); }
  },
}];
