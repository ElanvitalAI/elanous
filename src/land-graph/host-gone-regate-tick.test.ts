// LAND-REPAIR-43155-2: one-land-tick host-gone regate (tickLand enqueue -> gate-desk runJobOnce/runPregateLightJob -> redecideSinglePr).
import { describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pickSameHeadReceipt, readReceipt } from '../cli/land-graph-cli.js';
import { dispatchOnce, fileDeskStore, parseJobKinds, submit, type Job } from '../kit/gate-desk/index.js';
import { deskRoot, runJobOnce, runPregateLightJob } from '../kit/gate-desk/live.js';
import { writePregateReceipt } from '../kit/receipt/index.js';
import { redecideSinglePr } from './incremental-decide.js';
import { rehomeDesk } from './land-desk.js';
import { readLedger, tickLand, type LandDeps, type PrInfo, type Receipt } from './land-graph.js';
import { createLedgerSshGrep, createReceiptSourceFetcher, localFocusedRaw, readFocused } from './receipt-evidence.js';
import { fileSshDownMemory, sshDownPath, sshDownRememberMin } from './ssh-down-memory.js';
import { hostUnavailable, strandedReceipts } from './receipt-rehome.js';

const KINDS = parseJobKinds(readFileSync(join(import.meta.dir, '../../graphs/policies/job-kinds.yaml'), 'utf8'));
const ORG_YAML = 'org:\n  duties:\n    landing: TC\n    veto: JUD\n';
const HEAD_A = 'a'.repeat(40);

function writeStrandedReceipt(seatState: string, pr: number, head: string, receiptHost: string): string {
  const dir = join(seatState, 'RES', 'evidence', 'PREGATE-GREEN', `${pr}-${head.slice(0, 12)}-${receiptHost}`);
  const payload = {
    pr,
    head,
    host: receiptHost,
    mode: 'light',
    mergedOk: true,
    status: 'LIGHT_PASS_NOT_FULL_GATE',
    grade: 'L2',
    focused: ['src/x.test.ts'],
    rawDir: '/tmp/unreachable-raw',
    steps: [{ name: 'focused', exit: 0 }],
    rawSha256: { 'focused.raw': '0'.repeat(64) },
    security: { status: 'CLEAR', candidates: [], scanned: true },
  };
  const summary = { pr, head, host: receiptHost, mode: 'light', status: 'LIGHT_PASS_NOT_FULL_GATE', grade: 'L2', stages: ['focused:0'] };
  writePregateReceipt(dir, payload, summary);
  return dir;
}

describe('LAND-REPAIR-43155-2 · one-land-tick regate and gate-desk execution', () => {
  test('createLedgerSshGrep marks ssh 255/null unreachable immediately before ledger updates', () => {
    const ledger = [{ host: 'host-gone-ssh', health: 'healthy' as const, note: null }];
    let probes = 0;
    const grep = createLedgerSshGrep(
      () => {
        probes++;
        return { status: 255, stdout: '' };
      },
      (h) => hostUnavailable(h, ledger),
    );
    const prReceipt: Receipt = { dir: '/tmp/r1', head: HEAD_A, host: 'Host-Gone-Ssh', focused: ['src/x.test.ts'], rawDir: '/tmp/raw' };
    expect(readFocused(prReceipt, grep)).toBe('unreadable');
    expect(readFocused(prReceipt, grep)).toBe('unreadable');
    expect(probes).toBe(1);
    expect(grep.unavailable?.('host-gone-ssh')).toBe('host-unavailable host-gone-ssh (ssh connection failed)');
    expect(strandedReceipts({
      receipts: [{ host: 'host-gone-ssh', localRaw: false }],
      pregateHosts: ['host-live'],
      unavailable: (h) => grep.unavailable?.(h) ?? hostUnavailable(h, ledger),
    })).toEqual({
      stranded: true,
      why: 'host-unavailable host-gone-ssh (ssh connection failed)',
    });
  });

  test('tickLand enqueues pregate-light -> gate-desk runs it on live host -> redecide clears host-unavailable to 0', async () => {
    const root = mkdtempSync(join(tmpdir(), 'host-gone-regate-tick-'));
    try {
      const stateRoot = join(root, 'state');
      const seatState = join(root, 'seat-state');
      const orgPath = join(root, 'federation.yaml');
      writeFileSync(orgPath, ORG_YAML);
      let nowMs = Date.parse('2026-12-08T09:00:00Z');
      const prNum = 43155;
      const pr: PrInfo = { number: prNum, head: HEAD_A, base: 'main', draft: false, state: 'OPEN', title: 'Test PR', author: 'HAND-01', files: ['src/x.ts'] };
      const store = fileDeskStore(deskRoot(stateRoot), () => nowMs);

      // Original pregate-light finished earlier on host-gone; host-gone is now stopped/unhealthy.
      const prevJob = submit(store, KINDS, { kind: 'pregate-light', by: 'judge', params: { pr: String(prNum), head: HEAD_A } }, nowMs).job;
      store.write({ ...prevJob, status: 'done', host: 'host-gone', endedAt: new Date(nowMs).toISOString(), result: { rc: 0 } });
      const strandedDir = writeStrandedReceipt(seatState, prNum, HEAD_A, 'host-gone');

      const ledgerFacts = [
        { host: 'host-gone', health: 'unhealthy' as const, note: 'stopped' },
        { host: 'host-live', health: 'healthy' as const, note: null },
      ];
      const sshGrep = createLedgerSshGrep(() => ({ status: 255, stdout: '' }), (h) => hostUnavailable(h, ledgerFacts));

      const receiptDirs = (): string[] => [
        strandedDir,
        join(seatState, 'RES', 'evidence', 'PREGATE-GREEN', `${prNum}-${HEAD_A.slice(0, 12)}-host-live`),
      ];
      const readReceiptsFor = (n: number): Receipt[] =>
        receiptDirs()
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
        receipt: (n, h) => {
          const all = readReceiptsFor(n).filter((r) => r.head === h);
          return pickSameHeadReceipt(all, (r) => localFocusedRaw(r) !== null, (r) => readFocused(r, sshGrep)) ?? null;
        },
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
            pregateHosts: ['host-live'],
            unavailable: (host) => sshGrep.unavailable?.(host) ?? hostUnavailable(host, ledgerFacts),
          }),
          () => nowMs,
        ),
      };

      // Step 1: Land tick sees focused-unreadable + host-unavailable and enqueues pregate-light regate.
      const tick1 = await tickLand(deps);
      expect(tick1.rehome?.requested).toBe(1);
      expect(tick1.decisions[0]).toMatchObject({
        pr: prNum,
        action: 'wait',
        cls: 'focused-unreadable',
        next: { owner: 'land-graph', action: 're-gate on an available host (gate desk)' },
      });
      const queuedJob = store.read(prevJob.key)!;
      expect([queuedJob.status, queuedJob.attempt, queuedJob.params.regate]).toEqual(['queued', 2, 'host-gone']);

      // Step 2: gate-desk dispatches the queued regate job to host-live, runs it, writes local focused.raw, and re-decides immediately.
      nowMs += 30_000;
      const dispatched = dispatchOnce(store, KINDS, {
        nowMs,
        runnerHost: 'controller',
        alive: () => true,
        kill: () => {},
        room: () => [{ host: 'host-live', free: 2 }],
        launch: () => 4242,
      });
      expect(dispatched.launched.map((l) => [l.key, l.host])).toEqual([[prevJob.key, 'host-live']]);

      let redecidedTrigger = '';
      const finished = runJobOnce(stateRoot, prevJob.key, () => nowMs, {
        execPregateLight: (job) => runPregateLightJob(job, {
          stateRoot,
          seatState,
          timeoutMs: 60_000,
          now: () => nowMs,
          ensureCommit: () => ({ ok: true }),
          runRemote: () => ({
            kind: 'done',
            rc: 0,
            stderr: '',
            stdout: [
              '__GATE_DESK_PREGATE_BEGIN__',
              JSON.stringify({
                head: HEAD_A,
                grade: 'L2',
                focused: ['src/x.test.ts'],
                steps: [{ name: 'diff-check', exit: 0 }, { name: 'focused', exit: 0 }, { name: 'changed-tsc', exit: 0 }],
                focusedRaw: ' 4 pass\n 0 fail\n',
                failure: null,
              }),
              '__GATE_DESK_PREGATE_END__',
            ].join('\n'),
          }),
        }),
        onPregateLightDone: (job, sr, t) => {
          redecidedTrigger = job.key;
          redecideSinglePr(deps, pr, { trigger: 'gate-desk-pregate-light', now: new Date(t) });
          void sr;
        },
      });
      expect([finished?.status, finished?.result?.rc, redecidedTrigger]).toEqual(['done', 0, prevJob.key]);

      // Latest status row before Tick 2 already shows focused-unreadable host-unavailable = 0.
      const rowsAfterDesk = readLedger(stateRoot);
      const latestAfterDesk = rowsAfterDesk.filter((r) => r.event === 'decision').at(-1);
      expect([latestAfterDesk?.action, latestAfterDesk?.cls]).toEqual(['land', undefined]);
      const hostUnavailableAfterDesk = latestAfterDesk?.cls === 'focused-unreadable' ? 1 : 0;
      expect(hostUnavailableAfterDesk).toBe(0);

      // Next land tick collects the finished regate and stays cleared (host-unavailable = 0).
      nowMs += 30_000;
      const tick2 = await tickLand({ ...deps, land: async () => ({ rc: 0, text: 'landed' }) });
      expect(tick2.rehome?.done.some((j) => j.key === prevJob.key && j.status === 'done' && j.rc === 0)).toBe(true);
      expect(tick2.decisions[0]?.cls).not.toBe('focused-unreadable');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test('runJobOnce remains fail-open if pregate-light post-completion re-decide throws', () => {
    const root = mkdtempSync(join(tmpdir(), 'host-gone-failopen-'));
    try {
      const stateRoot = join(root, 'state');
      const seatState = join(root, 'seat-state');
      const nowMs = Date.parse('2026-12-08T09:10:00Z');
      const store = fileDeskStore(deskRoot(stateRoot), () => nowMs);
      const job = submit(store, KINDS, { kind: 'pregate-light', by: 'land-graph-rehome', params: { pr: '43156', head: HEAD_A } }, nowMs).job;
      store.write({ ...job, status: 'running', host: 'host-live', runner: { host: 'controller', pid: 100 } });

      const done = runJobOnce(stateRoot, job.key, () => nowMs, {
        execPregateLight: (j) => runPregateLightJob(j, {
          stateRoot,
          seatState,
          timeoutMs: 60_000,
          now: () => nowMs,
          ensureCommit: () => ({ ok: true }),
          runRemote: () => ({
            kind: 'done',
            rc: 0,
            stderr: '',
            stdout: [
              '__GATE_DESK_PREGATE_BEGIN__',
              JSON.stringify({ head: HEAD_A, grade: 'L0', focused: [], steps: [{ name: 'diff-check', exit: 0 }], focusedRaw: '', failure: null }),
              '__GATE_DESK_PREGATE_END__',
            ].join('\n'),
          }),
        }),
        onPregateLightDone: () => {
          throw new Error('simulated redecide outage');
        },
      });
      expect([done?.status, done?.result?.rc]).toEqual(['done', 0]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

// LAND-DECIDE-SLOW-PR (OP 12-15 02:5x): a gone receipt host costs one connect timeout, not one per tick.
describe('LAND-DECIDE-SLOW-PR · ssh-down memory across ticks', () => {
  test('tick 1 pays the connect failure · tick 2 answers at once without ssh · past the window it asks once more', () => {
    const root = mkdtempSync(join(tmpdir(), 'ssh-down-'));
    try {
      let t = Date.parse('2026-12-14T17:53:00Z');
      const calls: string[] = [];
      const run = (host: string) => { calls.push(host); return { status: 255, stdout: '' }; };
      const memory = () => fileSshDownMemory(root, 30 * 60_000, () => t);
      const r: Receipt = { dir: join(root, 'r'), head: HEAD_A, host: 'gone-spot', focused: ['src/x.test.ts'], rawDir: '/tmp/raw', focusedExit: 0 };
      mkdirSync(r.dir, { recursive: true });
      // tick 1 (its own process · its own grep)
      expect(readFocused(r, createLedgerSshGrep(run, () => null, memory()))).toBe('unreadable');
      expect(calls).toEqual(['gone-spot']);
      // tick 2 — a new process, a new grep, the same state root
      const g2 = createLedgerSshGrep(run, () => null, memory());
      expect(readFocused(r, g2)).toBe('unreadable');
      expect(calls).toEqual(['gone-spot']);
      expect(g2.unavailable!('gone-spot')).toMatch(/ssh connection failed · remembered until 2026-12-14T18:23:00/);
      // the receipt-source reader shares the memory
      const fetch = createReceiptSourceFetcher(run, () => null, () => t, memory());
      expect(fetch('gone-spot', '/x/receipt.json')).toBeNull();
      expect(calls).toEqual(['gone-spot']);
      // past the window: asked once more
      t += 31 * 60_000;
      expect(readFocused(r, createLedgerSshGrep(run, () => null, memory()))).toBe('unreadable');
      expect(calls).toEqual(['gone-spot', 'gone-spot']);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });
  test('r1 · one reader past the window asks again — a remembered host is not kept in the per-process set', () => {
    const root = mkdtempSync(join(tmpdir(), 'ssh-down-same-'));
    try {
      let t = Date.parse('2026-12-14T17:53:00Z');
      const calls: string[] = [];
      const memory = fileSshDownMemory(root, 30 * 60_000, () => t);
      memory.markDown('gone-spot'); // an earlier tick could not connect
      const r: Receipt = { dir: join(root, 'r'), head: HEAD_A, host: 'gone-spot', focused: ['src/x.test.ts'], rawDir: '/tmp/raw', focusedExit: 0 };
      mkdirSync(r.dir, { recursive: true });
      const grep = createLedgerSshGrep((host: string) => { calls.push(host); return { status: 3, stdout: 'RAW-MISSING' }; }, () => null, memory);
      expect(readFocused(r, grep)).toBe('unreadable');
      expect(calls).toEqual([]);
      t += 31 * 60_000; // past the 30-min window, the SAME reader
      readFocused(r, grep);
      expect(calls).toEqual(['gone-spot']);
      expect(grep.unavailable!('gone-spot')).toBeNull();
      // the same reader's OWN connect failure expires the same way (the memory holds it, not the per-process set)
      const own = createLedgerSshGrep((host: string) => { calls.push(host); return { status: 255, stdout: '' }; }, () => null, memory);
      const r2: Receipt = { ...r, host: 'flaky' };
      readFocused(r2, own);
      readFocused(r2, own);
      expect(calls.filter((h) => h === 'flaky')).toEqual(['flaky']); // remembered inside the window
      t += 31 * 60_000;
      readFocused(r2, own);
      expect(calls.filter((h) => h === 'flaky')).toEqual(['flaky', 'flaky']); // past it, asked again
    } finally { rmSync(root, { recursive: true, force: true }); }
  });
  test('r1 · two processes marking different hosts at once — every row survives (one lock over read-modify-rename)', async () => {
    const root = mkdtempSync(join(tmpdir(), 'ssh-down-race-'));
    try {
      const mod = join(import.meta.dir, 'ssh-down-memory.ts');
      const startAt = Date.now() + 1500; // 출처: R-TST36 · 장면 리터럴 — a shared start so both writers overlap
      const each = 60; // 출처: R-TST36 · 장면 리터럴 — failures per process (enough to interleave)
      const script = (tag: string) => `const { fileSshDownMemory } = await import(${JSON.stringify(mod)}); const m = fileSshDownMemory(${JSON.stringify(root)}, 3600000); while (Date.now() < ${startAt}) {} for (let i = 0; i < ${each}; i++) m.markDown('${tag}-' + i);`;
      const procs = ['a', 'b'].map((tag) => Bun.spawn([process.execPath, '-e', script(tag)], { stdout: 'ignore', stderr: 'inherit' }));
      expect(await Promise.all(procs.map((p) => p.exited))).toEqual([0, 0]);
      const keys = Object.keys(JSON.parse(readFileSync(sshDownPath(root), 'utf8')));
      expect(keys.length).toBe(2 * each);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });
  // #47075 (ssh-down memory persistence failures): an unreadable memory file is never overwritten — it reads as empty (asked again)
  // and stays byte-for-byte for a human to look at; was «rewritten».
  test('a torn memory file reads as empty (asked again · kept, not overwritten) · a host that answers is never remembered', () => {
    const root = mkdtempSync(join(tmpdir(), 'ssh-down-torn-'));
    try {
      const t = Date.parse('2026-12-14T17:53:00Z');
      mkdirSync(join(root, 'land-graph'), { recursive: true });
      writeFileSync(sshDownPath(root), '{"gone-spot": torn');
      const calls: string[] = [];
      const warns: string[] = [];
      const ask = (host: string) => { calls.push(host); return host === 'live' ? { status: 3, stdout: 'RAW-MISSING' } : { status: null, stdout: '' }; };
      const grep = createLedgerSshGrep(ask, () => null, fileSshDownMemory(root, 60_000, () => t, { warn: (m) => warns.push(m) }));
      const r = (host: string): Receipt => ({ dir: join(root, host), head: HEAD_A, host, focused: ['src/x.test.ts'], rawDir: '/tmp/raw', focusedExit: 0 });
      for (const h of ['gone-spot', 'live']) mkdirSync(join(root, h), { recursive: true });
      readFocused(r('gone-spot'), grep);
      readFocused(r('live'), grep);
      expect(calls).toEqual(['gone-spot', 'live']);
      expect(readFileSync(sshDownPath(root), 'utf8')).toBe('{"gone-spot": torn');
      expect(warns.length).toBeGreaterThan(0);
      expect(warns.every((m) => m.includes('read failed'))).toBe(true);
      // once the memory is readable again, only the host that failed to connect is written — the one that answered never is
      rmSync(sshDownPath(root));
      const again = createLedgerSshGrep(ask, () => null, fileSshDownMemory(root, 60_000, () => t));
      readFocused(r('gone-spot'), again);
      readFocused(r('live'), again);
      expect(Object.keys(JSON.parse(readFileSync(sshDownPath(root), 'utf8')))).toEqual(['gone-spot']);
      expect(sshDownRememberMin()).toBe(30);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });
});
