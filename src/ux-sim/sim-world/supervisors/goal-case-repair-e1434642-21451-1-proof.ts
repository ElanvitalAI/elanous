// GOAL-CASE-REPAIR-E1434642-21451-1-PROOF — Prove HEAL action evidence reflects real healTick restore, failure, idle, and unavailable states
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { healTick } from '../../../guardian/heal-loop.js';
import { submitFailure } from '../../../kit/failure-inbox/index.js';
import { readAcctPolicy } from '../../../kit/fleet-audit/accountability.js';
import { readFleetReading, type FleetMember } from '../../../kit/fleet-audit/index.js';
import { loadReadinessPolicy } from '../../../kit/host-readiness/index.js';
import { liveWriteRows } from '../../../kit/host-readiness/live.js';
import { resolveFacts } from '../../../kit/resource-facts/facts.js';
import { agentHome, fileAgentMemory } from '../../../loop-agent/memory.js';
import { tickAgent, type AgentPorts } from '../../../loop-agent/runtime.js';
import { createFleetAuditBody, type FleetAuditDeps } from '../../../loop-agent/v3/fleet-audit-kind.js';
import { GRAPH_BODY_TICK, readGraphBody } from '../../../loop-agent/v3/graph-body.js';
import { readResourceLedger, recordWorldEvents, resourceLedgerPath } from '../../../resource-ledger/resource-ledger.js';
import { foldWorld } from '../../../resource-ledger/world-registry.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { seedAgent } from './fleet-audit.js';

const T0 = Date.parse('2026-12-31T10:00:00.000Z');
const MIN = 60_000; // scenario clock unit (1 minute)

function makeAuditor(root: string, kpis: () => number) {
  const member: FleetMember = { id: 'heal', l0: 'TC', trigger: null, cadenceMin: 15 };
  const requests: Array<{ id: string; evidence: string }> = [];
  const deps: FleetAuditDeps = {
    members: () => [member],
    reading: (m, now, window) => readFleetReading(root, m, now, window),
    acctPolicy: () => readAcctPolicy(),
    refire: () => ({ ok: true, line: 'queued' }),
    post: () => null,
    bus: () => 'posted',
    notify: () => true,
    effectReading: () => ({ value: kpis(), direction: 'higher', target: 0.8 }),
    repairGoal: (id, evidence) => { requests.push({ id, evidence }); return 'opened'; },
  };
  const card = readGraphBody('supervisor-auditor-agent').card;
  const body = createFleetAuditBody({ stateRoot: root, card }, deps);
  const ports: AgentPorts = { memory: fileAgentMemory(root, card.id, card.supervisor), post: () => null, beat: () => {} };
  const tick = (atMs: number) => tickAgent(card, body, ports, new Date(atMs), { graph: GRAPH_BODY_TICK, ...(card.policies ? { policies: card.policies } : {}) });
  const latest = () => JSON.parse(readFileSync(join(agentHome(root, card.id), 'audit', 'latest.json'), 'utf8')) as {
    organs?: Array<{ id: string; ineffective: number; rounds: Array<{ actions: Array<{ action: string; target: string; what: string }> | null; failedActions?: Array<{ action: string; target: string; what: string; reason: string | null }>; evidenceStatus?: string }> }>;
  };
  return { tick, latest, requests };
}

function seedWorldHost(ledger: string, host: string, now: Date) {
  recordWorldEvents([{
    event: 'world-actor',
    at: now.toISOString(),
    by: 'SIM',
    actor: {
      id: `host:${host}`,
      kind: 'host',
      host,
      registered: true,
      mode: 'owner',
      meta: { tags: ['role:gate', 'billing:fixed'], paidApproved: true, registryHealth: 'ready' },
    },
  }], ledger);
}

function makeWorldReaders(ledger: string, now: () => Date) {
  const world = () => resolveFacts({ actors: foldWorld(readResourceLedger(ledger), now()).actors, ledger: null, policy: null, now: now() });
  return { facts: () => world().hosts, left: () => world().retiredHosts ?? [] };
}

function sshStdout(nowMs: number, gateRuntime: 'ok' | 'missing'): string {
  return [
    'os=Linux', 'arch=aarch64', 'tailnet=ok', 'bun=1.3.4', 'node=v25.8.2', 'git=git version 2.43.0',
    'repo=/synthetic', 'modules=/synthetic', 'native=ok', 'disk_free_kb=209715200', 'root_free_kb=314572800',
    'mem_total_kb=33554432', 'data_disk=ok', 'root_scratch=ok', 'brain_auth=ok', 'brain_login=ok',
    'impl_role=ok', 'worker_identity=ok', 'gh_auth=ok', 'gh=ok', 'codex=ok', 'work_tree=true',
    'origin_url=https://example.invalid/sim.git', 'pty_spawn=ok', 'git_name=sim', 'git_email=sim@example.invalid',
    `epoch=${nowMs / 1000}`, `head_epoch=${nowMs / 1000}`, `gate_runtime=${gateRuntime}`,
  ].join('\n');
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'GOAL-CASE-REPAIR-E1434642-21451-1-PROOF',
    title: 'Prove HEAL action evidence reflects real healTick restore, failure, idle, and unavailable states',
    async run(ctx) {
      // 1. W1 + C1 + W2: Real healTick repair success (improving KPI) followed by failed repair attempt
      const repairRoot = join(ctx.universeRoot, 'heal-repair');
      seedAgent(repairRoot, { id: 'heal', l0: 'TC', tickAgoMin: 0, kpiOk: false, breachAgoMin: 10 }, T0);
      const ledger = resourceLedgerPath(repairRoot);
      seedWorldHost(ledger, 'sim-host-ok', new Date(T0));
      seedWorldHost(ledger, 'sim-host-fail', new Date(T0));
      let kpiVal = 0.55;
      const auditor = makeAuditor(repairRoot, () => kpiVal);
      await auditor.tick(T0);

      await submitFailure('Host runtime missing', { kind: 'host', ref: 'sim-host-ok', by: 'WATCH' }, repairRoot, T0 + MIN);
      const policy = { ...loadReadinessPolicy(), roleChecks: { gate: ['gate_runtime'] } };
      let tickNow = new Date(T0 + 5 * MIN);
      const readers = makeWorldReaders(ledger, () => tickNow);
      const okTick = await healTick(repairRoot, {
        policy, done: null, hosts: readers.facts(), now: () => tickNow, tipEpoch: null,
        ssh: async () => ({ status: 0, stderr: '', startMs: +tickNow, endMs: +tickNow, stdout: sshStdout(+tickNow, 'ok') }),
        apply: async () => true,
        writeRows: rows => liveWriteRows(rows, ledger, tickNow),
      }, readers.facts, readers.left);
      assert.equal(okTick.resolved, 1, `W1/C1: expected healTick to resolve sim-host-ok, got ${JSON.stringify(okTick)} / ${readFileSync(join(repairRoot, 'loop-agents/heal/heal-actions.jsonl'), 'utf8')}`);

      kpiVal = 0.65;
      await auditor.tick(T0 + 15 * MIN);
      const afterRepair = auditor.latest().organs?.find(o => o.id === 'heal');
      assert.ok(afterRepair, 'W1/C1: heal organ missing from audit/latest.json');
      assert.equal(afterRepair.rounds.length, 1);
      assert.ok((afterRepair.rounds[0]?.actions?.length ?? 0) >= 1, `W1/C1: expected recorded HEAL action, got ${JSON.stringify(afterRepair.rounds[0])}`);
      assert.equal(afterRepair.rounds[0]?.actions?.[0]?.target, 'sim-host-ok');
      assert.equal(afterRepair.rounds[0]?.evidenceStatus, 'acted');
      assert.equal(afterRepair.ineffective, 0, 'W1/C1: improving round with HEAL action must not count as actionless/ineffective');
      assert.equal(auditor.requests.length, 0);

      // W2: failed-attempt round
      await submitFailure('Host runtime missing', { kind: 'host', ref: 'sim-host-fail', by: 'WATCH' }, repairRoot, T0 + 16 * MIN);
      tickNow = new Date(T0 + 20 * MIN);
      const failTick = await healTick(repairRoot, {
        policy, done: null, hosts: readers.facts(), now: () => tickNow, tipEpoch: null,
        ssh: async () => ({ status: 0, stderr: '', startMs: +tickNow, endMs: +tickNow, stdout: sshStdout(+tickNow, 'missing') }),
        apply: async () => false,
        writeRows: rows => liveWriteRows(rows, ledger, tickNow),
      }, readers.facts, readers.left);
      assert.equal(failTick.resolved, 0, 'W2: expected failed healTick not to resolve');

      kpiVal = 0.62;
      await auditor.tick(T0 + 30 * MIN);
      const afterFail = auditor.latest().organs?.find(o => o.id === 'heal');
      const failRound = afterFail?.rounds[1];
      assert.deepEqual(failRound?.actions, [], 'W2: failed repair must not fabricate successful actions');
      assert.equal(failRound?.evidenceStatus, 'failed', 'W2: failed repair must preserve failed distinction');
      assert.ok((failRound?.failedActions?.length ?? 0) >= 1, 'W2: failedActions must record the failed attempt');
      assert.equal(failRound?.failedActions?.[0]?.target, 'sim-host-fail');

      // 2. W3: Genuinely idle healTick round
      const idleRoot = join(ctx.universeRoot, 'heal-idle');
      seedAgent(idleRoot, { id: 'heal', l0: 'TC', tickAgoMin: 0, kpiOk: false, breachAgoMin: 10 }, T0);
      const idleAuditor = makeAuditor(idleRoot, () => 0.55);
      await idleAuditor.tick(T0);
      const idleNow = new Date(T0 + 5 * MIN);
      const idleTick = await healTick(idleRoot, {
        policy, done: null, hosts: [], now: () => idleNow, tipEpoch: null,
        ssh: async () => ({ status: 0, stderr: '', startMs: +idleNow, endMs: +idleNow, stdout: '' }),
        apply: async () => false,
        writeRows: rows => rows.length,
      }, () => [], () => []);
      assert.equal(idleTick.processed, 0, 'W3: expected idle healTick processed === 0');
      await idleAuditor.tick(T0 + 15 * MIN);
      const idleOrgan = idleAuditor.latest().organs?.find(o => o.id === 'heal');
      assert.deepEqual(idleOrgan?.rounds[0]?.actions, [], 'W3: idle round must have empty actions');
      assert.equal(idleOrgan?.rounds[0]?.evidenceStatus, 'idle', 'W3: idle round must be recorded as idle');

      // 3. W4a: Missing action log and journal
      const missingRoot = join(ctx.universeRoot, 'heal-missing');
      seedAgent(missingRoot, { id: 'heal', l0: 'TC', tickAgoMin: 0, kpiOk: false, breachAgoMin: 10 }, T0);
      const missingAuditor = makeAuditor(missingRoot, () => 0.55);
      await missingAuditor.tick(T0);
      await missingAuditor.tick(T0 + 15 * MIN);
      const missingOrgan = missingAuditor.latest().organs?.find(o => o.id === 'heal');
      if (missingOrgan?.rounds[0]?.actions !== null || missingOrgan?.rounds[0]?.evidenceStatus !== 'unavailable') {
        return simWorldFailure('W4a: missing HEAL log/journal not surfaced as unavailable', JSON.stringify(missingOrgan));
      }
      assert.equal(missingOrgan.ineffective, 0, 'W4a: unavailable evidence must not increment ineffective');

      // 4. W4b: Unreadable/corrupt heal-actions.jsonl
      const corruptRoot = join(ctx.universeRoot, 'heal-corrupt');
      seedAgent(corruptRoot, { id: 'heal', l0: 'TC', tickAgoMin: 0, kpiOk: false, breachAgoMin: 10 }, T0);
      writeFileSync(join(agentHome(corruptRoot, 'heal'), 'heal-actions.jsonl'), '{corrupt-json\n');
      const corruptAuditor = makeAuditor(corruptRoot, () => 0.55);
      await corruptAuditor.tick(T0);
      await corruptAuditor.tick(T0 + 15 * MIN);
      const corruptOrgan = corruptAuditor.latest().organs?.find(o => o.id === 'heal');
      if (corruptOrgan?.rounds[0]?.actions !== null || corruptOrgan?.rounds[0]?.evidenceStatus !== 'unavailable') {
        return simWorldFailure('W4b: corrupt HEAL log not surfaced as unavailable', JSON.stringify(corruptOrgan));
      }
      assert.equal(corruptOrgan.ineffective, 0, 'W4b: corrupt log must not increment ineffective');

      ctx.recorder.event('heal-audit-evidence-verified', {
        acted: afterRepair.rounds[0],
        failed: failRound,
        idle: idleOrgan.rounds[0],
        missing: missingOrgan.rounds[0],
        corrupt: corruptOrgan.rounds[0],
      });
      return { ok: true };
    },
  },
];
