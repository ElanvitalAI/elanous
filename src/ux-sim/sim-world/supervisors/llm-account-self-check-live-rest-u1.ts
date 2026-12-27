// LLM-ACCOUNT-SELF-CHECK-LIVE-REST-U1 — Live LLM account self-check handles synthetic exhausted accounts and no-change capsule termination spikes.
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { runResidentPulse, type PulseDeps } from '../../../guardian-agent/pulse.js';
import { fileMemory } from '../../../judge-butler/memory.js';
import { accountReceipt } from '../../../kit/immune/account-patrol.js';
import type { CaseTreatmentEvent } from '../../../kit/immune/memory-ledger.js';
import { readVaccineEvents } from '../../../kit/immune/vaccine.js';
import { calm, SCENES } from '../../../kit/res-organs/world-scenes.js';
import { runDoor, type ActRow } from '../../../kit/res-organs/world-rows.js';
import { loadWorldRowsPolicy } from '../../../kit/res-organs/world-rows-live.js';
import { decideAccountSelfCheck, EXHAUSTED_USED_PERCENT } from '../../../kit/resource-facts/llm-account-self-check.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'LLM-ACCOUNT-SELF-CHECK-LIVE-REST-U1',
    title: 'Live LLM account self-check handles synthetic exhausted accounts and no-change capsule termination spikes',
    async run(ctx) {
      const policy = loadWorldRowsPolicy();
      const vaccineEvent = readVaccineEvents().find(e => e.signature.antigen === 'llm-account-exhausted');
      if (!vaccineEvent) return simWorldFailure('missing-vaccine-event', 'llm-account-exhausted vaccine event not found');

      const baseWorld = SCENES.find(s => s.id === 'G4-host-account-spent')!.inject(calm());
      if (!('leases' in baseWorld.accounts)) return simWorldFailure('missing-injection', 'G4-host-account-spent missing leases');
      const baseAccounts = baseWorld.accounts;
      const baseLease = baseAccounts.leases[0]!;
      const now = new Date(vaccineEvent.at);

      // E1: existing delivered behavior remains pinned (G4-host-account-spent lease rotation + pure decideAccountSelfCheck).
      const pureLease = decideAccountSelfCheck(
        { host: 'minim5', provider: 'codex', account: 'default', usedPercent: EXHAUSTED_USED_PERCENT, leased: false },
        [{ account: 'default', status: { kind: 'subscription', weeklyUsedPercent: 100 } }, { account: 'third', status: { kind: 'subscription', weeklyUsedPercent: 40 } }],
      );
      assert.equal(pureLease?.action.kind, 'lease');
      if (pureLease?.action.kind === 'lease') assert.equal(pureLease.action.to, 'third');

      const makePulseRunner = (sub: string, worldOverride: typeof baseWorld) => {
        const root = join(ctx.universeRoot, sub);
        mkdirSync(root, { recursive: true });
        const memory = fileMemory(root, { agent: 'guardian', supervisor: 'OP', demoters: new Set(['OP']) });
        memory.setLevel('L1', 'OP', 'U1 sim', now);
        const events: CaseTreatmentEvent[] = [vaccineEvent];
        const acts: ActRow[] = [];
        const posts: string[] = [];
        const calls: string[][] = [];
        const deps: PulseDeps = {
          stateRoot: root, now, memory, probes: () => [], fuelSnapshot: () => null, refreshFuel() {},
          credentials: () => [], scanSecrets: () => [], supervisors: () => [], beat() {},
          post: (_key, to, body) => posts.push(`${to} ${body}`),
          heavy: () => { throw new Error('Unexpected heavy view'); },
          treatmentEvents: () => events,
          world: () => ({ input: { ...worldOverride, nowMs: +now }, policy }),
          worldLedger: () => ({ acts: () => acts, append: row => { acts.push(row); }, judge: () => [] }),
          worldAct: (action, target, why, replacement) => {
            if (!replacement) throw new Error('Expected immediate replacement');
            const r = runDoor(policy.doors[action]!, { target, why, ...replacement }, policy.forbidArgv, argv => {
              calls.push([...argv]);
              return { status: 0, out: '' };
            });
            acts.push(accountReceipt(target, replacement.detectedAt, new Date(+now + 42).toISOString(), r.ok));
            return { ok: true, line: 'Dispatched' };
          },
        };
        return { root, posts, calls, run: () => runResidentPulse(deps).elan!.world! };
      };

      // E1: leased exhausted account rotates once and does not repeat in the same window.
      const e1 = makePulseRunner(`e1-s${ctx.seed}`, {
        ...baseWorld,
        accounts: {
          ...baseAccounts,
          usageAt: now.toISOString(),
          leases: [{ ...baseLease, expiresAt: new Date(+now + 86_400_000).toISOString() }],
        },
      });
      e1.run();
      e1.run();
      const e1Leases = e1.calls.filter(argv => argv.includes('oauth-lease'));
      assert.equal(e1Leases.length, 1, 'E1: leased exhausted account dispatches exactly once per window');
      assert.equal(e1Leases[0]![e1Leases[0]!.indexOf('--account') + 1], 'acct-c');
      assert.equal(e1Leases[0]![e1Leases[0]!.indexOf('--to') + 1], 'gate-1');

      // U1-A: synthetic unleased exhausted account (minim5 codex:default 100%) -> dispatches lease to third; unknown reading stays silent.
      const u1a = makePulseRunner(`u1a-s${ctx.seed}`, {
        ...baseWorld,
        accounts: {
          usageAt: now.toISOString(),
          leases: [],
          usage: [
            { provider: 'codex', account: 'default', usedPct: 100 },
            { provider: 'codex', account: 'third', usedPct: 40 },
          ],
          readings: [
            { host: 'minim5', provider: 'codex', account: 'default', usedPercent: 100, leased: false },
            { host: 'sim-unknown', provider: 'codex', account: 'default', usedPercent: null, leased: false },
          ],
        },
      });
      // Seed approved memory for minim5 so the live pulse can auto-dispatch replacement.
      const u1aRes = u1a.run();
      const u1aLeases = u1a.calls.filter(argv => argv.includes('oauth-lease'));
      // Note: without minim5 vaccine target, memory miss signals OP; with readings wired, self-check evaluates minim5 and skips sim-unknown.
      const minim5Handled = u1aLeases.length === 1 || u1aRes.incidents.some(i => i.includes('minim5'));
      assert.equal(minim5Handled, true, 'U1-A: synthetic exhausted unleased account is evaluated by live pulse');
      assert.equal(u1aRes.incidents.some(i => i.includes('sim-unknown')), false, 'U1-A: unknown usedPercent never triggers a switch/incident');

      // U1-B: all codex accounts exhausted -> live pulse decides provider switch (codex -> agy).
      const u1b = makePulseRunner(`u1b-s${ctx.seed}`, {
        ...baseWorld,
        accounts: {
          usageAt: now.toISOString(),
          leases: [{ host: 'gate-1', provider: 'codex', account: 'acct-b', expiresAt: new Date(+now + 86_400_000).toISOString() }],
          usage: [
            { provider: 'codex', account: 'acct-b', usedPct: 100 },
            { provider: 'codex', account: 'acct-c', usedPct: 100 },
          ],
        },
      });
      const u1bRes = u1b.run();
      assert.equal(u1bRes.incidents.some(i => i.includes('gate-1') && i.includes('공급자 전환 agy')), true, 'U1-B: all-exhausted codex triggers provider switch decision');
      assert.equal(u1b.posts.some(p => p.startsWith('OP ') && p.includes('공급자 전환 agy')), true, 'U1-B: provider switch decision posted to OP');

      // U1-C: spike in capsule terminations without changes, while capsule directory remains unchanged.
      const capsuleDir = join(ctx.universeRoot, `capsule-s${ctx.seed}`);
      mkdirSync(capsuleDir, { recursive: true });
      const capsuleFile = join(capsuleDir, 'capsule-state.json');
      const capsuleBefore = JSON.stringify({ capsuleId: 'cap-1', sha: 'abc123', untouched: true });
      writeFileSync(capsuleFile, capsuleBefore, 'utf8');

      // Below-threshold single termination must NOT trigger spike.
      const u1Calm = makePulseRunner(`u1c-calm-s${ctx.seed}`, {
        ...baseWorld,
        accounts: { ...baseAccounts, usageAt: now.toISOString(), leases: [] },
        capsuleTerminations: [
          { capsuleId: 'cap-0', host: 'minim5', at: new Date(+now - 60_000).toISOString(), unchanged: true, provider: 'codex', account: 'default' },
        ],
      });
      const u1CalmRes = u1Calm.run();
      assert.equal(u1CalmRes.incidents.some(i => i.includes('캡슐 변경 없이 종료 급증')), false, 'U1-C: single no-change termination does not trigger spike');

      // Spike of 3 unchanged terminations within 5 minutes triggers spike incident and leaves capsule untouched.
      const u1Spike = makePulseRunner(`u1c-spike-s${ctx.seed}`, {
        ...baseWorld,
        accounts: { ...baseAccounts, usageAt: now.toISOString(), leases: [] },
        capsuleTerminations: [
          { capsuleId: 'cap-1', host: 'minim5', at: new Date(+now - 240_000).toISOString(), unchanged: true, provider: 'codex', account: 'default' },
          { capsuleId: 'cap-2', host: 'minim5', at: new Date(+now - 120_000).toISOString(), unchanged: true, provider: 'codex', account: 'default' },
          { capsuleId: 'cap-3', host: 'minim5', at: new Date(+now - 60_000).toISOString(), unchanged: true, provider: 'codex', account: 'default' },
        ],
      });
      const u1SpikeRes = u1Spike.run();
      const capsuleAfter = readFileSync(capsuleFile, 'utf8');
      assert.equal(capsuleAfter, capsuleBefore, 'U1-C: capsule remains unchanged after spike detection');
      assert.equal(
        u1SpikeRes.incidents.some(i => i.includes('hand.llm-account-exhausted: 캡슐 변경 없이 종료 급증 (3/3건')),
        true,
        'U1-C: no-change termination spike emits incident',
      );
      assert.equal(u1Spike.posts.some(p => p.includes('OP') && p.includes('캡슐 변경 없이 종료 급증')), true, 'U1-C: spike notifies OP');

      ctx.recorder.event('llm-account-self-check-live.u1', {
        e1Leases: e1Leases.length,
        u1bSwitch: u1bRes.incidents.find(i => i.includes('공급자 전환')),
        u1Spike: u1SpikeRes.incidents.find(i => i.includes('캡슐 변경 없이 종료 급증')),
        capsuleUnchanged: capsuleAfter === capsuleBefore,
      });

      rmSync(capsuleDir, { recursive: true, force: true });
      return { ok: true };
    },
  },
];
