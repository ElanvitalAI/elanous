// Strict live observation for the CLI: never feed fail-soft hand-pool defaults to the classifier.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { classifyIdleLive, type IdleLiveInput, type IdleLiveResult } from './idle-live.js';
import { paneSeatOf } from '../seat/hand-pool-live.js';
import { liveHandPredicate, liveSeatCanon } from './kpi.js';

export async function observeIdleKpi(now: Date): Promise<IdleLiveResult | null> {
  try {
    const { federationPanesForPool } = await import('../els/federation-client.js');
    const rows = await federationPanesForPool();
    if (!rows) return null;
    const panes: NonNullable<IdleLiveInput['panes']>[number][] = [];
    for (const row of rows) {
      const seat = paneSeatOf(row);
      if (!seat) continue;
      const status = row.status as { state?: unknown; since?: unknown } | undefined;
      if (!status || typeof status.state !== 'string' || typeof status.since !== 'number' || !Number.isFinite(status.since)) return null;
      panes.push({ seat, state: status.state, sinceMs: status.since });
    }
    const { releaseLedgerRoot, effectiveInstanceRoot } = await import('../instance/resolve.js');
    const { readSchedules, assignedVersions } = await import('../release-loop/feature-store.js');
    const { workingBoardVersion } = await import('../release-loop/working-version.js');
    const { listChecklist } = await import('../release-loop/checklist.js');
    const root = releaseLedgerRoot();
    if (!existsSync(join(root, 'release', 'features.sqlite'))) return null;
    const versions = new Set([workingBoardVersion(), ...readSchedules(root).map(row => row.version), ...assignedVersions(root)]);
    const cells = [...versions].flatMap(version => listChecklist(version, root).items.map(cell => ({ owner: cell.owner, writer: cell.writer?.seat, status: cell.status })));
    const { fileLeaseStore, writerLeaseSilenceMin } = await import('../nexus/cell-writer-lease.js');
    const leasePath = join(effectiveInstanceRoot(), 'nexus', 'cell-writer-leases.jsonl');
    // The shared reader deliberately skips malformed rows. That is unsafe for a KPI: a torn
    // release/renewal could conceal a holder, so validate every row before accepting its result.
    let lines: string[];
    try { lines = readFileSync(leasePath, 'utf8').split('\n').filter(line => line.trim()); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; lines = []; }
    for (const line of lines) JSON.parse(line);
    const leases = fileLeaseStore(leasePath).read();
    if (leases.length !== lines.length) return null;
    const isHand = liveHandPredicate();
    if (!isHand) return null;
    const { liveWorkNextContext, liveWorkNext } = await import('../kit/work-pull/board-walk-live.js');
    const ctx = liveWorkNextContext(now.getTime());
    if (ctx.pull.error) return null;
    return classifyIdleLive({ panes, cells, leases, nowMs: now.getTime(), isHand, canon: liveSeatCanon(), leaseSilenceMin: writerLeaseSilenceMin(), hasWork: seat => {
      try {
        // These adapters otherwise turn unavailable sources into conservative empty/fallback
        // values. Force the reads and check their explicit failure signals before a no-work answer.
        if (!ctx.active() || !ctx.waitFacts() || !ctx.parkFacts()) return null;
        if (!ctx.crossVersionStatus || !ctx.crossVersionStatusFailed) return null;
        ctx.crossVersionStatus();
        if (ctx.crossVersionStatusFailed()) return null;
        for (const version of versions) if (!ctx.cells(version)) return null;
        const code = liveWorkNext(seat, { ctx, peek: true }).code;
        return code === 0 || code === 4 ? true : code === 3 ? false : null;
      } catch { return null; }
    } });
  } catch { return null; }
}
