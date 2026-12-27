// FAIL-STRUCT-0963247D2AF98822F8B4-805 — Local gate host aws8 satisfies B-PREGATE with root_disk without repeating capability gap
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse, stringify } from 'yaml';
import { failures, promoteRepeatFailures, recordFailure } from '../../../kit/failure-inbox/index.js';
import { capabilityView } from '../../../kit/host-readiness/capability.js';
import { readinessContractPath } from '../../../kit/host-readiness/contract.js';
import { capabilityGaps, loadGapPolicy } from '../../../kit/host-readiness/gap-loop.js';
import { loadReadinessPolicy, type ReadinessRow } from '../../../kit/host-readiness/index.js';
import { liveWriteRows, sweepReadiness, type SshResult } from '../../../kit/host-readiness/live.js';
import { resourceProbes } from '../../../kit/host-readiness/resource-probes.js';
import { opsNumber } from '../../../kit/ops-values/reader.js';
import type { HostFact } from '../../../kit/resource-facts/types.js';
import { resourceLedgerPath } from '../../../resource-ledger/resource-ledger.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'FAIL-STRUCT-0963247D2AF98822F8B4-805',
    title: 'Local gate host aws8 satisfies B-PREGATE with root_disk without repeating capability gap',
    async run(ctx) {
      try {
      const root = ctx.universeRoot;
      const now = new Date();
      const ledger = resourceLedgerPath(root);
      const policy = loadReadinessPolicy();
      const gapPolicy = loadGapPolicy(root);
      const min = opsNumber('failure-inbox.yaml#repeat_structural_min', root);

      const aws8: HostFact = {
        host: 'aws8',
        roles: ['gate'],
        tags: ['role:gate', 'billing:owned'],
        paid: false,
        paidApproved: false,
        preemptible: false,
        hq: false,
        health: 'healthy',
        priority: 0,
        ncpu: null,
        note: null,
        source: 'ledger',
        state: 'active',
      };

      const makeProbe = (gateRuntime: boolean, at: Date, rootFreeKb = '209715200'): SshResult => ({
        status: 0,
        stderr: '',
        startMs: at.getTime(),
        endMs: at.getTime(),
        stdout: Object.entries({
          os: 'Linux',
          arch: 'x86_64',
          bun: '1.4.2',
          node: 'v25.8.2',
          git: 'git version 2.43.0',
          tailnet: 'ok',
          repo: '/synthetic/work',
          modules: '/synthetic/work',
          native: 'ok',
          disk_free_kb: '209715200',
          root_free_kb: rootFreeKb,
          mem_total_kb: '33554432',
          epoch: String(at.getTime() / 1000),
          data_disk: 'missing',
          gate_runtime: gateRuntime ? 'ok' : 'missing',
          gate_mirror: 'ok',
          pty_spawn: 'ok',
          unheld: 'ok',
          tailnet_name: 'ok',
          work_tree: 'true',
          git_name: 'Synthetic',
          git_email: 'synthetic@example.invalid',
        }).map(([k, v]) => `${k}=${v}`).join('\n'),
      });

      // Seed an open pre-fix capability gap row (simulating the repeated failure before the fix).
      for (let i = 0; i < min; i++) {
        recordFailure('Capability gap aws8/B-PREGATE: restore granted abilities and remeasure.', {
          kind: 'host',
          ref: 'fleet-capacity',
          by: 'HEAL',
          evidence: JSON.stringify({ host: 'aws8', tier: 'local', bundle: 'B-PREGATE', grants: ['gate'], missing: ['data_disk'] }),
        }, root, now.getTime() + i * 1000);
      }

      // C1: With the shipped contract, sweeping aws8 closes the open capability gap and never re-opens it.
      const t1 = new Date(now.getTime() + min * 1000 + 60_000);
      const converged = await sweepReadiness({
        hosts: [aws8],
        policy,
        done: null,
        now: () => t1,
        inboxRoot: root,
        ssh: async () => makeProbe(true, t1),
        writeRows: (rows: readonly { host: string; row: ReadinessRow }[]) => liveWriteRows(rows, ledger, t1),
      });
      assert.deepEqual(converged.writeFailed, []);
      assert.deepEqual(converged.results[0]?.capabilityGaps?.after, []);

      // Subsequent sweeps do not re-open or escalate the failure.
      const t2 = new Date(t1.getTime() + 300_000);
      await sweepReadiness({
        hosts: [aws8],
        policy,
        done: null,
        now: () => t2,
        inboxRoot: root,
        ssh: async () => makeProbe(true, t2),
        writeRows: (rows: readonly { host: string; row: ReadinessRow }[]) => liveWriteRows(rows, ledger, t2),
      });
      const postRows = failures(root).filter(r => r.line === 'Capability gap aws8/B-PREGATE: restore granted abilities and remeasure.');
      assert.equal(postRows.length, 1);
      assert.equal(postRows[0]!.status, 'closed');
      assert.equal(postRows[0]!.count, min);
      const promoted: string[] = [];
      promoteRepeatFailures(root, t2.getTime() + 1000, (_, cell) => { promoted.push(cell.id); });
      assert.deepEqual(promoted, []);

      // Edge: A real missing ability (gate_runtime) on aws8 is still detected (not data_disk), and clears once restored and remeasured.
      const t3 = new Date(t2.getTime() + 300_000);
      const missingRuntime = await sweepReadiness({
        hosts: [aws8],
        policy,
        done: null,
        now: () => t3,
        inboxRoot: root,
        ssh: async () => makeProbe(false, t3),
        writeRows: (rows: readonly { host: string; row: ReadinessRow }[]) => liveWriteRows(rows, ledger, t3),
      });
      assert.deepEqual(missingRuntime.results[0]?.capabilityGaps?.after.find(g => g.bundle === 'B-PREGATE')?.missing, ['gate_runtime']);
      const t3b = new Date(t3.getTime() + 60_000);
      const restoredRuntime = await sweepReadiness({
        hosts: [aws8],
        policy,
        done: null,
        now: () => t3b,
        inboxRoot: root,
        ssh: async () => makeProbe(true, t3b),
        writeRows: (rows: readonly { host: string; row: ReadinessRow }[]) => liveWriteRows(rows, ledger, t3b),
      });
      assert.deepEqual(restoredRuntime.results[0]?.capabilityGaps?.after, []);

      // Edge: A fixed VM still cannot borrow local_substitutions for data_disk.
      const fixedGate: HostFact = {
        ...aws8,
        host: 'fixed-gate',
        paid: true,
        paidApproved: true,
        tags: ['role:gate', 'billing:fixed'],
        readiness: {
          at: t3.toISOString(),
          verdict: 'ready',
          kind: 'permanent',
          passed: ['base', 'gate_runtime', 'gate_mirror', 'pty_spawn', 'root_disk'],
          failed: [],
          reason: 'Synthetic measurement',
        },
        capability: {
          base: { ok: true, at: t3.toISOString(), last_pass: t3.toISOString(), probe: 'probeHostBase', detail: 'passed' },
          gate_runtime: { ok: true, at: t3.toISOString(), last_pass: t3.toISOString(), probe: 'probeGateRuntime', detail: 'passed' },
          gate_mirror: { ok: true, at: t3.toISOString(), last_pass: t3.toISOString(), probe: 'probeGateMirror', detail: 'passed' },
          pty_spawn: { ok: true, at: t3.toISOString(), last_pass: t3.toISOString(), probe: 'probePtySpawn', detail: 'passed' },
          root_disk: { ok: true, at: t3.toISOString(), last_pass: t3.toISOString(), probe: 'probeRootDisk', detail: 'passed' },
        },
      };
      assert.equal(capabilityView(fixedGate, t3.getTime()).bundles.includes('B-PREGATE'), false);
      assert.deepEqual(capabilityGaps(fixedGate, t3.getTime(), gapPolicy).find(g => g.bundle === 'B-PREGATE')?.missing, ['data_disk']);

      // E1: Reproduce the pre-fix failure when local_substitutions is disabled (t4 > 60s after t3 so gate cache refreshes).
      const prevPolicy = process.env.ELANOUS_RESOURCE_READINESS_POLICY;
      const raw = parse(readFileSync(readinessContractPath(), 'utf8'));
      delete raw.local_substitutions;
      const preFixPath = join(root, 'pre-fix-readiness.yaml');
      writeFileSync(preFixPath, stringify(raw));
      const e1Root = join(root, 'e1');
      const e1Ledger = resourceLedgerPath(e1Root);
      try {
        process.env.ELANOUS_RESOURCE_READINESS_POLICY = preFixPath;
        for (let i = 0; i < min; i++) {
          const ti = new Date(t3.getTime() + (i + 1) * 300_000);
          await sweepReadiness({
            hosts: [aws8],
            policy,
            done: null,
            now: () => ti,
            inboxRoot: e1Root,
            ssh: async () => makeProbe(true, ti),
            writeRows: (rows: readonly { host: string; row: ReadinessRow }[]) => liveWriteRows(rows, e1Ledger, ti),
          });
        }
        const preRows = failures(e1Root).filter(r => r.line === 'Capability gap aws8/B-PREGATE: restore granted abilities and remeasure.');
        assert.equal(preRows.length, 1);
        assert.equal(preRows[0]!.count, 1); // one gap that stands is one row, however often it is measured (#50722)
        assert.deepEqual(JSON.parse(preRows[0]!.evidence!).missing, ['data_disk']);
      } finally {
        if (prevPolicy === undefined) delete process.env.ELANOUS_RESOURCE_READINESS_POLICY;
        else process.env.ELANOUS_RESOURCE_READINESS_POLICY = prevPolicy;
      }

      // COREFIX-50689: the shipped probe on a local host whose work, or temp, is on a separate full volume while the root has room.
      const measure = (full: string, tmp?: string): string => {
        const df = `df() { case "$2" in ${full}) f=1024;; *) f=209715200;; esac; echo h; echo "/dev/x 1 1 $f 1% $2"; }\n`;
        const env = { ...process.env };
        for (const key of Object.keys(env)) delete env[key];
        env.HOME = '/work-home';
        if (process.env.PATH !== undefined) env.PATH = process.env.PATH;
        if (tmp) env.TMPDIR = tmp;
        const out = spawnSync('sh', ['-c', df + resourceProbes.find(s => s.includes('root_free_kb='))!], { encoding: 'utf8', env });
        return out.stdout.trim().replace('root_free_kb=', '');
      };
      assert.equal(measure('/nowhere'), '209715200');
      const onFull: string[] = [];
      for (const [i, free] of [measure('/work-home/fleet-work'), measure('/scratch', '/scratch'), measure('/tmp')].entries()) {
        const at = new Date(t3.getTime() + (min + 1 + i) * 300_000);
        const seen = await sweepReadiness({ hosts: [aws8], policy, done: null, now: () => at, inboxRoot: join(root, 'full-volume'), ssh: async () => makeProbe(true, at, free),
          writeRows: (rows: readonly { host: string; row: ReadinessRow }[]) => liveWriteRows(rows, ledger, at) });
        const row = seen.results[0]!;
        assert.equal(free, '1024');
        assert.equal(row.capabilityGaps?.after.find(g => g.bundle === 'B-PREGATE')?.missing.join(), 'data_disk');
        onFull.push(free);
      }

      ctx.recorder.event('fail-struct-0963247d2af98822f8b4-805', {
        preFixCount: min,
        postFixStatus: postRows[0]!.status,
        promotedCount: promoted.length,
        fullVolumesRefused: onFull.length,
        restoredGateRuntime: restoredRuntime.results[0]?.capabilityGaps?.after.length === 0,
      });
      ctx.recorder.event('simkit.metric', { tasks: 3, completed: 3, hints: 0, calls: 3, costUsd: 0, timeMs: 10 });
      return { ok: true };
      } catch (err) {
        return simWorldFailure(err instanceof Error ? (err.stack ?? err.message).replace(/\n/g, ' | ') : String(err));
      }
    },
  },
];
