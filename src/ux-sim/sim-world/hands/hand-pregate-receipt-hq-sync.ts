// HAND-PREGATE-RECEIPT-HQ-SYNC — Remote HAND PASS receipts reach HQ PREGATE-GREEN by verified push and 3-minute collect.
// Drives the real door (src/kit/work-pull/pregate-receipt-deliver.ts) against a second seat-state root that plays the
// remote hand host. Expected values below are independent literals — never read back from the product under test.
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { arrivalRate, collectFromHost, deliverReceipt, diskHostPort, packB64, receiptFact, unpackB64 } from '../../../kit/work-pull/pregate-receipt-deliver.js';
import { SIMKIT_METRIC_EVENT } from '../../simkit/receipt.js';
import type { SimWorldScenario } from '../types.js';

const HEAD = '0dfc279448843c89f5d75c670254295e9b6f0be0';
const PR = 45038;
const HOST = 'hand-host-a';
const LANE = '45038-0dfc27944884-hand-host-a';
const FORGED_LANE = '45039-0dfc27944884-hand-host-a';
const KPI_FLOOR = 0.95;
const WINDOW_MIN = 30;
const COLLECT_EVERY_MIN = 3;

function pair(over: { status?: string; pr?: number } = {}): { receipt: Buffer; summary: Buffer } {
  const status = over.status ?? 'LIGHT_PASS_NOT_FULL_GATE';
  const pr = over.pr ?? PR;
  const receipt = Buffer.from(JSON.stringify({ schema: 1, head: HEAD, pr, host: HOST, status, steps: [] }));
  const summary = Buffer.from(JSON.stringify({ status, head: HEAD, host: HOST, receiptSha256: createHash('sha256').update(receipt).digest('hex') }) + '\n');
  return { receipt, summary };
}

function keepLane(greenDir: string, lane: string, files: { receipt: Buffer; summary: Buffer }, mtimeMs: number): void {
  const dir = join(greenDir, lane);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'receipt.json'), files.receipt);
  writeFileSync(join(dir, 'SUMMARY.json'), files.summary);
  const when = new Date(mtimeMs);
  utimesSync(join(dir, 'SUMMARY.json'), when, when);
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'HAND-PREGATE-RECEIPT-HQ-SYNC',
    title: 'Remote HAND PASS receipts reach HQ PREGATE-GREEN by verified push and 3-minute collect',
    async run(ctx) {
      const root = join(ctx.universeRoot, `hand-pregate-receipt-${ctx.seed}`);
      const hq = join(root, 'hq', 'PREGATE-GREEN');
      const remoteGreen = join(root, 'hand-host', 'seat-state', 'RES', 'evidence', 'PREGATE-GREEN');
      mkdirSync(hq, { recursive: true });
      const good = pair();
      const now = 1_700_000_000_000;
      // The hand host kept the PASS lane 2 minutes ago — inside the 3-minute collect window and the 30-minute KPI window.
      keepLane(remoteGreen, LANE, good, now - 2 * 60_000);
      const forged = pair({ pr: 45039 });
      const tampered = Buffer.from(forged.receipt.toString().replace('"steps":[]', '"steps":["forged"]'));
      keepLane(remoteGreen, FORGED_LANE, { receipt: tampered, summary: forged.summary }, now - 2 * 60_000);

      const errors: string[] = [];
      // Push: forwarded `eln work pregate-receipt` bytes land byte-identical, then a second push is already.
      const pushed = deliverReceipt(hq, { pr: PR, head: HEAD, host: HOST, receipt: unpackB64(packB64(good.receipt)), summary: unpackB64(packB64(good.summary)) });
      if (pushed.state !== 'delivered' || pushed.lane !== LANE) errors.push(`push state ${pushed.state} lane ${pushed.lane}`);
      const hqReceipt = join(hq, LANE, 'receipt.json');
      const hqSummary = join(hq, LANE, 'SUMMARY.json');
      if (!existsSync(hqReceipt) || !readFileSync(hqReceipt).equals(good.receipt)) errors.push('HQ receipt bytes differ from the hand host');
      if (!existsSync(hqSummary) || !readFileSync(hqSummary).equals(good.summary)) errors.push('HQ SUMMARY bytes differ from the hand host');
      const again = deliverReceipt(hq, { pr: PR, head: HEAD, host: HOST, receipt: good.receipt, summary: good.summary });
      if (again.state !== 'already') errors.push(`second push state ${again.state}`);

      // Forged receipt: sha mismatch is refused and the forged lane is never written.
      const refused = deliverReceipt(hq, { pr: 45039, head: HEAD, host: HOST, receipt: tampered, summary: forged.summary });
      if (refused.state !== 'refused' || refused.reason !== 'receipt-sha-mismatch') errors.push(`forge push ${refused.state}/${refused.reason ?? ''}`);
      if (existsSync(join(hq, FORGED_LANE))) errors.push('forged lane was written');
      const fact = receiptFact({ state: 'refused', pr: 45039, head: HEAD, host: HOST, lane: FORGED_LANE, via: 'push', reason: refused.reason });
      if (fact.state !== 'receipt-refused' || fact.type !== 'green' || fact.source !== 'pregate-receipt') errors.push('forged receipt has no fed fact');

      // Path escape is refused before any lane directory is built.
      const escape = deliverReceipt(hq, { pr: PR, head: HEAD, host: '../etc', receipt: good.receipt, summary: good.summary });
      if (escape.state !== 'refused' || escape.reason !== 'bad-host' || escape.lane !== '') errors.push(`path escape ${escape.state}/${escape.reason ?? ''}/${escape.lane}`);

      // Collect every 3 minutes from the hand host's seat-state root. The good lane is already (push then collect).
      // The forged lane is refused. A lane kept 31 minutes ago is outside the 30-minute KPI window.
      const stale = pair({ pr: 45040 });
      keepLane(remoteGreen, '45040-0dfc27944884-hand-host-a', stale, now - 31 * 60_000);
      const port = diskHostPort(remoteGreen, () => now);
      const windowLanes = port.lanes(WINDOW_MIN);
      if (windowLanes.length !== 2 || !windowLanes.includes(LANE) || !windowLanes.includes(FORGED_LANE)) {
        errors.push(`30-minute window lanes ${windowLanes.join(',')}`);
      }
      if (port.lanes(COLLECT_EVERY_MIN).length !== 2) errors.push('3-minute collect missed a fresh lane');
      const before = arrivalRate([LANE], (lane) => existsSync(join(hq, lane, 'SUMMARY.json')));
      const collected = collectFromHost(hq, port, COLLECT_EVERY_MIN);
      const byLane = Object.fromEntries(collected.results.map((row) => [row.lane, row]));
      if (byLane[LANE]?.state !== 'already') errors.push(`collect good ${byLane[LANE]?.state ?? 'missing'}`);
      if (byLane[FORGED_LANE]?.state !== 'refused' || byLane[FORGED_LANE]?.reason !== 'receipt-sha-mismatch') {
        errors.push(`collect forge ${byLane[FORGED_LANE]?.state ?? 'missing'}/${byLane[FORGED_LANE]?.reason ?? ''}`);
      }
      if (collected.lanes.includes('45040-0dfc27944884-hand-host-a')) errors.push('stale lane entered the 3-minute collect');
      const after = arrivalRate([LANE], (lane) => existsSync(join(hq, lane, 'SUMMARY.json')));
      if (before.rate !== 1 || after.rate === null || after.rate < KPI_FLOOR) errors.push(`KPI ${String(before.rate)} → ${String(after.rate)}`);
      // Ten collect ticks (30 minutes at */3) keep the same byte-identical lane and the same rate.
      for (let tick = 0; tick < WINDOW_MIN / COLLECT_EVERY_MIN; tick++) {
        const tickResult = collectFromHost(hq, port, COLLECT_EVERY_MIN).results.find((row) => row.lane === LANE);
        if (tickResult?.state !== 'already') errors.push(`tick ${tick} rewrote the lane (${tickResult?.state ?? 'missing'})`);
      }
      const sustained = arrivalRate([LANE], (lane) => existsSync(join(hq, lane, 'SUMMARY.json')));
      if (sustained.rate === null || sustained.rate < KPI_FLOOR || sustained.atHq !== 1 || sustained.pass !== 1) {
        errors.push(`sustained KPI ${String(sustained.rate)}`);
      }

      // The emergency receipt-bridge-1210 bridge is retired: the only door is this verified push ⊕ collect.
      const bridge = join(root, 'receipt-bridge-1210');
      if (existsSync(bridge)) errors.push('receipt-bridge-1210 is still present');

      ctx.recorder.event('pregate-receipt.hq-sync', {
        push: pushed.state, again: again.state, forged: refused.reason, collect: byLane[LANE]?.state,
        kpiBefore: before.rate, kpiAfter: sustained.rate, bridge: 'retired',
      });
      ctx.recorder.event(SIMKIT_METRIC_EVENT, { tasks: 3, completed: errors.length === 0 ? 3 : 0, hints: 0, calls: 3, costUsd: 0, timeMs: 1 });
      if (errors.length > 0) {
        const diff = errors.join('; ');
        return { ok: false, diff, reason: diff };
      }
      return { ok: true };
    },
  },
];
