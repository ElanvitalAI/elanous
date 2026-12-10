// LAND-REPAIR-43155-3 — a receipt on a synthetic stopped host recovers to zero focused-unreadable host-unavailable.
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pickSameHeadReceipt, readReceipt } from '../../../cli/land-graph-cli.js';
import { dispatchOnce, fileDeskStore, parseJobKinds, submit } from '../../../kit/gate-desk/index.js';
import { deskRoot, runJobOnce, runPregateLightJob } from '../../../kit/gate-desk/live.js';
import { writePregateReceipt } from '../../../kit/receipt/index.js';
import { redecideSinglePr } from '../../../land-graph/incremental-decide.js';
import { REHOME_HOSTGONE_TOKEN, rehomeDesk } from '../../../land-graph/land-desk.js';
import { readLedger, tickLand, type LandDeps, type PrInfo, type Receipt } from '../../../land-graph/land-graph.js';
import { createLedgerSshGrep, localFocusedRaw, readFocused } from '../../../land-graph/receipt-evidence.js';
import { hostUnavailable, strandedReceipts } from '../../../land-graph/receipt-rehome.js';
import { verifyReceiptSecurity } from '../../../land-graph/review-hold.js';
import type { SimWorldScenario } from '../types.js';

const HEAD_SYNTH = '7'.repeat(40);
const ORG_YAML = 'org:\n  duties:\n    landing: TC\n    veto: JUD\n';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'SYNTHETIC-STOPPED-HOST-RECOVERY',
    title: 'a receipt on a synthetic stopped host recovers to zero focused-unreadable host-unavailable',
    async run(ctx) {
      const kinds = parseJobKinds(readFileSync(join(import.meta.dir, '../../../../graphs/policies/job-kinds.yaml'), 'utf8'));
      const root = mkdtempSync(join(ctx.universeRoot, 'synthetic-stopped-host-'));
      try {
        const stateRoot = join(root, 'state');
        const seatState = join(root, 'seat-state');
        const orgPath = join(root, 'federation.yaml');
        writeFileSync(orgPath, ORG_YAML);
        let nowMs = Date.parse('2026-12-08T18:00:00Z');
        const prNum = 43155;
        const pr: PrInfo = { number: prNum, head: HEAD_SYNTH, base: 'main', draft: false, state: 'OPEN', title: 'Synthetic stopped host', author: 'HAND-01', files: ['src/x.ts'] };
        const store = fileDeskStore(deskRoot(stateRoot), () => nowMs);

        const prevJob = submit(store, kinds, { kind: 'pregate-light', by: 'judge', params: { pr: String(prNum), head: HEAD_SYNTH } }, nowMs).job;
        store.write({ ...prevJob, status: 'done', host: 'synth-stopped', endedAt: new Date(nowMs).toISOString(), result: { rc: 0 } });
        const stoppedDir = join(seatState, 'RES', 'evidence', 'PREGATE-GREEN', `${prNum}-${HEAD_SYNTH.slice(0, 12)}-synth-stopped`);
        writePregateReceipt(stoppedDir, {
          pr: prNum, head: HEAD_SYNTH, host: 'synth-stopped', mode: 'light', mergedOk: true, status: 'LIGHT_PASS_NOT_FULL_GATE',
          grade: 'L2', focused: ['src/x.test.ts'], rawDir: '/tmp/synth-stopped-raw',
          steps: [{ name: 'diff-check', exit: 0 }, { name: 'focused', exit: 0 }],
          rawSha256: { 'focused.raw': '0'.repeat(64) }, security: { status: 'CLEAR', candidates: [], scanned: true },
        }, { pr: prNum, head: HEAD_SYNTH, host: 'synth-stopped', mode: 'light', status: 'LIGHT_PASS_NOT_FULL_GATE', grade: 'L2', stages: ['focused:0'] });

        const ledgerFacts = [
          { host: 'synth-stopped', health: 'unhealthy' as const, note: 'stopped' },
          { host: 'synth-live', health: 'healthy' as const, note: null },
        ];
        const sshGrep = createLedgerSshGrep(() => ({ status: 255, stdout: '' }), (h) => hostUnavailable(h, ledgerFacts));
        const liveDir = join(seatState, 'RES', 'evidence', 'PREGATE-GREEN', `${prNum}-${HEAD_SYNTH.slice(0, 12)}-synth-live`);
        const readReceiptsFor = (n: number): Receipt[] =>
          [stoppedDir, liveDir].map((d) => readReceipt(d, { expectedPr: n })).filter((r): r is Receipt => !!r);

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
              pregateHosts: ['synth-live'],
              unavailable: (host) => sshGrep.unavailable?.(host) ?? hostUnavailable(host, ledgerFacts),
            }),
            () => nowMs,
          ),
        };

        const tick1 = await tickLand(deps);
        const queued = store.read(prevJob.key);
        nowMs += 60_000;
        const disp = dispatchOnce(store, kinds, {
          nowMs,
          runnerHost: 'controller',
          alive: () => true,
          kill: () => {},
          room: () => [{ host: 'synth-live', free: 2 }],
          launch: () => 6161,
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
                  head: HEAD_SYNTH, grade: 'L2', focused: ['src/x.test.ts'],
                  steps: [{ name: 'diff-check', exit: 0 }, { name: 'focused', exit: 0 }, { name: 'changed-tsc', exit: 0 }],
                  focusedRaw: ' 3 pass\n 0 fail\n', failure: null,
                }),
                '__GATE_DESK_PREGATE_END__',
              ].join('\n'),
            }),
          }),
          onPregateLightDone: (_job, _sr, t) => {
            redecideSinglePr(deps, pr, { trigger: 'gate-desk-pregate-light', now: new Date(t) });
          },
        });
        const secVerdict = verifyReceiptSecurity(liveDir, prNum);
        const latestAfterDesk = readLedger(stateRoot).filter((r) => r.event === 'decision').at(-1);
        nowMs += 60_000;
        const tick2 = await tickLand({ ...deps, land: async () => ({ rc: 0, text: 'landed' }) });
        const focusedUnreadableAfter = tick2.decisions.filter((d) => d.cls === 'focused-unreadable').length;
        const hostUnavailableAfter = (tick2.rehome?.outcomes ?? []).filter((o) => o.action !== 'not-stranded' && o.why.includes('host-unavailable')).length;

        const checks = [
          { reason: 'land tick 1 did not classify synthetic stopped host as focused-unreadable + queue host-gone regate', got: [tick1.rehome?.requested, tick1.decisions[0]?.cls, queued?.params.regate], want: [1, 'focused-unreadable', REHOME_HOSTGONE_TOKEN] },
          { reason: 'gate-desk did not launch regate onto synthetic live host', got: disp.launched.map((l) => l.host), want: ['synth-live'] },
          { reason: 'gate-desk pregate-light run did not finish rc 0 with local security receipt', got: [finished?.status, finished?.result?.rc, secVerdict.kind], want: ['done', 0, 'local'] },
          { reason: 'redecide after regate still left focused-unreadable non-zero', got: [latestAfterDesk?.action, latestAfterDesk?.cls ?? null], want: ['land', null] },
          { reason: 'next tick still reported focused-unreadable or host-unavailable', got: [focusedUnreadableAfter, hostUnavailableAfter], want: [0, 0] },
        ];
        for (const c of checks) ctx.recorder.event('done-when', { ...c, pass: JSON.stringify(c.got) === JSON.stringify(c.want) });
        const failed = checks.find((c) => JSON.stringify(c.got) !== JSON.stringify(c.want));
        return failed ? { ok: false, reason: failed.reason, diff: JSON.stringify({ got: failed.got, want: failed.want }) } : { ok: true };
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    },
  },
];
