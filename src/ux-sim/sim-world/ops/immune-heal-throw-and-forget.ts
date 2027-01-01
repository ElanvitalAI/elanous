// IMMUNE-HEAL-THROW-AND-FORGET — Fire-and-forget HEAL intake completes repair, probe, and single return to original position
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { healTick } from '../../../guardian/heal-loop.js';
import { failures, submitFailure } from '../../../kit/failure-inbox/index.js';
import { loadReadinessPolicy } from '../../../kit/host-readiness/index.js';
import { liveWriteRows, type SweepDeps } from '../../../kit/host-readiness/live.js';
import { resolveFacts } from '../../../kit/resource-facts/facts.js';
import { openMsgStore } from '../../../msg/msg-store.js';
import { readResourceLedger, recordWorldEvents, resourceLedgerPath } from '../../../resource-ledger/resource-ledger.js';
import { foldWorld } from '../../../resource-ledger/world-registry.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

type CaseMode = 'direct' | 'retry-after-fail';

async function runHealCase(baseDir: string, mode: CaseMode) {
  const root = join(baseDir, mode);
  mkdirSync(root, { recursive: true });
  let now = new Date('2026-12-21T00:00:00Z');
  const host = 'synthetic-worker';
  const ledger = resourceLedgerPath(root);
  recordWorldEvents([{
    event: 'world-actor',
    at: now.toISOString(),
    by: 'SIM',
    actor: {
      id: 'host:' + host,
      kind: 'host',
      host,
      registered: true,
      mode: 'owner',
      meta: { tags: ['role:gate', 'billing:fixed'], registryHealth: 'ready', paidApproved: true },
    },
  }], ledger);

  const facts = () => resolveFacts({
    actors: foldWorld(readResourceLedger(ledger), now).actors,
    ledger: null,
    policy: null,
    now,
  }).hosts;

  // Fire-and-forget: caller submits fault and leaves after durable intake receipt.
  const { id } = await submitFailure('Host runtime missing', { kind: 'host', ref: host, by: 'WATCH' }, root, +now);

  let repaired = false;
  let allowRepair = mode === 'direct';
  const phases: string[] = [];

  const deps = (): SweepDeps => ({
    policy: { ...loadReadinessPolicy(), roleChecks: { gate: ['gate_runtime'] } },
    done: null,
    hosts: facts(),
    now: () => now,
    tipEpoch: null,
    ssh: async () => {
      phases.push('probe');
      return {
        status: 0,
        stderr: '',
        startMs: +now,
        endMs: +now,
        stdout: [
          'tailnet=ok',
          'bun=1.3.4',
          'node=v25.8.2',
          'git=git version 2.43.0',
          'repo=/synthetic',
          'modules=/synthetic',
          'native=ok',
          'pty_spawn=ok',
          'disk_free_kb=209715200',
          'root_free_kb=314572800',   // since #61925 a server says its root disk too; without it the played server is never ready
          'mem_total_kb=33554432',
          'brain_auth=ok',
          'work_tree=true',
          'origin_url=https://example.invalid/repo.git',
          'git_name=sim',
          'git_email=sim@example.invalid',
          'epoch=' + (+now / 1000),
          'gate_runtime=' + (repaired ? 'ok' : 'missing'),
        ].join('\n'),
      };
    },
    apply: async () => {
      phases.push('repair');
      repaired = allowRepair;
      return repaired;
    },
    writeRows: rows => {
      phases.push('write');
      return liveWriteRows(rows, ledger, now);
    },
  });

  const readActions = () => readFileSync(join(root, 'loop-agents/heal/heal-actions.jsonl'), 'utf8')
    .trim()
    .split('\n')
    .map(line => JSON.parse(line) as { failure: string; ready: boolean; proof?: string })
    .filter(a => a.failure === id);

  const firstTick = await healTick(root, deps(), facts);

  let handoffCount = 0;
  let secondTickResolved = 0;
  if (mode === 'retry-after-fail') {
    const mail = openMsgStore(join(root, 'msg/messages.db'));
    try {
      handoffCount = mail.list('GUARDIAN', 0, 100).filter(m => m.refs?.includes('failure:' + id)).length;
    } finally {
      mail.close();
    }
    allowRepair = true;
    now = new Date(+now + 60_000);
    const retryTick = await healTick(root, deps(), facts);
    secondTickResolved = retryTick.resolved;
  }

  // Subsequent tick after closure must not re-repair or return a second time.
  now = new Date(+now + 60_000);
  const idleTick = await healTick(root, deps(), facts);

  const row = failures(root).find(r => r.id === id);
  const actions = readActions();
  const capOk = (facts()[0]?.capability as Record<string, { ok: boolean }> | undefined)?.gate_runtime?.ok === true;

  return {
    firstTickResolved: firstTick.resolved,
    secondTickResolved,
    idleTickResolved: idleTick.resolved,
    handoffCount,
    status: row?.status,
    closureSource: row?.closureSource,
    hasHostReadyProof: Boolean(row?.proof?.startsWith('host ready ' + host)),
    capOk,
    readyActionCount: actions.filter(a => a.ready).length,
    totalActionCount: actions.length,
    phasesBeforeIdle: phases.slice(0, 4),
  };
}

export const EXPECTED = {
  direct: {
    firstTickResolved: 1,
    secondTickResolved: 0,
    idleTickResolved: 0,
    handoffCount: 0,
    status: 'closed',
    closureSource: 'automatic',
    hasHostReadyProof: true,
    capOk: true,
    readyActionCount: 1,
    totalActionCount: 1,
    phasesBeforeIdle: ['probe', 'repair', 'probe', 'write'],
  },
  retryAfterFail: {
    firstTickResolved: 0,
    secondTickResolved: 1,
    idleTickResolved: 0,
    handoffCount: 1,
    status: 'closed',
    closureSource: 'automatic',
    hasHostReadyProof: true,
    capOk: true,
    readyActionCount: 1,
    totalActionCount: 2,
    phasesBeforeIdle: ['probe', 'repair', 'probe', 'write'],
  },
};

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'IMMUNE-HEAL-THROW-AND-FORGET',
    title: 'Fire-and-forget HEAL intake completes repair, probe, and single return to original position',
    async run(ctx) {
      // On mission workers TMPDIR (and thus ctx.universeRoot) lives under ~/.elanous, which
      // refuseProductionLedgerWriteInTest treats as prodInstanceRoot; use /tmp when needed.
      const scratchRoot = mkdtempSync('/tmp/immune-heal-');
      try {
        const direct = await runHealCase(scratchRoot, 'direct');
        const retryAfterFail = await runHealCase(scratchRoot, 'retry-after-fail');
        const observed = { direct, retryAfterFail };
        ctx.recorder.event('heal.throw-and-forget', observed);
        ctx.recorder.event('simkit.metric', {
          tasks: 2,
          completed: direct.readyActionCount + retryAfterFail.readyActionCount,
          hints: 0,
          calls: direct.totalActionCount + retryAfterFail.totalActionCount,
          costUsd: 0,
          timeMs: 120,
        });
        try {
          assert.deepEqual(observed, EXPECTED);
        } catch (err) {
          return simWorldFailure(
            `HEAL throw-and-forget observation mismatch: ${err instanceof Error ? err.message : String(err)}`,
            'heal-throw-and-forget: recovery did not return once',
          );
        }
        return { ok: true };
      } finally {
        rmSync(scratchRoot, { recursive: true, force: true });
      }
    },
  },
];
