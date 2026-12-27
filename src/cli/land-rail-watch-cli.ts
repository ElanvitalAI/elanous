/**
 * `eln land rail-watch` — post-rail regression watch (src/land-graph/rail-watch.ts). The trigger graph
 * graphs/triggers/rail-watch.yaml runs it every 10 min; it watches intake age every tick and probes one queued PR per rail.
 * Read-only toward GitHub and git (one `git log` on the HQ clone): it never reverts a PR — the card carries the revert command.
 * RAIL-WATCH-ROLLBACK: a confirmed regression of a RAIL install rolls the installed build back (graphs/policies/rail-watch.yaml).
 */
import type { Command } from 'commander';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { effectiveInstanceRoot } from '../instance/resolve.js';
import { liveGhGovernorPolicy } from '../kit/gh-governor/index.js';
import { landTrainQueuePath } from '../land-graph/train/queue.js';
import { tickRailStallIncident } from '../land-graph/train/rail-stall-incident.js';
import { liveIncidentIo, msgStoreMail } from '../kit/incident/live.js';
import { configuredLandRepo } from '../land-graph/land-repo.js';
import { landingOwner } from '../org/land-authority.js';
import { installJsonCommit, parseSuspects, SMOKES, tickRailWatch, type RailWatchDeps, type RailWatchRollbackPolicy, type SmokeResult } from '../land-graph/rail-watch.js';
import { defaultInstallRoot, readInstallRecord, rollbackDevInstall } from './self-update.js';
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { resolveLandRepo } from './land-graph-cli.js';
import { spawnElanousSync } from '../instance/spawn-elanous.js';
import { opsNumber } from '../kit/ops-values/reader.js';
import { liveRailIo } from '../kit/stage-ledger/rail-live.js';
import { openRequest, closeRequest, projectRail, readRailRows, type RailIo } from '../kit/stage-ledger/rail.js';
import { readDesiredRecord, DESIRED_FILENAME, RAIL_LOCK_FILENAME } from '../kit/stage-ledger/rail-desired.js';
import { homedir } from 'node:os';
import { ELS_WAVE_DOOR } from '../els/update-all-door.js';
import { installedVersions } from '../worker/fleet-placement-version.js';
import { scheduledRunsSwitchedOn } from '../loops/scheduled-runs-root.js';

/** Probe the selected build through the universe-aware launcher, with the operator smoke budget. */
export function runSmokesWith(bin: string, timeoutMs = opsNumber('rail-watch.yaml#rollback.smoke_timeout_ms'), ids?: readonly string[], busy: () => boolean = () => false): SmokeResult[] {
  return SMOKES.filter(s => !ids || ids.includes(s.id)).map(s => {
    if (busy()) return { id: s.id, ok: false, detail: 'rail-busy' };
    const started = performance.now();
    const out = spawnElanousSync(s.argv, { bin, encoding: 'utf8', timeout: timeoutMs, env: { ...process.env, NO_COLOR: '1' } });
    const elapsedMs = Math.round(performance.now() - started);
    const ok = out.status === 0;
    const timedOut = (out.error as NodeJS.ErrnoException | undefined)?.code === 'ETIMEDOUT';
    const tail = `${out.stderr ?? ''}\n${out.stdout ?? ''}`.trim().split('\n').filter(Boolean).slice(-2).join(' ⏎ ');
    const code = timedOut ? `timeout (${Math.round(timeoutMs / 1000)} s)` : out.status !== null ? String(out.status) : `signal ${out.signal ?? '?'}`;
    return { id: s.id, ok, elapsedMs, detail: ok ? 'exit 0' : `exit ${code} · ${tail.slice(0, 200)}` };
  });
}

/** SCHEDULED-TOOLS-FOUND: the tools a scheduled run calls by name, looked up on the PATH that run started with (graphs/triggers/recipes.yaml
 *  hands it over: this CLI widens its own). A tool this host has on no path is not a fault of the build. Started by hand = not measured. */
export function scheduledToolsSmoke(env: NodeJS.ProcessEnv = process.env, path = join(import.meta.dir, '../../graphs/policies/rail-watch.yaml')): SmokeResult[] {
  const scheduled = env.ELANOUS_SCHEDULED_PATH;
  if (!scheduled) return [];
  const id = 'scheduled-tools';
  try {
    const { parse } = require('yaml') as typeof import('yaml');
    const tools = (parse(readFileSync(path, 'utf8')) as { scheduled_tools: string[] }).scheduled_tools;
    const missing = tools.filter(t => !Bun.which(t, { PATH: scheduled }) && Bun.which(t, { PATH: env.PATH ?? '' }));
    return [{ id, ok: !missing.length, ...(missing.length ? { failure: 'missing-tools' as const } : {}), detail: missing.length ? `scheduled runs do not find ${missing.join(', ')} by name (PATH=${scheduled.slice(0, 160)})` : 'found' }];
  } catch (e) { return [{ id, ok: false, detail: `policy unreadable: ${String(e).slice(0, 120)}` }]; }
}

/** CLI of the installed build (<install root>/current/node_modules/elanous/bin/elanous.mjs). */
export const installedBin = (root = defaultInstallRoot()): string => join(root, 'current', 'node_modules', 'elanous', 'bin', 'elanous.mjs');

/** graphs/policies/rail-watch.yaml `rollback:` — unreadable or malformed = no rollback (card only), never a guess. */
export function loadRailWatchRollbackPolicy(path = join(import.meta.dir, '../../graphs/policies/rail-watch.yaml')): RailWatchRollbackPolicy | undefined {
  try {
    const { parse } = require('yaml') as typeof import('yaml');
    const r = ((parse(readFileSync(path, 'utf8')) ?? {}) as { rollback?: Record<string, unknown> }).rollback ?? {};
    const n = (k: string): number => { const v = r[k]; if (typeof v !== 'number' || !Number.isFinite(v) || v < 0) throw new Error(k); return v; };
    if (typeof r.enabled !== 'boolean' || typeof r.rail_source_pattern !== 'string' || !r.rail_source_pattern) return undefined;
    new RegExp(r.rail_source_pattern);
    return { enabled: r.enabled, auto: opsNumber('rail-watch.yaml#rollback.auto') === 1, confirmReads: n('confirm_reads'), maxPerDay: n('max_per_day'), cooldownMin: n('cooldown_min'), verifyMin: n('verify_min'), railSourcePattern: r.rail_source_pattern, timeoutBackoffMin: opsNumber('rail-watch.yaml#rollback.timeout_backoff_min'),
      cardOnly: opsNumber('rail-watch.yaml#rollback.scheduled_tools') === 1 ? [] : ['scheduled-tools'] };
  } catch { return undefined; }
}

const installSourceOf = (root: string): string | null => {
  try { const p = join(root, 'install.json'); if (!existsSync(p)) return null; const v = (JSON.parse(readFileSync(p, 'utf8')) as { source?: unknown }).source; return typeof v === 'string' ? v : null; } catch { return null; }
};

/** Rail activity is a veto, including verification smokes. Never consume a baseline while busy. A request whose process died never gets an
 *  end row: 73 of them, the oldest from 11-30, kept this veto on for 12 hours (12-22), so an open one counts only while it can still run.
 *  The wave that moves tabs after every install is no install and runs up to an hour: it kept the watch off for 28 of 35 ticks (12-24).
 *  Should it bring a host up to date, the tick sees that the installed build is another one and judges nothing. */
export function railWatchBusy(stateRoot: string, now = new Date()): boolean {
  const since = now.getTime() - opsNumber('rail-watch.yaml#rollback.open_max_min', stateRoot) * 60_000; // not-policy: unit conversion
  return existsSync(join(stateRoot, 'rail', RAIL_LOCK_FILENAME)) ||
    projectRail(readRailRows(stateRoot)).entries.some(r => r.outcome === 'open' && r.door !== ELS_WAVE_DOOR && !(Date.parse(r.requestedAt) < since));
}

export function previousSmokeBin(root: string): string | null {
  const prev = readInstallRecord(root)?.previous;
  if (!prev || !/^versions\/[A-Za-z0-9][A-Za-z0-9._-]*$/.test(prev) || prev.includes('..')) return null;
  const bin = join(root, prev, 'node_modules', 'elanous', 'bin', 'elanous.mjs');
  return existsSync(bin) ? bin : null;
}

/** Can the build `sha` run the scheduled graphs? It must still be here and read today's ledgers: a build that cannot read them is never used. */
export function previousTakesRuns(root: string, sha: string, probe: (bin: string) => SmokeResult[]): { from: string; root: string; why?: string } {
  const from = realpathSync(join(root, 'current', 'node_modules', 'elanous'));
  const previous = installedVersions(root, [sha], [])?.good;
  if (!previous) return { from, root: from, why: 'it is no longer installed' };
  const bad = probe(join(previous.root, 'bin', 'elanous.mjs')).find(s => !s.ok);
  return { from, root: previous.root, ...(bad ? { why: `${bad.id}: ${bad.detail}` } : {}) };
}

/** Write the request before touching the installation; DESIRED remains pinned for the rail owner. */
export function railWatchRollback(io: RailIo, rollback: NonNullable<RailWatchDeps['rollback']>, from: string | null): ReturnType<NonNullable<RailWatchDeps['rollback']>> {
  const desired = readDesiredRecord(join(io.stateRoot, 'rail', DESIRED_FILENAME))?.sha ?? 'unreadable';
  const input = { kind: 'rollback', door: 'rail-watch', actor: { actor: 'rail-watch', basis: 'confirmed smoke regression' },
    why: `Smoke regression on ${from}; DESIRED=${desired}`, target: from };
  const req = openRequest(io, input);
  if (!req.ok) return { ok: false, reason: req.reason };
  const ref = { id: req.id, kind: input.kind, door: input.door, actor: input.actor.actor };
  try {
    const r = rollback();
    const detail = r.ok ? `DESIRED mismatch: desired=${desired}; installed=${r.to}; from=${from}` : r.reason;
    closeRequest(io, ref, { rc: r.ok ? 0 : 1, detail, target: r.ok ? r.to : from });
    return r;
  } catch (e) {
    closeRequest(io, ref, { rc: 1, detail: String(e) });
    throw e;
  }
}

export function defaultRailWatchDeps(over: Partial<RailWatchDeps> = {}): RailWatchDeps {
  const defaultRoot = join(homedir(), 'elanous-hq', 'repo.git');
  const repo = resolveLandRepo({ defaultRoot });
  const train = resolveLandRepo({ cfgRepo: configuredLandRepo(), defaultRoot });
  const policy = liveGhGovernorPolicy();
  const stateRoot = over.stateRoot ?? effectiveInstanceRoot();
  const owner = landingOwner();
  return {
    now: () => new Date(),
    stateRoot,
    landingStall: now => {
      const io = liveIncidentIo(stateRoot, msgStoreMail('rail-watch'));
      if (!io) throw new Error('Landing stall incident policy unavailable');
      tickRailStallIncident(stateRoot, now, io);
    },
    ...(policy && train.root ? { intake: { target: { slug: train.slug, cwd: train.root }, policy, owner, queue: landTrainQueuePath(stateRoot) } } : {}),
    installedSha: () => installJsonCommit(defaultInstallRoot()),
    // The installed build's own CLI (the commit install.json names), not this module's tree.
    runSmokes: () => [...runSmokesWith(installedBin(), undefined, undefined, () => railWatchBusy(stateRoot)), ...scheduledToolsSmoke()],
    runPreviousSmokes: ids => { const bin = previousSmokeBin(defaultInstallRoot()); return bin ? runSmokesWith(bin, undefined, ids, () => railWatchBusy(stateRoot)) : []; },
    railBusy: () => railWatchBusy(stateRoot),
    scheduledRuns: { on: scheduledRunsSwitchedOn(stateRoot), take: sha => previousTakesRuns(defaultInstallRoot(), sha, bin => runSmokesWith(bin, undefined, ['version', 'loop-trigger-list'])) },
    landedBetween(from, to) {
      if (!repo.root) return null;
      spawnSync('git', ['-C', repo.root, 'fetch', '-q', 'origin', 'main'], { timeout: 60_000 }); // Source: one fetch so both rail commits are known.
      const out = spawnSync('git', ['-C', repo.root, 'log', '--first-parent', '--format=%H%x09%s', `${from}..${to}`], { encoding: 'utf8', timeout: 30_000 });
      return out.status === 0 ? parseSuspects(out.stdout ?? '') : null;
    },
    post(to, body) {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const { openMsgStore } = require('../msg/msg-store.js') as typeof import('../msg/msg-store.js');
      const store = openMsgStore();
      try { store.post({ from: 'rail-watch', to, kind: 'info', body } as Parameters<typeof store.post>[0]); } finally { store.close(); }
    },
    recipients: [...new Set([owner, 'OP'])],
    ...(() => { const p = loadRailWatchRollbackPolicy(); return p ? { rollbackPolicy: p } : {}; })(),
    installSource: () => installSourceOf(defaultInstallRoot()),
    rollback: () => {
      const { io, errors } = liveRailIo({ stateRoot });
      if (!io) return { ok: false, reason: errors.join('; ') };
      return railWatchRollback(io, () => { const r = rollbackDevInstall(); return r.ok ? { ok: true, to: r.record.commit ?? null } : r; }, installJsonCommit(defaultInstallRoot()));
    },
    ...over,
  };
}

export function registerRailWatch(land: Command, deps: () => RailWatchDeps = defaultRailWatchDeps,
  pregate = async () => {
    const { liveHost } = await import('../kit/stage-ledger/rail-live.js');
    const { hqPregateTarget } = await import('../kit/pregate-runtime/install.js');
    return hqPregateTarget(liveHost());
  }): void {
  land.command('rail-watch').description('Post-rail regression watch: smoke the installed build once per rail · confirmed regression of a rail install → roll back to the previous build ⊕ Rx · card suspects + revert commands')
    .option('--json').action(async (o: { json?: boolean }) => {
      try {
        const d = deps();
        const result = tickRailWatch(d);
        const target = await pregate();
        const check = target && (await import('../kit/pregate-runtime/watch.js')).watchPregate(target, d.stateRoot, d.installedSha());
        const r = { ...result, ...(check ? { pregate: check } : {}) };
        if (check && !check.ok) {
          if (!o.json) console.error(check.issue);
          process.exitCode = 1;
        }
        console.log(o.json ? JSON.stringify(r) : `rail-watch · ${r.status} · ${r.prev?.slice(0, 12) ?? '—'} → ${r.sha?.slice(0, 12) ?? '?'}${r.regressed ? ` · regressed ${r.regressed.join(',')} · suspects ${(r.suspects ?? []).map(s => `#${s.pr}`).join(' ') || '—'}` : ''}`);
        if (r.status === 'unknown-sha') process.exitCode = 1;
      } catch (e) { console.error(`rail-watch: ${e instanceof Error ? e.message : String(e)}`); process.exitCode = 1; }
    });
}
