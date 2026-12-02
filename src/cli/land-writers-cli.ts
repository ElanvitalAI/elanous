// `eln land writers audit | retire-legacy` — LAND-WRITERS-ONE (0.4.5 P1 · OCCAM-OPS-REVIEW §6 #4).
import type { Command } from 'commander';
import { auditLandWriters, liveLandWritersPolicy, readLiveLandWriterUnits, retireLegacyLandWriters, retireLiveLandUnit } from '../land-graph/land-writers.js';
import type { LandDeps } from '../land-graph/land-graph.js';

export function registerLandWritersCommand(land: Command, deps: () => LandDeps): void {
  const writers = land.command('writers').description('Single landing writer audit & legacy retirement (LAND-WRITERS-ONE · OCCAM-OPS-REVIEW §6 #4)');
  writers.command('audit')
    .description('Verify single landing writer (`land-graph`) and hourly throughput non-regression')
    .option('--baseline <n>', 'baseline lands/hour before cutover')
    .option('--json')
    .action((o: { baseline?: string; json?: boolean }) => {
      const policy = liveLandWritersPolicy();
      const d = deps();
      const live = readLiveLandWriterUnits(d.stateRoot, policy);
      const baseline = o.baseline !== undefined ? Number(o.baseline) : null;
      const report = auditLandWriters({
        policy,
        stateRoot: d.stateRoot,
        scheduledUnits: live.scheduledUnits,
        canonicalRegistered: live.canonicalRegistered,
        canonicalTriggerActive: live.canonicalTriggerActive,
        baselineLandsPerHour: Number.isFinite(baseline) ? baseline : null,
      });
      if (o.json) {
        console.log(JSON.stringify(report));
      } else {
        console.log([
          `land writers · canonical ${report.canonicalOwner} (registered=${report.canonicalRegistered} active=${report.canonicalTriggerActive}) · activeWriters=${report.activeWriterCount} [${report.activeWriters.join(', ')}]`,
          `throughput lands/h=${report.throughput.landsPerHour ?? '—'} (nonRegressing=${report.throughput.nonRegressing}) · singleWriter=${report.singleWriter} · ready=${report.ready}`,
          ...report.reasons.map((r) => `  ! ${r}`),
        ].join('\n'));
      }
      if (!report.ready) process.exitCode = 1;
    });

  writers.command('retire-legacy')
    .description('Retire legacy landing writers with reversible rc receipts (dry plan unless --apply is passed)')
    .option('--apply', 'execute host mutations (requires TC cutover approval)')
    .option('--baseline <n>', 'baseline lands/hour before cutover')
    .option('--json')
    .action((o: { apply?: boolean; baseline?: string; json?: boolean }) => {
      const policy = liveLandWritersPolicy();
      const d = deps();
      const live = readLiveLandWriterUnits(d.stateRoot, policy);
      const baseline = o.baseline !== undefined ? Number(o.baseline) : null;
      if (!o.apply) {
        const plan = auditLandWriters({
          policy,
          stateRoot: d.stateRoot,
          scheduledUnits: live.scheduledUnits,
          canonicalRegistered: live.canonicalRegistered,
          canonicalTriggerActive: live.canonicalTriggerActive,
          baselineLandsPerHour: Number.isFinite(baseline) ? baseline : null,
        });
        const out = { dry: true, wouldRetire: plan.legacyWritersActive.map((m) => ({ familyId: m.familyId, kind: m.unit.kind, id: m.unit.id })), audit: plan };
        console.log(o.json ? JSON.stringify(out) : `dry plan · would retire ${out.wouldRetire.length} units (${out.wouldRetire.map((x) => `${x.familyId}:${x.kind}`).join(', ') || 'none'}) · pass --apply after TC approval`);
        return;
      }
      const actor = (process.env.ELANOUS_TRACK ?? 'TC').trim().toUpperCase();
      const res = retireLegacyLandWriters({
        policy,
        stateRoot: d.stateRoot,
        actor,
        baselineLandsPerHour: Number.isFinite(baseline) ? baseline : null,
        canonicalRegistered: live.canonicalRegistered,
        canonicalTriggerActive: live.canonicalTriggerActive,
        readUnits: () => readLiveLandWriterUnits(d.stateRoot, policy).scheduledUnits,
        retireUnit: (m) => retireLiveLandUnit(m, d.stateRoot),
      });
      console.log(o.json ? JSON.stringify(res) : `retire-legacy ${res.ok ? 'ok' : 'failed'} · receipt=${res.receiptPath} · activeWriters=${res.postAudit.activeWriterCount}`);
      if (!res.ok) process.exitCode = 1;
    });
}
