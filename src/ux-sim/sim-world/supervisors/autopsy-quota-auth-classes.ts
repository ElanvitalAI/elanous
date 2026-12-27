// AUTOPSY-QUOTA-AUTH-CLASSES — Autopsy retries quota/auth/turn failures off host & brain, closes already-on-main as next, and retries nothing-to-ship
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { ledgerPath, loadFleetConductorPolicy, nodeAutopsy, nodeRoute, readLedger, type ConductorPorts } from '../../../kit/fleet-conductor/graph-nodes.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'AUTOPSY-QUOTA-AUTH-CLASSES',
    title: 'Autopsy retries quota/auth/turn failures off host & brain, closes already-on-main as next, and retries nothing-to-ship',
    async run(ctx) {
      const dir = join(ctx.universeRoot, 'fleet-conductor');
      mkdirSync(dir, { recursive: true });
      const policy = loadFleetConductorPolicy();
      const start = '2026-12-25T05:00:00.000Z';
      const now = new Date('2026-12-25T05:05:00.000Z');
      const base = {
        version: '0.4.28', kind: 'implement', world: 'ops', priority: 'P1', done: 'd',
        route: 'goal' as const, why: '', attempts: 0, at: start, triedHosts: [] as string[],
        goal: 'Task: work\n\n## CONTRACT\n{}',
      };
      writeFileSync(ledgerPath({ dir }), JSON.stringify({
        pregates: {},
        batches: {
          b1: {
            id: 'b1', host: 'spot-1', goals: ['G-CAP', 'G-LIMIT', 'G-REFRESH', 'G-TURN', 'G-MAIN', 'G-NTS', 'G-HUMAN'],
            at: start, state: 'harvested', account: 'acct-1', brain: { route: 'codex', payer: 'codex', account: 'acct-1' },
          },
        },
        goals: {
          'G-CAP': { ...base, id: 'G-CAP', title: 'cap', status: 'autopsy', host: 'spot-1', batch: 'b1', summary: 'brain relay payer-at-cap' },
          'G-LIMIT': { ...base, id: 'G-LIMIT', title: 'limit', status: 'autopsy', host: 'spot-1', batch: 'b1', summary: 'codex answered a usage limit' },
          'G-REFRESH': { ...base, id: 'G-REFRESH', title: 'refresh', status: 'autopsy', host: 'spot-1', batch: 'b1', summary: 'codex token refresh 400' },
          'G-TURN': { ...base, id: 'G-TURN', title: 'turn', status: 'autopsy', host: 'spot-1', batch: 'b1', summary: 'codex turn failed (400)' },
          'G-MAIN': { ...base, id: 'G-MAIN', title: 'main', status: 'autopsy', host: 'spot-1', batch: 'b1', summary: 'already-on-main: deadbeef1234' },
          'G-NTS': { ...base, id: 'G-NTS', title: 'nts', status: 'autopsy', host: 'spot-1', batch: 'b1', summary: 'HQ relay mission: nothing to ship' },
          'G-HUMAN': { ...base, id: 'G-HUMAN', title: 'human', status: 'autopsy', host: 'spot-1', batch: 'b1', summary: 'terminal gate-failed (failed)' },
          'G-OLD-CARD': { ...base, id: 'G-OLD-CARD', title: 'old-main', status: 'carded', cls: 'already-on-main', summary: 'already-on-main: deadbeef1234' },
        },
      }));

      const ports = { mail: () => true, mainSubjectsRead: () => [] } as unknown as ConductorPorts;
      const deps = { dir, now, runId: 'sim-autopsy', policy, ports };
      nodeAutopsy(deps);
      nodeRoute(deps);
      const goals = readLedger(deps).goals;

      const retryCases = [
        ['G-CAP', 'brain-quota-exhausted'],
        ['G-LIMIT', 'brain-quota-exhausted'],
        ['G-REFRESH', 'brain-auth-refused'],
        ['G-TURN', 'brain-turn-failed'],
      ] as const;

      for (const [id, wantCls] of retryCases) {
        const g = goals[id];
        ctx.recorder.event('autopsy.retry', { id, cls: g?.cls, status: g?.status, triedHosts: g?.triedHosts, triedBrains: g?.triedBrains });
        if (g?.status !== 'verified' || g.cls !== wantCls || g.attempts !== 1 || !g.triedHosts.includes('spot-1') || !g.triedBrains?.includes('codex:acct-1')) {
          return simWorldFailure(JSON.stringify(g), `${id} retries off spot-1 and codex:acct-1 as ${wantCls}`);
        }
      }

      if (goals['G-MAIN']?.status !== 'failed' || goals['G-MAIN']?.cls !== 'already-on-main') {
        return simWorldFailure(JSON.stringify(goals['G-MAIN']), 'already-on-main closes as failed (next), not a card');
      }
      if (goals['G-OLD-CARD']?.status !== 'failed' || goals['G-OLD-CARD']?.cls !== 'already-on-main') {
        return simWorldFailure(JSON.stringify(goals['G-OLD-CARD']), 'carded already-on-main drops to failed (next)');
      }
      if (goals['G-NTS']?.status !== 'verified' || goals['G-NTS']?.cls !== 'relay-nothing-to-ship' || goals['G-NTS']?.attempts !== 1) {
        return simWorldFailure(JSON.stringify(goals['G-NTS']), 'HQ relay mission: nothing to ship retries as relay-nothing-to-ship');
      }
      if (goals['G-HUMAN']?.status !== 'card' || goals['G-HUMAN']?.cls !== 'gate-failed') {
        return simWorldFailure(JSON.stringify(goals['G-HUMAN']), 'gate-failed still routes to a human card');
      }

      ctx.recorder.event('simkit.metric', { tasks: 8, completed: 8, hints: 0, calls: 0 });
      return { ok: true };
    },
  },
];
