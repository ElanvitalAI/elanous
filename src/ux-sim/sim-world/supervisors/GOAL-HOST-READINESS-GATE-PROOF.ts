import { deepStrictEqual, ok } from 'node:assert/strict';
import { sweepStep } from '../../../../graphs/loop-agents/guardian/nodes/host-readiness.js';
import type { ReadinessRow } from '../../../kit/host-readiness/index.js';
import { factGet } from '../../../kit/resource-facts/get.js';
import { hostsFor } from '../../../kit/resource-facts/route.js';
import { roomy, spotFact, world } from '../ops/host-readiness-sandbox.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const host = 'spot-aws-12182301-sim';
const checkout = '/home/sim/source/elanous-agent';
const healthy = {
  tailnet: 'ok', bun: '1.3.4', node: 'v25.8.2', git: 'git version 2.43.0',
  repo: checkout, modules: checkout, native: 'ok', work_tree: 'true', git_name: 'Sim', git_email: 'sim@example.invalid',
  disk_free_kb: '209715200', mem_total_kb: '33554432', root_free_kb: '209715200',
  tailnet_name: 'ok', data_disk: 'ok', gate_runtime: 'ok', gate_mirror: 'ok', pty_spawn: 'ok',
  brain_auth: 'ok', remote_peer: 'ok',
};
const missingCheckout = { repo: '', work_tree: '', modules: '', native: 'skip' };

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-HOST-READINESS-GATE-PROOF',
  title: 'Hold unready hosts out of pregate and shards until a successful recheck',
  async run(ctx) {
    const now = new Date();
    const epoch = Math.floor(now.getTime() / 1000);
    const root = ctx.universeRoot;
    const ledger: { row?: ReadinessRow } = {};
    function placement(stage: string, expected: string[], registryHealthAt?: string) {
      const facts = { ...world([spotFact(host, { readiness: ledger.row, registryHealthAt })]), retryHosts: [] };
      const pregate = hostsFor('pregate', { facts, capacity: null, probe: roomy });
      const shards = factGet(facts, 'hosts.pregate-shards');
      ctx.recorder.event('host.placement', { stage, pregate, shards, failed: ledger.row?.failed });
      deepStrictEqual({ pregate, shards }, { pregate: expected, shards: expected }, stage);
    }
    // Only the remote machine and ledger are synthetic. GUARDIAN selects repairs and decides when to write.
    async function sweep(...answers: (Record<string, string> | null)[]) {
      const trace: string[] = [];
      delete ledger.row;
      await sweepStep(root, {
        hosts: [spotFact(host)], now: () => now, tipEpoch: epoch, tabRoots: { root, seatRoot: root },
        ssh: async (target, script) => {
          deepStrictEqual(target, host);
          ok(script.includes("require('node-pty')"), 'probe must load node-pty');
          trace.push('probe');
          const answer = answers.shift();
          ok(answer !== undefined, 'unexpected probe');
          const stdout = answer === null ? '' : Object.entries({ ...healthy, epoch, head_epoch: epoch, ...answer })
            .map(([key, value]) => key + '=' + value).join('\n');
          return { status: answer === null ? 255 : 0, stdout, stderr: '', startMs: now.getTime(), endMs: now.getTime() };
        },
        apply: async (action, target, missing) => {
          trace.push(action);
          deepStrictEqual(target.host, host);
          ok(missing.includes('repo'));
          placement('installing', []);
          return true;
        },
        writeRows: rows => {
          deepStrictEqual(rows.map(r => r.host), [host]);
          ledger.row = rows[0]!.row;
          trace.push(ledger.row.verdict);
          return 1;
        },
      });
      ctx.recorder.event('host.sweep', { trace });
      return trace;
    }
    try {
      placement('unmeasured', []);
      deepStrictEqual(await sweep(null), ['probe']);
      placement('SSH unavailable', []);
      const faults: Record<string, Record<string, string>> = {
        tailnet: { tailnet: 'down' }, bun: { bun: '' }, node: { node: '' }, git: { git: '' },
        node_modules: { modules: '', native: 'skip' }, disk: { disk_free_kb: '0' },
        memory: { mem_total_kb: '0' }, clock: { epoch: '0' },
      };
      for (const [check, fault] of Object.entries(faults)) {
        deepStrictEqual(await sweep(fault), ['probe', 'not-ready'], check);
        deepStrictEqual(ledger.row?.failed, [check]);
        placement(check, []);
      }
      deepStrictEqual(await sweep(missingCheckout, missingCheckout), ['probe', 'fixed-kit', 'probe', 'not-ready']);
      deepStrictEqual(ledger.row?.failed, ['repo', 'node_modules']);
      placement('checkout still missing after install', []);
      deepStrictEqual(await sweep(missingCheckout, { native: 'fail:node-pty' }), ['probe', 'fixed-kit', 'probe', 'not-ready']);
      deepStrictEqual(ledger.row?.failed, ['node_modules']);
      placement('native load failed after install', []);
      deepStrictEqual(await sweep(missingCheckout, {}), ['probe', 'fixed-kit', 'probe', 'ready']);
      placement('verified', ['spot-aws-12182301-sim']);
      // E1: registry health changed one millisecond after the successful probe started.
      placement('health transition invalidates the ready row', [], new Date(now.getTime() + 1).toISOString());
      return { ok: true };
    } catch (error) { return simWorldFailure(String(error)); }
  },
}];
