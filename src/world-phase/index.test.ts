import { afterEach, describe, expect, test } from 'bun:test';
import { Database } from 'bun:sqlite';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { readPhase } from '../../scripts/memory-lifecycle-graph-node.js';
import { BUILTIN_KIT_KINDS, getNodeKind, hasNodeKind } from '../graph-kinds/registry.js';
import { executeKitNode } from '../graph-runner/kit-node-kinds.js';
import { INSTALLED_KITS } from '../loop-agent/v3/node-kinds.js';
import { runSimWorldPackInProcess, SIM_WORLD_PACK_ROOT } from '../ux-sim/sim-world/kernel.js';
import {
  WORLD_PHASES,
  defaultWorldPhasePolicyPath,
  evaluatePhaseGuard,
  loadWorldPhasePolicy,
  readWorldPhase,
  recordWorldPhaseFact,
  worldPhaseRailAllowed,
} from './index.js';

const REPO = resolve(import.meta.dir, '../..');
const POLICY_PATH = defaultWorldPhasePolicyPath(REPO);
const temps: string[] = [];

afterEach(() => {
  while (temps.length) rmSync(temps.pop()!, { recursive: true, force: true });
});

describe('WORLD-PHASE-FACT', () => {
  test('loads world-phase policy YAML and registers kit:phase-guard in graph-kinds + INSTALLED_KITS', () => {
    const policy = loadWorldPhasePolicy(POLICY_PATH);
    expect(policy.version).toBe(1);
    for (const phase of WORLD_PHASES) {
      expect(typeof policy.phases[phase].rail).toBe('boolean');
    }
    expect(policy.phases['dev-normal'].rail).toBe(true);
    expect(policy.phases['hard-rehearsal'].rail).toBe(false);
    expect(policy.phases['gate-window'].rail).toBe(false);
    expect(policy.phases.unknown.rail).toBe(false);

    expect(BUILTIN_KIT_KINDS.some((k) => k.kind === 'kit:phase-guard')).toBe(true);
    expect(hasNodeKind('harness', 'kit:phase-guard')).toBe(true);
    expect(hasNodeKind('workflow', 'kit:phase-guard')).toBe(true);
    expect(getNodeKind('harness', 'kit:phase-guard')?.run).toEqual({ kit: { name: 'phase-guard' } });
    expect(INSTALLED_KITS).toContain('phase-guard');
  });

  test('publishes and reads world.phase ledger facts and prefers ledger over legacy PHASE.json', () => {
    const stateRoot = mkdtempSync(join(tmpdir(), 'world-phase-ledger-'));
    temps.push(stateRoot);

    // Missing source -> unknown
    const empty = readWorldPhase({ root: stateRoot, policyPath: POLICY_PATH });
    expect(empty.phase).toBe('unknown');
    expect(empty.source).toBe('unknown');
    expect(worldPhaseRailAllowed({ root: stateRoot, policyPath: POLICY_PATH })).toBeNull();

    // Write legacy PHASE.json = publish, then publish ledger world.phase = dev-normal -> ledger wins
    const legacyDir = join(stateRoot, 'elanous-hq/seat-state/OP');
    mkdirSync(legacyDir, { recursive: true });
    writeFileSync(join(legacyDir, 'PHASE.json'), JSON.stringify({ phase: 'publish' }));

    const pub = recordWorldPhaseFact({ phase: 'dev-normal', source: 'release-rocket', root: stateRoot });
    expect(pub.ok).toBe(true);

    const snap = readWorldPhase({ root: stateRoot, policyPath: POLICY_PATH });
    expect(snap.phase).toBe('dev-normal');
    expect(snap.source).toBe('ledger');
    expect(snap.writer).toBe('release-rocket');
    expect(snap.rules.rail).toBe(true);
    expect(worldPhaseRailAllowed({ root: stateRoot, policyPath: POLICY_PATH })).toBe(true);
    expect(readPhase(stateRoot)).toBe('dev-normal');

    // Update world.phase -> gate-window
    recordWorldPhaseFact({ phase: 'gate-window', source: 'release-rocket', root: stateRoot });
    expect(readWorldPhase({ root: stateRoot, policyPath: POLICY_PATH }).phase).toBe('gate-window');
    expect(worldPhaseRailAllowed({ root: stateRoot, policyPath: POLICY_PATH })).toBe(false);
  });

  test('evaluatePhaseGuard logs both skipped (denied phase) and unknown (unreadable source) rows to logs.db', async () => {
    const stateRoot = mkdtempSync(join(tmpdir(), 'world-phase-guard-'));
    temps.push(stateRoot);

    // 1) Missing/unreadable ledger -> fail-open ok + logs.db 'unknown' row
    const unknownRes = evaluatePhaseGuard({
      deny: ['hard-rehearsal', 'gate-window'],
      root: stateRoot,
      policyPath: POLICY_PATH,
      graphId: 'scheduled-maintenance',
      runId: 'run-unknown',
    });
    expect(unknownRes.outcome).toBe('ok');
    expect(unknownRes.allowed).toBe(true);
    expect(unknownRes.phase).toBe('unknown');
    expect(unknownRes.loggedEvent).toBe('unknown');

    // 2) Publish hard-rehearsal via kit:phase-guard (write) then guard -> outcome 'skipped' + logs.db 'skipped' row
    const writeNode = await executeKitNode({
      kitName: 'phase-guard',
      action: 'write',
      inputs: { stateRoot, phase: 'hard-rehearsal', source: 'release' },
      root: stateRoot,
      artifactsDir: join(stateRoot, 'artifacts'),
    });
    expect(writeNode.ok).toBe(true);

    const guardNode = await executeKitNode({
      kitName: 'phase-guard',
      action: 'guard',
      inputs: {
        stateRoot,
        policyPath: POLICY_PATH,
        deny: ['hard-rehearsal', 'gate-window'],
        graphId: 'scheduled-maintenance',
        runId: 'run-denied',
      },
      root: stateRoot,
      artifactsDir: join(stateRoot, 'artifacts'),
    });
    expect(guardNode.ok).toBe(true);
    expect(guardNode.outcome).toBe('skipped');

    // Verify BOTH rows exist in logs.db under category = 'world.phase'
    const db = new Database(join(stateRoot, 'logs', 'logs.db'), { readonly: true });
    try {
      const rows = db
        .query("SELECT event, data FROM logs WHERE category = 'world.phase' ORDER BY id ASC")
        .all() as Array<{ event: string; data: string }>;
      expect(rows.map((r) => r.event)).toEqual(['unknown', 'skipped']);
      expect(JSON.parse(rows[0]!.data)).toMatchObject({ phase: 'unknown', graphId: 'scheduled-maintenance', runId: 'run-unknown' });
      expect(JSON.parse(rows[1]!.data)).toMatchObject({ phase: 'hard-rehearsal', graphId: 'scheduled-maintenance', runId: 'run-denied' });
    } finally {
      db.close();
    }
  });
});

test('PHASE-EXPIRY-RESTORES-PRIOR · C1 E1 U1', async () => {
  const only = 'GOAL-PHASE-EXPIRY-RESTORES-PRIOR-PROOF';
  const runDir = mkdtempSync(join(tmpdir(), 'phase-expiry-'));
  temps.push(runDir);
  const { rows } = await runSimWorldPackInProcess({
    world: 'supervisors', only, engine: 'graph', seed: 1, runDir, packRoot: SIM_WORLD_PACK_ROOT,
    expectFile: join(SIM_WORLD_PACK_ROOT, 'expect', 'supervisors', only + '.json'), expectBaseFile: null,
  });
  expect(rows).toEqual([expect.objectContaining({ scenario: only, verdict: 'pass' })]);
}, 60_000);
