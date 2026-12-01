// SIM-WORLD supervisors · REL-LOOP-STABLE (0.4.2 P0).
// Drives the real unmanned release loop (cut → rehearsal-hard → preauth-go → publish → board-flip → update-all)
// with 1 pre-signature (#40676), automatic surgery mode on read/write failures, concurrent single-flight lock,
// and mid-run restart recovery across seeds 1-5 and both engines (legacy + graph).
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DecisionCardService, type CardTransport } from '../../../decisions/decision-cards.js';
import { DecisionLedger, readDecisionTrustRoots } from '../../../decisions/decision-ledger.js';
import { ensureApprovalSigner, signApprovalProof } from '../../../decisions/approval-signer.js';
import { loadPreAuthPolicy, raisePreAuth, readPreAuthUses, type PreAuthGateIo } from '../../../kit/release-preauth/index.js';
import { flipBoardAfterPublish, readBoardRecord, setBoard } from '../../../release-loop/current-board.js';
import { createRun, readLedger, tickRelease, type ExecDeps } from '../../../release-loop/release-graph-exec.js';
import {
  RELEASE_STAGE_ORDER, ReleaseStageError, readReleaseManagerLedger, readSurgeryAudit,
  runReleaseManager, type ReleaseManagerDeps,
} from '../../../release-loop/rel-loop-stable.js';
import type { SimWorldEngine, SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const fail = (reason: string, diff: unknown): SimWorldScenarioOutcome => ({
  ok: false,
  reason,
  diff: typeof diff === 'string' ? diff : JSON.stringify(diff),
});
const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);
const SIM_HOST = 'sim-rel-host';
const OWNER = '5550001111';

const ROWS: ReadonlyArray<{ version: string; next: string; cut: string; day: string }> = [
  { version: '0.3.40', next: '0.4.1', cut: '6ac7d7b2cc30'.padEnd(40, '1'), day: '2026-11-29' },
  { version: '0.3.41', next: '0.4.2', cut: 'a7f6683894c0'.padEnd(40, '2'), day: '2026-11-30' },
  { version: '0.3.42', next: '0.4.3', cut: '2c4ed3bbfdf0'.padEnd(40, '3'), day: '2026-12-01' },
  { version: '0.3.43', next: '0.4.4', cut: 'e976fc64df18'.padEnd(40, '4'), day: '2026-12-02' },
  { version: '0.3.44', next: '0.4.5', cut: '9126baa991f0'.padEnd(40, '5'), day: '2026-12-03' },
];
const rowFor = (seed: number) => ROWS[((seed - 1) % ROWS.length + ROWS.length) % ROWS.length]!;

interface SimReleaseWorld {
  readonly root: string;
  readonly stateDir: string;
  readonly notesFile: string;
  readonly version: string;
  readonly next: string;
  readonly cut: string;
  readonly day: string;
  readonly counts: Record<string, number>;
  readonly deps: ReleaseManagerDeps;
  readonly clock: () => Date;
  sign(): Promise<string>;
  advanceToPublish(): void;
}

function createWorld(ctx: SimWorldScenarioContext, tag: string, seed: number): SimReleaseWorld {
  const r = rowFor(seed);
  const root = join(ctx.universeRoot, tag);
  const stateDir = join(root, 'state');
  mkdirSync(stateDir, { recursive: true });
  const ownerLedger = join(root, 'credential-owner-ledger.json');
  const notesFile = join(root, 'notes.md');
  writeFileSync(notesFile, `# elanous v${r.version}\n\nSeed ${seed} verified release notes.\n`);

  let nowIso = `${r.day}T13:30:00.000Z`;
  const clock = () => new Date(nowIso);
  const ledger = new DecisionLedger({
    stateDir,
    now: clock,
    resolveVersion: () => ({ released: null, dev: null, codename: null }),
  });
  const transport: CardTransport = {
    platform: 'telegram',
    ownerChats: async () => [OWNER],
    send: async () => ({ chat: OWNER, message: '1' }),
    edit: async () => undefined,
    notify: async () => undefined,
  };
  const signer = (b: Parameters<typeof signApprovalProof>[0]) =>
    signApprovalProof(b, { stateDir, ownerLedgerPath: ownerLedger, host: SIM_HOST, now: clock });
  const cards = new DecisionCardService({
    transport,
    ownerIds: [OWNER],
    ledger,
    statePath: join(stateDir, 'decisions', 'cards-telegram.json'),
    signer,
    now: clock,
  });
  ensureApprovalSigner({ stateDir, ownerLedgerPath: ownerLedger, host: SIM_HOST, now: clock, notify: () => undefined });
  setBoard({ to: r.version, by: 'SIM', cause: `init-${seed}`, now: clock(), ledgerRoot: root });

  const preAuthIo: PreAuthGateIo = {
    stateDir,
    records: () => ledger.list({ status: 'all' }),
    trustRoots: () => readDecisionTrustRoots(stateDir),
    policy: () => loadPreAuthPolicy(),
    reds: () => [],
    openHolds: () => [],
    notify: () => undefined,
    now: clock,
  };

  const counts: Record<string, number> = {
    cut: 0, 'rehearsal-hard': 0, publish: 0, 'board-flip': 0, 'update-all': 0,
  };

  const deps: ReleaseManagerDeps = {
    stateRoot: stateDir,
    version: r.version,
    nextVersion: r.next,
    notesFile,
    approvalMode: 'signed',
    preAuthIo,
    now: clock,
    async runCut(v) {
      counts.cut! += 1;
      return { cutSha: r.cut, ref: `cut:${v}:${r.cut.slice(0, 12)}` };
    },
    async runHardRehearsal(v, sha) {
      counts['rehearsal-hard']! += 1;
      return { ok: true, ref: `rehearsal-hard:${v}:${sha.slice(0, 12)}`, at: clock().toISOString() };
    },
    async runPublish(v, sha, preAuthId) {
      counts.publish! += 1;
      return { ref: `publish:${v}:${sha.slice(0, 12)}:${preAuthId}` };
    },
    async runBoardFlip(v, next) {
      counts['board-flip']! += 1;
      const out = flipBoardAfterPublish({ published: v, to: next, by: `release-manager:${v}`, now: clock(), ledgerRoot: root });
      return {
        kind: out.kind,
        current: out.record.current,
        previous: out.record.previous,
        ...(out.kind === 'refused' ? { reason: out.reason } : {}),
      };
    },
    async runUpdateAll(v) {
      counts['update-all']! += 1;
      return { installedVersion: v, ref: `update-all:${v}` };
    },
  };

  return {
    root,
    stateDir,
    notesFile,
    version: r.version,
    next: r.next,
    cut: r.cut,
    day: r.day,
    counts,
    deps,
    clock,
    async sign() {
      const card = raisePreAuth(ledger, loadPreAuthPolicy(), {
        version: r.version,
        mode: 'auto',
        publishAt: `${r.day}T21:00:00.000Z`,
        now: clock(),
      });
      const t1 = await cards.tap(OWNER, `dec:${card.id}:a`);
      const t2 = await cards.tap(OWNER, `dec:${card.id}:a:ok`);
      if (!same([t1.kind, t2.kind], ['confirm', 'decided'])) {
        throw new Error(`unexpected tap sequence: ${JSON.stringify([t1.kind, t2.kind])}`);
      }
      return card.id;
    },
    advanceToPublish() {
      nowIso = `${r.day}T21:00:00.000Z`;
    },
  };
}

/** Verify the real release-graph-exec DAG runs in graph engine parity with preAuthGo + board-flip wired. */
async function verifyGraphEngineParity(w: SimReleaseWorld, preAuthId: string): Promise<string | null> {
  const graphStateRoot = join(w.root, 'graph-exec-state');
  const prepDir = join(w.root, 'prep');
  mkdirSync(prepDir, { recursive: true });
  createRun(
    graphStateRoot,
    {
      version: w.version,
      quick: true,
      clock: {
        rehearsalAt: `${w.day}T13:00:00.000Z`,
        cutAt: `${w.day}T19:00:00.000Z`,
        publishAt: `${w.day}T21:00:00.000Z`,
      },
      notesFile: w.notesFile,
      prepDir,
      profile: 'quick-surgery',
    },
    w.clock(),
  );
  const execDeps: ExecDeps = {
    stateRoot: graphStateRoot,
    mode: () => 'live',
    now: w.clock,
    probes: {
      now: w.clock,
      watch: async () => null,
      mtimeMs: () => w.clock().getTime(),
      readJson: () => ({ ok: true }),
      readLines: () => [],
      cells: async () => [],
      idleSeats: async () => [],
      landedCount: async () => 1,
      handsUpCount: async () => 0,
      publishedVersions: async () => [],
      installedVersion: async () => w.version,
    },
    detect: async () => null,
    start: (_step, _cmd, _logPath, rcPath) => {
      writeFileSync(rcPath, '0\n');
      return 1;
    },
    alive: () => false,
    post: () => '1',
    readNextNotes: () => '## What you get\n- verified release\n',
    preAuthGo: async () => ({ ok: true, id: preAuthId, mode: 'auto', line: `preauth ${preAuthId}` }),
    flipBoard: () => ({ kind: 'flipped', current: w.next, previous: w.version }),
  };
  let summary = await tickRelease(w.version, execDeps);
  // Bounded fixpoint ticks over the release DAG stages (출처: 내부 문서 `release-loop-agent`).
  for (let i = 0; i < 24 && !summary.done; i += 1) {
    summary = await tickRelease(w.version, execDeps);
  }
  if (!summary.done || summary.hardStop) {
    return `graph-exec did not complete: done=${summary.done} hardStop=${JSON.stringify(summary.hardStop)}`;
  }
  const rows = readLedger(graphStateRoot, w.version);
  const hasBoardFlip = rows.some(row => row.kind === 'board-flip' && row.current === w.next);
  if (!hasBoardFlip) return 'graph-exec missing board-flip ledger row';
  return null;
}

async function runStableSeed(ctx: SimWorldScenarioContext, seed: number, engine: SimWorldEngine): Promise<SimWorldScenarioOutcome | null> {
  const w = createWorld(ctx, `stable-${engine}-s${seed}`, seed);
  const preAuthId = await w.sign();
  w.advanceToPublish();
  const res = await runReleaseManager(w.deps);
  if (!res.ok || res.skipped) return fail('unmanned-failed', { seed, engine, res });
  if (!same(res.stagesExecuted, [...RELEASE_STAGE_ORDER])) return fail('stage-order', { seed, engine, got: res.stagesExecuted });
  if (res.humanApprovals !== 1 || res.extraHumanInterventions !== 0) {
    return fail('human-count', { seed, engine, approvals: res.humanApprovals, extra: res.extraHumanInterventions });
  }
  if (res.preAuthUseId !== preAuthId) return fail('preauth-id', { seed, engine, got: res.preAuthUseId, want: preAuthId });
  if (!same(res.boardFlipped, { from: w.version, to: w.next })) return fail('board-flip', { seed, engine, got: res.boardFlipped });
  if (res.installedVersion !== w.version) return fail('update-all', { seed, engine, got: res.installedVersion, want: w.version });
  if (res.surgeryMode.active) return fail('unexpected-surgery', { seed, engine, surgery: res.surgeryMode });
  if (readBoardRecord(w.root)?.current !== w.next) return fail('board-record', { seed, engine, board: readBoardRecord(w.root) });
  if (readPreAuthUses(w.stateDir).length !== 1) return fail('preauth-uses', { seed, engine, count: readPreAuthUses(w.stateDir).length });

  if (engine === 'graph') {
    const graphErr = await verifyGraphEngineParity(w, preAuthId);
    if (graphErr) return fail('graph-parity', { seed, engine, graphErr });
  }
  return null;
}

async function runFaultSeed(ctx: SimWorldScenarioContext, seed: number, engine: SimWorldEngine): Promise<SimWorldScenarioOutcome | null> {
  // 1. Read failure injected → automatic surgery mode
  {
    const w = createWorld(ctx, `fault-read-${engine}-s${seed}`, seed);
    await w.sign();
    w.advanceToPublish();
    const res = await runReleaseManager({
      ...w.deps,
      readNotes: () => { throw new ReleaseStageError('read-failure', 'injected read failure'); },
    });
    if (res.ok || !res.surgeryMode.active || res.surgeryMode.cause !== 'read-failure' || w.counts.publish !== 0) {
      return fail('read-fault-surgery', { seed, engine, res, publishCount: w.counts.publish });
    }
    if (readSurgeryAudit(w.stateDir, w.version).length !== 1) return fail('read-fault-audit', { seed, engine });
  }

  // 2. Write failure injected → automatic surgery mode
  {
    const w = createWorld(ctx, `fault-write-${engine}-s${seed}`, seed);
    await w.sign();
    w.advanceToPublish();
    let writes = 0;
    const res = await runReleaseManager({
      ...w.deps,
      writeState: (p, content) => {
        writes += 1;
        if (writes >= 5) throw new Error('injected write-fail ENOSPC');
        mkdirSync(join(w.stateDir, 'release-manager', w.version), { recursive: true });
        writeFileSync(p, content);
      },
    });
    if (res.ok || !res.surgeryMode.active || res.surgeryMode.cause !== 'write-failure' || readBoardRecord(w.root)?.current !== w.version) {
      return fail('write-fault-surgery', { seed, engine, res, board: readBoardRecord(w.root) });
    }
    if (!readSurgeryAudit(w.stateDir, w.version).some(r => r.cause === 'write-failure')) {
      return fail('write-fault-audit', { seed, engine });
    }
  }

  // 3. Concurrent same-version release execution → single-flight lock + 1 board flip
  {
    const w = createWorld(ctx, `fault-conc-${engine}-s${seed}`, seed);
    await w.sign();
    w.advanceToPublish();
    let enteredResolve!: () => void;
    const entered = new Promise<void>(resolve => { enteredResolve = resolve; });
    let gateResolve!: () => void;
    const gate = new Promise<void>(resolve => { gateResolve = resolve; });
    const first = runReleaseManager({
      ...w.deps,
      async runCut(v) {
        w.counts.cut! += 1;
        enteredResolve();
        await gate;
        return { cutSha: w.cut, ref: `cut:${v}` };
      },
    });
    await entered;
    const second = await runReleaseManager(w.deps);
    gateResolve();
    const firstRes = await first;
    if (!second.skipped || second.skipReason !== 'concurrent-lock-held' || !firstRes.ok || w.counts['board-flip'] !== 1 || readPreAuthUses(w.stateDir).length !== 1) {
      return fail('concurrent-fault', { seed, engine, second, firstRes, counts: w.counts });
    }
  }

  // 4. Mid-run restart injected → resume from persisted state without re-running cut/rehearsal
  {
    const w = createWorld(ctx, `fault-restart-${engine}-s${seed}`, seed);
    const preAuthId = await w.sign();
    w.advanceToPublish();
    const crashed = await runReleaseManager({
      ...w.deps,
      onBeforeStage(stage) {
        if (stage === 'preauth-go') throw new ReleaseStageError('hard-step-failure', 'injected restart before publish');
      },
    });
    if (crashed.ok || !same(crashed.stagesCompleted, ['cut', 'rehearsal-hard'])) {
      return fail('restart-crash-phase', { seed, engine, crashed });
    }
    const resumed = await runReleaseManager(w.deps);
    if (
      !resumed.ok
      || !resumed.resumedFromRestart
      || !same(resumed.stagesExecuted, ['preauth-go', 'publish', 'board-flip', 'update-all'])
      || w.counts.cut !== 1
      || w.counts['rehearsal-hard'] !== 1
      || w.counts['board-flip'] !== 1
      || resumed.preAuthUseId !== preAuthId
      || readBoardRecord(w.root)?.current !== w.next
      || resumed.installedVersion !== w.version
      || !readReleaseManagerLedger(w.stateDir, w.version).some(e => e.kind === 'restart-resume')
    ) {
      return fail('restart-resume-phase', { seed, engine, resumed, counts: w.counts });
    }
  }

  return null;
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'SUP-REL-LOOP-STABLE',
    title: 'unmanned release loop (cut -> rehearsal-hard -> preauth-go -> publish -> board-flip -> update-all) with 1 pre-signature and 0 extra human steps',
    async run(ctx) {
      const out = await runStableSeed(ctx, ctx.seed, ctx.engine);
      if (out) return out;
      ctx.recorder.event('rel-loop-stable:done', {
        scenario: ctx.scenarioId,
        seed: ctx.seed,
        engine: ctx.engine,
        stages: [...RELEASE_STAGE_ORDER],
        humanApprovals: 1,
        extraHumanInterventions: 0,
      });
      return { ok: true };
    },
  },
  {
    id: 'SUP-REL-LOOP-FAULTS',
    title: 'release loop failure paths: read-fail -> surgery, write-fail -> surgery, concurrent -> single-flight, restart -> resume + board-flip',
    async run(ctx) {
      const out = await runFaultSeed(ctx, ctx.seed, ctx.engine);
      if (out) return out;
      ctx.recorder.event('rel-loop-faults:done', {
        scenario: ctx.scenarioId,
        seed: ctx.seed,
        engine: ctx.engine,
        faultsVerified: ['read-failure', 'write-failure', 'concurrent-lock-held', 'restart-resume'],
      });
      return { ok: true };
    },
  },
];
