import { describe, expect, spyOn, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pickSameHeadReceipt, readLandGreenReceipt } from '../cli/land-graph-cli.js';
import { debug } from '../debug/log.js';
import { listPregateReceiptDirs, writePregateReceipt } from '../kit/receipt/index.js';
import { decide, type Facts, type PrInfo } from '../land-graph/land-graph.js';
import { createLedgerSshGrep, localFocusedRaw, readFocused } from '../land-graph/receipt-evidence.js';
import { hostUnavailable, strandedReceipts } from '../land-graph/receipt-rehome.js';
import { runHostRegate, type HostRegateDeps } from './host-regate.js';

const HEAD = 'a'.repeat(40);
const BASE_A = 'b'.repeat(40);
const BASE_B = 'c'.repeat(40);
const PR_VIEW = 'gh pr view 42 --json headRefOid,baseRefName,baseRefOid,state,isDraft';
const BASE_REF = 'refs/elanous/regate/<run>/base';
const HEAD_REF = 'refs/elanous/regate/<run>/head';
const BASE_FETCH = `git fetch --no-write-fetch-head origin +refs/heads/main:${BASE_REF}`;
const HEAD_FETCH = `git fetch --no-write-fetch-head origin +refs/pull/42/head:${HEAD_REF}`;
const normalized = (calls: string[]) => calls.map((call) => call.replace(/refs\/elanous\/regate\/[^/ ]+/g, 'refs/elanous/regate/<run>'));
const input = { prNumber: 42, headCommit: HEAD, repoRoot: '/repo' };

function fixture(views: string[], fetchedBase: string, fetchedHead = HEAD, draft = false) {
  const calls: string[] = [];
  const events: string[] = [];
  let viewReads = 0;
  let measured = 0;
  const deps: HostRegateDeps = {
    acquire: async () => () => {},
    makeTemp: () => '/tmp/regate-base-race-fixture',
    removeTemp: () => {},
    interference: async () => { measured++; return { passed: false, detail: 'stopped after base measurement' }; },
    log: (event) => { events.push(event); },
    command: (bin, args) => {
      const call = `${bin} ${args.join(' ')}`;
      calls.push(call);
      if (call === PR_VIEW) {
        const baseRefOid = views[Math.min(viewReads++, views.length - 1)];
        return { status: 0, stdout: JSON.stringify({ headRefOid: HEAD, baseRefName: 'main', baseRefOid, state: 'OPEN', isDraft: draft }), stderr: '' };
      }
      const normalizedCall = normalized([call])[0]!;
      let stdout = '';
      if (normalizedCall === `git rev-parse ${BASE_REF}`) stdout = fetchedBase;
      if (normalizedCall === `git rev-parse ${HEAD_REF}`) stdout = fetchedHead;
      if (call === 'git rev-parse HEAD') stdout = fetchedBase;
      if (call === 'git rev-parse HEAD^1') stdout = fetchedBase;
      if (call === 'git rev-parse HEAD^2') stdout = HEAD;
      if (call === `git merge-base ${fetchedBase} ${HEAD}`) stdout = BASE_A;
      if (call === `git diff --name-only ${BASE_A} ${HEAD}`) stdout = 'src/feature.test.ts\n';
      return { status: 0, stdout, stderr: '' };
    },
  };
  return { deps, calls, events, measured: () => measured };
}

function retryLog() {
  const entries: Array<{ category: string; event: string; data: Record<string, unknown> }> = [];
  const original = debug.log;
  const spy = spyOn(debug, 'log').mockImplementation(((category: string, event: string, data: Record<string, unknown>) => {
    entries.push({ category, event, data });
  }) as typeof original);
  return { entries, restore: () => spy.mockRestore() };
}

const retries = (entries: ReturnType<typeof retryLog>['entries']) => entries.filter(({ category, event }) => category === 'harness.host-regate' && event === 'base-moved-retry');

describe('host regate: PR base moves between view and fetch', () => {
  test('draft measurement reaches the clean gate only with explicit verifyOnly + allowDraft', async () => {
    const { deps, measured } = fixture([BASE_A], BASE_A, HEAD, true);
    const readOnly = await runHostRegate({ ...input, verifyOnly: true, allowDraft: true }, deps);
    expect(readOnly.failures[0]?.step).toBe('test-interference');
    expect(measured()).toBe(1);
    const refused = await runHostRegate({ ...input, allowDraft: true }, deps);
    expect(refused.failures[0]?.step).toBe('input');
  });
  test('re-reads and fetches after one mismatch; only the matched B is measured', async () => {
    const { deps, calls, measured } = fixture([BASE_A, BASE_B], BASE_B);
    const log = retryLog();
    try {
      const before = Date.now();
      const result = await runHostRegate(input, deps);
      expect(Date.now() - before).toBeGreaterThanOrEqual(950);
      expect(result.failures).toEqual([{ step: 'test-interference', detail: 'stopped after base measurement' }]);
      expect(measured()).toBe(1);
      expect(normalized(calls.slice(0, 8))).toEqual([PR_VIEW, BASE_FETCH, `git rev-parse ${BASE_REF}`, PR_VIEW, BASE_FETCH, `git rev-parse ${BASE_REF}`, HEAD_FETCH, `git rev-parse ${HEAD_REF}`]);
      expect(normalized(calls)).toContain(`git update-ref -d ${BASE_REF}`);
      expect(normalized(calls)).toContain(`git update-ref -d ${HEAD_REF}`);
      expect(calls).toContain(`git worktree add --detach /tmp/regate-base-race-fixture ${BASE_B}`);
      expect(calls).toContain(`git merge-base ${BASE_B} ${HEAD}`);
      expect(calls).not.toContain(`git worktree add --detach /tmp/regate-base-race-fixture ${BASE_A}`);
      expect(retries(log.entries)).toEqual([{ category: 'harness.host-regate', event: 'base-moved-retry', data: { pr: 42, attempt: 1, checked: BASE_A, fetched: BASE_B } }]);
    } finally { log.restore(); }
  });

  test('REGATE-STALE-BASE: three mismatches measure on the fetched tip and record the stale PR base instead of failing', async () => {
    const { deps, calls, events, measured } = fixture([BASE_A], BASE_B);
    const log = retryLog();
    try {
      const before = Date.now();
      const result = await runHostRegate(input, deps);
      expect(Date.now() - before).toBeGreaterThanOrEqual(1950);
      // The fixture's interference stops after the base measurement — reaching it proves the stale base no longer fails the regate.
      expect(result).toMatchObject({ passed: false, failures: [{ step: 'test-interference' }] });
      expect(result.failures.some((failure) => failure.detail.includes('fetched PR base differs'))).toBe(false);
      expect(events).not.toContain('unmeasured');
      expect(calls.filter((call) => call === PR_VIEW)).toHaveLength(3);
      expect(normalized(calls).filter((call) => call === BASE_FETCH)).toHaveLength(3);
      expect(normalized(calls)).toContain(HEAD_FETCH);
      expect(normalized(calls)).toContain(`git update-ref -d ${BASE_REF}`);
      expect(normalized(calls)).toContain(`git update-ref -d ${HEAD_REF}`);
      expect(calls).toContain(`git worktree add --detach /tmp/regate-base-race-fixture ${BASE_B}`);
      expect(measured()).toBe(1);
      expect(retries(log.entries)).toEqual([1, 2, 3].map((attempt) => ({ category: 'harness.host-regate', event: 'base-moved-retry', data: { pr: 42, attempt, checked: BASE_A, fetched: BASE_B } })));
      expect(log.entries.filter(({ category, event }) => category === 'harness.host-regate' && event === 'base-stale'))
        .toEqual([{ category: 'harness.host-regate', event: 'base-stale', data: { pr: 42, prBaseRefOidInitial: BASE_A, prBaseRefOid: BASE_A, fetched: BASE_B, candidateBase: BASE_B } }]);
    } finally { log.restore(); }
  });

  test('REGATE-STALE-BASE: a PR base that changes during the re-reads (A → C, fetched B) keeps the initial A in the observation', async () => {
    const BASE_C = 'd'.repeat(40);
    const { deps, calls, measured } = fixture([BASE_A, BASE_C], BASE_B);
    const log = retryLog();
    try {
      await runHostRegate(input, deps);
      expect(measured()).toBe(1);
      expect(calls).toContain(`git worktree add --detach /tmp/regate-base-race-fixture ${BASE_B}`);
      expect(log.entries.filter(({ event }) => event === 'base-stale').map(({ data }) => data))
        .toEqual([{ pr: 42, prBaseRefOidInitial: BASE_A, prBaseRefOid: BASE_C, fetched: BASE_B, candidateBase: BASE_B }]);
    } finally { log.restore(); }
  });

  test('matching base preserves the initial call order and mismatched head fails immediately', async () => {
    const { deps, calls, events, measured } = fixture([BASE_A], BASE_A, BASE_B);
    const log = retryLog();
    try {
      const result = await runHostRegate(input, deps);
      expect(result).toMatchObject({ passed: false, failures: [{ step: 'worktree', detail: 'Error: fetched PR head differs from checked SHA' }] });
      expect(events).toContain('unmeasured');
      expect(normalized(calls.slice(0, 5))).toEqual([PR_VIEW, BASE_FETCH, `git rev-parse ${BASE_REF}`, HEAD_FETCH, `git rev-parse ${HEAD_REF}`]);
      expect(calls.filter((call) => call === PR_VIEW)).toHaveLength(1);
      expect(calls.some((call) => call.startsWith('git worktree add'))).toBe(false);
      expect(measured()).toBe(0);
      expect(retries(log.entries)).toEqual([]);
    } finally { log.restore(); }
  });

  test('verifyOnly still measures the fetched tip without base retries', async () => {
    const { deps, calls, measured } = fixture([BASE_A], BASE_B);
    const log = retryLog();
    try {
      const result = await runHostRegate({ ...input, verifyOnly: true }, deps);
      expect(result).toMatchObject({ status: 'failed', baseCommit: BASE_B, failures: [{ step: 'test-interference' }] });
      expect(measured()).toBe(1);
      expect(normalized(calls.slice(0, 5))).toEqual([PR_VIEW, BASE_FETCH, `git rev-parse ${BASE_REF}`, HEAD_FETCH, `git rev-parse ${HEAD_REF}`]);
      expect(calls).toContain(`git worktree add --detach /tmp/regate-base-race-fixture ${BASE_B}`);
      expect(normalized(calls)).toContain(`git update-ref -d ${BASE_REF}`);
      expect(normalized(calls)).toContain(`git update-ref -d ${HEAD_REF}`);
      expect(retries(log.entries)).toEqual([]);
    } finally { log.restore(); }
  });

  test('synthetic host removal: host regate refuses stale heads and receipt resolution consumes the replacement same-head receipt with 0 host-unavailable', async () => {
    const staleHead = 'd'.repeat(40);
    const { deps, measured } = fixture([BASE_A], BASE_A, staleHead);
    const log = retryLog();
    try {
      const regateStale = await runHostRegate(input, deps);
      expect(regateStale).toMatchObject({ passed: false, failures: [{ step: 'worktree', detail: 'Error: fetched PR head differs from checked SHA' }] });
      expect(measured()).toBe(0);
    } finally { log.restore(); }

    const root = mkdtempSync(join(tmpdir(), 'host-regate-gone-race-'));
    try {
      const seatState = join(root, 'seat-state');
      const greenRoot = join(seatState, 'RES', 'evidence', 'PREGATE-GREEN');
      mkdirSync(greenRoot, { recursive: true });
      const prNum = 42;
      const pr: PrInfo = { number: prNum, head: HEAD, base: 'main', draft: false, state: 'OPEN', title: 'host gone race', author: 'HAND-TEST', files: ['src/feature.ts'] };
      const rawText = ' 5 pass\n 0 fail\n';
      const rawSha = createHash('sha256').update(rawText, 'utf8').digest('hex');

      const staleDir = join(greenRoot, `${prNum}-${staleHead.slice(0, 12)}-host-live`);
      writePregateReceipt(staleDir, {
        pr: prNum, head: staleHead, host: 'host-live', mode: 'light', status: 'LIGHT_PASS_NOT_FULL_GATE', grade: 'L2',
        focused: ['src/feature.test.ts'], rawDir: '/tmp/stale-raw', steps: [{ name: 'focused', exit: 0 }], rawSha256: { 'focused.raw': rawSha },
      }, { pr: prNum, head: staleHead, host: 'host-live', mode: 'light', status: 'LIGHT_PASS_NOT_FULL_GATE', grade: 'L2', stages: ['focused:0'] });
      writeFileSync(join(staleDir, 'focused.raw'), rawText);

      const goneDir = join(greenRoot, `${prNum}-${HEAD.slice(0, 12)}-host-removed`);
      writePregateReceipt(goneDir, {
        pr: prNum, head: HEAD, host: 'host-removed', mode: 'light', status: 'LIGHT_PASS_NOT_FULL_GATE', grade: 'L2',
        focused: ['src/feature.test.ts'], rawDir: '/tmp/gone-raw', steps: [{ name: 'focused', exit: 0 }], rawSha256: { 'focused.raw': rawSha },
      }, { pr: prNum, head: HEAD, host: 'host-removed', mode: 'light', status: 'LIGHT_PASS_NOT_FULL_GATE', grade: 'L2', stages: ['focused:0'] });

      const facts = [{ host: 'host-live', health: 'healthy' as const, note: null }];
      const sshGrep = createLedgerSshGrep(() => ({ status: 255, stdout: '' }), (host) => hostUnavailable(host, facts));
      const selectSameHead = () => {
        const all = listPregateReceiptDirs(prNum, 'PREGATE-GREEN', seatState)
          .map((dir) => readLandGreenReceipt(dir, prNum, HEAD))
          .filter((r): r is NonNullable<typeof r> => !!r);
        const same = all.filter((r) => r.head === HEAD && r.dir.split('/').pop()!.startsWith(`${prNum}-${HEAD.slice(0, 12)}-`));
        return pickSameHeadReceipt(same, (r) => localFocusedRaw(r) !== null, (r) => readFocused(r, sshGrep)) ?? null;
      };

      const r1 = selectSameHead();
      expect(r1?.host).toBe('host-removed');
      const d1 = decide({ pr, receipt: r1, olderReceiptHead: null, focused: readFocused(r1!, sshGrep), hold: null, security: [], landedBefore: false } satisfies Facts);
      expect(d1).toMatchObject({ action: 'wait', cls: 'focused-unreadable' });
      expect(strandedReceipts({ receipts: [{ host: r1!.host, localRaw: false }], pregateHosts: ['host-live'], unavailable: (h) => hostUnavailable(h, facts) })).toMatchObject({
        stranded: true,
        why: 'host-unavailable host-removed (not in hosts.pregate)',
      });

      const liveDir = join(greenRoot, `${prNum}-${HEAD.slice(0, 12)}-host-live`);
      writePregateReceipt(liveDir, {
        pr: prNum, head: HEAD, host: 'host-live', mode: 'light', status: 'LIGHT_PASS_NOT_FULL_GATE', grade: 'L2',
        focused: ['src/feature.test.ts'], rawDir: '/tmp/live-raw', steps: [{ name: 'focused', exit: 0 }], rawSha256: { 'focused.raw': rawSha },
      }, { pr: prNum, head: HEAD, host: 'host-live', mode: 'light', status: 'LIGHT_PASS_NOT_FULL_GATE', grade: 'L2', stages: ['focused:0'] });
      writeFileSync(join(liveDir, 'focused.raw'), rawText);

      const r2 = selectSameHead();
      expect(r2).toMatchObject({ head: HEAD, host: 'host-live' });
      const d2 = decide({ pr, receipt: r2, olderReceiptHead: null, focused: readFocused(r2!, sshGrep), hold: null, security: [], landedBefore: false } satisfies Facts);
      expect(d2.action).toBe('land');
      expect(d2.cls).toBeUndefined();
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
