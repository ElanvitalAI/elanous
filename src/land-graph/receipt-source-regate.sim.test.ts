// RECEIPT-SOURCE-REGATE (12-06 12:4x · land refusal #1 «Receipt source could not be verified» 110–190/h): sim scenes on the real
// desk store · real light-pregate writer · real verifier. Live shape: a head's only selected receipt is a GATE-DESK re-gate written
// before #42911 (SUMMARY without receipt / receiptSha256); the stranded re-gate of that head is spent (done · rc 0), so the land
// tick could only report the refusal — on every check — forever.
import { describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { dispatchOnce, fileDeskStore, parseJobKinds, submit, type Job } from '../kit/gate-desk/index.js';
import { deskRoot, runJobOnce, runPregateLightJob } from '../kit/gate-desk/live.js';
import { findSameHeadPregateReceipt, writePregateReceipt } from '../kit/receipt/index.js';
import { REHOME_HOSTGONE_TOKEN, REHOME_IDENTITY_BY, rehomeDesk } from './land-desk.js';
import { redecideSinglePr } from './incremental-decide.js';
import { readLedger, tickLand, type LandDeps, type PrInfo, type Receipt } from './land-graph.js';
import { createLedgerSshGrep, localFocusedRaw, readFocused } from './receipt-evidence.js';
import { hostUnavailable, rehomeOne, strandedReceipts } from './receipt-rehome.js';
import { appendReceiptSecurityEventOnce, receiptSecurityLedgerSink } from './receipt-security-seen.js';
import { pickSameHeadReceipt, readReceipt, receiptSecurityRepeatMs } from '../cli/land-graph-cli.js';
import { createLiveReviewHold, loadReviewHoldPolicy, verifyReceiptSecurity } from './review-hold.js';

const T0 = Date.parse('2026-12-06T03:00:00Z');
// CROWN-ABSENCE-DELEGATION-1215: these scenes read the admission on the wall clock with the 11-03 absence row expired (every PR needs
// a clearing review) — pin that row, so a live absence window on file (대표 12-15 renewal) never flips them.
const EXPIRED_ABSENCE = { id: 'crown-1103-0200-absence', grantedAt: '2026-11-03T02:00:00+09:00', expiresAt: '2026-12-12T06:20:00+09:00' };
const KINDS = parseJobKinds(readFileSync(join(import.meta.dir, '../../graphs/policies/job-kinds.yaml'), 'utf8'));
const ONE_MINUTE = 60_000; // not-policy: unit conversion (ms per minute)

function world() {
  const root = mkdtempSync(join(tmpdir(), 'receipt-source-regate-'));
  const stateRoot = join(root, 'state');
  const seatState = join(root, 'seat-state');
  let now = T0;
  const store = fileDeskStore(join(stateRoot, 'gate-desk'), () => now);
  const rehome = rehomeDesk(store, KINDS, 4, () => ({ stranded: false, why: 'receipt host msb1 is available' }), () => now);
  const ledger = join(stateRoot, 'land-graph', 'ledger.jsonl');
  // The live sink itself (src/cli/land-graph-cli.ts liveReviewHoldFor) with the declared window (train-manager agent.yaml).
  const repeatMs = receiptSecurityRepeatMs();
  const hold = createLiveReviewHold({
    stateRoot, configRoot: root, accept: () => true,
    carries: () => ({ same: false, unmeasured: false, reason: 'different head' }),
    fetchReceiptSource: () => null,
    onReceiptSecurity: receiptSecurityLedgerSink(stateRoot, () => repeatMs, () => now),
    policy: () => ({ ...loadReviewHoldPolicy(), absenceDelegation: EXPIRED_ABSENCE }),
  });
  const rowsOf = () => { try { return readFileSync(ledger, 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l) as Record<string, unknown>)
    .map(({ pr, head, event, why }) => ({ pr, head, event, why })); } catch { return []; } };
  /** The desk's light runner (real writer) for a job, the remote stubbed green. */
  const run = (job: Job, host: string) => runPregateLightJob({ ...job, host }, {
    stateRoot, seatState, timeoutMs: ONE_MINUTE, now: () => now,
    ensureCommit: () => ({ ok: true }),
    runRemote: () => ({ kind: 'done', rc: 0, stderr: '', stdout: [
      '__GATE_DESK_PREGATE_BEGIN__', JSON.stringify({ head: job.params.head, grade: 'L2', focused: ['src/x.test.ts'],
        steps: [{ name: 'diff-check', exit: 0 }, { name: 'focused', exit: 0 }, { name: 'changed-tsc', exit: 0 }],
        focusedRaw: ' 3 pass\n 0 fail\n', failure: null }), '__GATE_DESK_PREGATE_END__',
    ].join('\n') }),
  });
  return { root, stateRoot, seatState, store, rehome, get rows() { return rowsOf(); }, hold, run, tick: (ms: number) => { now += ms; }, now: () => now };
}

/** A pre-#42911 desk re-gate: the same payload, but SUMMARY names no receipt and no digest (the live 42192-8093fa21768f-msb1). */
function legacyDeskReceipt(seatState: string, pr: number, head: string, host: string): string {
  const dir = join(seatState, 'RES', 'evidence', 'PREGATE-GREEN', `${pr}-${head.slice(0, 12)}-${host}`);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'focused.raw'), ' 3 pass\n 0 fail\n');
  writeFileSync(join(dir, 'receipt.json'), JSON.stringify({
    pr, head, host, mode: 'light', mergedOk: true, status: 'LIGHT_PASS_NOT_FULL_GATE', grade: 'L2', focused: ['src/x.test.ts'],
    steps: [{ name: 'focused', exit: 0 }], security: { status: 'REVIEW_REQUIRED', candidates: [], scanned: false }, by: 'land-graph-rehome',
  }, null, 2));
  writeFileSync(join(dir, 'SUMMARY.json'), JSON.stringify({ pr, head, host, mode: 'light', status: 'LIGHT_PASS_NOT_FULL_GATE', grade: 'L2', stages: ['focused:0'] }, null, 2));
  return dir;
}

describe('RECEIPT-SOURCE-REGATE sim', () => {
  test('legacy desk receipt: refused · one ledger row per window (not per check) · ONE security re-gate despite the spent stranded job · then verified', () => {
    const w = world();
    try {
      const pr = 42192;
      const head = '8093fa21768fa3b351b5d313c4f813da93896d9f';
      const car = { number: pr, head, title: 'Fixture', files: ['src/x.ts'] };
      // The stranded re-gate already ran for this head (12-05 21:26 · done rc 0 · no regate token).
      const old = submit(w.store, KINDS, { kind: 'pregate-light', by: 'land-graph-rehome', params: { pr: String(pr), head, why: 'host-unavailable gcp3' } }, w.now()).job;
      w.store.write({ ...old, status: 'done', host: 'msb1', endedAt: new Date(w.now()).toISOString(), result: { rc: 0 } });
      const legacy = legacyDeskReceipt(w.seatState, pr, head, 'msb1');

      // Every check (land tick · train · review-waiver) refuses — but the ledger gets ONE row for the window.
      for (let i = 0; i < 5; i++) {
        expect(w.hold.admission(car, legacy, null)).toMatchObject({ admit: false, cls: 'receipt-security-repair' });
        w.tick(5 * ONE_MINUTE);
      }
      expect(w.rows).toEqual([{ pr, head, event: 'receipt.security-repair', why: 'Receipt source could not be verified' }]);

      // Before: the plain (stranded) path is spent forever. After: the security repair gets its own one re-gate.
      expect(rehomeOne(w.rehome, pr, head, 0).action).toBe('not-stranded');
      const first = rehomeOne(w.rehome, pr, head, 0, 'Receipt source could not be verified');
      expect(first.action).toBe('requested');
      const job = w.store.read(old.key)!;
      expect([job.status, job.attempt, job.params.regate]).toEqual(['queued', 2, 'security']);
      expect(Object.keys(w.store.collected(REHOME_IDENTITY_BY))).toEqual([`${pr}:${head}:security`]);
      expect(rehomeOne(w.rehome, pr, head, 0, 'Receipt source could not be verified').action).toBe('in-flight');

      // The desk runs it on msb1 with today's writer: SUMMARY is bound to the receipt digest → verified locally, no new row.
      w.tick(2 * ONE_MINUTE);
      expect(w.run(job, 'msb1')).toMatchObject({ rc: 0 });
      w.store.write({ ...w.store.read(old.key)!, status: 'done', endedAt: new Date(w.now()).toISOString(), result: { rc: 0 } });
      const fresh = findSameHeadPregateReceipt(w.seatState, pr, head)!;
      expect(fresh.dir).toBe(legacy);                                 // same dir name · rewritten in place
      expect(verifyReceiptSecurity(fresh.dir, pr)).toMatchObject({ kind: 'local', head });
      expect(w.hold.admission(car, fresh.dir, null)).toMatchObject({ admit: false, cls: 'review-required' });   // light = REVIEW_REQUIRED, never a repair
      expect(w.rows).toHaveLength(1);

      // Bounded: the security re-gate of this head is spent — and stays spent after the desk forgets the job.
      expect(rehomeOne(w.rehome, pr, head, 0, 'Receipt source could not be verified')).toMatchObject({ action: 'spent' });
      w.store.remove(old.key);
      expect(rehomeOne(w.rehome, pr, head, 0, 'Receipt source could not be verified').why).toContain('identity-spent');
    } finally { rmSync(w.root, { recursive: true, force: true }); }
  });

  test('a new receipt from msb1 (desk writer) is verified on the first check · no repair row · no re-gate', () => {
    const w = world();
    try {
      const pr = 42950;
      const head = 'c'.repeat(40);
      const job = submit(w.store, KINDS, { kind: 'pregate-light', by: 'land-graph-rehome', params: { pr: String(pr), head } }, w.now()).job;
      w.run(job, 'msb1');
      const dir = findSameHeadPregateReceipt(w.seatState, pr, head)!.dir;
      const summary = JSON.parse(readFileSync(join(dir, 'SUMMARY.json'), 'utf8'));
      expect(summary.receipt).toBe(join(dir, 'receipt.json'));
      expect(summary.receiptSha256).toMatch(/^[a-f0-9]{64}$/);
      expect(w.hold.admission({ number: pr, head, title: 'Fixture', files: ['src/x.ts'] }, dir, null)).toMatchObject({ admit: false, cls: 'review-required' });
      expect(w.rows).toEqual([]);
    } finally { rmSync(w.root, { recursive: true, force: true }); }
  });

  test('a tampered receipt (bytes changed after the digest) is refused · its row is written once per window', () => {
    const w = world();
    try {
      const pr = 42951;
      const head = 'd'.repeat(40);
      const job = submit(w.store, KINDS, { kind: 'pregate-light', by: 'land-graph-rehome', params: { pr: String(pr), head } }, w.now()).job;
      w.run(job, 'msb1');
      const dir = findSameHeadPregateReceipt(w.seatState, pr, head)!.dir;
      const r = JSON.parse(readFileSync(join(dir, 'receipt.json'), 'utf8'));
      writeFileSync(join(dir, 'receipt.json'), JSON.stringify({ ...r, security: { status: 'PASS', candidates: [] } }, null, 2) + '\n');
      const car = { number: pr, head, title: 'Fixture', files: ['src/x.ts'] };
      expect(w.hold.admission(car, dir, null)).toMatchObject({ admit: false, cls: 'receipt-security-repair' });
      expect(w.hold.admission(car, dir, null)).toMatchObject({ admit: false, cls: 'receipt-security-repair' });
      expect(w.rows).toEqual([{ pr, head, event: 'receipt.security-repair', why: 'Original receipt unavailable or its checksum changed' }]);
      w.tick(61 * ONE_MINUTE);                                               // the next window sees the stuck head again
      w.hold.admission(car, dir, null);
      expect(w.rows).toHaveLength(2);
    } finally { rmSync(w.root, { recursive: true, force: true }); }
  });
});

describe('appendReceiptSecurityEventOnce', () => {
  test('first → appended · inside the window → not · after → appended · keys independent · no window → always · a failed append records nothing', () => {
    const root = mkdtempSync(join(tmpdir(), 'receipt-seen-'));
    try {
      const f = join(root, 'seen.json');
      let n = 0;
      const add = () => { n++; };
      expect(appendReceiptSecurityEventOnce(f, 'a', T0, 60 * ONE_MINUTE, add)).toBe(true);
      expect(appendReceiptSecurityEventOnce(f, 'a', T0 + 59 * ONE_MINUTE, 60 * ONE_MINUTE, add)).toBe(false);
      expect(appendReceiptSecurityEventOnce(f, 'b', T0 + 59 * ONE_MINUTE, 60 * ONE_MINUTE, add)).toBe(true);
      expect(appendReceiptSecurityEventOnce(f, 'a', T0 + 60 * ONE_MINUTE, 60 * ONE_MINUTE, add)).toBe(true);
      expect(appendReceiptSecurityEventOnce(f, 'a', T0 + 61 * ONE_MINUTE, 0, add)).toBe(true);
      expect(n).toBe(4);
      expect(() => appendReceiptSecurityEventOnce(f, 'c', T0 + 61 * ONE_MINUTE, 60 * ONE_MINUTE, () => { throw new Error('disk full'); })).toThrow('disk full');
      expect(appendReceiptSecurityEventOnce(f, 'c', T0 + 61 * ONE_MINUTE, 60 * ONE_MINUTE, add)).toBe(true);   // the failed append did not record the key
      writeFileSync(f, 'not json');
      expect(appendReceiptSecurityEventOnce(f, 'a', T0 + 62 * ONE_MINUTE, 60 * ONE_MINUTE, add)).toBe(true);   // unreadable map → fail-open
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  test('a lock that cannot be taken → bounded wait, then fail-open: the row is written', () => {
    const root = mkdtempSync(join(tmpdir(), 'receipt-seen-busy-'));
    try {
      const f = join(root, 'seen.json');
      writeFileSync(`${f}.lock`, '');                                 // a live holder (fresh mtime) that never lets go
      let n = 0;
      const started = Date.now();
      expect(appendReceiptSecurityEventOnce(f, 'a', T0, 60 * ONE_MINUTE, () => { n++; })).toBe(true);
      expect(n).toBe(1);
      expect(Date.now() - started).toBeLessThan(5 * ONE_MINUTE / 60); // 출처: LOCK_WAIT_MS 500 ms bound in receipt-security-seen.ts · 5 s = a loaded host
      rmSync(`${f}.lock`);
      writeFileSync(join(root, 'blocker'), '');                       // the lock's dir is a file → openSync and statSync both fail
      expect(appendReceiptSecurityEventOnce(join(root, 'blocker', 'seen.json'), 'a', T0, 60 * ONE_MINUTE, () => { n++; })).toBe(true);
      expect(n).toBe(2);
    } catch (e) { throw e; } finally { rmSync(root, { recursive: true, force: true }); }
  });

  test('parallel processes sharing one state root append ONE row for the same key', async () => {
    const root = mkdtempSync(join(tmpdir(), 'receipt-seen-par-'));
    try {
      const mod = join(import.meta.dir, 'receipt-security-seen.ts');
      const script = `const { receiptSecurityLedgerSink } = await import(${JSON.stringify(mod)});
receiptSecurityLedgerSink(${JSON.stringify(root)}, () => 3600000, () => ${T0})(42192, 'a'.repeat(40), { kind: 'repair', why: 'Receipt source could not be verified' });`;
      const procs = Array.from({ length: 6 }, () => Bun.spawn([process.execPath, '-e', script], { stdout: 'ignore', stderr: 'pipe' }));
      const codes = await Promise.all(procs.map(p => p.exited));
      expect(codes).toEqual([0, 0, 0, 0, 0, 0]);
      const rows = readFileSync(join(root, 'land-graph', 'ledger.jsonl'), 'utf8').split('\n').filter(Boolean);
      expect(rows).toHaveLength(1);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });
});

describe('live CLI wiring (liveReviewHoldFor)', () => {
  test('repeated refusals through the CLI hold write ONE ledger row in the window · a changed why on the same verdict is not a new row', async () => {
    const { liveReviewHoldFor } = await import('../cli/land-graph-cli.js');
    const w = world();
    try {
      const pr = 42953;
      const head = '9'.repeat(40);
      const legacy = legacyDeskReceipt(w.seatState, pr, head, 'msb1');
      const repo = join(w.root, 'repo');
      mkdirSync(repo);
      const hold = liveReviewHoldFor(w.stateRoot, join(w.root, 'config'), repo);
      const car = { number: pr, head, title: 'Fixture', files: ['src/x.ts'] };
      for (let i = 0; i < 3; i++) expect(hold.admission(car, legacy, null)).toMatchObject({ admit: false, cls: 'receipt-security-repair' });
      // The same head, the same verdict, another why (the SUMMARY now names a receipt whose bytes do not match).
      const sum = JSON.parse(readFileSync(join(legacy, 'SUMMARY.json'), 'utf8'));
      writeFileSync(join(legacy, 'SUMMARY.json'), JSON.stringify({ ...sum, receipt: join(legacy, 'receipt.json'), receiptSha256: '0'.repeat(64) }));
      expect(hold.admission(car, legacy, null)).toMatchObject({ admit: false, cls: 'receipt-security-repair' });
      expect(w.rows).toEqual([{ pr, head, event: 'receipt.security-repair', why: 'Receipt source could not be verified' }]);
    } finally { rmSync(w.root, { recursive: true, force: true }); }
  });
});

describe('security re-gate bound', () => {
  test('a FAILED security re-gate is spent too — no desk retry, no second job for the head', () => {
    const w = world();
    try {
      const pr = 42952;
      const head = 'f'.repeat(40);
      expect(rehomeOne(w.rehome, pr, head, 0, 'Receipt source could not be verified').action).toBe('requested');
      const key = w.store.list()[0]!.key;
      w.store.write({ ...w.store.read(key)!, status: 'failed', attempt: 1, endedAt: new Date(w.now()).toISOString(), result: { rc: 1, why: 'infra' } });
      w.tick(120 * ONE_MINUTE);
      expect(rehomeOne(w.rehome, pr, head, 0, 'Receipt source could not be verified')).toMatchObject({ action: 'spent' });
      expect([w.store.read(key)!.status, w.store.read(key)!.attempt]).toEqual(['failed', 1]);
      w.store.write({ ...w.store.read(key)!, status: 'done', result: { rc: 1 } });       // a RED re-gate past retry_after
      w.tick(120 * ONE_MINUTE);
      expect(rehomeOne(w.rehome, pr, head, 0, 'Receipt source could not be verified')).toMatchObject({ action: 'spent' });
      expect(w.store.read(key)!.status).toBe('done');
      // The stranded path of the same head does not revive it either.
      expect(rehomeDesk(w.store, KINDS, 4, () => ({ stranded: true, why: 'host-unavailable gcp3' }), () => w.now()).submit(pr, head, 'host-unavailable gcp3'))
        .toMatchObject({ reused: true, terminal: true });
      expect([w.store.read(key)!.status, w.store.read(key)!.attempt]).toEqual(['done', 1]);
      // … nor after the desk gc dropped the security job.
      w.store.remove(key);
      expect(rehomeDesk(w.store, KINDS, 4, () => ({ stranded: true, why: 'host-unavailable gcp3' }), () => w.now()).submit(pr, head, 'host-unavailable gcp3'))
        .toMatchObject({ reused: true, terminal: true, status: 'identity-spent' });
      expect(w.store.list()).toHaveLength(0);
    } finally { rmSync(w.root, { recursive: true, force: true }); }
  });
});

describe('gate desk regate token', () => {
  test('a done rc 0 job re-runs once per NEW regate token · the same token reuses it', () => {
    const root = mkdtempSync(join(tmpdir(), 'desk-regate-'));
    try {
      const store = fileDeskStore(root, () => T0);
      const params = { pr: '1', head: 'e'.repeat(40) };
      const j = submit(store, KINDS, { kind: 'pregate-light', by: 'x', params }, T0).job;
      store.write({ ...j, status: 'done', endedAt: new Date(T0).toISOString(), result: { rc: 0 } });
      expect(submit(store, KINDS, { kind: 'pregate-light', by: 'x', params }, T0)).toMatchObject({ reused: true });
      const again = submit(store, KINDS, { kind: 'pregate-light', by: 'x', params: { ...params, regate: 'security' } }, T0);
      expect([again.reused, again.requeued, again.job.attempt, again.job.status]).toEqual([false, true, 2, 'queued']);
      store.write({ ...again.job, status: 'done', endedAt: new Date(T0).toISOString(), result: { rc: 0 } });
      expect(submit(store, KINDS, { kind: 'pregate-light', by: 'x', params: { ...params, regate: 'security' } }, T0)).toMatchObject({ reused: true });
    } finally { rmSync(root, { recursive: true, force: true }); }
  });
});

describe('synthetic stopped-host recovery (LAND-REPAIR-43155-3)', () => {
  test('a receipt on a synthetic stopped host recovers via host-gone regate to focused-unreadable host-unavailable = 0', async () => {
    const root = mkdtempSync(join(tmpdir(), 'synthetic-stopped-host-'));
    try {
      const stateRoot = join(root, 'state');
      const seatState = join(root, 'seat-state');
      const orgPath = join(root, 'federation.yaml');
      writeFileSync(orgPath, 'org:\n  duties:\n    landing: TC\n    veto: JUD\n');
      let nowMs = T0;
      const prNum = 43155;
      const head = '7'.repeat(40);
      const pr: PrInfo = { number: prNum, head, base: 'main', draft: false, state: 'OPEN', title: 'Synthetic stopped host recovery', author: 'HAND-01', files: ['src/x.ts'] };
      const store = fileDeskStore(deskRoot(stateRoot), () => nowMs);

      // Earlier same-head pregate-light finished on a synthetic host that later stopped; no local focused.raw exists.
      const prevJob = submit(store, KINDS, { kind: 'pregate-light', by: 'judge', params: { pr: String(prNum), head } }, nowMs).job;
      store.write({ ...prevJob, status: 'done', host: 'synth-stopped', endedAt: new Date(nowMs).toISOString(), result: { rc: 0 } });
      const stoppedDir = join(seatState, 'RES', 'evidence', 'PREGATE-GREEN', `${prNum}-${head.slice(0, 12)}-synth-stopped`);
      writePregateReceipt(stoppedDir, {
        pr: prNum,
        head,
        host: 'synth-stopped',
        mode: 'light',
        mergedOk: true,
        status: 'LIGHT_PASS_NOT_FULL_GATE',
        grade: 'L2',
        focused: ['src/x.test.ts'],
        rawDir: '/tmp/synth-stopped-raw',
        steps: [{ name: 'diff-check', exit: 0 }, { name: 'focused', exit: 0 }],
        rawSha256: { 'focused.raw': '0'.repeat(64) },
        security: { status: 'CLEAR', candidates: [], scanned: true },
      }, { pr: prNum, head, host: 'synth-stopped', mode: 'light', status: 'LIGHT_PASS_NOT_FULL_GATE', grade: 'L2', stages: ['focused:0'] });

      const ledgerFacts = [
        { host: 'synth-stopped', health: 'unhealthy' as const, note: 'stopped' },
        { host: 'synth-live', health: 'healthy' as const, note: null },
      ];
      let sshProbes = 0;
      const sshGrep = createLedgerSshGrep(
        () => {
          sshProbes++;
          return { status: 255, stdout: '' };
        },
        (h) => hostUnavailable(h, ledgerFacts),
      );
      const liveDir = join(seatState, 'RES', 'evidence', 'PREGATE-GREEN', `${prNum}-${head.slice(0, 12)}-synth-live`);
      const readReceiptsFor = (n: number): Receipt[] =>
        [stoppedDir, liveDir]
          .map((dir) => readReceipt(dir, { expectedPr: n }))
          .filter((r): r is Receipt => !!r);

      const deps: LandDeps = {
        now: () => new Date(nowMs),
        stateRoot,
        mode: 'live',
        slots: 1,
        org: { path: orgPath },
        listPrs: async () => [pr],
        prNow: async () => pr,
        receipt: (n, h) => pickSameHeadReceipt(
          readReceiptsFor(n).filter((r) => r.head === h),
          (r) => localFocusedRaw(r) !== null,
          (r) => readFocused(r, sshGrep),
        ) ?? null,
        olderReceiptHead: () => null,
        focused: (r) => readFocused(r, sshGrep),
        security: () => [],
        land: async () => ({ rc: 0, text: '' }),
        post: () => {},
        record: () => {},
        rehome: rehomeDesk(
          store,
          KINDS,
          2,
          (n, h) => strandedReceipts({
            receipts: readReceiptsFor(n).filter((r) => r.head === h).map((r) => ({ host: r.host, localRaw: localFocusedRaw(r) !== null })),
            pregateHosts: ['synth-live'],
            unavailable: (host) => sshGrep.unavailable?.(host) ?? hostUnavailable(host, ledgerFacts),
          }),
          () => nowMs,
        ),
      };

      // Step 1: Stopped host is skipped without SSH probing, classified focused-unreadable (1), and queued for host-gone regate.
      const tick1 = await tickLand(deps);
      expect(sshProbes).toBe(0);
      expect(tick1.decisions[0]).toMatchObject({ pr: prNum, action: 'wait', cls: 'focused-unreadable' });
      expect(tick1.rehome?.requested).toBe(1);
      expect(tick1.rehome?.outcomes[0]?.why).toContain('host-unavailable synth-stopped');
      const queued = store.read(prevJob.key)!;
      expect([queued.status, queued.attempt, queued.params.regate]).toEqual(['queued', 2, REHOME_HOSTGONE_TOKEN]);

      // Step 2: Gate desk dispatches onto synth-live, runs pregate-light, writes local focused.raw + bound receipt, and re-decides.
      nowMs += ONE_MINUTE;
      const disp = dispatchOnce(store, KINDS, {
        nowMs,
        runnerHost: 'controller',
        alive: () => true,
        kill: () => {},
        room: () => [{ host: 'synth-live', free: 2 }],
        launch: () => 6161,
      });
      expect(disp.launched.map((l) => [l.key, l.host])).toEqual([[prevJob.key, 'synth-live']]);

      const finished = runJobOnce(stateRoot, prevJob.key, () => nowMs, {
        execPregateLight: (job) => runPregateLightJob(job, {
          stateRoot,
          seatState,
          timeoutMs: ONE_MINUTE,
          now: () => nowMs,
          ensureCommit: () => ({ ok: true }),
          runRemote: () => ({
            kind: 'done',
            rc: 0,
            stderr: '',
            stdout: [
              '__GATE_DESK_PREGATE_BEGIN__',
              JSON.stringify({
                head,
                grade: 'L2',
                focused: ['src/x.test.ts'],
                steps: [{ name: 'diff-check', exit: 0 }, { name: 'focused', exit: 0 }, { name: 'changed-tsc', exit: 0 }],
                focusedRaw: ' 3 pass\n 0 fail\n',
                failure: null,
              }),
              '__GATE_DESK_PREGATE_END__',
            ].join('\n'),
          }),
        }),
        onPregateLightDone: (_job, _sr, t) => {
          redecideSinglePr(deps, pr, { trigger: 'gate-desk-pregate-light', now: new Date(t) });
        },
      });
      expect([finished?.status, finished?.result?.rc]).toEqual(['done', 0]);

      // Step 3: Recovered receipt is locally verified and clears focused-unreadable / host-unavailable to 0.
      expect(verifyReceiptSecurity(liveDir, prNum)).toMatchObject({ kind: 'local', head });
      const latestDecision = readLedger(stateRoot).filter((r) => r.event === 'decision').at(-1);
      expect([latestDecision?.action, latestDecision?.cls ?? null]).toEqual(['land', null]);

      nowMs += ONE_MINUTE;
      const tick2 = await tickLand({ ...deps, land: async () => ({ rc: 0, text: 'landed' }) });
      const focusedUnreadableCount = tick2.decisions.filter((d) => d.cls === 'focused-unreadable').length;
      const hostUnavailableOutcomes = (tick2.rehome?.outcomes ?? []).filter((o) => o.action !== 'not-stranded' && o.why.includes('host-unavailable')).length;
      expect([focusedUnreadableCount, hostUnavailableOutcomes]).toEqual([0, 0]);
      expect(tick2.rehome?.done.some((j) => j.key === prevJob.key && j.status === 'done' && j.rc === 0)).toBe(true);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });
});
