// SPOT-FIXED-READINESS-DIFF — Spot vs fixed VM readiness diff: verdict age, reclaim void, and replace vs repair.
// Drives the shipped eligibility (`eligibility` in resource-facts/route.ts) and recovery (`recoverWorkers` in
// host-readiness/recovery.ts) entries against synthetic hosts and an isolated ledger in ctx.universeRoot.
// LLM 0 · network 0 · guaranteed cleanup in finally.
import { mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { liveReadinessGate, readinessRemedy } from '../../../kit/host-readiness/index.js';
import { recoverWorkers, type RecoveryPorts } from '../../../kit/host-readiness/recovery.js';
import { tryHostTagSchema } from '../../../kit/resource-facts/host-tags.js';
import { eligibility } from '../../../kit/resource-facts/route.js';
import type { HostFact } from '../../../kit/resource-facts/types.js';
import { writeHost } from '../../../resource-ledger/host-registry.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const SPOT_MAX_AGE_S = 900;
const FIXED_MAX_AGE_S = 21600;
const PURPOSE = 'pregate' as const;
const BASE_NOW_MS = Date.parse('2026-12-21T10:00:00.000Z');
const ALL_PASSED = [
  'base', 'ssh', 'tailnet', 'bun', 'node', 'git', 'repo', 'repo_fresh', 'node_modules',
  'disk', 'memory', 'clock', 'gate_runtime', 'gate_role', 'gate_mirror', 'pty_spawn',
  'root_disk', 'data_disk', 'unheld', 'tailnet_name',
] as const;

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'SPOT-FIXED-READINESS-DIFF',
    title: 'Spot vs fixed VM readiness diff: verdict age, reclaim void, and replace vs repair',
    async run(ctx) {
      const workDir = join(ctx.universeRoot, `spot-fixed-readiness-diff-s${ctx.seed}`);
      const nowMs = BASE_NOW_MS + (ctx.seed - 1) * 1000;
      const now = new Date(nowMs);
      const failures: string[] = [];

      try {
        mkdirSync(workDir, { recursive: true });
        const ledgerPath = join(workDir, 'resource-ledger.jsonl');
        const gate = liveReadinessGate(nowMs);
        const schema = tryHostTagSchema();

        const makeFact = (opts: {
          host: string;
          kind: 'spot-vm' | 'fixed-vm';
          ageS: number;
          registryHealth?: string;
          verdict?: 'ready' | 'not-ready';
        }): HostFact => ({
          host: opts.host,
          state: 'active',
          health: 'healthy',
          roles: ['gate'],
          hq: false,
          paid: opts.kind === 'fixed-vm',
          paidApproved: opts.kind === 'fixed-vm',
          priority: 1,
          ncpu: 4,
          note: null,
          source: 'ledger',
          tags: ['cloud:gcp', opts.kind === 'spot-vm' ? 'billing:spot' : 'billing:fixed'],
          registryHealth: opts.registryHealth ?? 'ready',
          readiness: {
            verdict: opts.verdict ?? 'ready',
            at: new Date(nowMs - opts.ageS * 1000).toISOString(),
            failed: opts.verdict === 'not-ready' ? ['node'] : [],
            passed: opts.verdict === 'not-ready' ? [] : [...ALL_PASSED],
          },
        });

        // E1: inclusive validity boundaries stay eligible; not-ready fixed VM retains repair via machine-life
        const spotAtEdge = makeFact({ host: 'spot-edge', kind: 'spot-vm', ageS: SPOT_MAX_AGE_S });
        const fixedAtEdge = makeFact({ host: 'fixed-edge', kind: 'fixed-vm', ageS: FIXED_MAX_AGE_S });
        const spotEdgeRes = eligibility(spotAtEdge, PURPOSE, schema, gate, nowMs, { stateRoot: workDir });
        const fixedEdgeRes = eligibility(fixedAtEdge, PURPOSE, schema, gate, nowMs, { stateRoot: workDir });
        if (!spotEdgeRes.ok) failures.push(`spot inclusive boundary (${SPOT_MAX_AGE_S}s) blocked: ${spotEdgeRes.why}`);
        if (!fixedEdgeRes.ok) failures.push(`fixed inclusive boundary (${FIXED_MAX_AGE_S}s) blocked: ${fixedEdgeRes.why}`);

        // U1: one candidate-and-recovery evaluation for expired spot, recalled spot, and expired fixed
        const spotExpired = makeFact({ host: 'spot-expired', kind: 'spot-vm', ageS: SPOT_MAX_AGE_S + 1 });
        const spotRecalled = makeFact({ host: 'spot-recalled', kind: 'spot-vm', ageS: 60, registryHealth: 'down' });
        const fixedExpired = makeFact({ host: 'fixed-expired', kind: 'fixed-vm', ageS: FIXED_MAX_AGE_S + 1 });

        const spotExpiredRes = eligibility(spotExpired, PURPOSE, schema, gate, nowMs, { stateRoot: workDir });
        const spotRecalledRes = eligibility(spotRecalled, PURPOSE, schema, gate, nowMs, { stateRoot: workDir });
        const fixedExpiredRes = eligibility(fixedExpired, PURPOSE, schema, gate, nowMs, { stateRoot: workDir });

        if (spotExpiredRes.ok || !spotExpiredRes.why.startsWith('readiness stale (spot-vm ')) {
          failures.push(`spot expired expected "readiness stale (spot-vm …)", got ok=${spotExpiredRes.ok} why="${spotExpiredRes.why}"`);
        }
        if (spotRecalledRes.ok || !spotRecalledRes.why.startsWith('readiness void (spot-vm ')) {
          failures.push(`spot recalled expected "readiness void (spot-vm …)", got ok=${spotRecalledRes.ok} why="${spotRecalledRes.why}"`);
        }
        if (fixedExpiredRes.ok || !fixedExpiredRes.why.startsWith('readiness stale (fixed-vm ')) {
          failures.push(`fixed expired expected "readiness stale (fixed-vm …)", got ok=${fixedExpiredRes.ok} why="${fixedExpiredRes.why}"`);
        }

        // E1 + U1: not-ready remedy & shipped recoverWorkers path
        const fixedNotReady = makeFact({ host: 'fixed-recover', kind: 'fixed-vm', ageS: 60, verdict: 'not-ready' });
        const spotNotReady = makeFact({ host: 'spot-recover', kind: 'spot-vm', ageS: 60, verdict: 'not-ready' });
        const fixedRem = readinessRemedy(fixedNotReady, gate.done, gate.contract ?? null);
        const spotRem = readinessRemedy(spotNotReady, gate.done, gate.contract ?? null);
        if (!isDeepStrictEqual(fixedRem, { kind: 'fixed-vm', remedy: 'repair', via: 'machine-life' })) {
          failures.push(`fixed remedy expected repair via machine-life, got ${JSON.stringify(fixedRem)}`);
        }
        if (!isDeepStrictEqual(spotRem, { kind: 'spot-vm', remedy: 'replace' })) {
          failures.push(`spot remedy expected replace, got ${JSON.stringify(spotRem)}`);
        }

        for (const spec of [
          { host: 'spot-recover', tags: ['cloud:gcp', 'billing:spot'] },
          { host: 'fixed-recover', tags: ['cloud:gcp', 'billing:fixed'] },
        ]) {
          const plan = writeHost({
            op: 'add',
            host: spec.host,
            by: 'GUARDIAN',
            reason: 'spot-fixed-readiness-diff sim',
            kind: 'vm',
            addTags: spec.tags,
            roles: ['gate'],
            health: 'ready',
          }, { ledgerPath, now });
          if (plan.result !== 'applied') {
            failures.push(`writeHost(${spec.host}) expected applied, got ${plan.result}: ${plan.why}`);
          }
        }

        const ports: RecoveryPorts = {
          ssh: () => ({
            status: 0,
            stdout: [
              'os=Linux', 'bun=1.2.0', 'node=missing', 'git=2.40', 'repo=/test',
              'native=ok', 'pty_spawn=ok', 'disk_free_kb=99999999', 'mem_total_kb=99999999',
            ].join('\n'),
            stderr: '',
            startMs: nowMs,
            endMs: nowMs,
          }),
          snapshot: (h) => ({
            host: h.host,
            reachable: true,
            procs: [],
            registry: [],
          }),
          stage: (() => ({ outcome: 'steady' })) as unknown as RecoveryPorts['stage'],
        };

        const recoveryLines = recoverWorkers(workDir, ['spot-recover', 'fixed-recover'], now, ledgerPath, ports);
        const spotRecLine = recoveryLines.find(l => l.startsWith('spot-recover '));
        const fixedRecLine = recoveryLines.find(l => l.startsWith('fixed-recover '));
        if (!spotRecLine || !spotRecLine.includes('readiness=not-ready') || !spotRecLine.includes('remedy=replace(spot-vm)')) {
          failures.push(`spot recovery line missing remedy=replace(spot-vm): ${JSON.stringify(recoveryLines)}`);
        }
        if (!fixedRecLine || !fixedRecLine.includes('readiness=not-ready') || !fixedRecLine.includes('remedy=repair(fixed-vm via machine-life)')) {
          failures.push(`fixed recovery line missing remedy=repair(fixed-vm via machine-life): ${JSON.stringify(recoveryLines)}`);
        }

        ctx.recorder.event('spot-fixed-readiness-diff', {
          spotEdgeOk: spotEdgeRes.ok,
          fixedEdgeOk: fixedEdgeRes.ok,
          spotExpiredWhy: spotExpiredRes.why,
          spotRecalledWhy: spotRecalledRes.why,
          fixedExpiredWhy: fixedExpiredRes.why,
          spotRecLine,
          fixedRecLine,
        });

        return failures.length
          ? simWorldFailure('spot-fixed-readiness-diff failed', failures.join(' · '))
          : { ok: true };
      } finally {
        rmSync(workDir, { recursive: true, force: true });
      }
    },
  },
];
