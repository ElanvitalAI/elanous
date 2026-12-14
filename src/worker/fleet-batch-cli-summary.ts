/** FLEET-BATCH-NO-REFUSE: the batch's one line opens with «launched K of N» (K = capsules spawned) — 12-06 msb1 «nothing launched
 *  as is» hid that 0 of 4 goals ran. */
export function fleetBatchCliSummary(goals: number, launched: readonly { workerId: string | null }[], batchSummary: string | null,
  handled: readonly { id: string; lane: string }[], indivisible: readonly string[]): string {
  const k = launched.filter((e) => e.workerId !== null).length;
  return [`launched ${k} of ${goals}`, batchSummary ?? 'batch: no goal launched as is',
    ...(indivisible.length ? [`indivisible → one capsule: ${indivisible.join(', ')}`] : []),
    ...(handled.length ? [`decompose: ${handled.map((e) => `${e.id} ${e.lane.replace('decompose:', '')}`).join(' · ')}`] : [])].join(' · ');
}
