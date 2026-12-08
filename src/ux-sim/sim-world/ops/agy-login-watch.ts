// AGY-LOGIN-WATCH — An agy silent sign-in failure blocks only its host
import { appendFileSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { BrainDoor } from '../../../kit/brain-door/live.js';
import { probeHere, type ProbePorts } from '../../../kit/brain-door/probe.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'AGY-LOGIN-WATCH',
    title: "An agy silent sign-in failure blocks only its host",
    async run(ctx) {
      const ledgerPath = join(ctx.universeRoot, 'resource-ledger.jsonl');
      const now = Date.parse('2026-12-08T00:00:00Z');
      const door = new BrainDoor({ ledgerPath, now: () => now,
        gradeSteps: () => [], append: fact => appendFileSync(ledgerPath, `${JSON.stringify(fact)}\n`),
        buildFacts: () => ({ usage: [], caps: {}, defaultCapPct: 95, pace: {}, routerUses: {}, routerRoutes: {} }) });
      const policy = door.policy().policy;
      if (!policy) return { ok: false, diff: 'brain-door policy unavailable' };
      let error = 'agy: Silent sign-in failed';
      const ports: ProbePorts = {
        detect: async () => [{ provider: 'agy', available: true, agent: { cli: 'agy', loggedIn: null } }],
        ping: async () => error,
        pingModel: () => 'agy:synthetic',
      };
      const blocked = await probeHere(door, policy, 'sim-host-a', ports, { ping: true, nowMs: now });
      error = 'ACP handshake timeout (60000ms)';
      const timedOut = await probeHere(door, policy, 'sim-host-b', ports, { ping: true, nowMs: now });
      const a = door.status({ host: 'sim-host-a' }).find(r => r.provider === 'agy');
      const b = door.status({ host: 'sim-host-b' }).find(r => r.provider === 'agy');
      const persisted = readFileSync(ledgerPath, 'utf8');
      ctx.recorder.event('agy-login-watch', { blocked: a?.signedIn, timeout: b?.signedIn, ledger: persisted.includes('"signedIn":false') });
      if (blocked[0]?.signedIn !== false || a?.signedIn !== false || !a.hold ||
          timedOut[0]?.signedIn !== null || b?.signedIn !== null || !persisted.includes('"signedIn":false')) {
        return { ok: false, diff: 'Silent sign-in failure did not block only the failing host' };
      }
      return { ok: true };
    },
  },
];
