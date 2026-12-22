import type { BatchEnvelope, BatchRemoteRoom } from './fleet-batch.js';

/** FLEET-BATCH-NO-REFUSE: the batch's one line opens with «launched K of N» (K = capsules spawned) — 12-06 msb1 «nothing launched
 *  as is» hid that 0 of 4 goals ran. */
export function fleetBatchCliSummary(goals: number, launched: readonly { workerId: string | null }[], batchSummary: string | null,
  handled: readonly { id: string; lane: string }[], indivisible: readonly string[]): string {
  const k = launched.filter((e) => e.workerId !== null).length;
  return [`launched ${k} of ${goals}`, batchSummary ?? 'batch: no goal launched as is',
    ...(indivisible.length ? [`indivisible → one capsule: ${indivisible.join(', ')}`] : []),
    ...(handled.length ? [`decompose: ${handled.map((e) => `${e.id} ${e.lane.replace('decompose:', '')}`).join(' · ')}`] : [])].join(' · ');
}

/** Keep per-goal receipts in JSON, but report a shared slot deadline only once.
 * Refresh the ledger at expiry since the initial placement found no room. */
export function fleetBatchEnvelopeLines(envelopes: readonly BatchEnvelope[], refreshRoom?: () => BatchRemoteRoom): string[] {
  const lines: string[] = [];
  const timedOut = envelopes.filter(e => e.refusal === 'slot-timeout');
  for (const e of envelopes) {
    if (e.refusal !== 'slot-timeout') {
      lines.push(`  [${e.state}] ${e.id} ${e.workerId ?? '-'} · ${e.summary.split('\n')[0]}${e.left.length ? ` · left ${e.left.join(' · ')}` : ''}${e.kept?.length ? ` · kept ${e.kept.join(' · ')}` : ''}`);
      continue;
    }
    if (e !== timedOut[0]) continue;
    lines.push(`  [refused] ${timedOut.map(goal => goal.id).join(', ')} · ${e.summary}`);
    if (!refreshRoom) {
      lines.push('  Next host: remote placement disabled — retry locally later');
      continue;
    }
    try {
      const [next] = Object.entries(refreshRoom().slots).filter(([, slots]) => slots > 0)
        .sort(([a, x], [b, y]) => y - x || a.localeCompare(b));
      lines.push(`  Next host: ${next?.[0] ?? 'no eligible hand has room — retry later'}`);
    } catch {
      lines.push('  Next host: ledger unavailable — retry later');
    }
  }
  return lines;
}
