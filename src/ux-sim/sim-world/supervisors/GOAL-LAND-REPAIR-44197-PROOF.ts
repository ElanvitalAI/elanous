import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Job } from '../../../kit/gate-desk/index.js';
import { liveDeskStore, liveLaunch, parseJobRunAttempt, runJobOnce } from '../../../kit/gate-desk/live.js';
import { tickLand, type LandDeps, type PrInfo, type Receipt } from '../../../land-graph/land-graph.js';

// LAND-REPAIR-44197 · SCENE-AUTHOR-EB14EF5193084ADFA8747B31 — JOB-RUN-ATTEMPT-FENCE, proven at the real runner entry:
// the desk launches `eln job run <key> --attempt <n>`; a late runner for an older attempt must leave the re-dispatched row alone.
const runningRow = (attempt: number): Job => ({
  schema: 1, key: 'fence-job-1', kind: 'no-such-kind-fence', by: 'OP', params: {}, status: 'running', attempt,
  submittedAt: '2026-12-08T00:00:00.000Z', queuedAt: '2026-12-08T00:00:00.000Z', updatedAt: '2026-12-08T00:00:01.000Z',
  host: 'testhost', startedAt: '2026-12-08T00:00:01.000Z',
});

export const simWorldScenarios = [{
  id: 'GOAL-LAND-REPAIR-44197-PROOF',
  title: 'A late runner for an older job attempt never runs the re-dispatched row',
  async run() {
    const root = mkdtempSync(join(tmpdir(), 'land-repair-44197-'));
    try {
      const store = liveDeskStore(root);
      const row = runningRow(2);
      store.write(row);
      const nowMs = () => Date.parse('2026-12-08T00:05:00Z');
      // synthetic event 1: the attempt-1 runner wakes up after the row was re-dispatched as attempt 2.
      const late = runJobOnce(root, row.key, nowMs, { expectedAttempt: parseJobRunAttempt('1') });
      const afterLate = store.read(row.key);
      // synthetic event 2: the attempt-2 runner (the one the desk launched for this row) proceeds.
      const own = runJobOnce(root, row.key, nowMs, { expectedAttempt: parseJobRunAttempt('2') });
      // synthetic event 3: the desk launch carries the attempt in the runner argv.
      const calls: (readonly string[])[] = [];
      const fakeSpawn = ((args: readonly string[]) => { calls.push(args); return { pid: 4242, on: () => {}, unref: () => {} }; }) as never;
      const pid = liveLaunch(runningRow(3), fakeSpawn, '/tree/bin/elanous.mjs');
      const refused = (() => { try { parseJobRunAttempt('0'); return false; } catch { return true; } })();
      const observed = {
        lateStatus: late?.status, lateAttempt: late?.attempt, rowUntouched: JSON.stringify(afterLate) === JSON.stringify(row),
        ownStatus: own?.status, ownWhy: own?.result?.why, pid, argv: calls[0], zeroRefused: refused,
      };
      const ok = observed.lateStatus === 'running' && observed.lateAttempt === 2 && observed.rowUntouched
        && observed.ownStatus === 'failed' && String(observed.ownWhy).includes('not declared')
        && pid === 4242 && observed.argv?.join(' ') === 'job run fence-job-1 --attempt 3' && refused;
      if (!ok) return { ok: false, reason: 'attempt-fence-broken', diff: JSON.stringify(observed) };
      // #48283 superseded #44197; this models the external PR/receipt service,
      // not a claim that the original PR head or its historical receipt was observed.
      const head = '5ff2f0378d97c50bcc58a5deba984023f3f39406';
      const pr: PrInfo = { number: 44197, head, title: 'JOB-RUN-ATTEMPT-FENCE', author: 'fixture', state: 'OPEN', base: 'main', draft: false, files: ['src/kit/gate-desk/live.ts'] };
      const green: Receipt = { head, dir: root, rawDir: root, host: 'fixture', focused: ['src/kit/gate-desk/job-run-attempt-fence.test.ts'] };
      for (const step of ['green', 'merge-main', 'changed-tsc'] as const) {
        const receipt: Receipt = step === 'green' ? green : { ...green, red: { failed: [{ name: step, exit: 1 }] } };
        const reads: Array<[number, string]> = [];
        const deps: LandDeps = {
          now: () => new Date('2026-12-20T00:00:00Z'), stateRoot: join(root, step), mode: 'live', dry: true, slots: 1,
          listPrs: async () => [pr], prNow: async () => pr,
          receipt: (number, wanted) => { reads.push([number, wanted]); return number === pr.number && wanted === receipt.head ? receipt : null; },
          olderReceiptHead: () => null, focused: () => ({ pass: 1, fail: 0 }), security: () => [],
          land: async () => { throw new Error('expected a dry tick, observed a land call'); }, post: () => {}, record: () => {},
        };
        const result = await tickLand(deps);
        const decision = result.decisions.find(d => d.pr === pr.number);
        const expected = step === 'green' ? 'land' : 'refuse';
        if (!reads.some(([number, wanted]) => number === pr.number && wanted === head)) {
          const message = `receipt lookup missing: expected 44197/${head}, observed ${JSON.stringify(reads)}`;
          return { ok: false, reason: message, diff: message };
        }
        const expectedClass = step === 'merge-main' ? 'merge-conflict' : step === 'changed-tsc' ? 'pregate-red' : undefined;
        if (result.error || decision?.action !== expected || decision?.cls !== expectedClass) {
          const message = `${step} decision wrong: expected ${expected}/${expectedClass ?? 'none'}, observed ${decision?.action ?? 'none'}/${decision?.cls ?? 'none'}; error ${result.error ?? 'none'}`;
          return { ok: false, reason: message, diff: message };
        }
      }
      return { ok: true };
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  },
}];
