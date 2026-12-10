// PULSE-PREGATE-WAIT-RED-RECEIPT-2 — Current-head RED routes its PR to repair
// Evidence for board cell PULSE-PREGATE-WAIT-RED-RECEIPT-2 (parent PULSE-PREGATE-WAIT-RED-RECEIPT):
// drives the real liveThroughputSnapshot + decideThroughput + executeThroughput path against an isolated fake
// workspace in ctx.universeRoot (PREGATE-RED + PREGATE-GREEN receipt directories, land ledger, gh shim, git repo).
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pregateLaneDir } from '../../../kit/receipt/index.js';
import { appendLedger } from '../../../land-graph/land-graph.js';
import { liveThroughputSnapshot } from '../../../loops/throughput-controller-live.js';
import { decideThroughput, executeThroughput, renderThroughputBlock, type ThroughputSnapshot } from '../../../loops/throughput-controller.js';
import { _setCliBinSearchForTesting } from '../../../storage/cli-bin.js';
import type { SimWorldScenario } from '../types.js';

function writeReceipt(dir: string, payload: Record<string, unknown>, atMs: number): void {
  mkdirSync(dir, { recursive: true });
  const file = join(dir, 'receipt.json');
  writeFileSync(file, JSON.stringify(payload));
  const when = new Date(atMs);
  utimesSync(file, when, when);
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'PULSE-RED-RECEIPT-REPAIR',
    title: 'Current-head RED routes its PR to repair',
    async run(ctx) {
      const stateRoot = join(ctx.universeRoot, 'state');
      const seatState = join(ctx.universeRoot, 'seat-state');
      const repoRoot = join(ctx.universeRoot, 'repo');
      const binDir = join(ctx.universeRoot, 'bin');
      const ledgerRoot = join(seatState, 'REL');
      mkdirSync(join(stateRoot, 'land-graph'), { recursive: true });
      mkdirSync(repoRoot, { recursive: true });
      mkdirSync(binDir, { recursive: true });
      mkdirSync(ledgerRoot, { recursive: true });

      const nowMs = Date.parse('2026-12-10T12:00:00.000Z');
      const now = new Date(nowMs);
      const ago = (min: number) => new Date(nowMs - min * 60_000).toISOString();

      // Isolated git repo with real commit SHAs so splitSupply reads fresh commit times.
      const git = (args: string[]) => execFileSync('git', ['-C', repoRoot, ...args], { encoding: 'utf8' }).trim();
      git(['init', '-q', '-b', 'main']);
      git(['config', 'user.email', 'sim@example.test']);
      git(['config', 'user.name', 'Sim']);
      const makeCommit = (name: string) => {
        writeFileSync(join(repoRoot, `${name}.txt`), `${name}\n`);
        git(['add', `${name}.txt`]);
        git(['commit', '-q', '-m', `${name} (#40000)`]);
        return git(['rev-parse', 'HEAD']);
      };
      writeFileSync(join(repoRoot, 'package.json'), JSON.stringify({ name: 'sim', version: '0.4.11-dev.0' }));
      git(['add', 'package.json']);
      git(['commit', '-q', '-m', 'init (#40000)']);
      git(['update-ref', 'refs/remotes/origin/main', 'HEAD']);

      const heads = {
        redTsc1: makeCommit('red1'),
        redTsc2: makeCommit('red2'),
        redFocused: makeCommit('red3'),
        noReceipt201: makeCommit('wait1'),
        staleRedNewHead: makeCommit('wait2-new'),
        staleRedOldHead: makeCommit('wait2-old'),
        noReceipt204: makeCommit('wait4'),
        blindKill: makeCommit('blind'),
      };
      const openPrRows = [
        { number: 101, headRefOid: heads.redTsc1, headRefName: 'HAND-01/fix-101', body: '작성: HAND-01', author: { login: 'author1' }, files: [], isDraft: false, updatedAt: ago(10) },
        { number: 102, headRefOid: heads.redTsc2, headRefName: 'HAND-02/fix-102', body: '작성: HAND-02', author: { login: 'author2' }, files: [], isDraft: false, updatedAt: ago(10) },
        { number: 103, headRefOid: heads.redFocused, headRefName: 'HAND-03/fix-103', body: '작성: HAND-03', author: { login: 'author3' }, files: [], isDraft: false, updatedAt: ago(10) },
        { number: 201, headRefOid: heads.noReceipt201, headRefName: 'HAND-04/wait-201', body: '작성: HAND-04', author: { login: 'author4' }, files: [], isDraft: false, updatedAt: ago(10) },
        { number: 202, headRefOid: heads.staleRedNewHead, headRefName: 'HAND-05/wait-202', body: '작성: HAND-05', author: { login: 'author5' }, files: [], isDraft: false, updatedAt: ago(10) },
        { number: 203, headRefOid: heads.blindKill, headRefName: 'HAND-06/blind-203', body: '작성: HAND-06', author: { login: 'author6' }, files: [], isDraft: false, updatedAt: ago(10) },
        { number: 204, headRefOid: heads.noReceipt204, headRefName: 'HAND-07/wait-204', body: '작성: HAND-07', author: { login: 'author7' }, files: [], isDraft: false, updatedAt: ago(10) },
      ];
      for (const row of openPrRows) {
        appendLedger(stateRoot, { at: ago(90), mode: 'live', event: 'decision', action: 'wait', cls: 'no-receipt', pr: row.number, head: row.headRefOid });
      }
      writeFileSync(join(stateRoot, 'land-graph', 'last-tick.json'), JSON.stringify({ at: ago(2), mode: 'live', ready: 0, readyNotLanded: 0 }));

      // Populate PREGATE-RED (current-head measured red 101/102/103 + previous-head stale red 202 + blind kill 203)
      const redRoot = pregateLaneDir('PREGATE-RED', seatState);
      writeReceipt(join(redRoot, `101-${heads.redTsc1.slice(0, 12)}-msb1`), {
        pr: 101, head: heads.redTsc1, host: 'msb1', status: 'FAIL', steps: [{ name: 'tsc', exit: 1 }],
      }, nowMs - 15 * 60_000);
      writeReceipt(join(redRoot, `102-${heads.redTsc2.slice(0, 12)}-msb1`), {
        pr: 102, head: heads.redTsc2, host: 'msb1', status: 'FAIL', steps: [{ name: 'tsc', exit: 2 }],
      }, nowMs - 14 * 60_000);
      writeReceipt(join(redRoot, `103-${heads.redFocused.slice(0, 12)}-msb1`), {
        pr: 103, head: heads.redFocused, host: 'msb1', status: 'FAIL', steps: [{ name: 'tsc', exit: 0 }, { name: 'focused', exit: 1 }],
      }, nowMs - 13 * 60_000);
      writeReceipt(join(redRoot, `202-${heads.staleRedOldHead.slice(0, 12)}-msb1`), {
        pr: 202, head: heads.staleRedOldHead, host: 'msb1', status: 'FAIL', steps: [{ name: 'tsc', exit: 1 }],
      }, nowMs - 20 * 60_000);
      writeReceipt(join(redRoot, `203-${heads.blindKill.slice(0, 12)}-minim5`), {
        pr: 203, head: heads.blindKill, host: 'minim5', status: 'FAIL', steps: [{ name: 'tsc', exit: 137 }],
      }, nowMs - 12 * 60_000);

      const gh = join(binDir, 'gh');
      writeFileSync(gh, `#!/bin/sh\ncat <<'JSON'\n${JSON.stringify(openPrRows)}\nJSON\n`, { mode: 0o700 });

      const prevEnv = {
        ELANOUS_STATE_DIR: process.env.ELANOUS_STATE_DIR,
        ELANOUS_SEAT_STATE: process.env.ELANOUS_SEAT_STATE,
        ELANOUS_REPO: process.env.ELANOUS_REPO,
      };
      _setCliBinSearchForTesting(() => [gh]);
      try {
        process.env.ELANOUS_STATE_DIR = stateRoot;
        process.env.ELANOUS_SEAT_STATE = seatState;
        process.env.ELANOUS_REPO = repoRoot;

        ctx.recorder.step('live-snapshot');
        const liveSnap = await liveThroughputSnapshot({ stateRoot, seatState }, now, { panes: async () => [] });
        const liveBaseSnap: ThroughputSnapshot = {
          ...liveSnap,
          targets: { landsPerH: 10, greensPerH: 10 },
          landsLastHour: 0,
          graphLandsLastHour: 0,
          greensLastHour: 10,
          judgeReady: [],
          readyCells: 30,
          frozen: [],
          blockedHands: [],
          hands: { free: [], holdingIdle: [], working: 12 },
          pregateHosts: ['msb1', 'minim5'],
          throughputCards: 20,
        };
        // A) With blind 203 in snapshot: 101/102/103 are repair (never blind), 203 fires pregate-blind safety rerun.
        const blindVerdict = decideThroughput(liveBaseSnap);
        assert.deepEqual(blindVerdict.measured.redRepairPrs, [101, 102, 103]);
        assert.equal(blindVerdict.binding.kind, 'pregate-blind');
        assert.equal(blindVerdict.safety.some(a => a.do === 'tsc-rerun' && a.key === `tsc-rerun:203:${heads.blindKill.slice(0, 12)}`), true);

        // B) Without the blind receipt (keeping 201 no-receipt, 202 stale-old-head red, 204 no-receipt):
        //    101/102/103 stay in redRepairPrs and receive zero pregate-route cards; only [201, 202, 204] route.
        const waitSnap: ThroughputSnapshot = {
          ...liveBaseSnap,
          awaitingPregate: liveBaseSnap.awaitingPregate?.filter(w => w.pr !== 203) ?? [],
          receipts: (liveBaseSnap.receipts ?? []).filter(r => r.pr !== 203),
        };
        const waitVerdict = decideThroughput(waitSnap);
        const sent: Array<{ to: string; body: string }> = [];
        await executeThroughput(waitVerdict, {
          card: (to, body) => { sent.push({ to, body }); return String(sent.length); },
          sentKeys: () => new Set(),
          record: () => {},
        }, 'live');

        assert.deepEqual(waitVerdict.measured.redRepairPrs, [101, 102, 103]);
        assert.equal(waitVerdict.binding.kind, 'pregate-wait');
        const routedPrs = waitVerdict.lever.actions.filter(a => a.do === 'pregate-route').map(a => a.pr).sort((a, b) => (a ?? 0) - (b ?? 0));
        assert.deepEqual(routedPrs, [201, 202, 204]);
        for (const redPr of [101, 102, 103]) {
          assert.equal(waitVerdict.lever.actions.some(a => a.do === 'pregate-route' && a.pr === redPr), false);
        }
        assert.ok(renderThroughputBlock(waitVerdict).includes('수리 분류 (current-head RED): #101 #102 #103'));

        // C) With only [101, 102, 103, 201] waiting (<3 clean waiting), pregate-wait never fires.
        const onlyRedSnap: ThroughputSnapshot = {
          ...waitSnap,
          awaitingPregate: waitSnap.awaitingPregate?.filter(w => [101, 102, 103, 201].includes(w.pr)) ?? [],
        };
        const onlyRedVerdict = decideThroughput(onlyRedSnap);
        assert.notEqual(onlyRedVerdict.binding.kind, 'pregate-wait');
        assert.deepEqual(onlyRedVerdict.measured.redRepairPrs, [101, 102, 103]);

        // D) Newer GREEN receipt on PR 101's head supersedes the earlier PREGATE-RED receipt.
        const rerunGreenSnap: ThroughputSnapshot = {
          ...waitSnap,
          receipts: [
            ...(waitSnap.receipts ?? []),
            { pr: 101, head: heads.redTsc1, host: 'minim5', at: ago(1), tscExit: 0, red: false },
          ],
        };
        const rerunVerdict = decideThroughput(rerunGreenSnap);
        assert.deepEqual(rerunVerdict.measured.redRepairPrs, [102, 103]);

        ctx.recorder.event('simkit.metric', {
          name: 'red_repair_count',
          value: waitVerdict.measured.redRepairPrs?.length ?? 0,
        });
        ctx.recorder.event('simkit.metric', {
          name: 'pregate_wait_routed',
          value: routedPrs.length,
        });
        ctx.recorder.event('pulse.red_receipt_repair', {
          cell: 'PULSE-PREGATE-WAIT-RED-RECEIPT-2',
          redRepairPrs: waitVerdict.measured.redRepairPrs,
          routedPrs,
          binding: waitVerdict.binding.kind,
          onlyRedBinding: onlyRedVerdict.binding.kind,
          rerunRedRepairPrs: rerunVerdict.measured.redRepairPrs,
        });
        return { ok: true };
      } finally {
        _setCliBinSearchForTesting(null);
        for (const [k, v] of Object.entries(prevEnv)) {
          if (v === undefined) delete process.env[k];
          else process.env[k] = v;
        }
      }
    },
  },
];
