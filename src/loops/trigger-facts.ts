/**
 * Facts for compound condition triggers (Cell: SCHEDULER-TO-GRAPH-RUNNER · CEO 11-25 23:5x «time AND/OR events»).
 *
 * A fact is a named, structured value read from state the system already writes — never parsed from prose:
 *   release.*        — the active release graph run (`{stateRoot}/release-graph/<v>/state.json` + `<v>-rehearsal`)
 *   res.lease.<h>.live · res.host.<h>.ready — the RES graph state (`{seatState}/RES/graph-state`)
 *   res.lease.absorb.live — the same fact for the host the registry tags role:release-absorb (HOSTS-FROM-REGISTRY-TAGS ·
 *                    a trigger names the role, never a host) · undefined when no host carries the tag
 * Time expressions («release.cutAt - 2h») resolve against these facts, so a trigger follows the release schedule
 * instead of a hard-coded wall clock. The live rail probe persists the start of an outage; a missing source = the fact is undefined (never guessed).
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import type { Landing } from './rail-landing.js';
import { withFileLockSync } from '../storage/file-lock.js';
import { dirname, join } from 'node:path';

export type Facts = Record<string, string | number | boolean | null | undefined>;

function readJson(path: string): unknown { try { return JSON.parse(readFileSync(path, 'utf8')); } catch { return undefined; } }

interface RunState {
  version?: string; kind?: string; done?: boolean;
  clock?: { rehearsalAt?: string; cutAt?: string; publishAt?: string };
  hardStop?: { at?: string; reason?: string } | null;
  steps?: Record<string, { status?: string; actualAt?: string; startedAt?: string }>;
}

/** Keep a release «active» this long after publishAt (late publish + restore window). */
export const ACTIVE_TAIL_MIN = 6 * 60;

/** The release the facts describe: the earliest non-rehearsal run whose publishAt + tail is still ahead. */
export function activeRelease(stateRoot: string, now: Date, graphVersion?: string | null): { version: string; state: RunState } | null {
  const dir = join(stateRoot, 'release-graph');
  if (!existsSync(dir)) return null;
  const runs = readdirSync(dir).filter(v => /^\d+\.\d+\.\d+$/.test(v))
    .map(v => ({ version: v, state: readJson(join(dir, v, 'state.json')) as RunState | undefined }))
    .filter((r): r is { version: string; state: RunState } => !!r.state?.clock?.cutAt && !!r.state.clock.publishAt && r.state.kind !== 'rehearsal')
    .filter(r => Date.parse(r.state.clock!.publishAt!) + ACTIVE_TAIL_MIN * 60_000 > now.getTime())
    .sort((a, b) => Date.parse(a.state.clock!.cutAt!) - Date.parse(b.state.clock!.cutAt!));
  // kit/release-target (DUPLICATION-MAP §1-11 · the 0.3.37-vs-0.3.38 night): the release in play is release.graph.version
  // (ops-dashboard/current-version.ts — the canonical resolver) when that run is here and active; «earliest run» is only the
  // fallback when the graph target is unset or has no active run.
  const target = graphVersion === undefined ? readGraphTarget() : graphVersion;
  return (target ? runs.find(r => r.version === target) : undefined) ?? runs[0] ?? null;
}
const readGraphTarget = (): string | null => {
  try { return (require('../ops-dashboard/current-version.js') as typeof import('../ops-dashboard/current-version.js')).readReleaseGraphVersion() ?? null; } catch { return null; }
};

function rehearsalState(dir: string, version: string, scheduledAt?: string): string {
  const st = readJson(join(dir, `${version}-rehearsal`, 'state.json')) as RunState | undefined;
  if (!st) return scheduledAt ? 'scheduled' : 'none';
  if (st.hardStop) return 'failed';
  if (st.done) return 'passed';
  return Object.values(st.steps ?? {}).some(s => s.status && s.status !== 'pending') ? 'started' : 'scheduled';
}

/** Independent schedule evidence: never substitute another version's graph run. */
export function absentCutScheduleFacts(stateRoot: string, now: Date): Facts {
  if (!existsSync(join(stateRoot, 'release', 'features.sqlite'))) return {};
  const { dueReleaseCutEvents, hasReleaseRunForEvent } = require('../release-loop/release-schedule.js') as typeof import('../release-loop/release-schedule.js');
  const due = dueReleaseCutEvents(now.toISOString(), stateRoot)
    .filter(event => !existsSync(join(stateRoot, 'release-graph', event.version, 'state.json'))
      && !hasReleaseRunForEvent(stateRoot, event.id))
    .sort((a, b) => Date.parse(a.cutAt) - Date.parse(b.cutAt))[0];
  return due ? { 'release.absentCut.version': due.version, 'release.absentCut.cutAt': due.cutAt } : {};
}

export function releaseFacts(stateRoot: string, now: Date): Facts {
  const run = activeRelease(stateRoot, now);
  if (!run) return { 'release.version': null, 'release.graph.state': 'idle' };
  const { state, version } = run;
  const publish = state.steps?.publish;
  const published = publish?.status === 'done' || !!publish?.actualAt;
  const rehearsal = rehearsalState(join(stateRoot, 'release-graph'), version, state.clock?.rehearsalAt);
  const cutStarted = Object.entries(state.steps ?? {}).some(([, s]) => s.status && s.status !== 'pending');
  const graphState = published ? 'published' : state.hardStop ? 'aborted' : cutStarted ? 'cut' : `rehearsal-${rehearsal}`;
  return {
    'release.version': version,
    'release.rehearsalAt': state.clock?.rehearsalAt ?? null,
    'release.cutAt': state.clock?.cutAt ?? null,
    'release.publishAt': state.clock?.publishAt ?? null,
    'release.published': published,
    'release.publishedAt': publish?.actualAt ?? (published ? publish?.startedAt ?? null : null),
    'release.aborted': !!state.hardStop,
    'release.abortedAt': state.hardStop?.at ?? null,
    'release.rehearsal': rehearsal,
    'release.graph.state': graphState,
    'release.updateAll': state.steps?.['update-all']?.status ?? 'pending',
  };
}

export function resFacts(resRoot: string, now: Date): Facts {
  const out: Facts = {};
  const leases = (readJson(join(resRoot, 'leases.json')) as Array<{ host: string; state: string; endsAt?: string }> | undefined) ?? [];
  for (const l of leases) {
    const live = (l.state === 'active' || l.state === 'requested') && (!l.endsAt || Date.parse(l.endsAt) > now.getTime());
    if (live || out[`res.lease.${l.host}.live`] === undefined) out[`res.lease.${l.host}.live`] = live || out[`res.lease.${l.host}.live`] === true;
  }
  const ready = (readJson(join(resRoot, 'ready.json')) as Record<string, { state: string }> | undefined) ?? {};
  for (const [h, r] of Object.entries(ready)) out[`res.host.${h}.ready`] = r.state === 'ready';
  return out;
}

/**
 * RAIL-ON-CONDITION-TRIGGER: the rail's own condition facts. «main ahead» = the commit main points at differs from the commit
 * the rail last installed; the time condition rides `rail.lastAt` («rail.lastAt + 60m») like any other fact time.
 * Landing already verified the commit (receipt ⊕ focused set), so the rail asks no second gate — an unknown side is
 * `undefined` (never guessed ahead), which keeps the trigger closed.
 */
export interface RailFactInputs { landing?: Landing; installedSha?: string | null; mainSha?: string | null; lastRailAt?: string | null }
export function railFacts(i: RailFactInputs, now = new Date(), root?: string): Facts {
  const inst = i.installedSha?.trim().toLowerCase() || null;
  const main = i.mainSha?.trim().toLowerCase() || null;
  const known = !!inst && !!main;
  const same = known && (main!.startsWith(inst!) || inst!.startsWith(main!)); // installed may be a short (7+) sha
  return {
    'rail.factsUnknown': !!inst && !main,
    ...(known && i.landing ? (require('./rail-landing.js') as typeof import('./rail-landing.js')).landingFacts(i.landing, now, root, i.lastRailAt) : {}),
    'rail.installedSha': inst,
    'rail.mainSha': main,
    'rail.mainAhead': known ? !same : undefined,
    'rail.lastAt': i.lastRailAt && !Number.isNaN(Date.parse(i.lastRailAt)) ? i.lastRailAt : null,
  };
}

/** Live rail inputs: installed commit + time from the current install, main from the canonical bare repo next to seat-state. Unreadable → unknown side. */
export function liveRailInputs(seatState: string, info = (require('../version/install-info.js') as typeof import('../version/install-info.js')).currentInstallInfo(), stateRoot?: string, now?: Date): RailFactInputs {
  const { askedCommit, inspectLanding, mainHead } = require('./rail-landing.js') as typeof import('./rail-landing.js');
  const out: RailFactInputs = { installedSha: info.commit, lastRailAt: info.installedAt };
  try {
    const repo = join(dirname(seatState), 'repo.git');
    out.mainSha = mainHead(repo);
    if (info.commit && out.mainSha && !out.mainSha.startsWith(info.commit)) out.landing = inspectLanding(repo, info.commit, (stateRoot && askedCommit(stateRoot, repo, info.commit, out.mainSha, now)) || out.mainSha);
  } catch { /* unknown */ }
  return out;
}

/** Keep the first failed observation across registry restarts. Recovery re-arms the clock. */
export function railUnknownDueAt(root: string, unknown: boolean, now: Date): string | undefined {
  const path = join(root, 'loops/rail-facts-unknown.json');
  if (!unknown && !existsSync(path)) return;
  mkdirSync(dirname(path), { recursive: true });
  return withFileLockSync(path + '.lock', () => {
    if (!unknown) {
      rmSync(path, { force: true });
      return;
    }
    const saved = readJson(path);
    const since = typeof saved === 'number' && saved > 0 && saved <= +now ? saved : +now;
    if (since !== saved) writeFileSync(path, JSON.stringify(since));
    const { landingPolicy } = require('./rail-landing-policy.js') as typeof import('./rail-landing-policy.js');
    return new Date(since + landingPolicy().facts_unknown_min * 60_000).toISOString();
  });
}

export function liveFacts(stateRoot: string, seatState: string, now: Date, rail: RailFactInputs = liveRailInputs(seatState, undefined, stateRoot, now), absorbHost: () => string | null = registryAbsorbHost): Facts {
  const res = resFacts(join(seatState, 'RES', 'graph-state'), now);
  let measured: Facts;
  try { measured = railFacts(rail, now, stateRoot); }
  catch { measured = {}; } // An unreadable landing ledger must not disable unrelated release and lease clocks.
  try { measured['rail.unknownDueAt'] = railUnknownDueAt(stateRoot, !!measured['rail.factsUnknown'], now); }
  catch { /* A clock storage fault must not discard measured facts. */ }
  return { ...releaseFacts(stateRoot, now), ...absentCutScheduleFacts(stateRoot, now), ...res, ...roleLeaseFacts(res, absorbHost()), ...measured };
}

/** Pure: `res.lease.absorb.live` = the per-host lease fact of the registry's absorb host — undefined when no host carries the tag
 *  or it has no lease row (unknown keeps a condition closed, exactly like the per-host fact). */
export function roleLeaseFacts(res: Facts, absorbHost: string | null): Facts {
  return { 'res.lease.absorb.live': absorbHost ? res[`res.lease.${absorbHost}.live`] : undefined };
}

function registryAbsorbHost(): string | null {
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const rt = require('../res-graphs/release-traffic.js') as typeof import('../res-graphs/release-traffic.js');
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const rf = require('../kit/resource-facts/index.js') as typeof import('../kit/resource-facts/index.js');
    return rt.trafficHostsFromRegistry(rf.resourceFacts()).absorb;
  } catch { return null; }
}

/**
 * «release.cutAt - 2h» · «release.publishAt + 30m» · an ISO time. Returns ms, or null when the fact is missing.
 * Throws on a malformed expression (refused at register time).
 */
export function parseTimeExpr(expr: string): { fact: string | null; iso: string | null; offsetMs: number } {
  const t = expr.trim();
  if (!Number.isNaN(Date.parse(t)) && /^\d{4}-/.test(t)) return { fact: null, iso: t, offsetMs: 0 };
  const m = /^([a-zA-Z][\w.-]*)\s*(?:([+-])\s*(\d+)\s*(m|h|min)?)?$/.exec(t);
  if (!m) throw new Error(`time expression «${expr}» must be <fact> [+|- N(m|h)] or an ISO time`);
  const n = m[3] ? Number(m[3]) * (m[4] === 'h' ? 3_600_000 : 60_000) : 0;
  return { fact: m[1]!, iso: null, offsetMs: m[2] === '-' ? -n : n };
}

export function resolveTime(expr: string, facts: Facts): number | null {
  const p = parseTimeExpr(expr);
  if (p.iso) return Date.parse(p.iso);
  const v = facts[p.fact!];
  if (typeof v !== 'string' || Number.isNaN(Date.parse(v))) return null;
  return Date.parse(v) + p.offsetMs;
}
