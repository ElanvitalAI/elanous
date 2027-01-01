import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { sweepStep, verifyStep } from '../../../../graphs/loop-agents/guardian/nodes/host-readiness.js';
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

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-MAIN-9E156F7BC28331EE4656-PROOF',
  title: 'Readiness sweep with injected hosts/ssh repairs identity and access without live role/address probes',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'readiness-proof');
    mkdirSync(root, { recursive: true });
    const now = new Date('2026-12-26T00:00:00.000Z');
    const calls: string[] = [];

    const result = await sweepStep(root, {
      hosts: [makeHost('joining'), makeHost('held'), makeHost('unauthorized', false)],
      now: () => now,
      tipEpoch: null,
      done: null,
      tabRoots: { root, seatRoot: root },
      ssh: async (name) => {
        const fixed = calls.includes(`${name}/fixed-kit`) && name !== 'held';
        const stdout = Object.entries({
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
          eln_version: '0.4.34',
          gate_runtime: fixed ? 'ok' : 'missing:guard',
          git_name: fixed ? 'worker' : '',
          git_email: fixed ? 'worker@example.invalid' : '',
          brain_auth: calls.includes(`${name}/brain-auth`) ? 'ok' : 'missing',
        }).map(([k, v]) => `${k}=${v}`).join('\n');
        return { stdout, stderr: '', status: 0, startMs: +now, endMs: +now };
      },
      apply: async (action, h) => {
        calls.push(`${h.host}/${action}`);
        if (h.host === 'held' && action === 'fixed-kit') throw new Error('held');
        return true;
      },
      writeRows: (rows) => rows.length,
    });

    const sortedCalls = [...calls].sort();
    const expectedCalls = ['held/brain-auth', 'held/fixed-kit', 'joining/brain-auth', 'joining/fixed-kit'];
    if (JSON.stringify(sortedCalls) !== JSON.stringify(expectedCalls)) {
      return simWorldFailure(JSON.stringify(sortedCalls), `Unexpected repair calls: ${JSON.stringify(sortedCalls)}`);
    }
    if (JSON.stringify(result.unverified) !== JSON.stringify(['held'])) {
      return simWorldFailure(JSON.stringify(result.unverified), `Unexpected unverified hosts: ${JSON.stringify(result.unverified)}`);
    }
    if (result.outcome !== 'fail') {
      return simWorldFailure(String(result.outcome), `Expected sweepStep outcome fail when held is unverified, got ${result.outcome}`);
    }
    // source: #64081 (READINESS-ONE-SERVER-IS-NOT-THE-ROUND): one unverified host keeps the round 'ok'
    // while verifyStep surfaces the unverified host in `attention`.
    const verified = verifyStep(root, +now);
    if (verified.outcome !== 'ok') {
      return simWorldFailure(JSON.stringify(verified), `Expected verifyStep outcome ok, got ${verified.outcome}`);
    }
    if (!String(verified.attention ?? '').includes('held: repair not confirmed')) {
      return simWorldFailure(JSON.stringify(verified), `Expected verifyStep attention to name held repair failure, got ${JSON.stringify(verified)}`);
    }

    const report = JSON.parse(readFileSync(join(root, 'host-readiness/last.json'), 'utf8'));
    const joining = report.results?.[0];
    const held = report.results?.[1];
    const elnVersionCheck = joining?.checks?.find((c: { id?: string; ok?: boolean; value?: string }) => c.id === 'eln_version');
    if (!elnVersionCheck || elnVersionCheck.ok !== false || elnVersionCheck.value !== 'unmeasured — HQ version unavailable') {
      return simWorldFailure(JSON.stringify(elnVersionCheck), `Injected sweep contacted live role context: ${JSON.stringify(elnVersionCheck)}`);
    }
    if (!joining?.passed?.includes('git_identity') || !joining?.passed?.includes('brain_auth') || joining?.brainAuth !== 'ok') {
      return simWorldFailure(JSON.stringify(joining), 'Joining host did not record repaired checks');
    }
    if (held?.passed?.includes('git_identity')) {
      return simWorldFailure(JSON.stringify(held), 'Held host unexpectedly passed git_identity');
    }

    const testFile = 'src/ux-sim/sim-world/supervisors/GOAL-FU-MAIN-C947683FDB33344D4E27-PROOF.sim.test.ts';
    const testName = 'the readiness recovery proof runs through SimKit';
    // source: src/ux-sim/sim-world/supervisors/GOAL-FU-MAIN-C947683FDB33344D4E27-PROOF.sim.test.ts
    const check = spawnSync(process.execPath, ['test', testFile, '-t', testName], { encoding: 'utf8', timeout: 120_000 });
    const output = `${check.stdout ?? ''}\n${check.stderr ?? ''}`;
    if (check.error || check.signal || check.status !== 0 || !/^\s*1 pass\s*$/m.test(output) || !/^\s*0 fail\s*$/m.test(output)) {
      return simWorldFailure(`Readiness recovery test did not pass: ${check.error?.message ?? check.signal ?? check.status}\n${output.slice(-4000)}`);
    }
    ctx.recorder.event('named-recovery-test', { test: testName, pass: 1, fail: 0 });
    ctx.recorder.event('readiness-sweep', {
      calls: sortedCalls,
      unverified: result.unverified,
      sweepOutcome: result.outcome,
      verifyOutcome: verified.outcome,
    });
    return { ok: true };
  },
}];
