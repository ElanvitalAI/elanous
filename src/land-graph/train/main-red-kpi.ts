import { refreshMain } from './main-refresh.js';
import { mainStatus, watchMainStatus } from './main-status.js';
import type { mainVerifier } from './live.js';
import { tellLostNames } from '../../kit/customer-name-guard/lost.js';
import { knownTestTick } from './known-test-repair.js';
import { secondServerTick } from './known-red-second.js';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { appendJsonl, readJson, writeJsonAtomic } from '../../kit/homeostasis/ledger.js';
import { selfBreachLogPath } from '../../kit/elan-organ/lever-pulls.js';
import { opsNumber, policiesDir } from '../../kit/ops-values/reader.js';
import { readLedger } from '../../kit/fleet-conductor/graph-nodes.js';
import { loadPipelineCheckPolicy } from '../../kit/pipeline-check/index.js';
import { historyPath, ratchetIncident, retryableRepair, type Incident } from './main-red-state.js';

type Sample = Incident & { greenAt?: string };
const minutes = (ms: number) => ms / 60_000;
const p90 = (xs: number[]) => xs.sort((a, b) => a - b)[Math.ceil(xs.length * 0.9) - 1] ?? null;

export function landLimits(root?: string, repo?: string) {
  const map = parse(readFileSync(join(policiesDir(repo), 'liaison-map.yaml'), 'utf8'));
  const land = map.rnr.domains.착지;
  const limits: Record<string, number> = {};
  for (const [name, key] of Object.entries<string>(land.thresholds)) limits[name] = opsNumber(key, root);
  return { actor: String(land.A), directions: map.actors[land.A].kpis, limits };
}

async function sweep(root: string, now: Date, helpers?: import('../../kit/failure-inbox/index.js').Helpers | false) {
  if (helpers === false) return undefined; // RUN-DOCTOR owns the independent sweep.
  try {
    const { sweepFailures } = await import('../../kit/failure-inbox/index.js');
    return helpers ? await sweepFailures(root, +now, helpers)
      : await (await import('../../kit/failure-inbox/sweep-worker.js')).runFailureSweep(root, +now);
  } catch (error) { console.error('RECOVERY sweep will retry', error); }
}

// The manager wakes even without train failures. Only a measured result can refresh checkedAt.
type Verifier = ReturnType<typeof mainVerifier>;
export type MainVerifier = Omit<Verifier, 'fixed' | 'poll' | 'web' | 'desktop' | 'start' | 'types' | 'landed' | 'refusals' | 'onMainChecked'> & Partial<Pick<Verifier, 'fixed' | 'poll' | 'web' | 'desktop' | 'start' | 'types' | 'landed' | 'refusals' | 'onMainChecked'>>;
export async function verifyMainTick(root: string, now: Date, verifier: MainVerifier, helpers?: import('../../kit/failure-inbox/index.js').Helpers | false, signal?: AbortSignal) {
  const { gate } = verifier;
  const current = () => verifier.ready() ? gate.tip() : '';
  // First, and whatever becomes of the check of main: it takes minutes, it can end this tick, and main moves so often that its status is «stale» on
  // most ticks. A failure a gate measured on main is no less true then. On 12-23, 513 reports waited behind it for hours without a repair goal.
  await knownTests(root, now, verifier.fixed);
  await refreshMain(root, verifier, signal);
  if (signal?.aborted) return;
  const latest = current();
  const end = verifier.clock();
  if (mainStatus(root, end, latest).stale) {
    const swept = await sweep(root, end, helpers);
    watchMainStatus(root, end, latest);
    return { sweep: swept, breaches: mainStatus(root, end, latest).movedGreen ? [] : ['main_status_stale'] };
  }
  return mainRedTick(root, end, gate.pin, verifier.fixed, helpers);
}

async function knownTests(root: string, now: Date, fixed?: (key: string, pr: number) => void) {
  try { await knownTestTick(root, now, fixed); }
  catch (error) { console.error('LAND test repair will retry', error); }
  try { secondServerTick(root, now); }
  catch (error) { console.error('LAND second server will be asked again', error); }
  try { tellLostNames(root, now); }
  catch (error) { console.error('LAND the lost list of customer names was not told', error); }
}

type MainRedResult = {
  sweep: Awaited<ReturnType<typeof sweep>>; breaches?: string[];
  main_red_detect_to_repair_pr_min?: number | null; main_red_to_green_min?: number | null;
  main_red_minutes_per_day?: number; main_red_auto_repair_ratio?: number; train_slowdown_during_main_red?: number;
};

// Completed incidents plus the age of the open incident. Only daily exposure is clipped at UTC midnight.
export async function mainRedTick(root: string, now: Date, pin: (retry: boolean) => Promise<number | undefined>, fixed?: (key: string, pr: number) => void, helpers?: import('../../kit/failure-inbox/index.js').Helpers | false): Promise<MainRedResult> {
  const swept = await sweep(root, now, helpers);
  await knownTests(root, now, fixed);
  const at = now.toISOString();
  const path = historyPath(root, now);
  const file = join(root, 'land-graph', 'main-red-kpi.json');
  if (ratchetIncident(root)) await pin(false);
  const active = ratchetIncident(root);
  const samples: Sample[] = existsSync(path) ? readFileSync(path, 'utf8').trim().split('\n').filter(Boolean).map(line => JSON.parse(line)) : [];
  if (active?.redSince) samples.push(active);
  if (!samples.length) {
    writeJsonAtomic(file, { at, samples: 0, main_red_minutes_per_day: 0 });
    return { sweep: swept };
  }
  const { limits, directions, actor } = landLimits(root);
  const dir = loadPipelineCheckPolicy().sources.paths.conductor_dir!.replace('{stateRoot}', root);
  const goals = readLedger({ dir }).goals;
  const midnight = Date.parse(at.slice(0, 10));
  const rows = samples.map(s => {
    const start = Date.parse(s.redSince!);
    const end = Date.parse(s.greenAt ?? at);
    if (!Number.isFinite(start) || end < start) throw Error('Invalid main RED interval');
    const launch = goals[s.goalId ?? '']?.mainRedLaunchedAt;
    return { repair: minutes(Date.parse(s.repairAt ?? s.greenAt ?? at) - start), green: minutes(end - start),
      exposure: minutes(end - Math.max(midnight, start)), slowdown: s.slowdown ?? 0,
      launched: launch && Date.parse(launch) >= start && Date.parse(launch) <= end ? 1 : 0 };
  });
  const values = {
    main_red_detect_to_repair_pr_min: p90(rows.map(r => r.repair)),
    main_red_to_green_min: p90(rows.map(r => r.green)),
    main_red_minutes_per_day: rows.reduce((n, r) => n + r.exposure, 0),
    main_red_auto_repair_ratio: rows.reduce((n, r) => n + r.launched, 0) / rows.length,
    train_slowdown_during_main_red: rows.reduce((n, r) => n + r.slowdown, 0),
  };
  const keys = Object.keys(values) as (keyof typeof values)[];
  const breaches = keys.filter(k => {
    if (!Number.isFinite(limits[k]) || !directions[k]) throw Error('Missing LAND threshold: ' + k);
    return directions[k] === 'at_least' ? values[k]! < limits[k]! : values[k]! > limits[k]!;
  });
  const incident = active ?? samples.at(-1)!;
  const revertCandidate = incident.suspect ?? incident.incidentHead ?? incident.head;
  const previous = readJson<{ redSince?: string; breaches?: string[] }>(file);
  writeJsonAtomic(file, { at, redSince: incident.redSince, samples: rows.length, ...values, breaches, fixPr: incident.fixPr, waiver: incident.waiver, revertCandidate });
  if (breaches.length) {
    const goal = goals[incident.goalId ?? ''];
    const retry = !!active && !active.fixPr && (!goal || retryableRepair(goal.status));
    for (const kpi of breaches) {
      if (!retry && previous?.redSince === incident.redSince && previous?.breaches?.includes(kpi)) continue;
      appendJsonl(selfBreachLogPath(root, actor), {
        at, actor, kpi, value: values[kpi], target: limits[kpi], ref: incident.goalId, revertCandidate,
        result: retry ? 'intent' : 'held', lever: 'main-red-repair',
        why: retry ? 'Retry missing or terminal repair. Preserve in-flight work.' : 'Review revert candidate. Repair in progress, pinned or landed.',
      });
    }
    if (retry) await pin(true);
  }
  return { ...values, breaches, sweep: swept };
}
