// Network gate deficit from the real implementation pipeline to the fleet graph.
// The worker, gate, PR and remote host are fake devices; graph and mission reader are production code.
import { beforeAll, expect, test } from 'bun:test';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSelfImplement } from '../../self-implement/orchestrator.js';
import { seams } from '../../self-implement/test-seams.js';
import type { SelfImplementSeams } from '../../self-implement/orchestrator.js';
import { liveDeps, loadFleetConductorPolicy, readLedger, walkConductorGraph, type ConductorPorts } from './graph-nodes.js';

beforeAll(async () => {
  await Promise.all([import('../../self-implement/graph-stage-units.js'), import('../../task-orchestrator/surfaces/self-implement.js'), import('../../task-orchestrator/surfaces/pod-failure-reason.js')]);
}, 120_000);

test('fleet graph reads the orchestrator network deficit through its live mission adapter', async () => {
  const root = mkdtempSync(join(tmpdir(), 'gate-fleet-entry-'));
  const priorState = process.env.ELANOUS_STATE_DIR;
  process.env.ELANOUS_STATE_DIR = root;
  try {
    const features: string[] = [];
    let gates = 0;
    const s = seams({
      features,
      createWorktree: async ({ branch }) => ({ path: root, branch, resolvedBase: 'a'.repeat(40), invokedHead: 'a'.repeat(40) }),
      implement: async ({ feature }) => { features.push(feature); writeFileSync(join(root, 'implementation.txt'), 'kept implementation\n'); return { ok: true, summary: 'impl' }; },
      gate: async () => { gates++; return { passed: false, log: 'registry request ETIMEDOUT', reflectGateFacts: { introduced: 0, preexisting: 0, unknown: 1, childResponsibility: 'none' } }; },
      inspectCodexRotation: (() => ({ reason: 'no-candidate', candidateCount: 0, knownAccountCount: 0 })) as SelfImplementSeams['inspectCodexRotation'],
    });
    // source: .rules/30-harness/testing-gates.md — fake clock; exercise two gate-only retries.
    s.gateEnvRetry = { attempts: 2, delayMs: 0, sleep: async () => {} };
    // source: .rules/30-harness/testing-gates.md — allow rework so the no-rework assertion is meaningful.
    const result = await runSelfImplement({ feature: 'F', maxReworkRounds: 2, seams: s });
    expect(gates).toBe(3);
    expect(features).toHaveLength(1);
    expect(result).toMatchObject({ ok: false, stage: 'gate-failed', harvestable: true, prNumber: 7 });
    expect(readFileSync(join(root, 'implementation.txt'), 'utf8')).toBe('kept implementation\n');
    expect(result.detail).toBe('gate failed on an environment deficit (network-timeout) after gate-only retries; env-deficit, harvestable — implementation kept without rework');

    // The remote mission service is a fake device, but the status command and reader execute unchanged.
    const home = join(root, 'remote-home');
    const bin = join(home, '.local', 'share', 'elanous', 'bin');
    mkdirSync(bin, { recursive: true });
    const statusFile = join(home, 'mission-status.json');
    writeFileSync(statusFile, JSON.stringify({ status: 'failed', body: result.detail }));
    const eln = join(bin, 'eln');
    writeFileSync(eln, `#!/bin/sh\n[ "$1 $2 $3 $4" = 'mission status 12345678-1234-1234-1234-123456789abc --json' ] || exit 1\ncat '${statusFile}'\n`);
    chmodSync(eln, 0o755);
    const ssh = join(root, 'fake-ssh');
    writeFileSync(ssh, `#!/bin/sh\nHOME='${home}' /bin/sh -c "$2"\n`);
    chmodSync(ssh, 0o755);
    const fleetPolicy = loadFleetConductorPolicy();
    const simPolicy = { ...fleetPolicy, placement: { ...fleetPolicy.placement, sshArgv: [ssh] } };
    const live = liveDeps({ input: { vars: { seatState: root, stateRoot: root } } }, { policy: simPolicy });
    const dir = join(root, 'fleet');
    mkdirSync(dir, { recursive: true });
    // source: .rules/30-harness/testing-gates.md — a freshly placed mission has no prior attempts.
    writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals: { GATE: { id: 'GATE', batch: 'b', status: 'placed', attempts: 0 } }, batches: { b: { id: 'b', goals: ['GATE'], executionPath: 'mission', missionId: '12345678-1234-1234-1234-123456789abc', state: 'placed', host: 'spot-1' } } }));
    const ports = { boards: () => [], throughput: () => ({ lands: null, target: null }), boardList: () => [], hosts: () => ['spot-1'], proposalSnapshot: () => [], mail: () => true, readMission: live.ports.readMission } as unknown as ConductorPorts;
    const graph = await walkConductorGraph({ dir, policy: simPolicy, runId: 'gate-sim', now: new Date('2026-12-28T00:00:00Z'), ports });
    expect(graph.path).toContain('harvest');
    const harvested = readLedger({ dir }).batches.b?.outcomes?.[0];
    expect({ cause: harvested?.cause, owner: harvested?.owner, action: harvested?.action }).toEqual({ cause: 'gate-network-timeout', owner: 'GUARDIAN', action: 'Restore network access; keep the implementation for harvest without rework' });
  } finally {
    if (priorState === undefined) delete process.env.ELANOUS_STATE_DIR;
    else process.env.ELANOUS_STATE_DIR = priorState;
    rmSync(root, { recursive: true, force: true });
  }
});

test('fleet graph carries live workerState and reason into deadline-cancellation diagnostics without promoting observed state to cause', async () => {
  const root = mkdtempSync(join(tmpdir(), 'deadline-worker-state-'));
  try {
    const home = join(root, 'remote-home');
    const bin = join(home, '.local', 'share', 'elanous', 'bin');
    mkdirSync(bin, { recursive: true });
    const statusFile = join(home, 'mission-status.json');
    const eln = join(bin, 'eln');
    writeFileSync(eln, `#!/bin/sh
case "$1 $2" in
  "mission status") cat '${statusFile}' ;;
  "mission cancel") echo '{"status":"cancelled"}' ;;
  *) exit 1 ;;
esac
`);
    chmodSync(eln, 0o755);
    const ssh = join(root, 'fake-ssh');
    writeFileSync(ssh, `#!/bin/sh\nHOME='${home}' /bin/sh -c "$2"\n`);
    chmodSync(ssh, 0o755);
    const fleetPolicy = loadFleetConductorPolicy();
    const simPolicy = { ...fleetPolicy, placement: { ...fleetPolicy.placement, sshArgv: [ssh] } };
    const placedAt = '2026-12-31T16:05:52.459Z';
    const lateNow = new Date(Date.parse(placedAt) + (simPolicy.yield.missionDeadlineMin + 1) * 60_000);

    const runCase = async (name: string, statusPayload: Record<string, unknown>) => {
      const dir = join(root, name);
      mkdirSync(dir, { recursive: true });
      writeFileSync(statusFile, JSON.stringify(statusPayload));
      const missionId = 'e1b53c55-74bc-4917-bd34-38d9c59b753d';
      writeFileSync(join(dir, 'ledger.json'), JSON.stringify({
        goals: { REPAIR: { id: 'REPAIR', kind: 'implement', title: 'REPAIR', version: 'test', world: 'ops', priority: 'P0', done: '', route: 'goal', why: '', status: 'placed', batch: 'b', host: 'msb1', attempts: 0, at: placedAt, triedHosts: [] } },
        batches: { b: { id: 'b', at: placedAt, host: 'msb1', executionPath: 'mission', missionId, state: 'placed', goals: ['REPAIR'], account: null } },
      }));
      const live = liveDeps({ input: { vars: { seatState: root, stateRoot: root } } }, { policy: simPolicy });
      const ports = {
        boards: () => [], throughput: () => ({ lands: null, target: null }), boardList: () => [],
        hosts: () => ['msb1'], proposalSnapshot: () => [], mail: () => true,
        readMission: live.ports.readMission, cancelMission: live.ports.cancelMission,
      } as unknown as ConductorPorts;
      await walkConductorGraph({ dir, policy: simPolicy, runId: `deadline-${name}`, now: lateNow, ports });
      const outcome = readLedger({ dir }).batches.b?.outcomes?.[0];
      const events = readFileSync(join(dir, 'events.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
      const cancelled = events.find(e => e.kind === 'mission-cancelled');
      return { outcome, cancelled };
    };

    const oversizedSecret = 'waiting on lock; token=sk-proj-abcdefghijklmnopqrstuvwxyz123456\n' + 'x'.repeat(200);
    const stalled = await runCase('stalled', { status: 'running', replies: [], workerState: { state: 'stalled', reason: oversizedSecret } });
    expect(stalled.cancelled?.cause).toBe('unknown');
    expect(stalled.cancelled?.workerState).toBe('stalled');
    expect(stalled.cancelled?.workerReason).toBeDefined();
    expect(stalled.cancelled?.workerReason.length).toBeLessThanOrEqual(120);
    expect(stalled.cancelled?.workerReason).not.toContain('abcdefghijklmnopqrstuvwxyz123456');
    expect(stalled.cancelled?.workerReason).not.toContain(';');
    expect(stalled.cancelled?.workerReason).not.toContain('\n');
    expect(stalled.outcome?.reason).toContain('cause=unknown; workerState=stalled; workerReason=');
    expect(stalled.outcome?.reason).not.toContain('abcdefghijklmnopqrstuvwxyz123456');

    const approval = await runCase('needs-approval', { status: 'running', replies: [], workerState: { state: 'needs-approval', reason: 'allow command execution' } });
    expect(approval.cancelled?.cause).toBe('unknown');
    expect(approval.cancelled?.workerState).toBe('needs-approval');
    expect(approval.cancelled?.workerReason).toBe('allow command execution');
    expect(approval.outcome?.reason).toContain('cause=unknown; workerState=needs-approval; workerReason=allow command execution');

    const uninformative = await runCase('working', { status: 'running', replies: [], workerState: { state: 'working' } });
    expect(uninformative.cancelled?.cause).toBe('unknown');
    expect(uninformative.cancelled?.workerState).toBeUndefined();
    expect(uninformative.cancelled?.workerReason).toBeUndefined();
    expect(uninformative.outcome?.reason).toContain('cause=unknown');
    expect(uninformative.outcome?.reason).not.toContain('workerState=');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
