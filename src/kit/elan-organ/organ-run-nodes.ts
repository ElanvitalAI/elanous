// kit/elan-organ/organ-run-nodes — the judge and autopsy nodes of a scheduled live organ run (graphs/triggers/land-repair-organ.yaml ·
// ORGANS-LIVE-FROM-SOURCE). The run node itself is `eln elan organs --run <id> --json` (elan-cli runLiveOrganCli), which writes
// <state>/elan/organs/<id>/last-run.json every time — a no-run (below the threshold) included. No shadow mode.
//   bun src/kit/elan-organ/organ-run-nodes.ts begin <organ>     # before the run: last-run.json = running (a run that dies before its
//                                                               # report leaves «running», never the previous run's ok)
//   bun src/kit/elan-organ/organ-run-nodes.ts verify <organ>    # judge: the run wrote its report within the organ's wall budget · outcome
//   bun src/kit/elan-organ/organ-run-nodes.ts autopsy <organ>   # a failed run → one classified row in <organ>/autopsy.jsonl
import { appendFileSync, existsSync, mkdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { lastRunPath, writeLastRun } from './form-source.js';
import { organDir } from './store.js';
import { startedHere } from '../../version/node-script.js';

type Report = { outcome?: unknown; error?: unknown; dissolved?: unknown; elans?: unknown; reason?: unknown };

export function readLastRun(stateRoot: string, id: string): { report: Report; mtimeMs: number } | null {
  const p = lastRunPath(stateRoot, id);
  if (!existsSync(p)) return null;
  try { return { report: JSON.parse(readFileSync(p, 'utf8')) as Report, mtimeMs: statSync(p).mtimeMs }; } catch { return null; }
}

/** ok = a report written within `maxAgeMin` (the organ's wall budget) whose outcome is ok · fail otherwise (the reason says which). */
export function verifyOrganRun(stateRoot: string, id: string, nowMs: number, maxAgeMin: number): Record<string, unknown> {
  const got = readLastRun(stateRoot, id);
  if (!got) return { outcome: 'fail', why: 'no last-run.json' };
  if (got.report.outcome === 'running') return { outcome: 'fail', why: 'the run ended without writing its report (last-run.json still «running»)' };
  if (nowMs - got.mtimeMs > maxAgeMin * 60_000) return { outcome: 'fail', why: `last-run.json is older than ${maxAgeMin}m — this run wrote no report` }; // not-policy: unit conversion
  return got.report.outcome === 'ok' ? { outcome: 'ok', reason: got.report.reason ?? null } : { outcome: 'fail', why: `run outcome ${String(got.report.outcome)}${got.report.error ? ` · ${String(got.report.error).slice(0, 160)}` : ''}` };
}

/** The class of a failed run: no-report · error · not-dissolved · elans-died (the doctor reaped at least one) · failed. */
export function classifyOrganRun(report: Report | null): { cls: string; detail: string } {
  if (!report) return { cls: 'no-report', detail: 'the run wrote no last-run.json' };
  if (report.outcome === 'running') return { cls: 'no-report', detail: 'the run died before writing its report' };
  if (report.outcome === 'error') return { cls: 'error', detail: String(report.error ?? '').slice(0, 300) };
  if (report.dissolved === false) return { cls: 'not-dissolved', detail: 'the organ hit its tick limit before dissolving' };
  const died = Array.isArray(report.elans) ? report.elans.filter((e: { end?: unknown }) => e?.end === 'died').length : 0;
  if (died) return { cls: 'elans-died', detail: `${died} task Elan(s) died — the doctor reaped and re-split` };
  return { cls: 'failed', detail: String(report.reason ?? report.outcome ?? '').slice(0, 300) };
}

export function autopsyOrganRun(stateRoot: string, id: string, now: Date): Record<string, unknown> {
  const got = readLastRun(stateRoot, id);
  const c = classifyOrganRun(got?.report ?? null);
  const p = join(organDir(stateRoot, id), 'autopsy.jsonl');
  let same = 0;
  if (existsSync(p)) for (const l of readFileSync(p, 'utf8').split('\n')) { try { if (l && (JSON.parse(l) as { cls?: unknown }).cls === c.cls) same += 1; } catch { /* torn */ } }
  mkdirSync(organDir(stateRoot, id), { recursive: true });
  const row = { at: now.toISOString(), organ: id, cls: c.cls, detail: c.detail, seenBefore: same };
  appendFileSync(p, `${JSON.stringify(row)}\n`);
  return { outcome: 'ok', ...row };
}

if (startedHere(import.meta)) {
  const [step, id] = [process.argv[2] ?? '', process.argv[3] ?? ''];
  const run = async (): Promise<Record<string, unknown>> => {
    const { effectiveInstanceRoot } = await import('../../instance/resolve.js');
    const { loadOrgans } = await import('./spec.js');
    const root = effectiveInstanceRoot();
    const spec = loadOrgans().find(x => x.name === id)?.spec;
    if (!spec) return { outcome: 'error', error: `no organ ${id}` };
    if (step === 'begin') { writeLastRun(root, id, { organ: id, at: new Date().toISOString(), outcome: 'running' }); return { outcome: 'ok' }; }
    if (step === 'verify') return verifyOrganRun(root, id, Date.now(), spec.budget.wallMin);
    if (step === 'autopsy') return autopsyOrganRun(root, id, new Date());
    return { outcome: 'error', error: `unknown step ${step} (begin · verify · autopsy)` };
  };
  // a step that could not do its job exits non-zero — the run recipe chains `begin … && eln elan organs --run …`, so a begin that did
  // not replace the previous report never lets the previous run's ok through to verify
  run().then(o => { console.log(JSON.stringify(o)); if (o.outcome === 'error') process.exitCode = 1; },
    e => { console.log(JSON.stringify({ outcome: 'error', error: String((e as Error).message).slice(0, 300) })); process.exitCode = 1; });
}
