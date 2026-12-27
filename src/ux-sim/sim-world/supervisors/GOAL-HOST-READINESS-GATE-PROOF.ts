import { deepStrictEqual, ok } from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { sweepStep, verifyStep } from '../../../../graphs/loop-agents/guardian/nodes/host-readiness.js';
import { healMeasurements } from '../../../kit/host-readiness/capability.js';
import { readinessPolicyPath, type ReadinessRow } from '../../../kit/host-readiness/index.js';
import { factGet } from '../../../kit/resource-facts/get.js';
import { hostsFor } from '../../../kit/resource-facts/route.js';
import { roomy, spotFact, world } from '../ops/host-readiness-sandbox.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const host = 'spot-aws-12182301-sim';
const checkout = '/home/sim/source/elanous-agent';
const healthy = {
  tailnet: 'ok', bun: '1.3.4', node: 'v25.8.2', git: 'git version 2.43.0',
  repo: checkout, modules: checkout, native: 'ok', work_tree: 'true', origin_url: 'https://example.invalid/repo.git', eln_version: '0.4.25', git_name: 'Sim', git_email: 'sim@example.invalid',
  disk_free_kb: '209715200', mem_total_kb: '33554432', root_free_kb: '209715200',
  tailnet_name: 'ok', data_disk: 'ok', gate_runtime: 'ok', gate_mirror: 'ok',
  gate_mirror_main: 'a'.repeat(40), gate_mirror_main_epoch: '1700000000', gate_mirror_now: '1700000001', pty_spawn: 'ok',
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
    // This isolated world has no live canary cohort: enforce the base check for the spot lane.
    const previousPolicy = process.env.ELANOUS_RESOURCE_READINESS_POLICY;
    const policyPath = join(root, 'readiness-contract.yaml');
    writeFileSync(policyPath, readFileSync('graphs/policies/resource-readiness.yaml', 'utf8').replace('    test-run: [base]', '    spot-shard: [base, gate_mirror, pty_spawn]\n    test-run: [base]'));
    process.env.ELANOUS_RESOURCE_READINESS_POLICY = policyPath;
    const ledger: { row?: ReadinessRow } = {};
    function placement(stage: string, expected: string[], registryHealthAt?: string) {
      const facts = { ...world([spotFact(host, { readiness: ledger.row, capability: ledger.row ? healMeasurements(ledger.row, undefined) : undefined, registryHealthAt })]), retryHosts: [] };
      const reasons: string[] = [];
      const pregate = hostsFor('pregate', { facts, capacity: null, probe: roomy, onIneligible: x => reasons.push(x.why) });
      const shards = factGet(facts, 'hosts.pregate-shards');
      ctx.recorder.event('host.placement', { stage, pregate, shards, reasons, failed: ledger.row?.failed });
      deepStrictEqual({ pregate, shards }, { pregate: expected, shards: expected }, stage);
    }
    // Only the remote machine and ledger are synthetic. GUARDIAN selects repairs and decides when to write.
    async function sweepWith(repair: boolean, ...answers: (Record<string, string> | null)[]) {
      const trace: string[] = [];
      const repairExpected = answers.length > 1;
      delete ledger.row;
      await sweepStep(root, {
        hosts: [spotFact(host)], now: () => now, tipEpoch: epoch, role: { hqVersion: '0.4.25', maxPatchLag: 0, mirrorMaxMainAgeS: 3600 }, tabRoots: { root, seatRoot: root },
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
        ...(repair && repairExpected ? {
          apply: async (action, target, missing) => {
            trace.push(action);
            deepStrictEqual(target.host, host);
            ok(missing.includes('repo') || missing.includes('node_modules'));
            placement('installing', []);
            return true;
          },
        } : {}),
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
    const sweep = (...answers: (Record<string, string> | null)[]) => sweepWith(true, ...answers);
    try {
      placement('unmeasured', []);
      deepStrictEqual(await sweepWith(false, null), ['probe']);
      placement('SSH unavailable', []);
      const faults: Record<string, Record<string, string>> = {
        tailnet: { tailnet: 'down' }, bun: { bun: '' }, node: { node: '' }, git: { git: '' }, repo: { repo: '' },
        node_modules: { modules: '', native: 'skip' }, disk: { disk_free_kb: '0' },
        memory: { mem_total_kb: '0' }, clock: { epoch: '0' },
      };
      for (const [check, fault] of Object.entries(faults)) {
        deepStrictEqual(await sweepWith(false, fault), ['probe', 'not-ready'], check);
        deepStrictEqual(ledger.row?.failed, [check]);
        placement(check, []);
      }
      deepStrictEqual(await sweep({ modules: '', native: 'skip' }, { modules: '', native: 'skip' }), ['probe', 'spot-kit', 'probe', 'not-ready']);
      deepStrictEqual(ledger.row?.failed, ['node_modules']);
      placement('node_modules after failed repair', []);
      deepStrictEqual(await sweep(missingCheckout, missingCheckout), ['probe', 'spot-kit', 'fixed-kit', 'probe', 'not-ready']);
      deepStrictEqual(ledger.row?.failed, ['repo', 'node_modules']);
      placement('checkout still missing after install', []);
      deepStrictEqual(await sweep(missingCheckout, { native: 'fail:node-pty' }), ['probe', 'spot-kit', 'fixed-kit', 'probe', 'not-ready']);
      deepStrictEqual(ledger.row?.failed, ['node_modules']);
      placement('native load failed after install', []);
      deepStrictEqual(await sweep(missingCheckout, {}), ['probe', 'spot-kit', 'fixed-kit', 'probe', 'ready']);
      placement('verified', ['spot-aws-12182301-sim']);
      // A failed row write must fail both the sweep and the graph's verification, even with an old ready row.
      const failedWrite = await sweepStep(root, {
        hosts: [spotFact(host, { readiness: ledger.row })], now: () => now, tipEpoch: epoch,
        tabRoots: { root, seatRoot: root },
        ssh: async () => ({ status: 0, stdout: Object.entries({ ...healthy, node: '', epoch, head_epoch: epoch }).map(([k, v]) => k + '=' + v).join('\n'), stderr: '', startMs: now.getTime(), endMs: now.getTime() }),
        writeRows: () => { throw new Error('ledger unavailable'); },
      });
      const verification = verifyStep(root, now.getTime() - 1000);
      ctx.recorder.event('host.write-failed', { sweep: failedWrite.outcome, verify: verification.outcome, why: verification.why });
      deepStrictEqual(failedWrite.outcome, 'fail', 'failed write must fail sweep');
      deepStrictEqual(verification.outcome, 'fail', 'failed write must fail verification');
      ok(String(verification.why).includes('verdict rows not written'), 'verification must identify the failed write');
      // E1: registry health changed one millisecond after the successful probe started.
      placement('health transition invalidates the ready row', [], new Date(now.getTime() + 1).toISOString());

      // Policy off admits an unmeasured host to both placement surfaces.
      delete ledger.row;
      const offPath = join(root, 'host-readiness-off.yaml');
      const policy = readFileSync(readinessPolicyPath(), 'utf8');
      ok(/^ {2}on: true$/mu.test(policy), 'expected enabled policy fixture');
      writeFileSync(offPath, policy.replace(/^ {2}on: true$/mu, '  on: false'));
      const previousHostPolicy = process.env.ELANOUS_HOST_READINESS_POLICY;
      const previousResourcePolicy = process.env.ELANOUS_RESOURCE_READINESS_POLICY;
      try {
        process.env.ELANOUS_HOST_READINESS_POLICY = offPath;
        process.env.ELANOUS_RESOURCE_READINESS_POLICY = join(root, 'missing-resource-readiness.yaml');
        const facts = { ...world([spotFact(host)]), retryHosts: [] };
        const pregate = hostsFor('pregate', { facts, capacity: null, probe: roomy });
        const shards = factGet(facts, 'hosts.pregate-shards') as string[];
        ctx.recorder.event('host.placement.policy-off', { pregate, shards });
        ok(pregate.includes(host), `policy-off pregate: ${JSON.stringify(pregate)}`);
        ok(shards.includes(host), `policy-off shards: ${JSON.stringify(shards)}`);
      } finally {
        if (previousHostPolicy === undefined) delete process.env.ELANOUS_HOST_READINESS_POLICY; else process.env.ELANOUS_HOST_READINESS_POLICY = previousHostPolicy;
        if (previousResourcePolicy === undefined) delete process.env.ELANOUS_RESOURCE_READINESS_POLICY; else process.env.ELANOUS_RESOURCE_READINESS_POLICY = previousResourcePolicy;
      }

      // U1: 8 new spot hosts enter; repaired hosts that pass recheck become ready and enter pregate/shards, unready stay out.
      const batchHosts = Array.from({ length: 8 }, (_, i) => `spot-batch-${i + 1}-sim`);
      const batchRows = new Map<string, ReadinessRow>();
      const batchAnswers = new Map<string, (Record<string, string>)[]>(
        batchHosts.map((h, i) => [h, i < 7 ? [missingCheckout, {}] : [{ node: '' }]]),
      );
      await sweepStep(root, {
        hosts: batchHosts.map(h => spotFact(h)), now: () => now, tipEpoch: epoch, role: { hqVersion: '0.4.25', maxPatchLag: 0, mirrorMaxMainAgeS: 3600 }, tabRoots: { root, seatRoot: root },
        ssh: async target => {
          const next = batchAnswers.get(target)?.shift();
          ok(next !== undefined, `unexpected probe for ${target}`);
          const stdout = Object.entries({ ...healthy, epoch, head_epoch: epoch, ...next }).map(([k, v]) => `${k}=${v}`).join('\n');
          return { status: 0, stdout, stderr: '', startMs: now.getTime(), endMs: now.getTime() };
        },
        apply: async () => true,
        writeRows: rows => { for (const r of rows) batchRows.set(r.host, r.row); return rows.length; },
      });
      const batchFacts = { ...world(batchHosts.map(h => { const row = batchRows.get(h); return spotFact(h, { readiness: row, capability: row ? healMeasurements(row, undefined) : undefined }); })), retryHosts: [] };
      const batchPregate = hostsFor('pregate', { facts: batchFacts, capacity: null, probe: roomy });
      const batchShards = factGet(batchFacts, 'hosts.pregate-shards');
      deepStrictEqual({ pregate: batchPregate, shards: batchShards }, { pregate: batchHosts.slice(0, 7), shards: batchHosts.slice(0, 7) }, 'U1 8-spot batch placement');
      return { ok: true };
    } catch (error) { return simWorldFailure(String(error)); } finally { if (previousPolicy === undefined) delete process.env.ELANOUS_RESOURCE_READINESS_POLICY; else process.env.ELANOUS_RESOURCE_READINESS_POLICY = previousPolicy; }
  },
}];
