// LAND-REPAIR-43155-2 — one-land-tick host-gone regate through land tick + gate-desk + incremental redecide.
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pickSameHeadReceipt, readReceipt } from '../../../cli/land-graph-cli.js';
import { dispatchOnce, fileDeskStore, parseJobKinds, submit } from '../../../kit/gate-desk/index.js';
import { deskRoot, runJobOnce, runPregateLightJob } from '../../../kit/gate-desk/live.js';
import { writePregateReceipt } from '../../../kit/receipt/index.js';
import { redecideSinglePr } from '../../../land-graph/incremental-decide.js';
import { rehomeDesk } from '../../../land-graph/land-desk.js';
import { readLedger, tickLand, type LandDeps, type PrInfo, type Receipt } from '../../../land-graph/land-graph.js';
import { createLedgerSshGrep, localFocusedRaw, readFocused } from '../../../land-graph/receipt-evidence.js';
import { hostUnavailable, strandedReceipts } from '../../../land-graph/receipt-rehome.js';
import type { SimWorldScenario } from '../types.js';

const HEAD_A = 'b'.repeat(40);
const ORG_YAML = 'org:\n  duties:\n    landing: TC\n    veto: JUD\n';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'HOST-GONE-REGATE-TICK',
  title: 'the land graph re-gates a host-gone receipt on a live pregate host within one land tick',
  async run(ctx) {
    const kinds = parseJobKinds(readFileSync(join(import.meta.dir, '../../../../graphs/policies/job-kinds.yaml'), 'utf8'));
    const root = mkdtempSync(join(ctx.universeRoot, 'host-gone-tick'));
    try {
      const stateRoot = join(root, 'state');
      const seatState = join(root, 'seat-state');
      const orgPath = join(root, 'federation.yaml');
      writeFileSync(orgPath, ORG_YAML);
      let nowMs = Date.parse('2026-12-08T09:00:00Z');
      const prNum = 43155;
      const pr: PrInfo = { number: prNum, head: HEAD_A, base: 'main', draft: false, state: 'OPEN', title: 'Host gone tick', author: 'HAND-01', files: ['src/x.ts'] };
      const store = fileDeskStore(deskRoot(stateRoot), () => nowMs);

      // Earlier pregate receipt sits on host-stopped without local focused.raw; host-stopped then goes unreachable.
      const prevJob = submit(store, kinds, { kind: 'pregate-light', by: 'judge', params: { pr: String(prNum), head: HEAD_A } }, nowMs).job;
      store.write({ ...prevJob, status: 'done', host: 'host-stopped', endedAt: new Date(nowMs).toISOString(), result: { rc: 0 } });
      const strandedDir = join(seatState, 'RES', 'evidence', 'PREGATE-GREEN', `${prNum}-${HEAD_A.slice(0, 12)}-host-stopped`);
      mkdirSync(strandedDir, { recursive: true });
      writePregateReceipt(strandedDir, {
        pr: prNum, head: HEAD_A, host: 'host-stopped', mode: 'light', mergedOk: true, status: 'LIGHT_PASS_NOT_FULL_GATE',
        grade: 'L2', focused: ['src/x.test.ts'], rawDir: '/tmp/stopped-raw', steps: [{ name: 'focused', exit: 0 }],
        rawSha256: { 'focused.raw': '0'.repeat(64) }, security: { status: 'CLEAR', candidates: [], scanned: true },
      }, { pr: prNum, head: HEAD_A, host: 'host-stopped', mode: 'light', status: 'LIGHT_PASS_NOT_FULL_GATE', grade: 'L2', stages: ['focused:0'] });

      // Simulate SSH failure (status 255) before the guardian ledger even flips host-stopped to unhealthy.
      const ledgerFacts = [
        { host: 'host-stopped', health: 'healthy' as const, note: null },
        { host: 'host-live', health: 'healthy' as const, note: null },
      ];
      const sshGrep = createLedgerSshGrep(() => ({ status: 255, stdout: '' }), (h) => hostUnavailable(h, ledgerFacts));
      const readReceiptsFor = (n: number): Receipt[] =>
        [strandedDir, join(seatState, 'RES', 'evidence', 'PREGATE-GREEN', `${prNum}-${HEAD_A.slice(0, 12)}-host-live`)]
          .map((d) => readReceipt(d, { expectedPr: n }))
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
          kinds,
          2,
          (n, h) => strandedReceipts({
            receipts: readReceiptsFor(n).filter((r) => r.head === h).map((r) => ({ host: r.host, localRaw: localFocusedRaw(r) !== null })),
            pregateHosts: ['host-live'],
            unavailable: (host) => sshGrep.unavailable?.(host) ?? hostUnavailable(host, ledgerFacts),
          }),
          () => nowMs,
        ),
      };

      const tick1 = await tickLand(deps);
      nowMs += 30_000;
      const disp = dispatchOnce(store, kinds, {
        nowMs,
        runnerHost: 'controller',
        alive: () => true,
        kill: () => {},
        room: () => [{ host: 'host-live', free: 2 }],
        launch: () => 5150,
      });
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
                head: HEAD_A, grade: 'L2', focused: ['src/x.test.ts'],
                steps: [{ name: 'diff-check', exit: 0 }, { name: 'focused', exit: 0 }, { name: 'changed-tsc', exit: 0 }],
                focusedRaw: ' 3 pass\n 0 fail\n', failure: null,
              }),
              '__GATE_DESK_PREGATE_END__',
            ].join('\n'),
          }),
        }),
        onPregateLightDone: (_j, _sr, t) => {
          redecideSinglePr(deps, pr, { trigger: 'gate-desk-pregate-light', now: new Date(t) });
        },
      });
      const latestAfter = readLedger(stateRoot).filter((r) => r.event === 'decision').at(-1);
      nowMs += 30_000;
      const tick2 = await tickLand({ ...deps, land: async () => ({ rc: 0, text: 'landed' }) });
      const checks = [
        { reason: 'land tick 1 did not enqueue host-gone pregate-light', got: [tick1.rehome?.requested, tick1.decisions[0]?.cls], want: [1, 'focused-unreadable'] },
        { reason: 'gate-desk did not launch regate onto live pregate host', got: disp.launched.map((l) => l.host), want: ['host-live'] },
        { reason: 'gate-desk pregate-light run did not finish rc 0', got: [finished?.status, finished?.result?.rc], want: ['done', 0] },
        { reason: 'graph status still showed focused-unreadable after gate-desk finished', got: [latestAfter?.action, latestAfter?.cls ?? null], want: ['land', null] },
        { reason: 'next land tick did not clear focused-unreadable host-unavailable', got: tick2.decisions[0]?.cls ?? null, want: null },
      ];
      for (const c of checks) ctx.recorder.event('done-when', { ...c, pass: JSON.stringify(c.got) === JSON.stringify(c.want) });
      const failed = checks.find((c) => JSON.stringify(c.got) !== JSON.stringify(c.want));
      return failed ? { ok: false, reason: failed.reason, diff: JSON.stringify({ got: failed.got, want: failed.want }) } : { ok: true };
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  },
}];
