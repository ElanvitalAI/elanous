import { afterEach, describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ExportInput } from '../../federation/export.js';
import type { UpPorts } from '../../federation/up.js';
import {
  assertHqHostWritable,
  createWalMailLedger,
  executeHqMoveViaFederation,
  hqMoveLockPath,
  loadHqMovePolicy,
  parseHqMovePolicy,
  readHqHostMode,
  readHqMoveLedger,
  rollbackHqMoveViaFederation,
  snapshotMailLedger,
  type HqMoveHostLayout,
} from './index.js';

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
const tmp = () => {
  const d = mkdtempSync(join(tmpdir(), 'hq-move-fed-'));
  dirs.push(d);
  return d;
};

interface TestWorld {
  readonly root: string;
  readonly ledgerRoot: string;
  readonly source: HqMoveHostLayout;
  readonly target: HqMoveHostLayout;
  readonly exportInput: ExportInput;
  readonly openedSeats: string[];
  readonly registeredLoops: string[];
  readonly openedLoopViews: string[];
  makePorts: (hostName: string, opts?: { servicesUp?: boolean; failSeat?: string }) => UpPorts;
}

function buildWorld(seedTag: string): TestWorld {
  const root = tmp();
  const ledgerRoot = join(root, 'ledger-root');
  const source: HqMoveHostLayout = { hostName: 'hq-alpha', rootDir: join(root, 'hq-alpha'), homeDir: join(root, 'home-a') };
  const target: HqMoveHostLayout = { hostName: 'hq-beta', rootDir: join(root, 'hq-beta'), homeDir: join(root, 'home-b') };

  // Seed source HQ A artifacts: credentials, ledgers, seat-state, real SQLite WAL msg.db
  mkdirSync(join(source.rootDir, 'credentials'), { recursive: true });
  mkdirSync(join(source.rootDir, 'ledgers'), { recursive: true });
  mkdirSync(join(source.rootDir, 'seat-state', 'OP'), { recursive: true });
  writeFileSync(join(source.rootDir, 'credentials', 'trust-root.json'), JSON.stringify({ keyId: `key-${seedTag}`, version: 1 }), 'utf8');
  writeFileSync(join(source.rootDir, 'ledgers', 'decisions.jsonl'), `${JSON.stringify({ id: `dec-${seedTag}`, kind: 'hq-move' })}\n`, 'utf8');
  writeFileSync(join(source.rootDir, 'seat-state', 'OP', 'state.json'), JSON.stringify({ board: '0.4.2', seat: 'OP' }), 'utf8');

  createWalMailLedger(join(source.rootDir, 'mail', 'msg.db'), [
    { id: 1, sender: 'OP', recipient: 'GUARDIAN', body: `move-decision-${seedTag}` },
    { id: 2, sender: 'GUARDIAN', recipient: 'DSP', body: `freeze-ack-${seedTag}` },
    { id: 3, sender: 'TC', recipient: 'OP', body: `rehearsal-ready-${seedTag}` },
  ]);

  const exportInput: ExportInput = {
    hosts: [
      { name: source.hostName, reach: 'local' },
      { name: 'worker-pod-1', reach: 'up' },
    ],
    workspaces: [
      { id: 'w1', name: 'OP' },
      { id: 'w2', name: 'HQ' },
      { id: 'w3', name: 'SUP' },
    ],
    panes: [
      { host: source.hostName, workspace: 'OP', seat: 'OP', state: 'idle', command: ['eln'], cwd: `${source.homeDir}/hq/seats/OP` },
      { host: source.hostName, workspace: 'OP', seat: 'TC', state: 'working', command: ['codex', '-p', 'seat'], cwd: `${source.homeDir}/hq/seats/TC` },
      { host: source.hostName, workspace: 'HQ', seat: 'HAND-06', state: 'working', command: ['eln'], cwd: `${source.homeDir}/hq/seats/HAND-06` },
      { host: 'worker-pod-1', workspace: 'HND', seat: 'HAND-17', state: 'working', command: null },
      { host: source.hostName, workspace: 'SUP', seat: null, state: 'working', command: ['bun', 'x', 'loop', 'view', 'guardian'] },
    ],
    loops: [
      { agent: 'guardian', address: 'GUARDIAN', workspace: 'SUP', viewTab: `${source.hostName}:w3/t1/p1` },
      { agent: 'judge-butler', address: 'JUDGE-BUTLER', workspace: 'OP', viewTab: null },
    ],
    hands: { home: 'HND', prefix: 'HAND' },
    services: {
      els: { launchd: 'dev.elanous.els' },
      nexus: { launchd: 'dev.elanous.nexus' },
    },
    home: source.homeDir,
  };

  const openedSeats: string[] = [];
  const registeredLoops: string[] = [];
  const openedLoopViews: string[] = [];

  const makePorts = (hostName: string, opts?: { servicesUp?: boolean; failSeat?: string }): UpPorts => ({
    observe: async () => ({
      localHost: hostName,
      services: {
        els: { up: opts?.servicesUp ?? true },
        nexus: { up: opts?.servicesUp ?? true },
      },
      tickDriver: true,
      loops: {
        guardian: { registered: false, state: 'off', ageMin: null, names: ['GUARDIAN'] },
        'judge-butler': { registered: false, state: 'off', ageMin: null, names: ['JUDGE-BUTLER'] },
      },
      workspaces: [
        { id: 'w1', name: 'OP' },
        { id: 'w2', name: 'HND' },
        { id: 'w3', name: 'SUP' },
      ],
      panes: [],
    }),
    registerLoop: async (agent) => {
      registeredLoops.push(`${hostName}:${agent}`);
      return null;
    },
    openLoopView: async (agent, space) => {
      openedLoopViews.push(`${hostName}:${agent}@${space}`);
      return null;
    },
    openSeat: async (step) => {
      if (opts?.failSeat && step.seat === opts.failSeat) return `cannot open ${step.seat}`;
      openedSeats.push(`${hostName}:${step.seat}@${step.space}`);
      return null;
    },
    moveTab: async () => null,
    closePane: async () => null,
    closeSpace: async () => null,
    print: () => undefined,
    now: () => new Date('2026-12-01T00:00:00.000Z'),
  });

  return { root, ledgerRoot, source, target, exportInput, openedSeats, registeredLoops, openedLoopViews, makePorts };
}

describe('HQ-MOVE-VIA-FEDERATION policy, A->B relocation, fail-closed guards, and rollback', () => {
  test('shipped policy YAML parses cleanly with OP decision owner, guardian executor, 6 stages, 4 artifacts', () => {
    const policy = loadHqMovePolicy();
    expect(policy.schema).toBe(1);
    expect(policy.authority).toEqual({
      decisionOwner: 'OP',
      executor: 'guardian',
      requireActorAttribution: true,
      requireOpDecision: true,
    });
    expect(policy.stages).toEqual([
      'freeze',
      'export',
      'transfer-data',
      'federation-up',
      'verify',
      'retire-old-readonly',
    ]);
    expect(policy.dataArtifacts).toEqual(['credentials', 'ledgers', 'seat-state', 'msg-db-wal']);
    expect(policy.safety.failClosedOnPartialCopy).toBe(true);
    expect(policy.safety.oldHqReadonlyAfterCutover).toBe(true);
    expect(policy.safety.allowRollback).toBe(true);
  });

  test('parser refuses unknown stages or malformed schema', () => {
    const shipped = readFileSync(join(import.meta.dir, '../../../graphs/policies/hq-move-via-federation.yaml'), 'utf8');
    expect(() => parseHqMovePolicy(shipped.replace('schema: 1', 'schema: 99'))).toThrow(/schema must be 1/);
    expect(() => parseHqMovePolicy(shipped.replace('- freeze', '- bogus-stage'))).toThrow(/invalid stages/);
  });

  test('full A->B rehearsal restores seat tabs, loop bodies, services, SQLite WAL mail ledger, writes actor ledger, retires A read-only, and supports 1 rollback B->A', async () => {
    const policy = loadHqMovePolicy();
    const w = buildWorld('unit-full');
    const now = () => new Date('2026-12-01T01:00:00.000Z');

    const move = await executeHqMoveViaFederation({
      policy,
      ledgerRoot: w.ledgerRoot,
      runId: 'hq-move-unit-1',
      actor: 'guardian@hq-alpha',
      opDecisionId: 'OP-DEC-20261201-1',
      source: w.source,
      target: w.target,
      exportInput: w.exportInput,
      targetUpPorts: w.makePorts(w.target.hostName),
      now,
    });

    expect(move.ok).toBe(true);
    expect(move.refused).toBe(false);
    expect(move.stagesCompleted).toEqual([
      'freeze',
      'export',
      'transfer-data',
      'federation-up',
      'verify',
      'retire-old-readonly',
    ]);
    expect(move.sourceMode).toBe('readonly');
    expect(move.targetMode).toBe('active');
    expect(move.verify).not.toBeNull();
    // FEDERATION-DYNAMIC-HANDS: the two hands (HAND-06 · HAND-17) are the hand pool's — not static seats the move restores
    expect(move.verify!.seatsRestored).toBe(2);
    expect(move.verify!.loopsRestored).toBe(2);
    expect(move.verify!.servicesUp).toBe(2);
    expect(move.verify!.mailRowsTarget).toBe(3);
    expect(move.verify!.mailDigestMatch).toBe(true);
    expect(w.registeredLoops).toEqual(['hq-beta:guardian', 'hq-beta:judge-butler']);
    expect(w.openedSeats.length).toBe(2); // OP · TC — hands are opened by the hand pool, not by up

    // Old HQ A rejects new mutations (strictly read-only) while target HQ B is writable
    expect(assertHqHostWritable(w.source.rootDir)).toEqual({ ok: false, reason: 'hq-readonly:hq-alpha' });
    expect(assertHqHostWritable(w.target.rootDir)).toEqual({ ok: true });

    // Actor-attributed ledger recorded every stage with actor & OP decision
    const rowsAfterMove = readHqMoveLedger(w.ledgerRoot);
    expect(rowsAfterMove.length).toBe(6);
    expect(rowsAfterMove.every((r) => r.actor === 'guardian@hq-alpha' && r.opDecisionId === 'OP-DEC-20261201-1' && r.status === 'ok')).toBe(true);

    // 1-shot rollback B -> A restores A active, sets B read-only, preserves SQLite mail ledger, appends actor-attributed rollback row
    const rb = await rollbackHqMoveViaFederation({
      policy,
      ledgerRoot: w.ledgerRoot,
      runId: 'hq-move-unit-1',
      actor: 'guardian@hq-beta',
      opDecisionId: 'OP-DEC-20261201-ROLLBACK',
      originalSource: w.source,
      currentTarget: w.target,
      sourceUpPorts: w.makePorts(w.source.hostName),
      now: () => new Date('2026-12-01T01:15:00.000Z'),
    });

    expect(rb.ok).toBe(true);
    expect(rb.restoredHostMode).toBe('active');
    expect(rb.retiredHostMode).toBe('readonly');
    expect(rb.mailRowsRestored).toBe(3);
    expect(assertHqHostWritable(w.source.rootDir)).toEqual({ ok: true });
    expect(assertHqHostWritable(w.target.rootDir)).toEqual({ ok: false, reason: 'hq-readonly:hq-beta' });
    expect(snapshotMailLedger(join(w.source.rootDir, 'mail', 'msg.db')).rowCount).toBe(3);

    const rowsAfterRollback = readHqMoveLedger(w.ledgerRoot);
    expect(rowsAfterRollback.some((r) => r.action === 'rollback' && r.stage === 'rollback-complete' && r.actor === 'guardian@hq-beta')).toBe(true);
  });

  test('refuses move without actor attribution or OP decision id (fail-closed, 0 changes)', async () => {
    const policy = loadHqMovePolicy();
    const w = buildWorld('unit-auth');
    const now = () => new Date('2026-12-01T02:00:00.000Z');

    const noActor = await executeHqMoveViaFederation({
      policy,
      ledgerRoot: w.ledgerRoot,
      runId: 'hq-move-no-actor',
      actor: '',
      opDecisionId: 'OP-DEC-1',
      source: w.source,
      target: w.target,
      exportInput: w.exportInput,
      targetUpPorts: w.makePorts(w.target.hostName),
      now,
    });
    expect(noActor.ok).toBe(false);
    expect(noActor.refused).toBe(true);
    expect(noActor.error).toContain('missing actor');

    const noDecision = await executeHqMoveViaFederation({
      policy,
      ledgerRoot: w.ledgerRoot,
      runId: 'hq-move-no-dec',
      actor: 'guardian@hq-alpha',
      opDecisionId: '',
      source: w.source,
      target: w.target,
      exportInput: w.exportInput,
      targetUpPorts: w.makePorts(w.target.hostName),
      now,
    });
    expect(noDecision.ok).toBe(false);
    expect(noDecision.refused).toBe(true);
    expect(noDecision.error).toContain('missing OP decision');
    expect(readHqMoveLedger(w.ledgerRoot).filter((r) => r.status === 'refused')).toHaveLength(2);
  });

  test('fail-closed on partial copy, WAL corruption, federationUp failure, and concurrent move lock (A stays active, B stays standby)', async () => {
    const policy = loadHqMovePolicy();
    const now = () => new Date('2026-12-01T03:00:00.000Z');

    // 1. Partial copy failure on seat-state
    {
      const w = buildWorld('partial-copy');
      const res = await executeHqMoveViaFederation({
        policy,
        ledgerRoot: w.ledgerRoot,
        runId: 'hq-move-partial',
        actor: 'guardian@hq-alpha',
        opDecisionId: 'OP-DEC-2',
        source: w.source,
        target: w.target,
        exportInput: w.exportInput,
        targetUpPorts: w.makePorts(w.target.hostName),
        now,
        faults: { failArtifactCopy: (a) => a === 'seat-state' },
      });
      expect(res.ok).toBe(false);
      expect(res.sourceMode).toBe('active');
      expect(res.targetMode).toBe('standby');
      expect(readHqHostMode(w.source.rootDir)?.mode).toBe('active');
      expect(readHqHostMode(w.target.rootDir)?.mode).toBe('standby');
    }

    // 2. Corrupted target SQLite WAL
    {
      const w = buildWorld('wal-corrupt');
      const res = await executeHqMoveViaFederation({
        policy,
        ledgerRoot: w.ledgerRoot,
        runId: 'hq-move-wal',
        actor: 'guardian@hq-alpha',
        opDecisionId: 'OP-DEC-3',
        source: w.source,
        target: w.target,
        exportInput: w.exportInput,
        targetUpPorts: w.makePorts(w.target.hostName),
        now,
        faults: { corruptTargetArtifact: (a) => a === 'msg-db-wal' },
      });
      expect(res.ok).toBe(false);
      expect(res.sourceMode).toBe('active');
      expect(res.targetMode).toBe('standby');
    }

    // 3. federationUp failure (service down)
    {
      const w = buildWorld('up-fail');
      const res = await executeHqMoveViaFederation({
        policy,
        ledgerRoot: w.ledgerRoot,
        runId: 'hq-move-up-fail',
        actor: 'guardian@hq-alpha',
        opDecisionId: 'OP-DEC-4',
        source: w.source,
        target: w.target,
        exportInput: w.exportInput,
        targetUpPorts: w.makePorts(w.target.hostName, { servicesUp: false }),
        now,
      });
      expect(res.ok).toBe(false);
      expect(res.error).toContain('federation up incomplete');
      expect(res.sourceMode).toBe('active');
      expect(res.targetMode).toBe('standby');
    }

    // 4. Concurrent move lock held
    {
      const w = buildWorld('lock-held');
      const lp = hqMoveLockPath(w.ledgerRoot);
      mkdirSync(join(w.ledgerRoot, 'hq-move'), { recursive: true });
      writeFileSync(lp, JSON.stringify({ runId: 'other-run' }), 'utf8');
      const res = await executeHqMoveViaFederation({
        policy,
        ledgerRoot: w.ledgerRoot,
        runId: 'hq-move-lock',
        actor: 'guardian@hq-alpha',
        opDecisionId: 'OP-DEC-5',
        source: w.source,
        target: w.target,
        exportInput: w.exportInput,
        targetUpPorts: w.makePorts(w.target.hostName),
        now,
      });
      expect(res.ok).toBe(false);
      expect(res.refused).toBe(true);
      expect(res.error).toContain('concurrent HQ move lock held');
    }
  });
});
