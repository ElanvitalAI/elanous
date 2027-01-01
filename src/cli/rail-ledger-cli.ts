// RAIL-ACTOR-LEDGER — the rail stage ledger's CLI (kit/stage-ledger/rail on the shared stage-ledger kit · rail.yaml).
//   rail ledger [--host <h>] [--json] [--limit <n>] — the projection (who · why · what · rc) ⊕ rail.yaml's KPIs
//   rail run -- <command…>                         — the rail door for a wrapper script: request row (actor from env)
//                                                  → the command (stdio inherited) → result row (rc) · exit = the command's rc
import { partialHostsVerdict } from '../kit/stage-ledger/partial-hosts-verdict.js';
import { hqInstalled, RAIL_PARTIAL_RC } from '../kit/stage-ledger/rail.js';
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { hostname } from 'node:os';
import { dirname, join } from 'node:path';
import type { Command } from 'commander';
import {
  acquireRailLock,
  DESIRED_FILENAME,
  DESIRED_PREV_FILENAME,
  isValidCommitSha,
  normalizeCommitSha,
  pinDesiredSha,
  readDesiredRecord,
  rollbackDesiredSha,
} from '../kit/stage-ledger/rail-desired.js';
import type { HostInstallCall } from '../kit/stage-ledger/rail-desired.js';
import type { RailInstallOutcome } from '../kit/stage-ledger/rail-world-install.js';
import type { ResourceFacts } from '../kit/resource-facts/types.js';
import type { RailEnv, RailSeams } from '../kit/stage-ledger/rail-live.js';
import { hostsByTag } from '../kit/resource-facts/route.js';
import { spotRoomTold } from '../kit/resource-facts/spot-room.js';
import { tryHostTagSchema } from '../kit/resource-facts/host-tags.js';
import { checkIncidentFreeze } from '../ops/incident-mode.js';

/** Compare the merge commit to the active install record, which may name an abbreviated SHA. */
export function installedRepairCommit(repo: string, mergeSha: string, installedSha: string | null): boolean {
  if (!isValidCommitSha(mergeSha) || !installedSha || !/^[a-f0-9]{7,40}$/iu.test(installedSha)) return false;
  const { runGitCommand } = require('../git-fs/runner.js') as typeof import('../git-fs/runner.js');
  if (runGitCommand(repo, ['cat-file', '-e', `${installedSha}^{commit}`]).status !== 0)
    runGitCommand(repo, ['fetch', 'origin', installedSha.length === 40 ? installedSha : 'main'], { timeout: 60_000 });
  return runGitCommand(repo, ['merge-base', '--is-ancestor', normalizeCommitSha(mergeSha), installedSha.toLowerCase()]).status === 0;
}

interface RailLanding {
  readonly title?: unknown;
  readonly labels?: unknown;
  readonly body?: unknown;
  readonly baseRefName?: unknown;
  readonly mergedAt?: unknown;
  readonly mergeCommit?: unknown;
}

/** Called on an authoritative post-merge receipt, including when GitHub merged after a nonzero exit. */
export async function pullRailForLanding(pr: number, receipt: RailLanding, cwd: string, deps: {
  stateRoot?: string;
  emit?: (args: readonly string[]) => boolean;
  launch?: (args: readonly string[]) => Promise<void>;
} = {}): Promise<boolean> {
  const sha = (receipt.mergeCommit as { oid?: unknown } | null)?.oid;
  if (receipt.baseRefName !== 'main' || typeof receipt.mergedAt !== 'string' ||
      !Number.isFinite(Date.parse(receipt.mergedAt)) || typeof sha !== 'string' || !isValidCommitSha(sha)) return false;
  const title = typeof receipt.title === 'string' ? receipt.title : '';
  const labels = Array.isArray(receipt.labels) ? receipt.labels.flatMap(label =>
    typeof label?.name === 'string' ? [label.name as string] : []) : [];
  const { effectiveInstanceRoot } = await import('../instance/resolve.js');
  const { ratchetIncident } = await import('../land-graph/train/main-red-state.js');
  const root = deps.stateRoot ?? effectiveInstanceRoot();
  if (ratchetIncident(root)?.fixPr === pr) {
    const { rememberRailRequest, deliverRailRequests } = await import('./rail-landing-pending.js');
    rememberRailRequest(root, pr, sha);
    await deliverRailRequests(root, async (number, merge) => {
      await requestLandingRail(number, merge, cwd, `main ratchet repair #${number}`, deps);
    });
    return true;
  }
  const { landingPolicy } = await import('../loops/rail-landing-policy.js');
  const mark = landingPolicy(deps.stateRoot).ceo_urgent_mark.toLowerCase();
  if (!mark || !(labels.some(label => label.toLowerCase() === mark) || title.toLowerCase().includes('[' + mark + ']'))) return false;
  return requestLandingRail(pr, sha, cwd, `CEO urgent #${pr}`, deps);
}

export async function requestLandingRail(pr: number, sha: string, cwd: string, why: string,
  deps: { stateRoot?: string; emit?: (args: readonly string[]) => boolean; launch?: (args: readonly string[]) => Promise<void> } = {}): Promise<boolean> {
  if (!isValidCommitSha(sha)) return false;
  const mergeSha = normalizeCommitSha(sha);
  // Bind the exception to an authoritative merge before waking the graph. An event
  // supplied to the general trigger CLI is never sufficient to authorize a pin.
  const root = deps.stateRoot ?? (await import('../instance/resolve.js')).effectiveInstanceRoot();
  const { decisions } = await import('../loops/rail-landing.js');
  const { appendJsonl } = await import('../kit/homeostasis/ledger.js');
  const ledger = decisions(root);
  let existing = '';
  try { existing = readFileSync(ledger, 'utf8'); }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
  const recorded = existing.split('\n').some(line => {
    try { const row = JSON.parse(line); return row.urgentMerge === mergeSha && row.pr === pr && row.why === why; }
    catch { return false; }
  });
  if (!recorded) appendJsonl(ledger, { at: new Date().toISOString(), urgentMerge: mergeSha, pr, why });
  const args = ['loop', 'trigger', 'emit', 'rail.now', '--data', 'actor=pr.land', `pr=${pr}`, `mergeSha=${mergeSha}`, `urgent_sha=${mergeSha}`, `why=${why}`, '--json'];
  const matchedLiveTrigger = deps.emit ? deps.emit(args) : await emitLandingRail(args, cwd);
  if (!matchedLiveTrigger) {
    // The regular rail can still be owned by the legacy schedule. Launch the same graph's on-demand
    // door without registering another schedule or waiting for the graph's cutover.
    const { findGraphFile } = await import('../graph-runner/graph-file-lookup.js');
    const file = findGraphFile('rail');
    if (!file) throw new Error('rail graph definition unavailable');
    const argv = ['graph', 'run', file, '--launch-key', `rail-landing:${mergeSha}`,
      '--input', JSON.stringify({ why, actor: 'pr.land', mergeSha, urgent_sha: mergeSha })];
    if (deps.launch) await deps.launch(argv);
    else {
      const { spawnElanous } = await import('../instance/spawn-elanous.js');
      const child = spawnElanous(argv, { cwd, detached: true, stdio: 'ignore' });
      await new Promise<void>((resolve, reject) => {
        child.once('error', reject);
        child.once('spawn', () => { child.unref(); resolve(); });
      });
    }
  }
  return true;
}

async function emitLandingRail(args: readonly string[], cwd: string): Promise<boolean> {
  const { effectiveInstanceRoot } = await import('../instance/resolve.js');
  const { spawnElanousSync } = await import('../instance/spawn-elanous.js');
  const { triggerRegistryPath } = await import('../loops/trigger-ledger-read.js');
  const { Database } = await import('bun:sqlite');
  const stateDir = effectiveInstanceRoot();
  const result = spawnElanousSync(args, { cwd, stateDir, encoding: 'utf8' });
  if (result.status !== 0) throw new Error(String(result.stderr || result.error || 'rail trigger emit failed').trim());
  const emitted = JSON.parse(String(result.stdout)) as { ticked?: string[] };
  if (!emitted.ticked?.includes('rail')) return false;
  const db = new Database(triggerRegistryPath(stateDir), { readonly: true });
  try {
    return db.query("SELECT 1 FROM graph_trigger_registry WHERE graph_id = 'rail' AND stage = 'live'").get() !== null;
  } finally { db.close(); }
}

const RESTART_HQ_SCRIPT = `
set -eu
if command -v launchctl >/dev/null 2>&1; then
  launchctl kickstart -k "gui/$(id -u)/dev.elanous.els"
elif systemctl --user cat dev.elanous.els.service >/dev/null 2>&1; then
  systemctl --user restart dev.elanous.els.service
else
  exit 0
fi
eln side refresh >&2 || true
eln --version | awk '{print $3}'
hostname
`;

export async function restartHQAfterInstall(root: string, host: string, localHost: string, sha: string): Promise<void> {
  const remote = host !== localHost;
  if (!/^[A-Za-z0-9._-]+$/.test(host)) throw new Error('invalid HQ host');
  const marker = join(root, 'ops-graphs', `els-refresh-last-${remote ? host : 'local'}.sha`);
  let previous = '';
  try { previous = readFileSync(marker, 'utf8').trim(); } catch { /* no previous restart */ }
  if (previous && sha.startsWith(previous)) return;
  const result = spawnSync(remote ? 'ssh' : 'sh', remote ? ['-o', 'ConnectTimeout=10', '-o', 'BatchMode=yes', host, 'sh', '-s'] : ['-s'], {
    input: RESTART_HQ_SCRIPT, encoding: 'utf8', timeout: 30_000, env: process.env,
  });
  if (result.status !== 0) throw new Error(`els restart ${host}: ${result.error?.message ?? result.stderr ?? result.status}`);
  const [current = '', machine = ''] = result.stdout.trim().split(/\s+/).slice(-2);
  if (current && sha.startsWith(current)) {
    mkdirSync(dirname(marker), { recursive: true });
    writeFileSync(marker, `${current}\n`);
    // The ledger's name for HQ can differ from the machine's own, so HQ is reached like another server. The rail graph restarts «local» next.
    if (remote && machine === hostname()) writeFileSync(join(root, 'ops-graphs', 'els-refresh-last-local.sha'), `${current}\n`);
  }
}

export interface RailLedgerCliDeps extends RailSeams {
  readonly pregate?: import('../kit/pregate-runtime/install.js').PregateTarget;
  readonly afterHQ?: (root: string, id: string, sha: string, over: () => boolean, got: readonly string[]) => Promise<void>;
  readonly afterInstall?: (id: string) => Promise<void>;
  readonly installProbe?: () => import('../kit/serve-upgrade-watch/index.js').InstallProbe | undefined;
  readonly readWorldFacts?: () => ResourceFacts;
  /** Other names of this computer (live: the name in its own headquarters file). */
  readonly ownNames?: readonly string[];
  readonly installHost?: (call: HostInstallCall) => Promise<RailInstallOutcome>;
  /** Who may give HQ its built web screen, in place of the policy's `screen_from`. A cloud server is refused all the same. */
  readonly screenFrom?: string | undefined;
  readonly restartHQ?: (railDir: string, sha: string) => Promise<void>;
  readonly launchOuter?: (stateRoot: string, watcher: string) => { ok: boolean; line: string };
  readonly prepareHost?: (host: string, sha: string) => Promise<RailInstallOutcome>;
  /** The release step that runs now (cut or publish), or null. */
  readonly releaseStep?: () => Promise<string | null>;
  readonly sleep?: (ms: number) => Promise<void>;
  /** RAIL-INSTALL-FAIL-NO-REASON: report an isolated host's transport failure to the guardian's stream (live = host observation). */
  readonly observeHostFailure?: (host: string, detail: string, rc: number | null) => void;
  /** RAIL-INSTALL-FAIL-NO-REASON r2: raise the «isolated host, not a transport failure» incident (live = kit/incident raise). */
  readonly raiseIncident?: (i: { key: string; owner: string; severity: string; detail: string; by: string }) => string;
  readonly railAllowed?: () => boolean;
  /** WORLD-PHASE-PRODUCER-MISSING: the world.phase snapshot the world-host gate reads (live = readWorldPhase on the state root). */
  readonly worldPhase?: () => import('../world-phase/index.js').WorldPhaseSnapshot;
  readonly out?: (line: string) => void;
  readonly err?: (line: string) => void;
  readonly env?: RailEnv;
  readonly spawn?: (argv: readonly string[], env: RailEnv) => number | null;
  readonly now?: () => Date;
  /** World facts used to evaluate eligibility for a partial rail. */
  readonly facts?: ResourceFacts;
  /** RAIL-REGULAR-DOWNGRADE: this host's installed commit (live = the install record · null = unknown → no guard). */
  readonly installedCommit?: () => string | null;
}

/** RAIL-REGULAR-DOWNGRADE: exit code of a rail that refused an older main target (install skipped · the graph's retry re-fetches main). */
export const RAIL_OLD_TARGET_RC = 3;
const RAIL_UP_TO_DATE_RC = 4;

/** RAIL-REGULAR-DOWNGRADE (P0 · 12-17 09:05Z regular2h installed a775a98d over the newer 27068ef4 → the judge bodies #47387/#47453 fell
 *  off the install): an automatic `--pin-repo` target that is a STRICT ancestor of the installed commit is an older build — refused
 *  (fail closed · no pin, no install). Unknown installed commit retains the old path; ancestry errors must propagate. Pure
 *  over the git port. An explicit `--pin <sha>` is a person's choice (rollback) and never reaches this check. */
export function olderThanInstalled(target: string, installed: string | null, isAncestor: (a: string, b: string) => boolean): boolean {
  if (!installed || !/^[a-f0-9]{7,40}$/iu.test(installed)) return false;
  const t = target.toLowerCase(); const i = installed.toLowerCase();
  if (t.startsWith(i) || i.startsWith(t)) return false;
  return isAncestor(t, i);
}

export interface RailRunOpts {
  readonly worldHosts?: boolean;
  readonly railDir?: string;
  readonly lock?: boolean;
  readonly pin?: string;
  readonly pinRepo?: string;
  readonly hosts?: string;
  readonly cell?: string;
  readonly useDesired?: boolean;
  readonly expectedSha?: string;
  readonly rollbackOnFail?: boolean;
}

export function railLedgerView(opts: { host?: string; json?: boolean; limit?: string }, deps: RailLedgerCliDeps = {}): number {
  const out = deps.out ?? ((l: string) => process.stdout.write(`${l}\n`));
  const { liveRailProjection } = require('../kit/stage-ledger/rail-live.js') as typeof import('../kit/stage-ledger/rail-live.js');
  const { loadRailPolicy, railKpis, entryLine, lastInstall, readRailRows } = require('../kit/stage-ledger/rail.js') as typeof import('../kit/stage-ledger/rail.js');
  const { policy, errors } = loadRailPolicy();
  if (!policy) { (deps.err ?? ((l: string) => process.stderr.write(`${l}\n`)))(`rail ledger: policy refused — ${errors.join(' · ')}`); return 2; }
  const filter = { host: opts.host ?? null, ...(deps.host ? { localHost: deps.host } : {}) };
  const proj = deps.stateRoot ? liveRailProjection(filter, deps.stateRoot) : liveRailProjection(filter);
  const kpis = railKpis(policy, proj, (deps.now ?? (() => new Date()))());
  const limit = Math.max(1, Number.parseInt(opts.limit ?? '20', 10) || 20);
  const { lastInterruptions, interruptionLine } = require('../kit/stage-ledger/rail-interruption.js') as typeof import('../kit/stage-ledger/rail-interruption.js');
  const { liveStateRoot } = require('../kit/stage-ledger/rail-live.js') as typeof import('../kit/stage-ledger/rail-live.js');
  const rows = readRailRows(deps.stateRoot ?? liveStateRoot());
  const interruptions = lastInterruptions(rows);
  const { lastInstallChecks } = require('../kit/stage-ledger/rail-install-checks.js') as typeof import('../kit/stage-ledger/rail-install-checks.js');
  const installChecks = lastInstallChecks(rows).slice(-limit);
  const brokenWork = proj.entries.filter(e => e.brokenWork).map(e => e.brokenWork!).slice(-limit);
  if (opts.json) {
    out(JSON.stringify({ stage: 'rail', owner: policy.owner, host: opts.host ?? null, last: proj.last, lastInstall: lastInstall(policy, proj), lastByHost: proj.lastByHost, lastByKind: proj.lastByKind, kpis, interruptions, installChecks, brokenWork, entries: proj.entries.slice(-limit) }));
    return 0;
  }
  out(`${policy.title} · 주인 ${policy.owner} · 원장 ${proj.entries.length}건${opts.host ? ` · 호스트 ${opts.host}` : ''}`);
  out(`KPI ${Object.entries(kpis).map(([k, v]) => `${k}=${v ?? '—'}`).join(' · ')}`);
  for (const e of proj.entries.slice(-limit)) out(entryLine(e));
  if (!proj.entries.length) out('(원장 비어 있음)');
  for (const r of interruptions) out(interruptionLine(r));
  for (const r of installChecks) out(`install-check ${r.install}: landing=${r.landing} clash=${r.clash} · ${[r.landingReason, r.clashReason].filter(Boolean).join(' · ')}`);
  for (const bw of brokenWork) out(`broken-work ${bw.requestId}: cut=${bw.cut ?? 'unknown'} unknown=${bw.unknown}${bw.killedHands.length ? ` hands=${bw.killedHands.join(',')}` : ''}${bw.killedJobs.length ? ` jobs=${bw.killedJobs.join(',')}` : ''}`);
  return 0;
}

/** RAIL-WRAPPER-AUTO-PIN-GREEN: the head of <stateRoot>/land-rail/main-status.json when a measurement (checkedAt) reads green, else null (fail-safe). */
export function greenMainHead(stateRoot: string): string | null {
  try {
    const status = JSON.parse(readFileSync(join(stateRoot, 'land-rail', 'main-status.json'), 'utf8')) as { status?: unknown; head?: unknown; checkedAt?: unknown };
    return status.status === 'green' && Number.isFinite(Date.parse(String(status.checkedAt))) && typeof status.head === 'string' && isValidCommitSha(status.head) ? normalizeCommitSha(status.head) : null;
  } catch { return null; }
}

/** True when `cell` names one board cell, a landing of it is in `installed`, and none of its landings is between there and `target`. */
export function cellInstalled(repo: string, cell: string, installed: string, target: string): boolean {
  if (!/^[A-Z][A-Z0-9]+(?:-[A-Z0-9]+)+$/u.test(cell)) return false;
  const landed = (range: string, ...args: string[]): boolean | null => {
    const r = spawnSync('git', ['-C', repo, 'log', '--first-parent', '--format=%s', ...args, range], { encoding: 'utf8', timeout: 10_000 });
    return r.status === 0 ? r.stdout.split('\n').some(s => Array.from(s.matchAll(/[A-Z][A-Z0-9]+(?:-[A-Z0-9]+)+/gu), m => m[0]).includes(cell)) : null;
  };
  return landed(`${installed}..${target}`) === false && landed(installed, '--fixed-strings', `--grep=${cell}`) === true;
}

export async function railLedgerRun(
  argv: readonly string[],
  deps: RailLedgerCliDeps = {},
  opts: RailRunOpts = {},
): Promise<number> {
  const err = deps.err ?? ((l: string) => process.stderr.write(`${l}\n`));
  if (opts.worldHosts ? argv.length > 0 : argv.length === 0) {
    err(opts.worldHosts ? 'rail run: --world-hosts takes no command' : 'rail run: give the command after -- (rail run -- <command…>)');
    return 2;
  }
  const env = deps.env ?? process.env;
  const { liveHost, liveOwnNames, liveRailDoor, liveStateRoot, liveRailProjection } = await import('../kit/stage-ledger/rail-live.js');
  const stateRoot = deps.stateRoot ?? liveStateRoot();
  const graphRail = env.OPS_GRAPH === 'rail';
  const urgent = graphRail && env.ELANOUS_ACTOR === 'pr.land' ? env.OPS_IN_URGENT_SHA : undefined;
  // INSTALL-ANY-TIME: a seat that asks for an install now crosses the release window like an approved landing does.
  let railPolicy: ReturnType<typeof import('../loops/rail-landing-policy.js').landingPolicy> | undefined;
  try {
    const { landingPolicy } = await import('../loops/rail-landing-policy.js');
    railPolicy = landingPolicy(stateRoot);
  } catch { /* fail closed in decidedMain when the landing policy cannot be read */ }
  const asked = graphRail && !(opts.hosts ?? env.RAIL_HOSTS ?? '').trim() && (railPolicy?.ask_now.actors.includes(env.ELANOUS_ACTOR ?? '') ?? false);
  const landingRun = (env.ELANOUS_ACTOR === 'graph:rail-on-landing/GUARDIAN' || !!urgent || asked) && !!opts.pinRepo
    && opts.pin === undefined && !opts.useDesired && env.RAIL_USE_DESIRED !== '1';
  const emergencyRepairCell = opts.cell ?? env.ELANOUS_EMERGENCY_CELL;
  const freeze = checkIncidentFreeze(
    stateRoot,
    'rail',
    emergencyRepairCell ? { emergencyRepairCell } : {},
  );
  if (freeze.frozen) {
    err(`rail run: refused — incident freeze (${freeze.incidentId ?? 'active'} · commander ${freeze.commander ?? 'OP'})`);
    return 78;
  }
  let worldInstall: { hosts: string[]; reserved: string[]; screenFrom: () => string[]; localHost: string; hqHost: string; disposable: ReadonlySet<string>; install: NonNullable<RailLedgerCliDeps['installHost']> } | undefined;
  if (opts.worldHosts) {
    const { resourceFacts } = await import('../kit/resource-facts/facts.js');
    const { loadRoomPolicy } = await import('../guardian/host-room-table.js');
    const { createRailInstallDevice, screenGivers, railLeaveOut, worldRailTargets } = await import('../kit/stage-ledger/rail-world-install.js');
    const { versionState } = await import('../worker/fleet-placement-version.js');
    const { readWorldPhase, worldPhaseRailRefusal } = await import('../world-phase/index.js');
    const localHost = deps.host ?? liveHost();
    try {
      // WORLD-PHASE-PRODUCER-MISSING: the refusal names its cause — no world.phase fact (and the producer door) or the phase
      // that forbids rail — instead of one line for both (graph:rail read «no reason given» on 59 of 60 runs since 12-02)
      const phase = deps.railAllowed ? null : (deps.worldPhase ?? (() => readWorldPhase({ root: stateRoot })))();
      // The cut and the publish take the machine for a few minutes. An install steps aside for exactly that long, by the state of the run.
      const busy = deps.releaseStep ?? (async () => (await import('../release-loop/release-graph-exec.js')).releaseStepRunning(stateRoot));
      const sleep = deps.sleep ?? ((ms: number) => new Promise<void>(done => setTimeout(done, ms))); // wait-reason: the cut or the publish holds the machine for minutes; its run state is read again every 10 s
      for (let waited = 0, step; waited < (railPolicy?.release_step_wait_min ?? 0) * 60_000 && (step = await busy()); waited += 10_000) {
        if (!waited) (deps.out ?? console.log)(`rail run: waits while the release runs ${step}`);
        await sleep(10_000); // wait-reason: same wait, bounded by release_step_wait_min
      }
      // The release cut is pinned. Only a landing validated under the pin lock below may cross this window.
      const releaseLanding = landingRun && phase?.source === 'ledger' && !phase.unreadable && (phase.phase === 'gate-window' || phase.phase === 'publish');
      const refusal = deps.railAllowed ? (deps.railAllowed() ? null : 'current world phase does not allow rail installation')
        : releaseLanding ? null : worldPhaseRailRefusal(phase!);
      if (refusal) {
        err(`rail run: refused — ${refusal}`);
        return 78;
      }
      const facts = (deps.readWorldFacts ?? resourceFacts)();
      const hosts = worldRailTargets(facts, localHost, opts.hosts ?? env.RAIL_HOSTS,
        host => err(`rail run: left out ${host} — it cannot take an install now; the other hosts go on`), railLeaveOut(deps.stateRoot),
        deps.ownNames ?? (deps.host ? [] : liveOwnNames()));
      // RAIL-HQ-NAME: the ledger names HQ «mshq», the machine calls itself something else. Asking for the machine's own name found no HQ in
      // the list, so a rail that installed HQ and missed two spots was a failure and put the old pin back (12-22 17:46).
      const hqHost = facts.hosts.find(h => h.hq)?.host ?? localHost;
      const leftOut = railLeaveOut(deps.stateRoot);
      const requested = (opts.hosts ?? env.RAIL_HOSTS)?.trim();
      const wanted = requested && requested !== 'all' ? new Set(requested.split(/\s+/u)) : undefined;
      const reserved = [...new Set(facts.hosts.filter(h => h.source !== 'default' && h.health === 'reserved' && (!h.paid || h.paidApproved === true) && !h.hq && !hosts.includes(h.host) && !leftOut.includes(h.host) && /^[A-Za-z0-9][A-Za-z0-9._-]{0,62}$/u.test(h.host) && !h.host.includes('..') && (!wanted || wanted.has(h.host))).map(h => h.host))];
      worldInstall = { hosts, reserved, screenFrom: () => screenGivers(facts.hosts.filter(h => hosts.includes(h.host)), deps.screenFrom), localHost, hqHost, disposable: new Set(facts.hosts.filter(h => h.preemptible).map(h => h.host)), install: deps.installHost ?? createRailInstallDevice(localHost, opts.pinRepo, undefined, { proven: () => versionState(stateRoot).good, room: host => spotRoomTold(facts.hosts.find(h => h.host === host), loadRoomPolicy(stateRoot).classes.spot.act_gb) }) };
    } catch (error) {
      err(`rail run: ${error instanceof Error ? error.message : String(error)}`);
      return 2;
    }
  }
  const canary = await import('../worker/fleet-canary-ledger.js');
  const launchTimeout = (await import('../kit/fleet-conductor/graph-nodes.js')).loadFleetConductorPolicy().placement.launchTimeoutSec;
  const spawn = deps.spawn ?? ((a: readonly string[], e: RailEnv) => spawnSync(a[0]!, a.slice(1), { stdio: 'inherit', env: e as NodeJS.ProcessEnv }).status);
  const { out: _o, err: _e, spawn: _s, now: clock, facts, observeHostFailure: _ob, raiseIncident: _ri, installedCommit: _ic, ...baseSeams } = deps;
  const seams = { ...baseSeams, now: clock };
  const railDir = opts.railDir ?? join(deps.stateRoot ?? liveStateRoot(), 'rail');
  const now = (deps.now ?? (() => new Date()))();
  const actor = (env.ELANOUS_ACTOR ?? env.ELANOUS_TRACK ?? '').trim();
  const lock = acquireRailLock(railDir, `rail:${actor || 'unknown'}`, now);
  if (!lock.ok) {
    err(`rail run: refused — ${lock.reason} (holder=${lock.holder})`);
    return 75;
  }

  const installedCommit = (): string | null => deps.installedCommit ? deps.installedCommit()
    : (require('./self-update.js') as typeof import('./self-update.js')).readInstalledIdentity().installedCommit;
  // A vanished disposable host is caught up later; it must not restart an entire fleet install.
  const disposableFailures = (row: import('../kit/stage-ledger/rail.js').RailEntry): string[] =>
    (row.failedHosts ?? []).filter(h => (row.isolatedHosts ?? []).some(i => i.host === h.host && i.disposable === true)).map(h => h.host);
  /** The last install of every host, and whether it (with the later installs of single hosts) brought this commit everywhere. */
  const wholeInstall = (sha: string) => {
    const rails = liveRailProjection({}, stateRoot).entries.filter(e => e.kind === 'rail' && !['refused', 'up-to-date'].includes(e.outcome));
    const at = rails.map(e => !e.namedHosts).lastIndexOf(true), whole = rails[at];
    const caughtUp = new Set(rails.slice(at + 1).filter(e => e.target === sha && e.rc === 0).flatMap(e => e.installedHosts ?? []));
    const answers = whole?.target === sha && hqInstalled(whole) && (whole.failedHosts ?? []).every(h => caughtUp.has(h.host) || disposableFailures(whole).includes(h.host));
    return { whole, caughtUp, answers };
  };
  /** The answer to a run whose commit HQ already has, or null when servers or the canary are still owed and the run goes on. */
  const alreadyInstalled = async (sha: string, childEnv: Record<string, string | undefined>, leftOut?: string[]): Promise<number | null> => {
    // Local success during a partial fleet install is not fleet convergence.
    const last = liveRailProjection({}, stateRoot).lastByKind.rail;
    const resume = canary.resumeRailInstall(stateRoot, sha, launchTimeout);
    const omitted = leftOut ?? (last?.target === sha && !(opts.hosts ?? env.RAIL_HOSTS ?? '').trim() ? disposableFailures(last) : []);
    if (resume?.reverify || (last?.target === sha && last.failedHosts?.some(h => !omitted.includes(h.host)))) return null;
    const detail = `up-to-date: no newer approved main than ${sha}` + (omitted.length ? `; left out disposable hosts: ${omitted.join(', ')}` : '') + (resume?.request ? `\nrail-request=${resume.request}` : '');
    const result = await liveRailDoor({ kind: 'rail', door: 'rail run', target: sha },
      async () => ({ value: RAIL_UP_TO_DATE_RC, rc: RAIL_UP_TO_DATE_RC, outcome: 'up-to-date', detail }), { ...seams, env: childEnv });
    if (result.refused) { err(`rail run: refused — ${result.reason}`); return 78; }
    (deps.out ?? console.log)(detail);
    return result.value;
  };

  // RAIL-INSTALL-FAIL-NO-REASON: the world-host install's verdict line — said LAST on stderr so the graph step's `why`
  // (childFailureLine = stderr's last line) names the failing hosts instead of the rollback note.
  let worldVerdict = '', fencedRequest = '', limitStop = '';
  try {
    const childEnv: Record<string, string | undefined> = { ...env, ELANOUS_RAIL_LOCK_HELD: '1' };
    // Only a SHA resolved under this lock can identify the build for the canary.
    delete childEnv.RAIL_PINNED_SHA;
    let didPin = false;
    let passChecked = false;
    const expectedRaw = (opts.expectedSha ?? env.RAIL_EXPECTED_SHA ?? '').trim();
    if (expectedRaw && !isValidCommitSha(expectedRaw)) {
      err('rail run: invalid --expected-sha');
      return 2;
    }
    const expectedSha = expectedRaw ? normalizeCommitSha(expectedRaw) : null;
    const { resolveOpsValues } = await import('../kit/ops-values/reader.js');
    const { rowLive } = await import('../kit/ops-values/index.js');
    const resolvedValues = resolveOpsValues(stateRoot);
    if (resolvedValues.unreadable) {
      await liveRailDoor({ kind: 'rail', door: 'rail run', target: null }, async () => ({ value: 78, rc: 78, outcome: 'refused', detail: 'not measured: pass-by ops ledger unreadable' }), { ...seams, env: childEnv });
      err('rail run: pass-by ops ledger not measured'); return 78;
    }
    const passRow = resolvedValues.rows.find(r => r.key === 'rail-install.yaml#pass_by_commits' && rowLive(r, +now));
    const passEntries = typeof passRow?.value === 'string' ? passRow.value.trim().split(/\s+/u).filter(Boolean) : [];
    const repo = opts.pinRepo ?? process.cwd();
    const blockedEntries = new Set<string>();
    const ancestry = (a: string, b: string): boolean | null => {
      const r = spawnSync('git', ['-C', repo, 'merge-base', '--is-ancestor', a, b], { timeout: 10_000, stdio: 'ignore' });
      return r.status === 0 ? true : r.status === 1 ? false : null;
    };
    const checkPass = async (sha: string | null): Promise<boolean> => {
      let allowed = true;
      for (const entry of passEntries) {
        const [bad, repair] = entry.split(':') as [string, string | undefined];
        const hasBad = sha ? ancestry(bad, sha) : null;
        const hasRepair = hasBad && repair && sha ? ancestry(repair, sha) : false;
        if (hasBad === false || (hasBad === true && hasRepair === true)) continue;
        allowed = false;
        blockedEntries.add(entry);
        const reason = hasBad === null || hasRepair === null ? 'not measured' : 'passed by';
        const detail = `${reason}: build ${sha} · bad ${bad} · repair ${repair ?? 'none'} · set by ${passRow!.by} · ends ${passRow!.until} · waits for ${repair ? `repair ${repair}` : 'expiry'}`;
        await liveRailDoor({ kind: 'rail', door: 'rail run', target: sha }, async () => ({ value: 78, rc: 78, outcome: 'refused', detail }), { ...seams, env: childEnv });
      }
      return allowed;
    };
    const notifyPass = async () => {
      for (const entry of blockedEntries) {
        const bad = entry.split(':')[0]!;
        try {
          const { defaultMsgStorePath, openMsgStore } = await import('../msg/msg-store.js');
          const { landingRefusalOwner } = await import('../loops/rail-landing.js');
          const store = openMsgStore(defaultMsgStorePath(stateRoot));
          try { store.appendWithProvenance({ from: 'STAGE-LEDGER', to: landingRefusalOwner(), kind: 'request', body: `rail: no installable green build; waiting for ${entry} or expiry ${passRow!.until}` }, `rail-pass-by:${bad}:${passRow!.rev}`); }
          finally { store.close(); }
        } catch (cause) { err('rail run: failed to notify rail owner: ' + String(cause)); }
      }
    };

    if (opts.useDesired || env.RAIL_USE_DESIRED === '1') {
      const desired = readDesiredRecord(join(railDir, DESIRED_FILENAME));
      if (!desired) {
        err('rail run: DESIRED.json missing or invalid');
        return 2;
      }
      if (expectedSha && expectedSha !== desired.sha) {
        err(`rail run: desired SHA mismatch (expected ${expectedSha}, got ${desired.sha})`);
        return 2;
      }
      // INSTALLED-ASK-ENDS (12-24 13:16): an ask that named its commit failed first, for that commit was not the wanted one yet, and waited
      // to try again. The approved rail installed the commit on all 26 servers, and then the waiting ask installed it once more.
      if (graphRail && expectedSha && !(opts.hosts ?? env.RAIL_HOSTS ?? '').trim()) {
        let installed: string | null = null;
        try { installed = installedCommit(); } catch { /* unknown: install */ }
        const { whole, caughtUp, answers } = wholeInstall(desired.sha);
        if (installed && desired.sha.startsWith(installed.toLowerCase()) && answers) {
          // Answer rows do not carry failures, so remember the last full install until a later install catches each host up.
          const leftOut = disposableFailures(whole!).filter(host => !caughtUp.has(host));
          const done = await alreadyInstalled(desired.sha, childEnv, leftOut);
          if (done !== null) return done;
        }
      }
      childEnv.RAIL_SHA = desired.sha;
      childEnv.RAIL_PINNED_SHA = desired.sha;
      childEnv.RAIL_EXPECTED_SHA = desired.sha;
      childEnv.RAIL_USE_DESIRED = '1';
    } else if (opts.pin !== undefined || opts.pinRepo !== undefined) {
      let targetSha = opts.pin?.trim() ?? '';
      if (!targetSha && opts.pinRepo) {
        const rev = spawnSync('git', ['-C', opts.pinRepo, 'rev-parse', 'origin/main'], { encoding: 'utf8' });
        if (rev.status !== 0) {
          err(`rail run: failed to resolve origin/main from ${opts.pinRepo}`);
          return 2;
        }
        targetSha = (rev.stdout ?? '').trim();
      }
      if (!isValidCommitSha(targetSha)) {
        err('rail run: invalid SHA for --pin');
        return 2;
      }
      let normalized = normalizeCommitSha(targetSha);
      if (expectedSha && expectedSha !== normalized) {
        err(`rail run: pinned SHA ${normalized} does not match expected ${expectedSha}`);
        return 2;
      }
      // RAIL-REGULAR-DOWNGRADE: the automatic main target (pin-repo, no explicit --pin) behind the installed build = refused under
      // the lock — one ledger row «old target refused» (rc RAIL_OLD_TARGET_RC) · DESIRED untouched · the graph's retry edge
      // re-enters lock → fetch, so the next attempt takes main's newest.
      if (opts.pin === undefined && opts.pinRepo) {
        let installed: string | null = null;
        try {
          installed = installedCommit();
        } catch { installed = null; }
        let older: boolean;
        try {
          older = olderThanInstalled(normalized, installed, (a, b) => {
            const result = spawnSync('git', ['-C', repo, 'merge-base', '--is-ancestor', a, b], { timeout: 10_000, stdio: 'ignore' });
            if (result.status !== 0 && result.status !== 1) throw new Error('git ancestry check failed');
            return result.status === 0;
          });
        } catch {
          err('rail run: failed to check installed commit ancestry; install skipped');
          return 2;
        }
        if (older) {
          const detail = `old target refused: main ${normalized.slice(0, 12)} from ${repo} is behind installed ${installed!.slice(0, 12)} — install skipped (RAIL-REGULAR-DOWNGRADE · the next rail re-fetches main)`;
          await liveRailDoor({ kind: 'rail', door: 'rail run', target: normalized }, async () => ({ value: RAIL_OLD_TARGET_RC, rc: RAIL_OLD_TARGET_RC, outcome: 'refused', detail }), { ...seams, env: childEnv });
          err(`rail run: ${detail}`);
          return RAIL_OLD_TARGET_RC;
        }
        // FLEET-LEAD-INSTALLED-SHA: a request for one cell that the installed build already holds has nothing to install, on its first
        // attempt or a retry. Main moves all day, so «target = installed» alone never said so. A request for named hosts still runs.
        const cell = graphRail && !landingRun && !(opts.hosts ?? env.RAIL_HOSTS ?? '').trim() ? env.OPS_IN_WHY?.trim() ?? '' : '';
        if (installed && cellInstalled(repo, cell, installed, normalized)) {
          const last = liveRailProjection({}, stateRoot).lastByKind.rail;
          const behind = last?.target?.startsWith(installed.toLowerCase()) ? last.failedHosts ?? [] : [];
          const detail = `up-to-date: ${cell} is already in the installed build ${installed.slice(0, 12)}`
            + (behind.length ? ` · hosts behind, left to the next regular rail: ${behind.map(h => h.host).join(', ')}` : '');
          const result = await liveRailDoor({ kind: 'rail', door: 'rail run', target: behind.length ? last!.target : installed },
            async () => ({ value: RAIL_UP_TO_DATE_RC, rc: RAIL_UP_TO_DATE_RC, outcome: 'up-to-date', detail,
              ...(behind.length ? { failedHosts: behind } : {}) }), { ...seams, env: childEnv }); // the next rail still sees who is behind
          if (result.refused) { err(`rail run: refused — ${result.reason}`); return 78; }
          (deps.out ?? console.log)(detail);
          return result.value;
        }
        if (graphRail || landingRun || (actor === 'graph:rail' && env.ELANOUS_WHY === 'rail: regular')) {
          const { decidedMain, LandingDecisionRefusal, landingRefusalOwner } = await import('../loops/rail-landing.js');
          try {
            normalized = decidedMain(stateRoot, repo, installed ?? '', normalized, urgent, landingRun, +now);
          } catch (error) {
            if (!(error instanceof LandingDecisionRefusal)) {
              err('rail run: cannot verify installed SHA and decided main range');
              return 2;
            }
            const detail = error.message;
            await liveRailDoor({ kind: 'rail', door: 'rail run', target: normalized },
              async () => ({ value: 78, rc: 78, outcome: 'refused', detail }), { ...seams, env: childEnv });
            err('rail run: ' + detail);
            try {
              const { defaultMsgStorePath, openMsgStore } = await import('../msg/msg-store.js');
              const store = openMsgStore(defaultMsgStorePath(stateRoot));
              try {
                store.appendWithProvenance({ from: 'STAGE-LEDGER', to: landingRefusalOwner(),
                  kind: 'request', body: detail }, 'rail-decision-refusal:' + error.base);
              } finally { store.close(); }
            } catch (cause) { err('rail run: failed to notify rail owner: ' + String(cause)); }
            return 78;
          }
          if (normalized.startsWith(installed!.toLowerCase())) {
            // Since #58133 an approved request comes without its commit. An install of named hosts alone does not answer it: the others still wait.
            const last = liveRailProjection({}, stateRoot).lastByKind.rail;
            const onlyNamed = !(opts.hosts ?? env.RAIL_HOSTS ?? '').trim() && last?.target === normalized && last.namedHosts && !wholeInstall(normalized).answers;
            const done = onlyNamed ? null : await alreadyInstalled(normalized, childEnv);
            if (done !== null) return done;
          }
        }
      }
      if (passEntries.length) {
        passChecked = true;
        if (!await checkPass(normalized)) {
          let replacement: string | null = null;
          if (opts.pin === undefined && opts.pinRepo && !expectedSha) {
            let installed: string | null = null;
            try { installed = deps.installedCommit ? deps.installedCommit() : (require('./self-update.js') as typeof import('./self-update.js')).readInstalledIdentity().installedCommit; } catch { /* unknown */ }
            if (installed && ancestry(installed, normalized) === true) {
              const path = spawnSync('git', ['-C', repo, 'rev-list', '--first-parent', `${installed}..${normalized}`], { encoding: 'utf8', timeout: 10_000 });
              const { decidedMain, measuredInstallableMain } = await import('../loops/rail-landing.js');
              if (path.status === 0) for (const candidate of path.stdout.trim().split('\n').slice(1)) {
                if (!measuredInstallableMain(stateRoot, repo, candidate) || !await checkPass(candidate)) continue;
                try {
                  if (!(graphRail || landingRun || (actor === 'graph:rail' && env.ELANOUS_WHY === 'rail: regular'))
                    || decidedMain(stateRoot, repo, installed, normalized, undefined, landingRun, +now, candidate) === candidate) { replacement = candidate; break; }
                } catch { /* candidate has no authorization */ }
              }
            }
          }
          if (!replacement) { await notifyPass(); err('rail run: no installable green build after pass-by'); return 78; }
          normalized = replacement;
        }
      }
      // Check under the run lock before overwriting DESIRED or starting a scoped install.
      if (readDesiredRecord(join(railDir, DESIRED_FILENAME))?.rolledBackFrom === normalized) {
        err(`rail run: rolled-back-sha ${normalized}, waiting for a new revision`);
        return 2;
      }
      const hosts = (opts.hosts ?? env.RAIL_HOSTS ?? '').trim() || 'all';
      const schema = tryHostTagSchema();
      const selector = schema?.topics['rail-global-pin']?.select;
      const eligible = hosts !== 'all' && selector
        ? hostsByTag(selector, { schema, ...(facts ? { facts } : {}) }) : [];
      const [localHost] = hostname().split('.');
      const pinGlobal = hosts === 'all' || hosts.split(/\s+/u).some(host =>
        eligible.some(candidate => candidate === (host === 'local' ? localHost : host)));
      if (pinGlobal) {
        const pinRes = pinDesiredSha({
          railDir,
          stateRoot,
          sha: normalized,
          by: actor,
          hosts,
          now,
          lockHeld: true,
          ...(emergencyRepairCell ? { emergencyRepairCell } : {}),
        });
        if (!pinRes.ok) {
          err(`rail run: pin failed — ${pinRes.reason}`);
          return 2;
        }
        didPin = true;
      }
      childEnv.RAIL_SHA = normalized;
      childEnv.RAIL_PINNED_SHA = normalized;
      childEnv.RAIL_EXPECTED_SHA = normalized;
    } else if (expectedSha) {
      const desired = readDesiredRecord(join(railDir, DESIRED_FILENAME));
      if (!desired || expectedSha !== desired.sha) {
        err(`rail run: DESIRED.json missing or mismatch for --expected-sha (${expectedSha})`);
        return 2;
      }
      childEnv.RAIL_SHA = desired.sha;
      childEnv.RAIL_PINNED_SHA = desired.sha;
      childEnv.RAIL_EXPECTED_SHA = desired.sha;
    } else if (!worldInstall) {
      // RAIL-WRAPPER-AUTO-PIN-GREEN: a bare wrapper (`rail run -- <cmd>`, e.g. the on-demand HQ rail) names no SHA. Since #48787
      // it refused rc=78 «requires a pinned or desired SHA» — 12-21 14:59~15:11 three on-demand rails installed nothing.
      // The newest GREEN main (land-rail/main-status.json, written by the main ratchet) is the target the wrapper means.
      const green = greenMainHead(stateRoot);
      if (green) {
        childEnv.RAIL_SHA = green;
        childEnv.RAIL_PINNED_SHA = green;
        childEnv.RAIL_EXPECTED_SHA = green;
      }
    }

    if (passEntries.length && !passChecked) {
      if (!childEnv.RAIL_PINNED_SHA) {
        await checkPass(null);
        await notifyPass(); err('rail run: target commit not measured'); return 78;
      }
      if (!await checkPass(childEnv.RAIL_PINNED_SHA)) {
        let replacement: string | null = null;
        if (!worldInstall && !expectedSha && !opts.useDesired && env.RAIL_USE_DESIRED !== '1') {
          let installed: string | null = null;
          try { installed = deps.installedCommit ? deps.installedCommit() : (require('./self-update.js') as typeof import('./self-update.js')).readInstalledIdentity().installedCommit; } catch { /* unknown */ }
          if (installed && ancestry(installed, childEnv.RAIL_PINNED_SHA) === true) {
            const path = spawnSync('git', ['-C', repo, 'rev-list', '--first-parent', `${installed}..${childEnv.RAIL_PINNED_SHA}`], { encoding: 'utf8', timeout: 10_000 });
            const { measuredInstallableMain } = await import('../loops/rail-landing.js');
            if (path.status === 0) for (const candidate of path.stdout.trim().split('\n').slice(1)) {
              if (measuredInstallableMain(stateRoot, repo, candidate) && await checkPass(candidate)) { replacement = candidate; break; }
            }
          }
        }
        if (!replacement) { await notifyPass(); err('rail run: no installable green build after pass-by'); return 78; }
        childEnv.RAIL_SHA = replacement; childEnv.RAIL_PINNED_SHA = replacement; childEnv.RAIL_EXPECTED_SHA = replacement;
      }
    }
    const r = await liveRailDoor({ kind: 'rail', door: 'rail run', target: childEnv.RAIL_PINNED_SHA ?? null, namedHosts: !!(opts.hosts ?? env.RAIL_HOSTS ?? '').trim() }, async (id) => {
      const sha = childEnv.RAIL_PINNED_SHA;
      if (!sha) {
        const detail = 'rail install requires a pinned or desired SHA';
        err('rail run: ' + detail);
        const rc = worldInstall ? 2 : 78;
        return { value: rc, rc, detail };
      }
      const { hqPregateTarget, preparePregate, PregateByHand } = await import('../kit/pregate-runtime/install.js');
      const target = deps.pregate ?? (deps.spawn || deps.installHost || (worldInstall && !worldInstall.hosts.includes(worldInstall.hqHost))
        ? undefined : await hqPregateTarget(deps.host, opts.pinRepo));
      // The check's copy at headquarters is one file: trouble with it is said and stops no rail.
      const warnPregate = (message: string) => {
        err('rail run: ' + message);
        try { target?.notify(message); } catch (cause) { err('rail run: that was not put in the inbox of OP — ' + oneLineDetail(String(cause))); }
      };
      const pregateFailed = (cause: unknown) => warnPregate('Pregate at headquarters was not brought to ' + sha + ' — ' + oneLineDetail(String(cause)));
      let publishPregate: (() => void) | undefined;
      try { if (target) publishPregate = preparePregate(target.repo, target.runtimeDir, sha, warnPregate); }
      catch (cause) {
        if (!(cause instanceof PregateByHand)) pregateFailed(cause);
        else err('rail run: headquarters keeps its own pregate copy — ' + cause.message);   // the rail goes on; the watch says it once
      }
      if (graphRail || !worldInstall || !deps.installHost) {
        canary.fenceRailInstall(stateRoot, id, sha, launchTimeout);
        fencedRequest = id;
      }
      const { beginInstallWrites, installVeto } = await import('../loops/rail-council.js');
      const preStop = installVeto(stateRoot, sha);
      if (preStop) { err('rail run: ' + preStop); return { value: 78, rc: 78, outcome: 'refused' as const, detail: preStop }; }
      let writeStarted = false;
      let vetoStop: string | null = null;
      const gateFirstHostWrite = <T>(invoke: () => Promise<T>): Promise<T> | null => {
        if (vetoStop) return null;
        if (writeStarted) return invoke();
        let started: Promise<T> | undefined;
        const stop = beginInstallWrites(stateRoot, sha, () => {
          writeStarted = true;
          started = invoke();
        });
        if (stop) {
          vetoStop = stop;
          return null;
        }
        return started!;
      };
      const { captureInstallWorkSnapshot, compareInstallWork, recordInstallWorkSnapshot } = await import('../kit/stage-ledger/rail-broken-work.js');
      const snapNow = deps.now ?? (() => new Date());
      const snapHost = deps.host ?? liveHost();
      const beforeWork = captureInstallWorkSnapshot(stateRoot, snapHost, snapNow());
      recordInstallWorkSnapshot(stateRoot, { requestId: id, phase: 'before', kind: 'rail', actor: actor || 'STAGE-LEDGER', host: snapHost }, beforeWork);
      try { if (!(await import('../kit/stage-ledger/rail-install-checks.js')).beginInstallChecks(stateRoot, id, sha, snapNow())) err('rail install checks: could not save baseline'); }
      catch (cause) { err('rail install checks: ' + String(cause)); }
      // Let an in-flight train merge finish before the install can replace its worker. A stuck merge must not hold the rail forever.
      const { withTrainMergeLock } = await import('../land-graph/train/upgrade-handoff.js');
      const waited = await withTrainMergeLock(env.LAND_TRAIN_LOCK ?? join(stateRoot, 'land-graph', 'land.lk'), async () => {}, {
        retryMs: 250, timeoutMs: 30_000, now: deps.now ? () => deps.now!().getTime() : Date.now, sleep: deps.sleep,
      });
      if (!waited.ok) err('rail run: merge wait limit reached; proceeding with install');
      if (worldInstall) {
        const since = Date.now();
        const probe = deps.installProbe ? deps.installProbe() : (await import('../kit/serve-upgrade-watch/index.js')).liveInstallProbe();
        const installEnv = Object.fromEntries(Object.entries({
          ...childEnv, ELANOUS_ACTOR: actor, ELANOUS_STAGE_REQUEST: id,
        }).filter((entry): entry is [string, string] => typeof entry[1] === 'string'));
        // Each remote gets the commit just before its own install, eight at a time: a server that does not answer holds up itself only.
        const prepare = deps.prepareHost ?? (!deps.installHost && opts.pinRepo
          ? (host: string, target: string) => import('../kit/stage-ledger/rail-world-install.js').then(m => m.prepareRailSource(host, target, opts.pinRepo!)) : undefined);
        const remotes = prepare ? worldInstall.hosts.filter(host => host !== worldInstall!.localHost && host !== worldInstall!.hqHost) : [];
        const sources = new Map(remotes.map(host => [host, Promise.withResolvers<RailInstallOutcome>()]));
        const queue = [...remotes];
        for (let lane = 0; lane < 8; lane++) void (async () => {
          for (let host; (host = queue.shift());)
            sources.get(host)!.resolve(await prepare!(host, sha).catch(e => ({ ok: false, installedSha: null, detail: String(e) })));
        })();
        const got: string[] = []; // grows while the servers install
        const switchAtByHost = new Map<string, string>();
        let hq = false, worker = false, settled = false, early: Promise<void> | undefined;
        const { createBuiltScreenPool } = await import('../kit/stage-ledger/rail-world-install.js');
        const givers = worldInstall.screenFrom();
        const screenPool = givers.length > 0 && worldInstall.hosts.includes(worldInstall.hqHost)
          ? createBuiltScreenPool(sha, givers)
          : undefined;
        const results = await Promise.allSettled(worldInstall.hosts.map(async host => {
          let offeredOrDeclined = false;
          try {
            const ready = await sources.get(host)?.promise;
            if (ready && !ready.ok) return ready;
            const result = await canary.installingHost(stateRoot, id, host, async () => {
              const startedAt = snapNow().toISOString();
              const pending = gateFirstHostWrite(() => worldInstall.install({
                host,
                sha,
                env: installEnv,
                ...(host === worldInstall!.hqHost && screenPool ? { screenPool } : {}),
              }));
              if (!pending) return { ok: false, installedSha: null, detail: vetoStop ?? 'vetoed by the council' };
              const res = await pending;
              if (res.ok) switchAtByHost.set(host, res.switchAt ?? startedAt);
              return res;
            });
            if (host !== worldInstall!.hqHost && screenPool) {
              offeredOrDeclined = true;
              if (result.ok && result.screenSha === sha) screenPool.offer(host);
              else screenPool.decline(host);
            }
            if (result.ok && result.installedSha && host === worldInstall.hqHost) {
              try {
                const before = result.previousSha === undefined ? installedCommit() : result.previousSha;
                if (!before || !result.installedSha.toLowerCase().startsWith(before.toLowerCase())) {
                  const { withOpsValues, policiesDir, opsNumber } = await import('../kit/ops-values/reader.js');
                  const { parse } = await import('yaml');
                  const policy = withOpsValues('rail-install.yaml', parse(readFileSync(join(policiesDir(), 'rail-install.yaml'), 'utf8')), { stateRoot }) as { outer_watcher?: unknown };
                  if (typeof policy.outer_watcher !== 'string' || !policy.outer_watcher.trim()) throw new Error('outer watcher is not configured');
                  const { spawnDoor } = await import('../kit/homeostasis/live.js');
                  const launched = deps.launchOuter ? deps.launchOuter(stateRoot, policy.outer_watcher)
                    // as for the els restart below: an install that was handed in changed no server, so no real watch starts for it
                    : deps.installHost ? { ok: true, line: 'the install was handed in' }
                    : spawnDoor(['loop', 'homeostasis', 'outer', '--as', policy.outer_watcher], stateRoot, 'rail-outer', opsNumber('rail-install.yaml#outer_timeout_sec', stateRoot));
                  if (!launched.ok) throw new Error(launched.line);
                }
              } catch (error) { err('rail outer watch not started: ' + String(error)); }
            }
            if (result.ok && result.installedSha && host === worldInstall.hqHost && (deps.restartHQ || !deps.installHost)) {
              try {
                if (deps.restartHQ) await deps.restartHQ(railDir, result.installedSha);
                else await restartHQAfterInstall(stateRoot, host, worldInstall.localHost, result.installedSha);
              } catch (error) { err('HQ els restart deferred to rail graph: ' + String(error)); }
            }
            if (result.ok && result.installedSha === sha) {
              if (host === worldInstall.hqHost) {
                hq = true;
              } else { worker = true; got.push(host); }
              if (hq && worker && !early && (deps.afterHQ || !deps.installHost)) {
                early = import('../worker/fleet-canary.js').then(m => deps.afterHQ ? deps.afterHQ(stateRoot,id,sha,() => settled,got) : m.probeAfterHQ(stateRoot,id,sha,{},() => settled,got))
                  .catch(e => err('HQ preflight deferred to rail harvest: ' + String(e)));
              }
            }
            return result;
          } finally {
            if (host !== worldInstall!.hqHost && screenPool && !offeredOrDeclined) {
              screenPool.decline(host);
            }
          }
        }));
        settled = true;
        await early;
        if (vetoStop && !writeStarted) {
          err('rail run: ' + vetoStop);
          return { value: 78, rc: 78, outcome: 'refused' as const, detail: vetoStop };
        }
        const out = deps.out ?? ((line: string) => process.stdout.write(`${line}\n`));
        const failures: { host: string; detail: string; installedSha: string | null; transportRc?: number }[] = [];
        const patches: { host: string; patchPath: string }[] = [];
        const oldScreens: { host: string; screenSha: string | null }[] = [];
        let screensCurrent = 0;
        let screenHolds = false;
        for (const [index, result] of results.entries()) {
          const host = worldInstall.hosts[index]!;
          if (result.status === 'fulfilled' && result.value.patchPath) {
            patches.push({ host, patchPath: result.value.patchPath });
            out(`${host}: saved dirty checkout patch=${result.value.patchPath}`);
          }
          if (result.status === 'fulfilled' && result.value.ok && (result.value.installedSha === sha || (!!opts.pinRepo && installedRepairCommit(opts.pinRepo, sha, result.value.installedSha)))) {
            const { screenSha } = result.value;
            // RAIL-RESULT-SCREEN-COLUMN: every host names its web screen; one that is old or unknown is yellow, never silent.
            const current = screenSha === result.value.installedSha;
            if (current) screensCurrent++;
            else oldScreens.push({ host, screenSha: screenSha ?? null });
            // People open the screen of HQ, so only that one holds the install: an old one, or a mark that was looked at and holds no commit (`null`).
            // An old or unknown screen of another server is named. HQ refuses an old one that is offered to it (HQ-TAKES-THE-BUILT-SCREEN).
            if (!current && host === worldInstall.hqHost && screenSha !== undefined) screenHolds = true;
            out(`${host}: installed=${result.value.installedSha} expected=${sha} · 화면=${screenSha?.slice(0, 12) ?? '모름'}${current ? '' : ' · 노랑: 화면은 옛 판이거나 모름'}`);
          } else {
            // r1 m1: a rejected install keeps its reason (one line · capped) — never a bare «device rejected»
            const detail = oneLineDetail(result.status === 'fulfilled' ? result.value.detail ?? 'installed SHA mismatch'
              : `device rejected the install: ${result.reason instanceof Error ? result.reason.message : String(result.reason)}`);
            const fulfilled = result.status === 'fulfilled' ? result.value : null;
            failures.push({ host, detail, installedSha: fulfilled?.installedSha ?? null,
              ...(fulfilled?.transportRc !== undefined ? { transportRc: fulfilled.transportRc } : {}) });
            const screenSha = fulfilled?.screenSha;
            err(`${host}: install failed (${detail}) · 화면=${screenSha?.slice(0, 12) ?? '모름'} · 노랑: 화면은 옛 판이거나 모름`);
          }
        }
        const verdict = worldInstallVerdict(worldInstall.hosts, worldInstall.hqHost, failures, graphRail, worldInstall.disposable);
        const isolated = failures.filter(f => verdict.isolated.some(i => i.host === f.host));
        if (isolated.length) {
          // the isolated hosts leave this rail only. A transport failure (the ssh transport's own 255 · a structured field, never
          // parsed from text) goes to the guardian as one host observation; any other failure may be the SHA breaking a few hosts
          // (12-17 #46857 kind) → one incident for RELEASE-ROCKET (P2 · the rail itself goes on).
          const live = !deps.installHost;
          const observe = deps.observeHostFailure ?? (live ? liveObserveHostFailure : undefined);
          const raise = deps.raiseIncident ?? (live ? liveRaiseIncident(stateRoot) : undefined);
          for (const f of isolated) if (f.transportRc !== undefined && observe) observe(f.host, f.detail, f.transportRc);
          const notTransport = isolated.filter(f => f.transportRc === undefined);
          if (notTransport.length && raise) {
            raise({ key: `rail-install-isolated:${sha.slice(0, 12)}`, owner: 'RELEASE-ROCKET', severity: 'P2', by: 'rail-run',
              detail: `rail isolated ${notTransport.length} host(s) at ${sha.slice(0, 12)} (not a transport failure — a SHA fault on some hosts?): ${notTransport.map(f => `${f.host} (${f.detail})`).join(' · ')}`.slice(0, 600) });
          }
        }
        if (oldScreens.length) {
          const line = `화면은 옛 판: ${oldScreens.map(h => `${h.host} (${h.screenSha?.slice(0, 12) ?? '모름'})`).join(' · ')} — 새 웹 화면을 만들지 못했다(${sha.slice(0, 12)})`;
          err(line);
          // One alarm per build that could not be built, not one per rail. A server that only did not answer raises none.
          if (screenHolds || oldScreens.some(h => h.screenSha !== null)) (deps.raiseIncident ?? (deps.installHost ? undefined : liveRaiseIncident(stateRoot)))?.({ key: `rail-old-screen:${sha.slice(0, 12)}`, owner: 'RELEASE-ROCKET', severity: 'P1', by: 'rail-run', detail: line.slice(0, 600) });
        }
        worldVerdict = verdict.line;
        // INSTALL-LIMIT-IS-NOT-THE-COMMIT (12-25 13:44): HQ was too slow to build the screen in time, 26 servers had installed the same commit,
        // and the commit was refused after that as rolled back. A commit that installed elsewhere is not at fault for a server's own limit.
        const atHQ = results[worldInstall.hosts.indexOf(worldInstall.hqHost)];
        if (got.length && atHQ?.status === 'fulfilled' && !atHQ.value.ok && atHQ.value.limit) limitStop = atHQ.value.limit;
        const failed = failures.length;
        const { interruptionCanary } = await import('../kit/stage-ledger/rail-interruption.js');
        const watch = !!probe && hq && probe.running.id !== probe.installed()?.id && !verdict.systemic;
        const { switched, kpi } = await interruptionCanary(stateRoot, sha, since, watch);
        // LATE-LAND-WORKER (12-24 11:43): 28 of 28 servers had the build, the old land worker left 35 s after the budget, and the install was
        // called failed: the wanted build went back and no canary ran. A late change is said and watched on; it is no failed install.
        if (!switched) {
          const { LATE_LAND_WORKER, landWorkerLate } = await import('../kit/stage-ledger/rail-interruption.js');
          const detail = landWorkerLate(stateRoot, sha, since, new Date());
          err(detail);
          (deps.raiseIncident ?? (deps.installHost ? undefined : liveRaiseIncident(stateRoot)))?.({ key: LATE_LAND_WORKER + sha.slice(0, 12), owner: 'TRAIN-MANAGER', severity: 'P2', by: 'rail-run', detail });
        }
        // RAIL-LEFT-HOSTS: «partial» says HQ has the build, so a rail that did not install HQ never answers it.
        const partial = worldInstall.hosts.includes(worldInstall.hqHost) ? RAIL_PARTIAL_RC : 1;
        // RAIL-SPOT-LEFT: a host the cloud may take back at any time never holds the rest. It is on the row, and readiness gives it no elanous work.
        const rc = verdict.systemic ? 1 : screenHolds ? (graphRail ? partial : 1)
          : graphRail && failures.some(f => !worldInstall!.disposable.has(f.host)) ? partial : 0;
        if (rc === 0 || rc === RAIL_PARTIAL_RC) {
          try { publishPregate?.(); } catch (cause) { pregateFailed(cause); }
        }
        if (rc === 0 && failures.length === 0 && worldInstall.reserved.length) {
          const { installReservedHosts } = await import('../kit/stage-ledger/rail-reserved-install.js');
          void installReservedHosts({ railDir, hosts: worldInstall.reserved, now: snapNow(), sha, env: Object.fromEntries(Object.entries(childEnv).filter((entry): entry is [string, string] => entry[1] !== undefined)), install: worldInstall.install, report: out });
        }
        const afterWork = captureInstallWorkSnapshot(stateRoot, snapHost, snapNow());
        recordInstallWorkSnapshot(stateRoot, { requestId: id, phase: 'after', kind: 'rail', actor: actor || 'STAGE-LEDGER', host: snapHost }, afterWork);
        const failedSet = new Set(failures.map(f => f.host));
        const brokenWork = compareInstallWork(stateRoot, id, beforeWork, afterWork, worldInstall.hosts.map(h => ({
          host: h,
          answered: !failedSet.has(h),
          switchAt: !failedSet.has(h) ? (switchAtByHost.get(h) ?? beforeWork.at) : null,
        })));
        return { value: rc, rc, target: sha, detail: `world-host install ${results.length - failed}/${results.length} verified at ${sha} · screens ${screensCurrent}/${results.length - failed} current · interruption=${JSON.stringify(kpi, (_k, v) => v === null ? '모름' : v)}${isolated.length ? ` · isolated ${isolated.map(f => f.host).join(',')}` : ''}`, brokenWork, ...(patches.length ? { patchPaths: patches } : {}),
          // r1b m1: the failing hosts and why stay in the ledger whatever the verdict (systemic included)
          ...(failures.length ? { failedHosts: failures.map(f => ({ host: f.host, detail: f.detail })) } : {}),
          ...(oldScreens.length ? { oldScreens } : {}),
          ...(got.length ? { installedHosts: got } : {}), // the canary runs on these only
          ...(isolated.length ? { isolatedHosts: isolated.map(f => ({ host: f.host, detail: f.detail, pinnedSha: sha, installedSha: f.installedSha, ...(worldInstall!.disposable.has(f.host) ? { disposable: true as const } : {}),
            ...(f.transportRc !== undefined ? { transportRc: f.transportRc } : {}) })) } : {}) };
      }
      const rc = await canary.installingHost(stateRoot, id, deps.host ?? liveHost(), async () => {
        const pending = gateFirstHostWrite(async () => spawn(argv, { ...childEnv, ELANOUS_STAGE_REQUEST: id }));
        return pending ?? 78;
      });
      if (vetoStop && !writeStarted) {
        err('rail run: ' + vetoStop);
        return { value: 78, rc: 78, outcome: 'refused' as const, detail: vetoStop };
      }
      if (rc === 0) {
        try { publishPregate?.(); } catch (cause) { pregateFailed(cause); }
      }
      const afterWork = captureInstallWorkSnapshot(stateRoot, snapHost, snapNow());
      recordInstallWorkSnapshot(stateRoot, { requestId: id, phase: 'after', kind: 'rail', actor: actor || 'STAGE-LEDGER', host: snapHost }, afterWork);
      const brokenWork = compareInstallWork(stateRoot, id, beforeWork, afterWork, [{
        host: snapHost,
        answered: rc === 0,
        switchAt: rc === 0 ? beforeWork.at : null,
      }]);
      return { value: rc, rc, ...(rc === 0 ? { target: sha } : {}), brokenWork, detail: argv.join(' ').slice(0, 300) };
    }, { ...seams, env: childEnv });

    const exitCode = r.refused ? 78 : (r.value === null ? 1 : r.value);
    if (exitCode !== 0 && !(graphRail && worldInstall && exitCode === RAIL_PARTIAL_RC) && didPin && opts.rollbackOnFail) {
      const council = await import('../loops/rail-council.js');
      const stopped = limitStop && readDesiredRecord(join(railDir, DESIRED_FILENAME))?.sha;
      const mayTryAgain = !!stopped && council.installLimitStop(stateRoot, stopped);
      const rb = rollbackDesiredSha({ railDir, by: actor, now, lockHeld: true, mayTryAgain });
      if (rb.ok) {
        err(`rail run: rolled back DESIRED.json to ${rb.rolledBackTo} (from ${rb.rolledBackFrom ?? 'none'})`);
        if (mayTryAgain) err(`rail run: HQ reached its own limit (${limitStop}) and other servers have ${stopped}, so it may be tried once more`);
        else if (rb.rolledBackFrom) council.installRolledBack(stateRoot, rb.rolledBackFrom);
      }
      else err(`rail run: rollback skipped — ${rb.reason}`);
    }
    if (worldVerdict) err(worldVerdict);
    if (r.refused) { err(`rail run: refused — ${r.reason}${r.incidentKey ? ` · incident ${r.incidentKey}` : ''}`); return 78; }
    // RAIL-LEFT-HOSTS: HQ runs the new build, so its canary runs too. The hosts left behind are on the row and never carry a probe.
    if (exitCode !== 0 && !(graphRail && worldInstall && exitCode === RAIL_PARTIAL_RC)) {
      if (graphRail || !worldInstall) canary.cancelRailFence(stateRoot, r.id);
    } else if (graphRail || !worldInstall || deps.afterInstall || !deps.installHost) {
      const queued = canary.queueCanary(stateRoot, r.id, launchTimeout);
      if (graphRail) (deps.out ?? console.log)(`rail-request=${r.id}`);
      else if (queued && deps.afterInstall) await deps.afterInstall(r.id);
      else if (queued && !deps.spawn) await canary.launchCanary(stateRoot, r.id);
    }
    return exitCode;
  } finally {
    try {
      if (fencedRequest && !liveRailProjection({},stateRoot).entries.some(e => e.id === fencedRequest && hqInstalled(e)))
        canary.cancelRailFence(stateRoot,fencedRequest);
    } finally { lock.release(); }
  }
}

/** r1 m2: an install failure detail as ONE line (newlines folded · capped) — the verdict line stays stderr's real last line. */
export function oneLineDetail(detail: string, max = 240): string {
  const line = detail.trim().replace(/\s*[\r\n]+\s*/gu, ' ⏎ ') || 'no detail';
  return line.length > max ? `${line.slice(0, max - 1)}…` : line;
}

function liveRaiseIncident(stateRoot: string) {
  return (i: { key: string; owner: string; severity: string; detail: string; by: string }): string => {
    try {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const live = require('../kit/incident/live.js') as typeof import('../kit/incident/live.js');
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const kit = require('../kit/incident/index.js') as typeof import('../kit/incident/index.js');
      const io = live.liveIncidentIo(stateRoot, live.msgStoreMail(i.by.slice(0, 32)));
      return io ? kit.raise(io, i, new Date()).outcome : 'no-policy';
    } catch (e) { return `error:${e instanceof Error ? e.message : String(e)}`; }
  };
}

function liveObserveHostFailure(host: string, detail: string, rc: number | null): void {
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const ob = require('../kit/host-liveness/observations.js') as typeof import('../kit/host-liveness/observations.js');
    ob.recordHostObservations([ob.hostObservation({ host, signal: 'ssh', ok: false, rc, source: 'rail-run', detail: `rail install: ${detail}` })]);
  } catch { /* an observer is never broken by its report */ }
}

export interface WorldInstallVerdict {
  /** true = the rail fails (and the pin rolls back): the local host failed, or most remote hosts failed (the SHA, not a host). */
  readonly systemic: boolean;
  /** remote hosts left behind this rail only (the rest goes on) — empty when systemic. */
  readonly isolated: readonly { host: string; detail: string }[];
  /** one stderr line naming the failing hosts and why ('' when every host installed). */
  readonly line: string;
}

/**
 * RAIL-INSTALL-FAIL-NO-REASON (12-17 09:45): one spot host dying mid-rail (git 255) failed the whole rail — 7/8 hosts installed,
 * DESIRED.json rolled back and the run said only «rolled back DESIRED.json». A failing minority of remote hosts is a host
 * problem: isolate those hosts and go on. The local host failing, or most remotes failing, is a SHA problem: fail (and roll back).
 * SPOT-LEFT-IS-REPLACED (12-23 14:23): 11 spots whose own source copy had stopped were «most hosts» although every other host had installed:
 * the pin went back and the build got no canary. A host the cloud may take back at any time says nothing about the build.
 */
export function worldInstallVerdict(hosts: readonly string[], localHost: string, failures: readonly { host: string; detail: string }[], retryPartial = false,
  disposable: ReadonlySet<string> = new Set()): WorldInstallVerdict {
  if (!failures.length) return { systemic: false, isolated: [], line: '' };
  const names = failures.map(f => `${f.host} (${oneLineDetail(f.detail)})`).join(' · ');
  // a fleet with no local host in it (a remote-only selection) fails only when every host failed
  const localFailed = failures.some(f => f.host === localHost);
  const allFailed = failures.length >= hosts.length;
  const v = partialHostsVerdict({ remoteHosts: hosts.filter(h => h !== localHost && !disposable.has(h)), failedRemote: failures.map(f => f.host).filter(h => h !== localHost),
    localFailed: localFailed || allFailed });
  const installed = hosts.length - failures.length;
  if (v.systemic) return { systemic: true, isolated: [], line: `rail run: install failed — ${allFailed && !localFailed ? 'every host failed' : v.why} · ${installed}/${hosts.length} installed · ${names}` };
  return { systemic: false, isolated: [...failures], line: `rail run: isolated ${failures.length} host(s), ${retryPartial ? 'retry required' : 'rail goes on'} — ${installed}/${hosts.length} installed · ${names}` };
}

export function railDesiredView(opts: { dir?: string; json?: boolean }, deps: Pick<RailLedgerCliDeps, 'out' | 'stateRoot'> = {}): number {
  const out = deps.out ?? ((l: string) => process.stdout.write(`${l}\n`));
  const { liveStateRoot } = require('../kit/stage-ledger/rail-live.js') as typeof import('../kit/stage-ledger/rail-live.js');
  const railDir = opts.dir ?? join(deps.stateRoot ?? liveStateRoot(), 'rail');
  const desired = readDesiredRecord(join(railDir, DESIRED_FILENAME));
  const prev = readDesiredRecord(join(railDir, DESIRED_PREV_FILENAME));
  if (opts.json) {
    out(JSON.stringify({ railDir, desired, prev }));
    return 0;
  }
  out(`desired=${desired ? `${desired.sha} (gen=${desired.gen} by=${desired.by})` : 'none'} · prev=${prev ? `${prev.sha} (gen=${prev.gen})` : 'none'}`);
  return 0;
}

export function railDesiredPin(
  sha: string,
  opts: { dir?: string; by?: string; hosts?: string; cell?: string; json?: boolean },
  deps: Pick<RailLedgerCliDeps, 'out' | 'err' | 'env' | 'stateRoot' | 'now'> = {},
): number {
  const out = deps.out ?? ((l: string) => process.stdout.write(`${l}\n`));
  const err = deps.err ?? ((l: string) => process.stderr.write(`${l}\n`));
  const env = deps.env ?? process.env;
  const { liveStateRoot } = require('../kit/stage-ledger/rail-live.js') as typeof import('../kit/stage-ledger/rail-live.js');
  const stateRoot = deps.stateRoot ?? liveStateRoot();
  const railDir = opts.dir ?? join(stateRoot, 'rail');
  const by = (opts.by ?? env.ELANOUS_ACTOR ?? env.ELANOUS_TRACK ?? '').trim();
  const emergencyRepairCell = opts.cell ?? env.ELANOUS_EMERGENCY_CELL;
  const res = pinDesiredSha({
    railDir,
    stateRoot,
    sha,
    by,
    ...(emergencyRepairCell ? { emergencyRepairCell } : {}),
    ...(opts.hosts ? { hosts: opts.hosts } : {}),
    ...(deps.now ? { now: deps.now() } : {}),
  });
  if (opts.json) out(JSON.stringify(res));
  if (!res.ok) {
    if (!opts.json) err(`rail pin: failed — ${res.reason}`);
    if (res.reason.startsWith('incident-frozen')) return 78;
    return res.reason === 'rail-locked' ? 75 : 2;
  }
  if (!opts.json) out(`rail pin: ${res.record.sha} gen=${res.record.gen} prev=${res.record.prevSha ?? 'none'}`);
  return 0;
}

export function railDesiredRollback(
  opts: { dir?: string; by?: string; json?: boolean },
  deps: Pick<RailLedgerCliDeps, 'out' | 'err' | 'env' | 'stateRoot' | 'now'> = {},
): number {
  const out = deps.out ?? ((l: string) => process.stdout.write(`${l}\n`));
  const err = deps.err ?? ((l: string) => process.stderr.write(`${l}\n`));
  const env = deps.env ?? process.env;
  const { liveStateRoot } = require('../kit/stage-ledger/rail-live.js') as typeof import('../kit/stage-ledger/rail-live.js');
  const railDir = opts.dir ?? join(deps.stateRoot ?? liveStateRoot(), 'rail');
  const by = (opts.by ?? env.ELANOUS_ACTOR ?? env.ELANOUS_TRACK ?? '').trim();
  const res = rollbackDesiredSha({
    railDir,
    by,
    ...(deps.now ? { now: deps.now() } : {}),
  });
  if (opts.json) out(JSON.stringify(res));
  if (!res.ok) {
    if (!opts.json) err(`rail rollback: failed — ${res.reason}`);
    return res.reason === 'rail-locked' ? 75 : 2;
  }
  if (res.rolledBackFrom) {
    const { installRolledBack } = require('../loops/rail-council.js') as typeof import('../loops/rail-council.js');
    installRolledBack(deps.stateRoot ?? liveStateRoot(), res.rolledBackFrom);
  }
  if (!opts.json) out(`rail rollback: ${res.rolledBackTo} (from ${res.rolledBackFrom ?? 'none'}) gen=${res.record.gen}`);
  return 0;
}

export function registerRailLedgerCommand(program: Command): void {
  const cmd = program.command('rail').description('rail stage ledger — every install · rollback · self-update · update-all as one request row (actor · why · host) and one result row');
  cmd.command('install-fence <action> <host>').description('Record a shell rail host transition')
    .action(async (action: string, host: string) => {
      const { liveHost, liveStateRoot } = await import('../kit/stage-ledger/rail-live.js');
      const root = liveStateRoot(), id = process.env.ELANOUS_STAGE_REQUEST;
      if (!id || !['begin','end','verified'].includes(action)) throw Error('Expected an active rail request');
      if (action === 'verified') {
        const sha = (await import('./self-update.js')).readInstalledIdentity().installedCommit;
        if (!sha || sha !== process.env.RAIL_PINNED_SHA) throw Error('HQ pin mismatch');
        (await import('../worker/fleet-canary-ledger.js')).hostFence(root,id,liveHost(),false);
        await (await import('../worker/fleet-canary.js')).probeAfterHQ(root,id,sha);
      } else (await import('../worker/fleet-canary-ledger.js')).hostFence(root,id,host,action === 'begin');
    });
  cmd.command('veto <card>').description('stop an install the council was asked about (one seat is enough · until the install writes to a host; later it asks for a rollback review)')
    .requiredOption('--seat <seat>', 'council seat').requiredOption('--why <text>', 'the reason')
    .action(async (card: string, o: { seat: string; why: string }) => {
      const { liveStateRoot } = await import('../kit/stage-ledger/rail-live.js');
      const { veto } = await import('../loops/rail-council.js');
      const { DecisionLedger } = await import('../decisions/decision-ledger.js');
      try { const root = liveStateRoot(); console.log(JSON.stringify(veto(root, new DecisionLedger({ stateDir: root }), { card, ...o }))); }
      catch (e) { console.error(`rail veto: ${e instanceof Error ? e.message : String(e)}`); process.exitCode = 2; }
    });
  cmd.command('canary <request>').description('Harvest the fleet canary for a verified rail request')
    .action(async (id: string) => {
      const { liveStateRoot } = await import('../kit/stage-ledger/rail-live.js');
      const { afterRail } = await import('../worker/fleet-canary.js');
      await afterRail(liveStateRoot(), id);
    });
  cmd.command('canary-observe <installSha> <host> <n>').description('Run one observing fleet canary and record it (started by the harvest, in its own process)')
    .action(async (sha: string, host: string, n: string) => {
      const { liveStateRoot } = await import('../kit/stage-ledger/rail-live.js');
      const { observeCanary } = await import('../worker/fleet-canary.js');
      try { console.log(JSON.stringify(await observeCanary(liveStateRoot(), sha, host, Number(n)))); }
      catch (e) { console.error(`rail canary-observe: ${e instanceof Error ? e.message : String(e)}`); process.exitCode = 2; }
      process.exit(); // A late probe still holds its SSH child: leaving closes that channel, and the host stops the work.
    });
  cmd.command('canary-open <installSha>').description('OP decision: open fleet bulk placement for an installed SHA without a canary pass (one audited row · rule = eln ops-value fleet-canary.yaml#bulk_open.*)')
    .requiredOption('--by <seat>', 'who decides (ops-value writers)').requiredOption('--reason <text>', 'CEO line or the reason')
    .action(async (sha: string, o: { by: string; reason: string }) => {
      const { liveStateRoot } = await import('../kit/stage-ledger/rail-live.js');
      const { openCanaryByDecision } = await import('../worker/fleet-canary.js');
      try { console.log(JSON.stringify(openCanaryByDecision(liveStateRoot(), sha, o.by, o.reason))); }
      catch (e) { console.error(`rail canary-open: ${e instanceof Error ? e.message : String(e)}`); process.exitCode = 2; }
    });
  cmd.command('ledger').description('rail stage ledger — who asked · why · what · rc (graphs/policies/stage-ledger/rail.yaml)')
    .option('--host <host>', 'only this host')
    .option('--json', 'machine-readable projection (last · lastByHost · lastByKind · kpis · entries)')
    .option('--limit <n>', 'entries shown', '20')
    .action((opts: { host?: string; json?: boolean; limit?: string }) => { process.exitCode = railLedgerView(opts); });
  cmd.command('run').description('the rail door for a wrapper: pin or use DESIRED.json under lock → command → fleet canary')
    .option('--world-hosts', 'install the pinned SHA on eligible world-facts hosts')
    .option('--rail-dir <path>', 'rail directory containing DESIRED.json and .rail-now.lock')
    .option('--lock', 'hold .rail-now.lock across the wrapped command')
    .option('--pin <sha>', 'atomically back up DESIRED.prev.json and pin DESIRED.json to this 40-hex SHA under rail lock')
    .option('--pin-repo <repoDir>', 'resolve origin/main from <repoDir> and pin DESIRED.json under rail lock (unless RAIL_USE_DESIRED=1)')
    .option('--hosts <hosts>', 'target host list (global pin requires all or an eligible Linux headquarters)')
    .option('--cell <id>', 'emergency repair cell id overriding an active incident rail freeze')
    .option('--use-desired', 'enforce existing DESIRED.json and pass exact RAIL_SHA/RAIL_EXPECTED_SHA into env')
    .option('--expected-sha <sha>', 'abort unless pinned/resolved SHA matches <sha>')
    .option('--rollback-on-fail', 'automatically roll back DESIRED.json to DESIRED.prev.json if a pinned run exits non-zero')
    .argument('[command...]', 'the command after -- for wrapper mode')
    .action(async (argv: string[], opts: RailRunOpts) => { process.exitCode = await railLedgerRun(argv, {}, opts); });
  cmd.command('desired').description('show pinned DESIRED.json and DESIRED.prev.json')
    .option('--dir <path>', 'rail directory containing DESIRED.json')
    .option('--json', 'machine-readable output')
    .action((opts: { dir?: string; json?: boolean }) => { process.exitCode = railDesiredView(opts); });
  cmd.command('pin').description('atomically back up DESIRED.prev.json (fail-closed) and pin DESIRED.json to an exact 40-hex SHA under rail lock')
    .argument('<sha>', '40-hex commit SHA')
    .option('--dir <path>', 'rail directory containing DESIRED.json')
    .option('--by <actor>', 'actor recorded in DESIRED.json')
    .option('--hosts <hosts>', 'host list recorded in DESIRED.json')
    .option('--cell <id>', 'emergency repair cell id overriding an active incident rail freeze')
    .option('--json', 'machine-readable output')
    .action((sha: string, opts: { dir?: string; by?: string; hosts?: string; cell?: string; json?: boolean }) => { process.exitCode = railDesiredPin(sha, opts); });
  cmd.command('rollback').description('atomically roll back DESIRED.json to DESIRED.prev.json under rail lock')
    .option('--dir <path>', 'rail directory containing DESIRED.json')
    .option('--by <actor>', 'actor recorded in DESIRED.json')
    .option('--json', 'machine-readable output')
    .action((opts: { dir?: string; by?: string; json?: boolean }) => { process.exitCode = railDesiredRollback(opts); });
}
