import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runResidentPulse, type PulseDeps } from '../../../guardian-agent/pulse.js';
import { fileMemory } from '../../../judge-butler/memory.js';
import { calm, SCENES } from '../../../kit/res-organs/world-scenes.js';
import { runDoor, type ActRow } from '../../../kit/res-organs/world-rows.js';
import { loadWorldRowsPolicy } from '../../../kit/res-organs/world-rows-live.js';
import { accountReceipt } from '../../../kit/immune/account-patrol.js';
import { readVaccineEvents } from '../../../kit/immune/vaccine.js';
import type { CaseTreatmentEvent } from '../../../kit/immune/memory-ledger.js';

test('IMMUNE-HEALER-ACCOUNT-EXHAUSTED — doctor.account-exhausted at the resident pulse', () => {
  const policy = loadWorldRowsPolicy();
  const event = readVaccineEvents().find(e => e.signature.antigen === 'llm-account-exhausted')!;
  const world = SCENES.find(s => s.id === 'G4-host-account-spent')!.inject(calm());
  if (!('leases' in world.accounts)) throw new Error('Missing injection');
  const accounts = world.accounts;
  const lease = accounts.leases[0]!;
  const alternate = accounts.usage.find(u => u.account !== lease.account)!;
  for (const fail of [false, true]) {
    const root = mkdtempSync(join(tmpdir(), 'immune-fuel-'));
    try {
      const now = new Date(event.at);
      const memory = fileMemory(root, { agent: 'guardian', supervisor: 'OP', demoters: new Set(['OP']) });
      memory.setLevel('L1', 'OP', 'Fuel simulation', now);
      const events: CaseTreatmentEvent[] = [event];
      const acts: ActRow[] = [];
      const posts: string[] = [];
      const calls: string[][] = [];
      const input = { ...world, nowMs: +now, accounts: { ...accounts, usageAt: now.toISOString(),
        leases: [{ ...lease, expiresAt: new Date(+now + 86_400_000).toISOString() }] } };
      const deps: PulseDeps = {
        stateRoot: root, now, memory, probes: () => [], fuelSnapshot: () => null, refreshFuel() {},
        credentials: () => [], scanSecrets: () => [], supervisors: () => [], beat() {},
        post: (_key, to, body) => posts.push(`${to} ${body}`), heavy: () => { throw new Error('Unexpected heavy view'); },
        treatmentEvents: () => events, world: () => ({ input, policy }),
        worldLedger: () => ({ acts: () => acts, append: row => { acts.push(row); }, judge: () => [] }),
        worldAct: (action, target, why, replacement) => {
          if (!replacement) throw new Error('Expected immediate replacement');
          const r = runDoor(policy.doors[action]!, { target, why, ...replacement }, policy.forbidArgv, argv => {
            calls.push([...argv]);
            return { status: fail ? 1 : 0, out: '' };
          });
          acts.push(accountReceipt(target, replacement.detectedAt, new Date(+now + 42).toISOString(), r.ok));
          return { ok: true, line: 'Dispatched' };
        },
      };
      const pulse = () => runResidentPulse(deps).elan!.world!;
      expect(pulse().choices).not.toContain(`account-lease ${lease.host}`);
      const leases = () => calls.filter(argv => argv.includes('oauth-lease'));
      expect(leases()).toHaveLength(1);
      const argv = leases()[0]!;
      expect(argv[argv.indexOf('--account') + 1]).toBe(alternate.account);
      expect(argv[argv.indexOf('--to') + 1]).toBe(lease.host);
      expect(acts[0]!.line).toContain(`detectedAt=${event.at} memory=hit llm=0 treatment=account-lease mttrMs=${fail ? 'unresolved' : 42}`);
      pulse();
      expect(leases()).toHaveLength(1);
      if (fail) expect(posts.some(p => p.startsWith('OP ') && p.includes('Replacement failed'))).toBe(true);
      acts.push(...Array.from({ length: 2 }, () => acts[1]!));
      expect(pulse().incidents.join()).toContain('repeat-limit');
      acts.length = 0;
      for (const id of ['first', 'second']) events.push({ ...event, outcome: 'false-positive', eventId: id });
      expect(pulse().incidents.join()).toContain('signal-only');
      expect(leases()).toHaveLength(1);
    } finally { rmSync(root, { recursive: true, force: true }); }
  }
}, 60_000);
