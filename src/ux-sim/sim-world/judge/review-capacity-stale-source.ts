import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { calibrate } from '../../../kit/op-phase/calibrate.js';
import { capacityRowFor } from '../../../kit/op-phase/index.js';
import { liveActive, liveAgentDefs, livePhasePolicy, phaseTickBegin, readCapacityFields, readRows } from '../../../kit/op-phase/live.js';
import { simCli } from '../../in-process-cli.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'REVIEW-CAPACITY-STALE-SOURCE',
  title: 'Review capacity source freshness and COS calibration',
  async run(ctx) {
    const root = ctx.universeRoot;
    const policy = livePhasePolicy();
    const defs = liveAgentDefs(policy);
    const sub = defs.subs.find(s => s.agentId === 'review-loop');
    const limit = sub?.capacity.executed?.staleAfterMin;
    if (!sub || limit === undefined) return { ok: false, reason: 'review capacity freshness policy missing', diff: 'review capacity freshness policy missing' };
    const now = new Date();
    const dir = join(root, 'loop-agents', 'review-loop');
    mkdirSync(dir, { recursive: true });
    const source = join(dir, 'last-scale.json');
    const doc = { queued: 93, oldestQueueAgeMin: 397, maxParallel: 8, capsules: 7, executed: 7, failed: 7 };
    const read = (at?: string) => {
      writeFileSync(source, JSON.stringify({ ...doc, ...(at === undefined ? {} : { at }) }));
      const stale: string[] = [];
      const fields = readCapacityFields(sub, root, now.getTime(), stale);
      const row = capacityRowFor(sub, 'NORMAL', fields, {}, null, policy.observed.everyMin, now, stale)!;
      const active = liveActive(root, now.getTime()).active;
      const result = calibrate({ policy, active, rows: [row], subs: defs.subs, bases: defs.bases, verdicts: [], now, sources: { verdicts: 'sim', ledger: 'sim' } });
      return { fields, row, result };
    };
    const old = read(new Date(now.getTime() - (limit + 1) * 60_000).toISOString());
    const boundary = read(new Date(now.getTime() - limit * 60_000).toISOString());
    const fresh = read(now.toISOString());
    const absent = read();
    const reason = old.row.why;
    ctx.recorder.event('review-capacity.freshness', { old: old.fields, reason, fresh: fresh.fields, boundary: boundary.fields, absent: absent.fields, bottleneck: old.result.row.bottleneck });
    const expected = { queue: 93, queue_age_min: 397, ceiling: 8, running: 7, executed: 7, failed: 7 };
    if (Object.keys(expected).some(k => old.fields[k as keyof typeof expected] !== null) || !reason.includes('stale') || old.result.row.bottleneck?.owner === sub.actor)
      return { ok: false, reason: 'stale capacity was used', diff: JSON.stringify({ old: old.fields, reason, bottleneck: old.result.row.bottleneck }) };
    const same = (fields: typeof fresh.fields) => Object.entries(expected).every(([k, value]) => fields[k as keyof typeof expected] === value);
    if (!same(fresh.fields) || !same(boundary.fields) || !same(absent.fields) || fresh.result.row.bottleneck?.owner !== sub.actor)
      return { ok: false, reason: 'fresh or boundary capacity changed', diff: JSON.stringify({ fresh: fresh.fields, boundary: boundary.fields, absent: absent.fields, bottleneck: fresh.result.row.bottleneck }) };
    // Reproduce the incident with a newly written file carrying a four-day-old sample.
    const incidentAt = new Date(now.getTime() - 4 * 24 * 60 * 60_000).toISOString();
    writeFileSync(source, JSON.stringify({ ...doc, at: incidentAt }));
    phaseTickBegin(sub.agentId, defs.bases[sub.actor] ?? {}, { stateRoot: root, now }).finish();
    const recorded = readRows(root).find(row => row.type === 'capacity' && row.actor === sub.actor);
    if (!recorded || recorded.type !== 'capacity' || !recorded.why.includes('stale capacity source:') ||
        Object.keys(expected).some(k => recorded.fields[k as keyof typeof expected] !== null || !recorded.why.includes(`${k} at=${incidentAt}`)))
      return { ok: false, reason: 'tick did not record stale capacity', diff: JSON.stringify(recorded) };
    const tickCalibration = calibrate({ policy, active: liveActive(root, now.getTime()).active, rows: [recorded], subs: defs.subs, bases: defs.bases, verdicts: [], now, sources: { verdicts: 'sim', ledger: 'sim' } });
    ctx.recorder.event('review-capacity.incident', { incidentAt, recorded, bottleneck: tickCalibration.row.bottleneck });
    if (tickCalibration.row.bottleneck?.owner !== 'OP') return { ok: false, reason: 'COS used stale tick capacity', diff: JSON.stringify(tickCalibration.row.bottleneck) };
    const cli = await simCli(['--test', root, '--config-dir', root, 'phase', 'explain', sub.actor], { mode: 'spawn', stateRoot: root, configRoot: root, allowPaths: [['phase', 'explain']] });
    if (cli.exitCode !== 0 || !cli.stdout.includes('stale capacity source:') || !cli.stdout.includes('executed=?')) return { ok: false, reason: 'isolated CLI did not expose stale reason', diff: `${cli.exitCode}: ${cli.stdout} ${cli.stderr}` };

    // A torn source is an unobservable measurement, not a zero or a review failure.
    // Use a separate universe so the previous stale tick cannot mask the read failure.
    const failedRoot = join(root, 'failed-read');
    const failedDir = join(failedRoot, 'loop-agents', 'review-loop');
    mkdirSync(failedDir, { recursive: true });
    writeFileSync(join(failedDir, 'last-scale.json'), '{');
    phaseTickBegin(sub.agentId, defs.bases[sub.actor] ?? {}, { stateRoot: failedRoot, now }).finish();
    const failedRow = readRows(failedRoot).find(row => row.type === 'capacity' && row.actor === sub.actor);
    if (!failedRow || failedRow.type !== 'capacity' || Object.keys(expected).some(k => failedRow.fields[k as keyof typeof expected] !== null))
      return { ok: false, reason: 'failed read was observable', diff: JSON.stringify(failedRow) };
    const failedCalibration = calibrate({ policy, active: liveActive(failedRoot, now.getTime()).active, rows: [failedRow], subs: defs.subs, bases: defs.bases, verdicts: [], now, sources: { verdicts: 'sim', ledger: 'sim' } });
    const failedCli = await simCli(['--test', failedRoot, '--config-dir', failedRoot, 'phase', 'explain', sub.actor], { mode: 'spawn', stateRoot: failedRoot, configRoot: failedRoot, allowPaths: [['phase', 'explain']] });
    ctx.recorder.event('review-capacity.failed-read', { fields: failedRow.fields, bottleneck: failedCalibration.row.bottleneck, explain: failedCli.stdout });
    if (failedCalibration.row.bottleneck?.owner === sub.actor || failedCli.exitCode !== 0 || !failedCli.stdout.includes('executed=?') || !failedCli.stdout.includes('failed=?'))
      return { ok: false, reason: 'failed read was selected or displayed as observable', diff: JSON.stringify({ bottleneck: failedCalibration.row.bottleneck, exit: failedCli.exitCode, stdout: failedCli.stdout, stderr: failedCli.stderr }) };
    return { ok: true };
  },
}];
