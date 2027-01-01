// Partial evidence: delivered DSP failure replay, synthetic audit and runtime hold behavior; production line remains unmeasured.
import { strict as assert } from 'node:assert';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { readAcctPolicy } from '../../../kit/fleet-audit/accountability.js';
import { readFleetReading } from '../../../kit/fleet-audit/index.js';
import { agentHome, fileAgentMemory } from '../../../loop-agent/memory.js';
import { tickAgent, type AgentBody, type AgentPorts } from '../../../loop-agent/runtime.js';
import { livePorts } from '../../../loop-agent/live.js';
import { loadCard } from '../../../loop-agent/card.js';
import { createBody as createDspBody, type DspDeps } from '../../../loop-agent/bodies/hand-steward.js';
import { liveRecoveryHold, requestRecovery } from '../../../kit/op-phase/live.js';
import { GRAPH_BODY_TICK, readGraphBody } from '../../../loop-agent/v3/graph-body.js';
import { createFleetAuditBody, liveFleetAuditDeps, type FleetAuditDeps } from '../../../loop-agent/v3/fleet-audit-kind.js';
import { getElanousConfigDirOverride, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { listChecklist } from '../../../release-loop/checklist.js';
import { liveWorkingVersion } from '../../../release-loop/working-version.js';
import { seedAgent } from './fleet-audit.js';
import { simWorldScenarios as deliveredDspScene } from './heal-fix-auditor-organ-dsp-ineffective-kpi-2612300010.js';
import { addHold, holdOverTarget, readHolds } from '../../../hold-ledger/hold-ledger.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'HEAL-FIX-AUDITOR-ORGAN-DSP-INEFFECTIVE-KPI-2612300010-REST-REMAINING',
  title: 'A scoped hold no longer covers its target at the deadline',
  async run(ctx) {
    // Replay the delivered incident input through its actual DSP tick and preserve its failure assertions.
    const delivered = await deliveredDspScene[0]!.run(ctx);
    assert.equal(delivered.ok, true, 'original DSP failed wake remains a failure and does not send a hint');
    // Run the delivered DSP regression suite too: failed and successful wakes, released work,
    // parked mail and numeric mail are distinct branches of the original change.
    const suite = spawnSync(process.execPath, ['test', 'src/loop-agent/bodies/dsp.test.ts'], {
      cwd: resolve(import.meta.dir, '../../../..'), encoding: 'utf8', timeout: 120_000,
      env: { ...process.env, FORCE_COLOR: '0' },
    });
    const suiteOutput = `${suite.stdout ?? ''}\n${suite.stderr ?? ''}`;
    assert.equal(suite.status, 0, `delivered DSP regression suite succeeds: ${suiteOutput.slice(-2000)}`);
    assert.match(suiteOutput, /\b0 fail\b/, 'delivered DSP regression suite has no failures');
    assert.ok(Number(suiteOutput.match(/\b(\d+) pass\b/)?.[1] ?? 0) >= 28, 'delivered DSP regression suite runs at least 28 tests');
    // The auditor KPI history is synthetic; the original scene contains no auditor readings.
    const auditRoot = join(ctx.universeRoot, 'audit');
    const times = ['2026-12-30T00:00:00.000Z', '2026-12-30T00:15:00.000Z', '2026-12-30T00:30:00.000Z', '2026-12-30T00:45:00.000Z'];
    const member = { id: 'dsp', l0: 'OP', trigger: null, cadenceMin: 15 };
    seedAgent(auditRoot, { id: 'dsp', l0: 'OP', tickAgoMin: 0, kpiOk: false, breachAgoMin: 10 }, Date.parse(times[0]!));
    const repairs: string[] = [];
    const registered: string[] = [];
    const card = readGraphBody('supervisor-auditor-agent').card;
    const deps: FleetAuditDeps = {
      members: () => [member], reading: (m, now, window) => readFleetReading(auditRoot, m, now, window),
      acctPolicy: () => readAcctPolicy(), effectReading: () => ({ value: 5, direction: 'higher' }),
      refire: () => ({ ok: true, line: 'queued' }), post: () => null, bus: () => 'posted', notify: () => true,
      repairGoal: (organ, evidence, now) => {
        const prior = getElanousConfigDirOverride(), source = getElanousConfigDirOverrideSource();
        try {
          setElanousConfigDir(auditRoot, 'flag');
          const result = liveFleetAuditDeps({ stateRoot: auditRoot, card }).repairGoal!(organ, evidence, now);
          registered.push(...listChecklist(liveWorkingVersion().version).items.filter(i => i.id.startsWith('HEAL-FIX-AUDITOR-ORGAN-DSP-INEFFECTIVE-KPI-')).map(i => i.id));
          repairs.push(organ);
          return result;
        } finally { if (prior) setElanousConfigDir(prior, source); else resetElanousConfigDir(); }
      },
    };
    const body = createFleetAuditBody({ stateRoot: auditRoot, card }, deps);
    const ports: AgentPorts = { memory: fileAgentMemory(auditRoot, card.id, card.supervisor), post: () => null, beat: () => {} };
    for (const at of times) await tickAgent(card, body, ports, new Date(at), { graph: GRAPH_BODY_TICK, ...(card.policies ? { policies: card.policies } : {}) });
    const audit = JSON.parse(readFileSync(join(agentHome(auditRoot, card.id), 'audit', 'latest.json'), 'utf8'));
    const dsp = audit.organs.find((x: { id: string }) => x.id === 'dsp');
    assert.deepEqual(dsp.rounds.map((r: { before: number; after: number; change: number }) => [r.before, r.after, r.change]), [[5, 5, 0], [5, 5, 0], [5, 5, 0]], 'three synthetic ineffective DSP rounds are recorded');
    assert.deepEqual(repairs, ['dsp'], 'the auditor requests one DSP repair after three ineffective rounds');
    assert.deepEqual(registered, ['HEAL-FIX-AUDITOR-ORGAN-DSP-INEFFECTIVE-KPI-2612300045'], 'the real repair door registers the DSP ineffective KPI cell');
    ctx.recorder.event('synthetic-dsp-audit', { rounds: dsp.rounds, repairs });
    // Inject the observed cause as a recovery incident; the auditor's repair-goal port does not itself create a phase.
    const phaseRoot = join(ctx.universeRoot, 'phase');
    const phaseStart = new Date('2026-12-30T00:45:00.000Z');
    const phase = requestRecovery(phaseRoot, { cause: 'auditor organ dsp ineffective KPI', count: 3, hands: ['HAND-23'], owner: 'DSP', kinds: [], cells: ['READY-HELD'] }, phaseStart);
    assert.ok(phase.desired, 'the recovery incident opens a timed phase');
    const dspCard = loadCard('dsp');
    const assigned: string[] = [];
    const hands: Array<{ seat: string; state: 'idle' | 'working' }> = [{ seat: 'HAND-A', state: 'idle' }, { seat: 'HAND-B', state: 'idle' }];
    const cells = [{ id: 'READY-HELD', title: 'held', status: 'yellow', priority: 'P0', paths: [] }, { id: 'READY-FREE', title: 'free', status: 'yellow', priority: 'P1', paths: [] }];
    const dspDeps: DspDeps = {
      readHands: () => hands, readCells: () => ({ version: '0.4.33', cells }), readHints: () => ({}),
      hint: (cell, seat) => { assigned.push(`${cell}@${seat}`); hands.find(h => h.seat === seat)!.state = 'working'; cells.find(c => c.id === cell)!.status = 'green'; },
      unhint: () => false, modelFor: () => ({ line: 'fixture', tier: 'easy' }), post: () => 123, wake: () => 'woke',
      readRecovery: now => liveRecoveryHold(phaseRoot, now.getTime()),
    };
    const dspBody = createDspBody({ stateRoot: phaseRoot, card: dspCard }, dspDeps);
    const dspPorts: AgentPorts = { memory: fileAgentMemory(phaseRoot, dspCard.id, dspCard.supervisor), post: () => 123, beat: () => {} };
    await tickAgent(dspCard, dspBody, dspPorts, new Date('2026-12-30T00:46:00.000Z'));
    assert.deepEqual(assigned, ['READY-FREE@HAND-A'], 'DSP dispatches the unrelated cell during the recovery hold');
    await tickAgent(dspCard, dspBody, dspPorts, new Date('2026-12-30T01:15:00.000Z'));
    assert.deepEqual(assigned, ['READY-FREE@HAND-A', 'READY-HELD@HAND-B'], 'DSP dispatches the held cell at phase expiry without a manual resolution');
    assert.equal(liveRecoveryHold(phaseRoot, Date.parse('2026-12-30T01:15:00.000Z')), null, 'recovery hold is absent at expiry');
    ctx.recorder.event('dsp-recovery-expiry', { assigned });
    const root = join(ctx.universeRoot, 'holds');
    const start = new Date('2026-12-30T00:10:00.000Z');
    const before = new Date('2026-12-30T00:10:59.999Z');
    const deadline = new Date('2026-12-30T00:11:00.000Z');
    addHold(root, { owner: 'DSP', by: 'DSP', cells: ['HELD'], reason: 'ineffective KPI', unlock: 'review the KPI', ttlMs: 60_000 }, { now: start, fact: null });
    const live = readHolds(root, before);
    assert.equal(holdOverTarget(live, 'HELD', before)?.id, 'H-1', 'held target waits before the deadline');
    assert.equal(holdOverTarget(live, 'OTHER', before), null, 'unrelated target is not covered');
    // The runtime owns scheduling and the real live port owns ledger lookup; only the external work is fake.
    const worker = { ...card, id: 'sim-line-worker', startLevel: 'live' as const,
      rights: { ...card.rights, actions: ['work'], maxPerTick: 2, cooldownMin: 0 },
      authority: { executes: ['work'], undo: {}, limits: [], respectHold: true } };
    const completed: string[] = [];
    const workerBody: AgentBody = {
      observe: () => ({ kpi: 1, subjects: [], facts: [] }),
      plan: () => [{ action: 'work', target: 'HELD', why: 'retry held work' }, { action: 'work', target: 'OTHER', why: 'continue unrelated work' }],
      actions: { work: { describe: 'work', run: target => { completed.push(target); return { ok: true, line: `completed ${target}` }; } } },
    };
    const livePort = livePorts(worker, { stateRoot: root, llm: false });
    const workerPorts: AgentPorts = { memory: livePort.memory, holdOn: livePort.holdOn, post: () => null, beat: () => {} };
    try {
      await tickAgent(worker, workerBody, workerPorts, before, { graph: GRAPH_BODY_TICK });
      assert.deepEqual(completed, ['OTHER'], 'unrelated work actually executes while the held target waits');
      await tickAgent(worker, workerBody, workerPorts, deadline, { graph: GRAPH_BODY_TICK });
      assert.deepEqual(completed, ['OTHER', 'HELD', 'OTHER'], 'next tick executes held work at expiry without a lift');
    } finally { livePort.close(); }
    const expired = readHolds(root, deadline);
    assert.equal(expired[0]?.state, 'expired', 'hold expires exactly at its deadline');
    assert.equal(holdOverTarget(expired, 'HELD', deadline), null, 'held target becomes eligible without a lift');
    ctx.recorder.event('hold-scope-and-expiry', { before: live[0]?.state, atDeadline: expired[0]?.state });
    return { ok: true };
  },
}];
