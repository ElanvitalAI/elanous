// S3: real Guardian pulses, real act/outcome ledger, fake host and doors in the isolated universe.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileMemory } from '../../../judge-butler/memory.js';
import { GUARDIAN_DEMOTERS, GUARDIAN_ID, GUARDIAN_SUPERVISOR, type GuardianPorts, type GuardianView } from '../../../guardian-agent/body.js';
import { runResidentPulse, type PulseDeps } from '../../../guardian-agent/pulse.js';
import { parseWorldRowsPolicy, reflexStrikes } from '../../../kit/res-organs/world-rows.js';
import { appendAct, judgeActs, readActs } from '../../../kit/res-organs/world-rows-live.js';
import { calm } from '../../../kit/res-organs/world-scenes.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'WORLD-REFLEX-DEMOTE', title: 'Guardian reflex demotion lifecycle',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'guardian');
    const parsed = parseWorldRowsPolicy(readFileSync(join(import.meta.dir, '../../../../graphs/policies/guardian-world-rows.yaml'), 'utf8'), { hq: '/hq' });
    if (!parsed.policy) return simWorldFailure(JSON.stringify(parsed.errors), 'Policy unreadable');
    const policy = parsed.policy;
    const calls: string[] = []; const incidents: string[] = [];
    let health = 'ready'; let retired = false; let heldAt = -1;
    const start = Date.parse('2026-12-09T15:44:00Z');
    for (let pulse = 0; pulse < 60; pulse++) {
      const now = new Date(start + pulse * 300_000);
      const memory = fileMemory(root, { agent: GUARDIAN_ID, supervisor: GUARDIAN_SUPERVISOR, demoters: GUARDIAN_DEMOTERS });
      const view: GuardianView = { now, probes: [], procs: new Map(), registry: new Map(), ready: { total: 0, p0: 0 }, hands: [] };
      const ports: GuardianPorts = { memory, kill: () => ({ killed: [], skipped: [] }), writeRoute: () => {}, post: () => 1, audit: () => {} };
      const at = new Date(now.getTime() - 60_000).toISOString();
      const input = { ...calm(), nowMs: now.getTime(), hosts: retired ? [] : [{ host: 'spot-old', spot: true, hq: false, state: 'active', health, lastSeenAt: at, probed: true, leaseState: null, load1: 1, ncpu: 8, onboard: { at, ok: false, failed: ['ssh'] } }] };
      const deps: PulseDeps = {
        stateRoot: root, now, memory, clock: Date.now, probes: () => [], fuelSnapshot: () => null, credentials: () => [], scanSecrets: () => [], refreshFuel: () => {}, supervisors: () => [], post: () => 1, heavy: () => ({ view, ports, close: () => {} }), beat: () => {},
        world: () => ({ input, policy }),
        worldAct: (action, target) => { calls.push(`${action} ${target}`); if (action === 'host-quarantine') health = 'down'; if (action === 'spot-retire') retired = true; return { ok: true, line: 'fake door' }; },
        worldLedger: () => ({ append: row => { appendAct(root, row); }, judge: (still, after) => judgeActs(root, still, now.getTime(), after), outcomes: () => readActs(root, 4000).outcomes, acts: () => readActs(root, 4000).acts }),
        worldLearn: () => [], worldReflexes: () => new Set(['spot-onboard', 'spot-retire']),
      };
      const r = runResidentPulse(deps);
      incidents.push(...(r.elan?.world?.incidents ?? []).filter(x => x.startsWith('reflex-demoted:')));
      if (heldAt < 0 && (reflexStrikes(readActs(root, 4000).outcomes).get('spot-onboard:spot-old') ?? 0) >= 3) heldAt = calls.length;
    }
    const ledger = readActs(root, 4000);
    const acts = ledger.acts.filter(a => a.target === 'spot-old').map(a => a.action);
    const tries = acts.filter(a => a === 'spot-onboard').length;
    const summary = { tries, heldAt, callsAfterHeld: calls.slice(heldAt).filter(c => c === 'spot-onboard spot-old').length, acts, incidents, outcomes: ledger.outcomes.filter(o => o.action === 'spot-onboard').map(o => o.outcome) };
    ctx.recorder.event('guardian.s3', summary);
    if (policy.learn.demoteAfter !== 3 || policy.learn.retireAfter !== 6 || heldAt < 0 || tries < 1 || tries > 7 || summary.callsAfterHeld !== 0 || acts.filter(a => a === 'host-quarantine').length !== 1 || acts.filter(a => a === 'spot-retire').length !== 1 || acts.indexOf('host-quarantine') > acts.indexOf('spot-retire') || incidents.length !== 1 || summary.outcomes.includes('healed')) return simWorldFailure(JSON.stringify(summary), 'S3 lifecycle mismatch');
    return { ok: true };
  },
}];
