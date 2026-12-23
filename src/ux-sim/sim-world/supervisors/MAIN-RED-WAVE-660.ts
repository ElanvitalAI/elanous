// MAIN-RED-WAVE-660 — proves the three review fixes for PR #50712 (PASSED-PR-WAITING):
// 1) train.hand-verdict: green does not overwrite an older PREGATE-GREEN pass timestamp.
// 2) triageInputs uses only verified same-head GREEN receipt mtimes, ignoring invalid/mismatched same-prefix files.
// 3) readLandTickSnapshot's `complete=false` propagates through listPrs → triageCountOnce → prInventory (`passed_waiting_1h: null`).
import { mkdirSync, utimesSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { readLandTickSnapshot, triageCountOnce } from '../../../cli/land-graph-cli.js';
import { snapshotPath } from '../../../kit/gh-governor/open-pr-snapshot.js';
import { livePrTriagePolicy } from '../../../kit/pr-aging/index.js';
import { prInventoryLine, readInventoryMeasures } from '../../../kit/pr-aging/inventory.js';
import { pregateLaneDir } from '../../../kit/receipt/index.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const NOW = Date.parse('2026-12-22T06:00:00Z');
const MIN = 60_000; // not-policy: unit conversion
const sha = (n: number, tail = '0'): string => `a${String(n).padStart(5, '0')}`.padEnd(39, '0') + tail;

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'MAIN-RED-WAVE-660',
  title: 'hand GREEN preserves pass time, mixed receipts use verified GREEN only, and incomplete snapshots mark passed_waiting_1h unmeasured',
  async run(ctx) {
    const pol = livePrTriagePolicy();
    if (!pol) return simWorldFailure('pr-aging.yaml triage unreadable');
    const stateRoot = join(ctx.universeRoot, 'state');
    const seatRoot = join(ctx.universeRoot, 'seat');
    const land = join(stateRoot, 'land-graph');
    mkdirSync(land, { recursive: true });

    const putDir = (pr: number, head: string, host: string, minAgo: number, body: string | null) => {
      const dir = join(pregateLaneDir('PREGATE-GREEN', seatRoot), `${pr}-${head.slice(0, 12)}-${host}`);
      const file = join(dir, 'receipt.json');
      mkdirSync(dir, { recursive: true });
      writeFileSync(file, body === null ? '{corrupt' : body);
      utimesSync(file, new Date(NOW - minAgo * MIN), new Date(NOW - minAgo * MIN));
    };
    const valid = (pr: number, head: string, host: string, minAgo: number) =>
      putDir(pr, head, host, minAgo, JSON.stringify({ pr, head, host, status: 'GREEN', steps: [] }));

    // 101: passed 120m ago + recent hand GREEN 10m ago → stays in passedWaiting (2h)
    valid(101, sha(101), 'host-a', 120);
    writeFileSync(join(land, 'train.jsonl'), JSON.stringify({
      at: new Date(NOW - 10 * MIN).toISOString(), event: 'train.hand-verdict', pr: 101, head: sha(101), verdict: 'green',
    }) + '\n');

    // 102: mixed receipts — 4 old invalid/mismatched files (180m ago) + 1 valid GREEN (30m ago) → must NOT wait
    putDir(102, sha(102), 'bad-json', 180, null);
    putDir(102, sha(102), 'bad-head', 180, JSON.stringify({ pr: 102, head: sha(102, 'f'), host: 'bad-head', status: 'GREEN', steps: [] }));
    putDir(102, sha(102), 'bad-pr', 180, JSON.stringify({ pr: 999, head: sha(102), host: 'bad-pr', status: 'GREEN', steps: [] }));
    putDir(102, sha(102), 'no-status', 180, JSON.stringify({ pr: 102, head: sha(102), host: 'no-status', steps: [] }));
    valid(102, sha(102), 'host-ok', 30);

    // 103: old corrupt receipt (300m ago) + valid GREEN (90m ago) → waits 1.5h (not 5h)
    putDir(103, sha(103), 'bad-old', 300, null);
    valid(103, sha(103), 'host-ok', 90);

    const target = { root: null, slug: 'sim/passed-waiting' };
    const snapFile = snapshotPath(stateRoot, target);
    mkdirSync(dirname(snapFile), { recursive: true });
    const rawPrs = [101, 102, 103].map(number => ({
      number, headRefOid: sha(number), baseRefName: 'main', isDraft: false, state: 'OPEN',
      title: `PR ${number}`, author: { login: 'HAND-1' }, headRefName: `OP/p-${number}`,
      createdAt: new Date(NOW - 600 * MIN).toISOString(), updatedAt: new Date(NOW - 600 * MIN).toISOString(),
      labels: [], files: [{ path: `src/f${number}.ts` }],
    }));

    const runCount = () => triageCountOnce(
      {
        stateRoot,
        now: () => new Date(NOW),
        listPrs: async () => readLandTickSnapshot(stateRoot, {}, target, { cachedOnly: true, now: () => NOW }).prs,
        headTimes: () => new Map(rawPrs.map(p => [p.headRefOid, NOW - 600 * MIN] as const)),
      },
      pol,
      { seatRoot, cellOf: () => null, reviewMust: () => null, reviewFail: () => false },
    );

    // Partial snapshot (skipped PR) → passed_waiting_1h is null (미측정), while found rows still list
    writeFileSync(snapFile, JSON.stringify({ v: 1, fetchedAt: NOW - 10_000, prs: rawPrs, skipped: [{ number: 199, reason: 'rate-limit' }] }));
    const partial = (await runCount()).inventory;
    const partialList = partial?.passedWaiting.map(r => `${r.pr} ${r.wait} ${r.hours}`);
    ctx.recorder.event('partial-snapshot', { kpi: partial?.passed_waiting_1h, list: partialList });
    if (partial?.passed_waiting_1h !== null) return simWorldFailure(`partial passed_waiting_1h=${partial?.passed_waiting_1h}`);
    if (JSON.stringify(partialList) !== JSON.stringify(['101 not-in-line 2', '103 not-in-line 1.5'])) {
      return simWorldFailure(`partial list=${JSON.stringify(partialList)}`);
    }
    const partialLine = prInventoryLine(readInventoryMeasures(join(land, 'pr-triage.json'), NOW), {});
    if (!partialLine.endsWith('통과 뒤 1h 대기 미측정')) return simWorldFailure(`partial line=${partialLine}`);

    // Complete snapshot run twice in the same folder → idempotent count=2
    writeFileSync(snapFile, JSON.stringify({ v: 1, fetchedAt: NOW - 10_000, prs: rawPrs, skipped: [] }));
    const first = (await runCount()).inventory;
    const second = (await runCount()).inventory;
    const fullList = second?.passedWaiting.map(r => `${r.pr} ${r.wait} ${r.hours}`);
    ctx.recorder.event('complete-snapshot', { first: first?.passed_waiting_1h, second: second?.passed_waiting_1h, list: fullList });
    if (first?.passed_waiting_1h !== 2 || second?.passed_waiting_1h !== 2) {
      return simWorldFailure(`complete counts=${first?.passed_waiting_1h},${second?.passed_waiting_1h}`);
    }
    if (JSON.stringify(fullList) !== JSON.stringify(['101 not-in-line 2', '103 not-in-line 1.5'])) {
      return simWorldFailure(`complete list=${JSON.stringify(fullList)}`);
    }
    const fullLine = prInventoryLine(readInventoryMeasures(join(land, 'pr-triage.json'), NOW), {});
    if (!fullLine.endsWith('통과 뒤 1h 대기 2')) return simWorldFailure(`full line=${fullLine}`);
    return { ok: true };
  },
}];
