// LAND-FOCUSED-RECEIPT-HOST-GONE-REGATE-2 — Land consumes the replacement receipt and clears host-unavailable waiting without accepting stale heads.
// Done when: A removed host holding the only same-head receipt triggers a re-gate instead of accepting a readable stale-head receipt.
// Done when: Before the replacement receipt lands, stale-head or spoofed receipts never trigger landing and waiting stays bounded in-flight.
// Done when: Once the replacement same-head receipt arrives on a live host, tickLand consumes it, lands the PR, and reports focused-unreadable host-unavailable = 0.
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pickSameHeadReceipt, readLandGreenReceipt } from '../../../cli/land-graph-cli.js';
import { fileDeskStore, parseJobKinds, submit } from '../../../kit/gate-desk/index.js';
import { listPregateReceiptDirs, writePregateReceipt } from '../../../kit/receipt/index.js';
import { rehomeDesk } from '../../../land-graph/land-desk.js';
import { tickLand, type LandDeps, type PrInfo, type Receipt } from '../../../land-graph/land-graph.js';
import { createLedgerSshGrep, localFocusedRaw, readFocused } from '../../../land-graph/receipt-evidence.js';
import { hostUnavailable, strandedReceipts } from '../../../land-graph/receipt-rehome.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'FOCUSED-RECEIPT-HOST-GONE-RECOVERY',
  title: 'Land consumes the replacement receipt and clears host-unavailable waiting without accepting stale heads',
  async run(ctx) {
    const seedHex = Math.abs(ctx.seed).toString(16).padStart(8, '0');
    const staleHead = `${seedHex}${'b'.repeat(32)}`.slice(0, 40);
    const spoofHead = `${seedHex}${'c'.repeat(32)}`.slice(0, 40);
    const currentHead = `${seedHex}${'a'.repeat(32)}`.slice(0, 40);
    const prNumber = 44990 + (Math.abs(ctx.seed) % 100);
    const pr: PrInfo = {
      number: prNumber,
      head: currentHead,
      base: 'main',
      draft: false,
      state: 'OPEN',
      title: 'focused receipt host gone recovery',
      author: 'HAND-SIM',
      files: ['src/self-implement/host-regate.ts'],
    };

    const stateRoot = join(ctx.universeRoot, 'state');
    const seatState = join(ctx.universeRoot, 'seat-state');
    const greenRoot = join(seatState, 'RES', 'evidence', 'PREGATE-GREEN');
    mkdirSync(stateRoot, { recursive: true });
    mkdirSync(greenRoot, { recursive: true });

    const focusedRawText = ' 6 pass\n 0 fail\n';
    const focusedSha = createHash('sha256').update(focusedRawText, 'utf8').digest('hex');

    const repoRoot = resolve(import.meta.dir, '../../../..');
    const kinds = parseJobKinds(readFileSync(join(repoRoot, 'graphs', 'policies', 'job-kinds.yaml'), 'utf8'));
    let nowMs = 1_700_100_000_000 + (Math.abs(ctx.seed) % 1000) * 1000;
    const store = fileDeskStore(join(stateRoot, 'gate-desk'), () => nowMs);
    const judgeJob = submit(store, kinds, { kind: 'pregate-light', by: 'judge', params: { pr: String(prNumber), head: currentHead } }, nowMs).job;
    store.write({ ...judgeJob, status: 'done', host: 'host-removed', result: { rc: 0 }, endedAt: new Date(nowMs).toISOString() });

    const staleDir = join(greenRoot, `${prNumber}-${staleHead.slice(0, 12)}-host-live`);
    writePregateReceipt(staleDir, {
      pr: prNumber, head: staleHead, host: 'host-live', mode: 'light', status: 'LIGHT_PASS_NOT_FULL_GATE', grade: 'L2',
      focused: ['src/self-implement/host-regate-base-race.test.ts'], rawDir: '/tmp/sim-stale-raw', steps: [{ name: 'focused', exit: 0 }], rawSha256: { 'focused.raw': focusedSha },
    }, { pr: prNumber, head: staleHead, host: 'host-live', mode: 'light', status: 'LIGHT_PASS_NOT_FULL_GATE', grade: 'L2', stages: ['focused:0'] });
    writeFileSync(join(staleDir, 'focused.raw'), focusedRawText);

    const spoofDir = join(greenRoot, `${prNumber}-${currentHead.slice(0, 12)}-host-live-stale`);
    writePregateReceipt(spoofDir, {
      pr: prNumber, head: spoofHead, host: 'host-live', mode: 'light', status: 'LIGHT_PASS_NOT_FULL_GATE', grade: 'L2',
      focused: ['src/self-implement/host-regate-base-race.test.ts'], rawDir: '/tmp/sim-spoof-raw', steps: [{ name: 'focused', exit: 0 }], rawSha256: { 'focused.raw': focusedSha },
    }, { pr: prNumber, head: spoofHead, host: 'host-live', mode: 'light', status: 'LIGHT_PASS_NOT_FULL_GATE', grade: 'L2', stages: ['focused:0'] });
    writeFileSync(join(spoofDir, 'focused.raw'), focusedRawText);

    const goneDir = join(greenRoot, `${prNumber}-${currentHead.slice(0, 12)}-host-removed`);
    writePregateReceipt(goneDir, {
      pr: prNumber, head: currentHead, host: 'host-removed', mode: 'light', status: 'LIGHT_PASS_NOT_FULL_GATE', grade: 'L2',
      focused: ['src/self-implement/host-regate-base-race.test.ts'], rawDir: '/tmp/sim-gone-raw', steps: [{ name: 'focused', exit: 0 }], rawSha256: { 'focused.raw': focusedSha },
    }, { pr: prNumber, head: currentHead, host: 'host-removed', mode: 'light', status: 'LIGHT_PASS_NOT_FULL_GATE', grade: 'L2', stages: ['focused:0'] });

    const facts = [{ host: 'host-live', health: 'healthy' as const, note: null }];
    const sshGrep = createLedgerSshGrep(() => ({ status: 255, stdout: '' }), (host) => hostUnavailable(host, facts));
    const receiptDirs = () => listPregateReceiptDirs(prNumber, 'PREGATE-GREEN', seatState);
    const pickSame = (n: number, head: string) => {
      const all = receiptDirs().map((dir) => readLandGreenReceipt(dir, n, head)).filter((r): r is NonNullable<typeof r> => !!r);
      const same = all.filter((r) => r.head === head && r.dir.split('/').pop()!.startsWith(`${n}-${head.slice(0, 12)}-`));
      return pickSameHeadReceipt(same, (r) => localFocusedRaw(r) !== null, (r) => readFocused(r, sshGrep)) ?? null;
    };
    const stranded = (n: number, head: string) => {
      const all = receiptDirs().map((dir) => readLandGreenReceipt(dir, n, head)).filter((r): r is NonNullable<typeof r> => !!r);
      const same = all.filter((r) => r.head === head && r.dir.split('/').pop()!.startsWith(`${n}-${head.slice(0, 12)}-`));
      return strandedReceipts({
        receipts: (same.length ? same : all).map((r) => ({ host: r.host, localRaw: localFocusedRaw(r) !== null })),
        pregateHosts: ['host-live'],
        unavailable: (host) => hostUnavailable(host, facts),
      });
    };

    const landedHosts: string[] = [];
    const deps: LandDeps = {
      now: () => new Date(nowMs),
      stateRoot,
      mode: 'live',
      slots: 2,
      synthetic: true,
      listPrs: async () => [pr],
      prNow: async (n) => (n === prNumber ? pr : null),
      receipt: pickSame,
      olderReceiptHead: (n, head) => {
        const rs = receiptDirs().map((dir) => readLandGreenReceipt(dir, n, head)).filter((r): r is NonNullable<typeof r> => !!r && r.head !== head);
        return rs.length ? rs[rs.length - 1]!.head : null;
      },
      focused: (r) => readFocused(r, sshGrep),
      security: () => [],
      land: async (_info: PrInfo, used: Receipt) => {
        landedHosts.push(used.host);
        return { rc: 0, text: 'merged' };
      },
      post: () => {},
      record: () => {},
      rehome: rehomeDesk(store, kinds, 1, stranded, () => nowMs),
    };

    const tick1 = await tickLand(deps);
    nowMs += 30_000;
    const tick2 = await tickLand(deps);

    const liveDir = join(greenRoot, `${prNumber}-${currentHead.slice(0, 12)}-host-live`);
    writePregateReceipt(liveDir, {
      pr: prNumber, head: currentHead, host: 'host-live', mode: 'light', status: 'LIGHT_PASS_NOT_FULL_GATE', grade: 'L2',
      focused: ['src/self-implement/host-regate-base-race.test.ts'], rawDir: '/tmp/sim-live-raw', steps: [{ name: 'focused', exit: 0 }], rawSha256: { 'focused.raw': focusedSha },
    }, { pr: prNumber, head: currentHead, host: 'host-live', mode: 'light', status: 'LIGHT_PASS_NOT_FULL_GATE', grade: 'L2', stages: ['focused:0'] });
    writeFileSync(join(liveDir, 'focused.raw'), focusedRawText);

    nowMs += 30_000;
    const tick3 = await tickLand(deps);
    const waitingAfter = tick3.decisions.filter((d) => d.cls === 'focused-unreadable' || d.why.includes('host-unavailable')).length;

    const checks = [
      {
        reason: 'removed receipt host triggers host-gone re-gate without accepting stale-head receipts',
        got: [tick1.landed.length, tick1.rehome?.requested ?? 0, tick1.decisions[0]?.cls ?? null],
        want: [0, 1, 'focused-unreadable'],
      },
      {
        reason: 'in-flight re-gate keeps waiting bounded without landing stale heads',
        got: [tick2.landed.length, tick2.rehome?.outcomes.find((o) => o.pr === prNumber)?.action ?? null],
        want: [0, 'in-flight'],
      },
      {
        reason: 'replacement same-head receipt clears focused-unreadable host-unavailable to 0 and lands from live host',
        got: [tick3.landed, landedHosts, waitingAfter],
        want: [[prNumber], ['host-live'], 0],
      },
    ];
    for (const check of checks) ctx.recorder.event('done-when', { ...check, pass: JSON.stringify(check.got) === JSON.stringify(check.want) });
    const failed = checks.find((c) => JSON.stringify(c.got) !== JSON.stringify(c.want));
    return failed ? { ok: false, reason: failed.reason, diff: JSON.stringify({ got: failed.got, want: failed.want }) } : { ok: true };
  },
}];
