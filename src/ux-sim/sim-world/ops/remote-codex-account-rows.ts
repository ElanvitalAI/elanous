import { appendFileSync } from 'node:fs';
import { join } from 'node:path';
import { BrainDoor, liveLeaseAccount } from '../../../kit/brain-door/live.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'REMOTE-CODEX-ACCOUNT-ROWS',
    title: 'Remote Codex reviews use the newest live lease for host-wide sign-in',
    async run(ctx) {
      const now = Date.parse('2026-12-09T12:30:00Z');
      const ledgerPath = join(ctx.universeRoot, 'resource-ledger.jsonl');
      const lease = (account: string, age: number, host = 'msb1') => ({
        provider: 'codex', account, target: { kind: 'host', host }, issuedAt: now - age, expiresAt: now + 60_000,
      });
      const third = lease('third', 3000);
      const revoked = { ...lease('team', 2000), revokedAt: now - 500 };
      const expired = { ...lease('team', 1000), expiresAt: now };
      let leases: Parameters<typeof liveLeaseAccount>[0] = [];
      const door = new BrainDoor({
        ledgerPath, now: () => now, gradeSteps: () => [],
        append: fact => appendFileSync(ledgerPath, JSON.stringify(fact) + '\n'),
        leasedAccount: (host, provider, at) => liveLeaseAccount(leases, host, provider, at),
        buildFacts: () => ({
          usage: ['default', 'team', 'third'].map(account => ({
            provider: 'codex', account, status: 'ok', usedPercent: 25, resetsAt: now + 60_000,
          })),
          caps: {}, defaultCapPct: 95, pace: {}, routerUses: {}, routerRoutes: {},
        }),
      });

      // Keep the same sign-in facts while the lease ledger changes.
      door.signin('msb1', 'codex', true, 'probe');
      door.signin('minim5', 'codex', true, 'probe', 'team');
      const rows = door.status();
      const cases = [
        ['newest live', 'msb1', [lease('team', 4000), third, revoked, expired], 'third'],
        ['revoked', 'msb1', [revoked], 'default'],
        ['expired', 'msb1', [expired], 'default'],
        ['explicit account', 'minim5', [lease('third', 1000, 'minim5')], 'team'],
      ] as const;
      for (const [name, host, records, expected] of cases) {
        leases = records;
        const choice = door.forHostRoute(host, 'terra', rows);
        const actual = choice.ok ? choice.account : choice.refused;
        ctx.recorder.event('terra.review', { name, host, expected, actual });
        if (!choice.ok || actual !== expected) return simWorldFailure(`${name}: expected ${expected}, got ${actual}`);
      }
      ctx.recorder.event('simkit.metric', { checks: cases.length });
      return { ok: true };
    },
  },
];
