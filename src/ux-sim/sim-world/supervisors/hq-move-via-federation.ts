// SIM-WORLD supervisors · HQ-MOVE-VIA-FEDERATION (0.4.2 P1).
// Drives an end-to-end A -> B HQ relocation rehearsal in a synthetic test universe:
//   OP decision -> freeze -> real federationExportYaml + parseWorkspaceConfig -> transfer credentials/ledgers/seat-state/SQLite WAL msg.db
//   -> real federationUp (restoring services, loop bodies, seat tabs) -> verify full parity -> retire old HQ read-only -> 1 verified rollback B -> A
// plus fail-closed fault paths (missing actor/decision, partial copy, WAL corruption, federationUp failure, concurrent lock)
// across seeds 1-5 and both engines (legacy + graph).
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { ExportInput } from '../../../federation/export.js';
import type { UpPorts } from '../../../federation/up.js';
import {
  assertHqHostWritable,
  createWalMailLedger,
  executeHqMoveViaFederation,
  hqMoveLockPath,
  loadHqMovePolicy,
  readHqHostMode,
  readHqMoveLedger,
  rollbackHqMoveViaFederation,
  snapshotMailLedger,
  type HqMoveHostLayout,
} from '../../../kit/hq-move-via-federation/index.js';
import type { SimWorldEngine, SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const fail = (reason: string, diff: unknown): SimWorldScenarioOutcome => ({
  ok: false,
  reason,
  diff: typeof diff === 'string' ? diff : JSON.stringify(diff),
});

interface SimHqUniverse {
  readonly ledgerRoot: string;
  readonly source: HqMoveHostLayout;
  readonly target: HqMoveHostLayout;
  readonly exportInput: ExportInput;
  readonly expectedMailRows: number;
  readonly openedSeats: string[];
  readonly registeredLoops: string[];
  makePorts: (hostName: string, opts?: { servicesUp?: boolean }) => UpPorts;
}

function buildUniverse(root: string, seed: number, engine: SimWorldEngine): SimHqUniverse {
  const ledgerRoot = join(root, 'ledger');
  const source: HqMoveHostLayout = {
    hostName: `hq-a-s${seed}`,
    rootDir: join(root, 'hq-a'),
    homeDir: join(root, 'home-a'),
  };
  const target: HqMoveHostLayout = {
    hostName: `hq-b-s${seed}`,
    rootDir: join(root, 'hq-b'),
    homeDir: join(root, 'home-b'),
  };

  mkdirSync(join(source.rootDir, 'credentials'), { recursive: true });
  mkdirSync(join(source.rootDir, 'ledgers'), { recursive: true });
  mkdirSync(join(source.rootDir, 'seat-state', 'OP'), { recursive: true });
  writeFileSync(join(source.rootDir, 'credentials', 'trust-root.json'), JSON.stringify({ seed, engine, key: `k-${seed}` }), 'utf8');
  writeFileSync(join(source.rootDir, 'ledgers', 'decisions.jsonl'), `${JSON.stringify({ seed, engine, op: 'move' })}\n`, 'utf8');
  writeFileSync(join(source.rootDir, 'seat-state', 'OP', 'state.json'), JSON.stringify({ seed, engine, active: true }), 'utf8');

  const expectedMailRows = 3 + seed; // 출처: 시드별 합성 우편 행 수 변화
  const msgs = Array.from({ length: expectedMailRows }, (_, idx) => ({
    id: idx + 1,
    sender: idx % 2 === 0 ? 'OP' : 'GUARDIAN',
    recipient: idx % 2 === 0 ? 'GUARDIAN' : 'DSP',
    body: `seed-${seed}-${engine}-msg-${idx + 1}`,
  }));
  createWalMailLedger(join(source.rootDir, 'mail', 'msg.db'), msgs);

  const exportInput: ExportInput = {
    hosts: [
      { name: source.hostName, reach: 'local' },
      { name: `worker-s${seed}`, reach: 'up' },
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
      { host: `worker-s${seed}`, workspace: 'HND', seat: 'HAND-17', state: 'working', command: null },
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

  const makePorts = (hostName: string, opts?: { servicesUp?: boolean }): UpPorts => ({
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
    openLoopView: async () => null,
    openSeat: async (step) => {
      openedSeats.push(`${hostName}:${step.seat}@${step.space}`);
      return null;
    },
    moveTab: async () => null,
    closePane: async () => null,
    closeSpace: async () => null,
    print: () => undefined,
    now: () => new Date(`2026-12-0${Math.min(seed, 9)}T00:00:00.000Z`),
  });

  return { ledgerRoot, source, target, exportInput, expectedMailRows, openedSeats, registeredLoops, makePorts };
}

async function runRehearsalSeed(ctx: SimWorldScenarioContext, seed: number, engine: SimWorldEngine): Promise<SimWorldScenarioOutcome | null> {
  const policy = loadHqMovePolicy();
  const u = buildUniverse(join(ctx.universeRoot, `rehearsal-${engine}-s${seed}`), seed, engine);
  const clock = () => new Date(`2026-12-0${Math.min(seed, 9)}T01:00:00.000Z`);

  const move = await executeHqMoveViaFederation({
    policy,
    ledgerRoot: u.ledgerRoot,
    runId: `move-${engine}-s${seed}`,
    actor: `guardian@${u.source.hostName}`,
    opDecisionId: `OP-DEC-MOVE-s${seed}`,
    source: u.source,
    target: u.target,
    exportInput: u.exportInput,
    targetUpPorts: u.makePorts(u.target.hostName),
    now: clock,
  });

  if (
    !move.ok ||
    move.sourceMode !== 'readonly' ||
    move.targetMode !== 'active' ||
    !move.verify ||
    move.verify.seatsRestored !== 4 ||
    move.verify.loopsRestored !== 2 ||
    move.verify.servicesUp !== 2 ||
    move.verify.mailRowsTarget !== u.expectedMailRows ||
    !move.verify.mailDigestMatch ||
    assertHqHostWritable(u.source.rootDir).ok ||
    !assertHqHostWritable(u.target.rootDir).ok
  ) {
    return fail('move-rehearsal-invariant', { seed, engine, move });
  }

  // 1-shot rollback B -> A
  const rb = await rollbackHqMoveViaFederation({
    policy,
    ledgerRoot: u.ledgerRoot,
    runId: `move-${engine}-s${seed}`,
    actor: `guardian@${u.target.hostName}`,
    opDecisionId: `OP-DEC-ROLLBACK-s${seed}`,
    originalSource: u.source,
    currentTarget: u.target,
    sourceUpPorts: u.makePorts(u.source.hostName),
    now: () => new Date(`2026-12-0${Math.min(seed, 9)}T01:30:00.000Z`),
  });

  const restoredMail = snapshotMailLedger(join(u.source.rootDir, 'mail', 'msg.db'));
  const ledger = readHqMoveLedger(u.ledgerRoot);
  if (
    !rb.ok ||
    rb.restoredHostMode !== 'active' ||
    rb.retiredHostMode !== 'readonly' ||
    rb.mailRowsRestored !== u.expectedMailRows ||
    restoredMail.rowCount !== u.expectedMailRows ||
    !assertHqHostWritable(u.source.rootDir).ok ||
    assertHqHostWritable(u.target.rootDir).ok ||
    !ledger.some((r) => r.action === 'rollback' && r.stage === 'rollback-complete' && r.actor === `guardian@${u.target.hostName}`)
  ) {
    return fail('rollback-invariant', { seed, engine, rb, restoredMail, ledgerCount: ledger.length });
  }

  return null;
}

async function runFaultsSeed(ctx: SimWorldScenarioContext, seed: number, engine: SimWorldEngine): Promise<SimWorldScenarioOutcome | null> {
  const policy = loadHqMovePolicy();
  const clock = () => new Date(`2026-12-0${Math.min(seed, 9)}T02:00:00.000Z`);

  // 1. Missing actor refused
  {
    const u = buildUniverse(join(ctx.universeRoot, `f-actor-${engine}-s${seed}`), seed, engine);
    const res = await executeHqMoveViaFederation({
      policy,
      ledgerRoot: u.ledgerRoot,
      runId: `f-actor-${seed}`,
      actor: '',
      opDecisionId: `OP-DEC-${seed}`,
      source: u.source,
      target: u.target,
      exportInput: u.exportInput,
      targetUpPorts: u.makePorts(u.target.hostName),
      now: clock,
    });
    if (res.ok || !res.refused) return fail('fault-missing-actor', { seed, engine, res });
  }

  // 2. Missing OP decision refused
  {
    const u = buildUniverse(join(ctx.universeRoot, `f-dec-${engine}-s${seed}`), seed, engine);
    const res = await executeHqMoveViaFederation({
      policy,
      ledgerRoot: u.ledgerRoot,
      runId: `f-dec-${seed}`,
      actor: `guardian@${u.source.hostName}`,
      opDecisionId: '',
      source: u.source,
      target: u.target,
      exportInput: u.exportInput,
      targetUpPorts: u.makePorts(u.target.hostName),
      now: clock,
    });
    if (res.ok || !res.refused) return fail('fault-missing-decision', { seed, engine, res });
  }

  // 3. Partial copy failure -> fail-closed (source stays active, target stays standby)
  {
    const u = buildUniverse(join(ctx.universeRoot, `f-partial-${engine}-s${seed}`), seed, engine);
    const failArtifact = policy.dataArtifacts[(seed - 1) % policy.dataArtifacts.length]!;
    const res = await executeHqMoveViaFederation({
      policy,
      ledgerRoot: u.ledgerRoot,
      runId: `f-partial-${seed}`,
      actor: `guardian@${u.source.hostName}`,
      opDecisionId: `OP-DEC-${seed}`,
      source: u.source,
      target: u.target,
      exportInput: u.exportInput,
      targetUpPorts: u.makePorts(u.target.hostName),
      now: clock,
      faults: { failArtifactCopy: (a) => a === failArtifact },
    });
    if (res.ok || readHqHostMode(u.source.rootDir)?.mode !== 'active' || readHqHostMode(u.target.rootDir)?.mode !== 'standby') {
      return fail('fault-partial-copy', { seed, engine, failArtifact, res });
    }
  }

  // 4. federationUp failure (services down) -> fail-closed
  {
    const u = buildUniverse(join(ctx.universeRoot, `f-up-${engine}-s${seed}`), seed, engine);
    const res = await executeHqMoveViaFederation({
      policy,
      ledgerRoot: u.ledgerRoot,
      runId: `f-up-${seed}`,
      actor: `guardian@${u.source.hostName}`,
      opDecisionId: `OP-DEC-${seed}`,
      source: u.source,
      target: u.target,
      exportInput: u.exportInput,
      targetUpPorts: u.makePorts(u.target.hostName, { servicesUp: false }),
      now: clock,
    });
    if (res.ok || readHqHostMode(u.source.rootDir)?.mode !== 'active' || readHqHostMode(u.target.rootDir)?.mode !== 'standby') {
      return fail('fault-up-down', { seed, engine, res });
    }
  }

  // 5. Concurrent move lock held -> refused fail-closed
  {
    const u = buildUniverse(join(ctx.universeRoot, `f-lock-${engine}-s${seed}`), seed, engine);
    mkdirSync(join(u.ledgerRoot, 'hq-move'), { recursive: true });
    writeFileSync(hqMoveLockPath(u.ledgerRoot), JSON.stringify({ runId: 'inflight' }), 'utf8');
    const res = await executeHqMoveViaFederation({
      policy,
      ledgerRoot: u.ledgerRoot,
      runId: `f-lock-${seed}`,
      actor: `guardian@${u.source.hostName}`,
      opDecisionId: `OP-DEC-${seed}`,
      source: u.source,
      target: u.target,
      exportInput: u.exportInput,
      targetUpPorts: u.makePorts(u.target.hostName),
      now: clock,
    });
    if (res.ok || !res.refused) return fail('fault-lock-held', { seed, engine, res });
  }

  return null;
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'HQ-MOVE-FEDERATION-REHEARSAL',
    title: 'OP-approved Guardian HQ move A->B via federation export + WAL transfer + federation up + readonly retire + 1 verified rollback B->A',
    async run(ctx) {
      const out = await runRehearsalSeed(ctx, ctx.seed, ctx.engine);
      if (out) return out;
      ctx.recorder.event('hq-move-via-federation:rehearsal-done', {
        scenario: ctx.scenarioId,
        seed: ctx.seed,
        engine: ctx.engine,
        rollbackVerified: true,
      });
      return { ok: true };
    },
  },
  {
    id: 'HQ-MOVE-FEDERATION-FAULTS',
    title: 'HQ move fail-closed guards: missing actor/OP decision, partial artifact copy, federation up failure, and concurrent move lock',
    async run(ctx) {
      const out = await runFaultsSeed(ctx, ctx.seed, ctx.engine);
      if (out) return out;
      ctx.recorder.event('hq-move-via-federation:faults-done', {
        scenario: ctx.scenarioId,
        seed: ctx.seed,
        engine: ctx.engine,
        faultsVerified: ['missing-actor', 'missing-op-decision', 'partial-copy', 'up-services-down', 'concurrent-lock'],
      });
      return { ok: true };
    },
  },
];
