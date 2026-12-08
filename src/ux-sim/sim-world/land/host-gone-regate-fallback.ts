// LAND-REPAIR-43155-1 — a focused receipt on a stopped host is re-gated on a live pregate host.
// Done when: the receipt host is unhealthy in the ledger (gcp3, 12-06 04:3x stopped) and a live pregate host exists (gcp1),
//   so the land graph's re-gate of that head requests one pregate-light job instead of reporting the desk job spent.
// Done when: the judge butler's original pregate-light job for the same head is already done (rc 0) — the re-gate still runs.
// Done when: a second pass over the same head reports in-flight (the open job is reused, not re-submitted).
// The 25 stuck PRs of 12-06 06:38 KST (23 on gcp3 · 1 aws2 · 1 minim5, pregate lane queued 0) are the world this mirrors.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileDeskStore, parseJobKinds, submit } from '../../../kit/gate-desk/index.js';
import { rehomeDesk } from '../../../land-graph/land-desk.js';
import { hostUnavailable, rehomeOne, strandedReceipts } from '../../../land-graph/receipt-rehome.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'HOST-GONE-REGATE-FALLBACK',
  title: 'a focused receipt on a stopped host is re-gated on a live pregate host',
  async run(ctx) {
    const kinds = parseJobKinds(`version: 1
kinds:
  pregate-light:
    dedupe: [pr, head]
    lane: pregate
    slots: 1
    timeout_min: 15
    priority: 2
    min_share: 1
    retry_after_min: 60
    max_attempts: 2
desk:
  lost_grace_min: 2
  keep_done_min: 1440
  submit_per_tick_max: 40
`);
    const root = mkdtempSync(join(ctx.universeRoot, 'gate-desk'));
    try {
      const store = fileDeskStore(root);
      const pr = 39922;
      const head = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
      const now = Date.parse('2026-12-06T06:38:00Z');
      // The judge butler's original light pregate already finished on gcp3 — before the host stopped.
      const original = submit(store, kinds, { kind: 'pregate-light', by: 'judge', params: { pr: String(pr), head } }, now).job;
      store.write({ ...original, status: 'done', host: 'gcp3', result: { rc: 0 }, endedAt: new Date(now).toISOString() });
      // The guardian ledger: gcp3 stopped (04:3x) · gcp1 is a live pregate host.
      const facts = [
        { host: 'gcp3', health: 'unhealthy' as const, note: 'stopped 04:3x' },
        { host: 'gcp1', health: 'healthy' as const, note: null },
      ];
      const stranded = () => strandedReceipts({ receipts: [{ host: 'gcp3', localRaw: false }], pregateHosts: ['gcp1'], unavailable: h => hostUnavailable(h, facts) });
      const desk = rehomeDesk(store, kinds, 1, stranded, () => now);
      const first = rehomeOne(desk, pr, head, 0);
      const job = store.list().find(j => j.by === 'land-graph-rehome')!;
      const second = rehomeOne(desk, pr, head, 0);
      const checks = [
        { reason: 'a focused receipt on a stopped host does not request a re-gate on a live pregate host', got: first.action, want: 'requested' },
        { reason: 'the re-gate job is not submitted to the desk', got: [job.status, job.attempt, job.by], want: ['queued', 2, 'land-graph-rehome'] },
        { reason: 'a second pass does not reuse the open re-gate job', got: second.action, want: 'in-flight' },
      ];
      for (const check of checks) ctx.recorder.event('done-when', { ...check, pass: JSON.stringify(check.got) === JSON.stringify(check.want) });
      const failed = checks.find(c => JSON.stringify(c.got) !== JSON.stringify(c.want));
      return failed ? { ok: false, reason: failed.reason, diff: JSON.stringify({ got: failed.got, want: failed.want }) } : { ok: true };
    } finally { rmSync(root, { recursive: true, force: true }); }
  },
}];
