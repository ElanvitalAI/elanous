// GOAL-POST-LAND-CORE-66033-PROOF — Readiness verification surfaces held host repair failure without false green
// source: #64081 (READINESS-ONE-SERVER-IS-NOT-THE-ROUND) & #66033
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { autopsyCause, sweepStep, verifyStep } from '../../../../graphs/loop-agents/guardian/nodes/host-readiness.js';
import type { HostFact } from '../../../kit/resource-facts/types.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

function makeHost(name: string, approved = true): HostFact {
  return {
    host: name,
    roles: ['hand'],
    state: 'active',
    registryHealth: 'onboarding',
    health: 'healthy',
    tags: ['billing:fixed'],
    paid: true,
    paidApproved: approved,
    hq: false,
    source: 'ledger',
    priority: 1,
    ncpu: null,
    note: null,
  };
}

function probeStdout(now: Date, fixed: boolean, brainAuthOk: boolean): string {
  // source: src/ux-sim/sim-world/supervisors/GOAL-GUARDIAN-FAST-NORMALIZE-PROOF.sim.test.ts
  return Object.entries({
    epoch: +now / 1000,
    tailnet: 'ok',
    node: 'v26.0.0',
    bun: '1',
    git: '2',
    disk_free_kb: 1e9,
    mem_total_kb: 1e8,
    native: 'ok',
    repo: '/repo',
    work_tree: 'true',
    origin_url: 'https://example.invalid/repo.git',
    codex: 'ok',
    gate_runtime: fixed ? 'ok' : 'missing:guard',
    git_name: fixed ? 'worker' : '',
    git_email: fixed ? 'worker@example.invalid' : '',
    brain_auth: brainAuthOk ? 'ok' : 'missing',
  }).map(([k, v]) => `${k}=${v}`).join('\n');
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'GOAL-POST-LAND-CORE-66033-PROOF',
    title: 'Readiness verification surfaces held host repair failure without false green',
    async run(ctx) {
      const now = new Date('2026-12-31T00:00:00.000Z');

      // U1: Reproduce the #66033 synthetic scenario where held's fixed-kit repair throws.
      const heldRoot = join(ctx.universeRoot, `held-s${ctx.seed}`);
      mkdirSync(heldRoot, { recursive: true });
      const heldCalls: string[] = [];
      const heldSweep = await sweepStep(heldRoot, {
        hosts: [makeHost('joining'), makeHost('held'), makeHost('unauthorized', false)],
        now: () => now,
        tipEpoch: null,
        done: null,
        tabRoots: { root: heldRoot, seatRoot: heldRoot },
        ssh: async name => ({
          stdout: probeStdout(now, heldCalls.includes(`${name}/fixed-kit`) && name !== 'held', heldCalls.includes(`${name}/brain-auth`)),
          stderr: '',
          status: 0,
          startMs: +now,
          endMs: +now,
        }),
        apply: async (action, h) => {
          heldCalls.push(`${h.host}/${action}`);
          if (h.host === 'held' && action === 'fixed-kit') throw new Error('held');
          return true;
        },
        writeRows: rows => rows.length,
      });

      const sortedHeldCalls = [...heldCalls].sort();
      if (JSON.stringify(sortedHeldCalls) !== JSON.stringify(['held/brain-auth', 'held/fixed-kit', 'joining/brain-auth', 'joining/fixed-kit'])) {
        return simWorldFailure(JSON.stringify(sortedHeldCalls), `U1 unexpected repair calls: ${JSON.stringify(sortedHeldCalls)}`);
      }
      if (heldSweep.outcome !== 'fail' || JSON.stringify(heldSweep.unverified) !== JSON.stringify(['held'])) {
        return simWorldFailure(JSON.stringify(heldSweep), `U1 expected sweepStep outcome='fail' and unverified=['held'], got ${JSON.stringify(heldSweep)}`);
      }

      // C1: Under #64081 (READINESS-ONE-SERVER-IS-NOT-THE-ROUND), verifyStep keeps outcome='ok' for the round
      // but MUST surface the unverified host in `attention` (never a bare silent ok), and autopsyCause reports repair-unverified.
      const heldVerified = verifyStep(heldRoot, +now);
      if (heldVerified.outcome !== 'ok' || heldVerified.measured !== 3 || !String(heldVerified.attention ?? '').includes('held: repair not confirmed')) {
        return simWorldFailure(JSON.stringify(heldVerified), `C1 verifyStep must surface held repair failure in attention, got ${JSON.stringify(heldVerified)}`);
      }
      const heldCause = autopsyCause(heldRoot);
      if (heldCause.cls !== 'repair-unverified' || heldCause.detail !== 'held') {
        return simWorldFailure(JSON.stringify(heldCause), `C1 expected autopsyCause repair-unverified for held, got ${JSON.stringify(heldCause)}`);
      }

      // C2: Round-wide failures (writeFailed or zero hosts answering or stale report) still make verifyStep return outcome='fail' (never ok).
      const writeFailRoot = join(ctx.universeRoot, `write-fail-s${ctx.seed}`);
      mkdirSync(writeFailRoot, { recursive: true });
      const writeFailSweep = await sweepStep(writeFailRoot, {
        hosts: [makeHost('held')],
        now: () => now,
        tipEpoch: null,
        done: null,
        tabRoots: { root: writeFailRoot, seatRoot: writeFailRoot },
        ssh: async () => ({ stdout: probeStdout(now, false, false), stderr: '', status: 0, startMs: +now, endMs: +now }),
        apply: async () => { throw new Error('held'); },
        writeRows: () => { throw new Error('ledger lock busy'); },
      });
      const writeFailVerified = verifyStep(writeFailRoot, +now);
      if (writeFailSweep.outcome !== 'fail' || writeFailVerified.outcome !== 'fail' || !String(writeFailVerified.why ?? '').includes('verdict rows not written')) {
        return simWorldFailure(JSON.stringify({ writeFailSweep, writeFailVerified }), `C2 expected writeFailed round to fail verifyStep, got ${JSON.stringify(writeFailVerified)}`);
      }
      const staleVerified = verifyStep(heldRoot, +now + 1);
      if (staleVerified.outcome !== 'fail' || !String(staleVerified.why ?? '').includes('last.json is from')) {
        return simWorldFailure(JSON.stringify(staleVerified), `C2 expected stale report to fail verifyStep, got ${JSON.stringify(staleVerified)}`);
      }

      // E1: Outside the reported failure (all approved host repairs succeed), sweepStep and verifyStep are clean ok with no attention.
      const cleanRoot = join(ctx.universeRoot, `clean-s${ctx.seed}`);
      mkdirSync(cleanRoot, { recursive: true });
      const cleanCalls: string[] = [];
      const cleanSweep = await sweepStep(cleanRoot, {
        hosts: [makeHost('joining'), makeHost('held'), makeHost('unauthorized', false)],
        now: () => now,
        tipEpoch: null,
        done: null,
        tabRoots: { root: cleanRoot, seatRoot: cleanRoot },
        ssh: async name => ({
          stdout: probeStdout(now, cleanCalls.includes(`${name}/fixed-kit`), cleanCalls.includes(`${name}/brain-auth`)),
          stderr: '',
          status: 0,
          startMs: +now,
          endMs: +now,
        }),
        apply: async (action, h) => {
          cleanCalls.push(`${h.host}/${action}`);
          return true;
        },
        writeRows: rows => rows.length,
      });
      const cleanVerified = verifyStep(cleanRoot, +now);
      if (cleanSweep.outcome !== 'ok' || JSON.stringify(cleanSweep.unverified) !== '[]' || cleanVerified.outcome !== 'ok' || cleanVerified.attention !== undefined) {
        return simWorldFailure(JSON.stringify({ cleanSweep, cleanVerified }), `E1 expected clean sweep/verify without attention, got ${JSON.stringify({ cleanSweep, cleanVerified })}`);
      }

      ctx.recorder.event('goal-post-land-core-66033-proof', {
        seed: ctx.seed,
        heldSweepOutcome: heldSweep.outcome,
        heldVerifyOutcome: heldVerified.outcome,
        heldAttention: heldVerified.attention,
        writeFailVerifyOutcome: writeFailVerified.outcome,
        cleanSweepOutcome: cleanSweep.outcome,
        cleanVerifyOutcome: cleanVerified.outcome,
      });
      return { ok: true };
    },
  },
];
