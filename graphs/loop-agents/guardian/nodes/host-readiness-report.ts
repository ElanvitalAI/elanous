/**
 * The two steps of graphs/triggers/host-readiness.yaml that only read the sweep's report. They are their own process, and apart from the
 * sweep's modules they start in a tenth of its time: on a loaded HQ that start alone passed their 14 s and 15 s limits (12-23).
 *   bun graphs/loop-agents/guardian/nodes/host-readiness-report.ts verify    # judge: last.json written this run · at least one host answered
 *   bun graphs/loop-agents/guardian/nodes/host-readiness-report.ts autopsy   # a failed run's class ⊕ lesson (GUARDIAN memory)
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { effectiveInstanceRoot } from '../../../../src/instance/resolve.js';
import type { SweepReport } from '../../../../src/kit/host-readiness/live.js';
import { autopsyStep } from './organs.js';

const dir = (root: string) => join(root, 'host-readiness');
export const unverifiedHosts = (rep: SweepReport) => rep.results.filter(r => r.actions?.includes('verification:failed')).map(r => r.host);

export function verifyStep(root: string, sinceMs: number): Record<string, unknown> {
  try {
    const rep = JSON.parse(readFileSync(join(dir(root), 'last.json'), 'utf8')) as SweepReport;
    if (!Number.isFinite(Date.parse(rep.at)) || Date.parse(rep.at) < sinceMs) return { outcome: 'fail', why: `last.json is from ${rep.at}` };
    if (rep.writeFailed?.length) return { outcome: 'fail', why: `verdict rows not written: ${rep.writeFailed.join(' · ').slice(0, 300)}` };
    if (rep.results.length && !rep.measured) return { outcome: 'fail', why: `no host answered the probe (${rep.results.map(r => `${r.host}: ${r.why}`).join(' · ').slice(0, 300)})` };
    // READINESS-ONE-SERVER-IS-NOT-THE-ROUND: a server whose repair could not be confirmed, or a note beside a written row that failed, is that server's
    // alone. The rows of this round are written; the round is not «failed» for the rest. They are named here, with the reason, for whoever reads the run.
    const attention = [...unverifiedHosts(rep).map(h => `${h}: repair not confirmed, tried again at the next round`), ...(rep.sideFailed ?? [])];
    return { outcome: 'ok', measured: rep.measured, ready: rep.results.filter(r => r.outcome === 'ready').length, ...(attention.length && { attention: attention.join(' · ').slice(0, 600) }) };
  } catch (e) { return { outcome: 'fail', why: `no report (${(e as Error).message.slice(0, 120)})` }; }
}

export function autopsyCause(root: string): { cls: string; detail: string } {
  try {
    const rep = JSON.parse(readFileSync(join(dir(root), 'last.json'), 'utf8')) as SweepReport;
    if (unverifiedHosts(rep).length) return { cls: 'repair-unverified', detail: unverifiedHosts(rep).join(', ') };
    if (rep.writeFailed?.length) return { cls: 'row-write-failed', detail: rep.writeFailed.join(' · ').slice(0, 200) };
    if (rep.results.length && !rep.measured) return { cls: 'probe-unreachable', detail: rep.results.map(r => `${r.host}: ${r.why}`).join(' · ').slice(0, 200) };
    return { cls: 'unknown', detail: 'the report shows no failure — the run failed outside the sweep (timeout · crash)' };
  } catch (e) { return { cls: 'no-report', detail: (e as Error).message.slice(0, 160) }; }
}

if (import.meta.main) {
  const root = effectiveInstanceRoot(), step = process.argv[2] ?? '';
  try {
    console.log(JSON.stringify(step === 'verify' ? verifyStep(root, Date.now() - 20 * 60_000)
      : step === 'autopsy' ? autopsyStep(root, 'host-readiness', autopsyCause(root)) : { outcome: 'error', error: `unknown step ${step} (verify · autopsy)` }));
  } catch (e) { console.log(JSON.stringify({ outcome: 'error', error: String((e as Error).message).slice(0, 300) })); }
}
