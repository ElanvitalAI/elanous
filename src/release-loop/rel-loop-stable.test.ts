// REL-LOOP-STABLE (0.4.2 P0) — unmanned release loop unit & integration tests.
// Drives real DecisionLedger + DecisionCardService + signApprovalProof + preAuthGate + flipBoardAfterPublish + runReleaseManager.
import { afterEach, describe, expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DecisionCardService, type CardTransport } from '../decisions/decision-cards.js';
import { DecisionLedger, readDecisionTrustRoots } from '../decisions/decision-ledger.js';
import { ensureApprovalSigner, signApprovalProof } from '../decisions/approval-signer.js';
import { loadPreAuthPolicy, raisePreAuth, readPreAuthUses, type PreAuthGateIo } from '../kit/release-preauth/index.js';
import { flipBoardAfterPublish, readBoardRecord, setBoard } from './current-board.js';
import {
  RELEASE_STAGE_ORDER, ReleaseStageError, readReleaseManagerLedger, readSurgeryAudit,
  runReleaseManager, type ReleaseManagerDeps,
} from './rel-loop-stable.js';

const roots: string[] = [];
afterEach(() => { for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true }); });
const tmp = () => { const r = mkdtempSync(join(tmpdir(), 'rel-loop-stable-')); roots.push(r); return r; };

const SIM_HOST = 'sim-rel-host';
const OWNER_ID = '5550001111';

interface Harness {
  readonly root: string;
  readonly stateDir: string;
  readonly notesFile: string;
  readonly cutSha: string;
  readonly version: string;
  readonly nextVersion: string;
  readonly counts: Record<string, number>;
  readonly deps: ReleaseManagerDeps;
  signPreAuth(): Promise<string>;
  advanceToPublish(): void;
}

function makeHarness(version = '0.3.40', nextVersion = '0.4.1', day = '2026-11-29'): Harness {
  const root = tmp();
  const stateDir = join(root, 'state');
  mkdirSync(stateDir, { recursive: true });
  const ownerLedger = join(root, 'credential-owner-ledger.json');
  const notesFile = join(root, 'release-notes.md');
  writeFileSync(notesFile, `# elanous v${version}\n\nVerified release notes for ${version}.\n`);
  const cutSha = '6ac7d7b2cc30'.padEnd(40, '2');

  let nowIso = `${day}T13:30:00.000Z`;
  const clock = () => new Date(nowIso);
  const ledger = new DecisionLedger({
    stateDir,
    now: clock,
    resolveVersion: () => ({ released: null, dev: null, codename: null }),
  });
  const transport: CardTransport = {
    platform: 'telegram',
    ownerChats: async () => [OWNER_ID],
    send: async () => ({ chat: OWNER_ID, message: '1' }),
    edit: async () => undefined,
    notify: async () => undefined,
  };
  const signer = (b: Parameters<typeof signApprovalProof>[0]) =>
    signApprovalProof(b, { stateDir, ownerLedgerPath: ownerLedger, host: SIM_HOST, now: clock });
  const cards = new DecisionCardService({
    transport,
    ownerIds: [OWNER_ID],
    ledger,
    statePath: join(stateDir, 'decisions', 'cards-telegram.json'),
    signer,
    now: clock,
  });
  ensureApprovalSigner({ stateDir, ownerLedgerPath: ownerLedger, host: SIM_HOST, now: clock, notify: () => undefined });
  setBoard({ to: version, by: 'SIM', cause: 'init', now: clock(), ledgerRoot: root });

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
    version,
    nextVersion,
    notesFile,
    approvalMode: 'signed',
    preAuthIo,
    now: clock,
    async runCut(v) {
      counts.cut! += 1;
      return { cutSha, ref: `cut:${v}:${cutSha.slice(0, 12)}` };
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
    cutSha,
    version,
    nextVersion,
    counts,
    deps,
    async signPreAuth() {
      const card = raisePreAuth(ledger, loadPreAuthPolicy(), {
        version,
        mode: 'auto',
        publishAt: `${day}T21:00:00.000Z`,
        now: clock(),
      });
      const t1 = await cards.tap(OWNER_ID, `dec:${card.id}:a`);
      const t2 = await cards.tap(OWNER_ID, `dec:${card.id}:a:ok`);
      expect([t1.kind, t2.kind]).toEqual(['confirm', 'decided']);
      return card.id;
    },
    advanceToPublish() {
      nowIso = `${day}T21:00:00.000Z`;
    },
  };
}

describe('REL-LOOP-STABLE — unmanned release loop with 1 pre-signature & auto surgery', () => {
  test('0.3.40 completes cut -> rehearsal-hard -> preauth-go -> publish -> board-flip -> update-all with 1 pre-signature and 0 extra human steps', async () => {
    const h = makeHarness('0.3.40', '0.4.1');
    const preAuthId = await h.signPreAuth();
    h.advanceToPublish();

    const res = await runReleaseManager(h.deps);
    expect(res.ok).toBe(true);
    expect(res.skipped).toBe(false);
    expect(res.stagesExecuted).toEqual([...RELEASE_STAGE_ORDER]);
    expect(res.stagesCompleted).toEqual([...RELEASE_STAGE_ORDER]);
    expect([res.humanApprovals, res.extraHumanInterventions]).toEqual([1, 0]);
    expect(res.preAuthUseId).toBe(preAuthId);
    expect(res.boardFlipped).toEqual({ from: '0.3.40', to: '0.4.1' });
    expect(res.installedVersion).toBe('0.3.40');
    expect(res.surgeryMode.active).toBe(false);
    expect(readBoardRecord(h.root)?.current).toBe('0.4.1');
    expect(readPreAuthUses(h.stateDir).length).toBe(1);
    expect(readReleaseManagerLedger(h.stateDir, '0.3.40').some(e => e.kind === 'finished')).toBe(true);
  });

  test('failure path 1: injected read failure during release stage automatically enters surgery mode and blocks unsafe publish', async () => {
    const h = makeHarness('0.3.40', '0.4.1');
    await h.signPreAuth();
    h.advanceToPublish();

    const res = await runReleaseManager({
      ...h.deps,
      readNotes: () => { throw new ReleaseStageError('read-failure', 'simulated release notes read EIO'); },
    });
    expect(res.ok).toBe(false);
    expect(res.surgeryMode.active).toBe(true);
    expect(res.surgeryMode.cause).toBe('read-failure');
    expect(res.surgeryMode.step).toBe('preauth-go');
    expect(h.counts.publish).toBe(0);
    expect(readBoardRecord(h.root)?.current).toBe('0.3.40');
    const audit = readSurgeryAudit(h.stateDir, '0.3.40');
    expect(audit.length).toBe(1);
    expect(audit[0]?.cause).toBe('read-failure');
    expect(audit[0]?.mode).toBe('surgery');
  });

  test('failure path 2: injected write failure during release stage automatically enters surgery mode and records surgery audit', async () => {
    const h = makeHarness('0.3.40', '0.4.1');
    await h.signPreAuth();
    h.advanceToPublish();

    let writes = 0;
    const res = await runReleaseManager({
      ...h.deps,
      writeState: (p, content) => {
        writes += 1;
        // Let initial + cut + rehearsal-hard + preauth-go persist, then fail write on publish.
        if (writes >= 5) throw new Error('simulated disk write-fail ENOSPC');
        mkdirSync(join(h.stateDir, 'release-manager', '0.3.40'), { recursive: true });
        writeFileSync(p, content);
      },
    });
    expect(res.ok).toBe(false);
    expect(res.surgeryMode.active).toBe(true);
    expect(res.surgeryMode.cause).toBe('write-failure');
    expect(res.surgeryMode.step).toBe('publish');
    expect(readBoardRecord(h.root)?.current).toBe('0.3.40');
    expect(existsSync(res.surgeryAuditPath)).toBe(true);
    const audit = readSurgeryAudit(h.stateDir, '0.3.40');
    expect(audit.some(r => r.cause === 'write-failure' && r.step === 'publish')).toBe(true);
  });

  test('failure path 3: concurrent execution of the same release executes once and flips the board once', async () => {
    const h = makeHarness('0.3.40', '0.4.1');
    await h.signPreAuth();
    h.advanceToPublish();

    let cutEntered!: () => void;
    const entered = new Promise<void>(resolve => { cutEntered = resolve; });
    let releaseGate!: () => void;
    const hold = new Promise<void>(resolve => { releaseGate = resolve; });
    const first = runReleaseManager({
      ...h.deps,
      async runCut(v) {
        h.counts.cut! += 1;
        cutEntered();
        await hold;
        return { cutSha: h.cutSha, ref: `cut:${v}` };
      },
    });
    await entered;
    const second = await runReleaseManager(h.deps);
    releaseGate();
    const firstRes = await first;

    expect(second.ok).toBe(false);
    expect(second.skipped).toBe(true);
    expect(second.skipReason).toBe('concurrent-lock-held');
    expect(firstRes.ok).toBe(true);
    expect(firstRes.boardFlipped).toEqual({ from: '0.3.40', to: '0.4.1' });
    expect(h.counts.cut).toBe(1);
    expect(h.counts['board-flip']).toBe(1);
    expect(readPreAuthUses(h.stateDir).length).toBe(1);
    expect(readBoardRecord(h.root)?.current).toBe('0.4.1');
  });

  test('failure path 4: mid-run restart resumes from persisted state without re-running cut/rehearsal and flips board cleanly', async () => {
    const h = makeHarness('0.3.40', '0.4.1');
    const preAuthId = await h.signPreAuth();
    h.advanceToPublish();

    // First process crashes right after rehearsal-hard persists.
    const crashed = await runReleaseManager({
      ...h.deps,
      onBeforeStage(stage) {
        if (stage === 'preauth-go') throw new ReleaseStageError('hard-step-failure', 'simulated process restart before publish');
      },
    });
    expect(crashed.ok).toBe(false);
    expect(crashed.stagesCompleted).toEqual(['cut', 'rehearsal-hard']);
    expect(crashed.surgeryMode.active).toBe(true);
    expect(readBoardRecord(h.root)?.current).toBe('0.3.40');

    // Second process restarts on the same stateRoot and finishes the release.
    const resumed = await runReleaseManager(h.deps);
    expect(resumed.ok).toBe(true);
    expect(resumed.resumedFromRestart).toBe(true);
    expect(resumed.stagesExecuted).toEqual(['preauth-go', 'publish', 'board-flip', 'update-all']);
    expect(resumed.stagesCompleted).toEqual([...RELEASE_STAGE_ORDER]);
    expect(resumed.humanApprovals).toBe(1);
    expect(resumed.extraHumanInterventions).toBe(0);
    expect(resumed.preAuthUseId).toBe(preAuthId);
    expect(resumed.boardFlipped).toEqual({ from: '0.3.40', to: '0.4.1' });
    expect(resumed.installedVersion).toBe('0.3.40');
    expect(h.counts.cut).toBe(1);
    expect(h.counts['rehearsal-hard']).toBe(1);
    expect(h.counts['board-flip']).toBe(1);
    expect(readBoardRecord(h.root)?.current).toBe('0.4.1');
    expect(readReleaseManagerLedger(h.stateDir, '0.3.40').some(e => e.kind === 'restart-resume')).toBe(true);
  });
});
