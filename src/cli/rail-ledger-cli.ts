// RAIL-ACTOR-LEDGER — the rail stage ledger's CLI (kit/stage-ledger/rail on the shared stage-ledger kit · rail.yaml).
//   rail ledger [--host <h>] [--json] [--limit <n>] — the projection (who · why · what · rc) ⊕ rail.yaml's KPIs
//   rail run -- <command…>                         — the rail door for a wrapper script: request row (actor from env)
//                                                  → the command (stdio inherited) → result row (rc) · exit = the command's rc
import { spawnSync } from 'node:child_process';
import { hostname } from 'node:os';
import { join } from 'node:path';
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
import { tryHostTagSchema } from '../kit/resource-facts/host-tags.js';
import { checkIncidentFreeze } from '../ops/incident-mode.js';

/** Compare the merge commit to the active install record, which may name an abbreviated SHA. */
export function installedRepairCommit(repo: string, mergeSha: string, installedSha: string | null): boolean {
  if (!isValidCommitSha(mergeSha) || !installedSha || !/^[a-f0-9]{7,40}$/iu.test(installedSha)) return false;
  const { runGitCommand } = require('../git-fs/runner.js') as typeof import('../git-fs/runner.js');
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
  emit?: (args: readonly string[]) => boolean;
  launch?: (args: readonly string[]) => Promise<void>;
} = {}): Promise<boolean> {
  const sha = (receipt.mergeCommit as { oid?: unknown } | null)?.oid;
  if (receipt.baseRefName !== 'main' || typeof receipt.mergedAt !== 'string' ||
      !Number.isFinite(Date.parse(receipt.mergedAt)) || typeof sha !== 'string' || !isValidCommitSha(sha)) return false;
  const title = typeof receipt.title === 'string' ? receipt.title : '';
  const labels = Array.isArray(receipt.labels) ? receipt.labels.flatMap(label =>
    typeof label?.name === 'string' ? [label.name as string] : []) : [];
  const repair = /^RLA-GATE-REPAIR [^ ]+ /u.test(title);
  if (!repair) {
    const { loadLandTrainPolicyFile } = await import('../land-graph/train/live.js');
    const { parseLandTrainPolicy } = await import('../land-graph/train/plan.js');
    const priority = parseLandTrainPolicy(loadLandTrainPolicyFile()).decide?.p0Pattern;
    if (!priority) return false;
    if (![title, ...labels].some(text => priority.test(text))) {
      const { readBoardPointer } = await import('../ops-dashboard/current-version.js');
      const version = readBoardPointer();
      if (!version) return false;
      const { listChecklist } = await import('../release-loop/checklist.js');
      const { cellRefs } = await import('../land-graph/cell-link.js');
      const items = listChecklist(version).items;
      const body = typeof receipt.body === 'string' ? receipt.body : '';
      const { found } = cellRefs({ title, body }, items);
      if (!items.some(item => item.priority && priority.test(item.priority) && found.some(cell => cell.id === item.id))) return false;
    }
  }
  const why = `${repair ? 'release-loop repair' : 'P0 landing'} #${pr}`;
  const mergeSha = normalizeCommitSha(sha);
  const args = ['loop', 'trigger', 'emit', 'rail.now', '--data', `pr=${pr}`, `mergeSha=${mergeSha}`, `why=${why}`, '--json'];
  const matchedLiveTrigger = deps.emit ? deps.emit(args) : await emitLandingRail(args, cwd);
  if (!matchedLiveTrigger) {
    // The regular rail can still be owned by the legacy schedule. Launch the same graph's on-demand
    // door without registering another schedule or waiting for the graph's cutover.
    const { findGraphFile } = await import('../graph-runner/graph-file-lookup.js');
    const file = findGraphFile('rail');
    if (!file) throw new Error('rail graph definition unavailable');
    const argv = ['graph', 'run', file, '--launch-key', `rail-landing:${mergeSha}`,
      '--input', JSON.stringify({ why, actor: 'pr.land', mergeSha })];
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

export interface RailLedgerCliDeps extends RailSeams {
  readonly readWorldFacts?: () => ResourceFacts;
  readonly installHost?: (call: HostInstallCall) => Promise<RailInstallOutcome>;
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
  const { loadRailPolicy, railKpis, entryLine, lastInstall } = require('../kit/stage-ledger/rail.js') as typeof import('../kit/stage-ledger/rail.js');
  const { policy, errors } = loadRailPolicy();
  if (!policy) { (deps.err ?? ((l: string) => process.stderr.write(`${l}\n`)))(`rail ledger: policy refused — ${errors.join(' · ')}`); return 2; }
  const proj = deps.stateRoot ? liveRailProjection({ host: opts.host ?? null }, deps.stateRoot) : liveRailProjection({ host: opts.host ?? null });
  const kpis = railKpis(policy, proj, (deps.now ?? (() => new Date()))());
  const limit = Math.max(1, Number.parseInt(opts.limit ?? '20', 10) || 20);
  if (opts.json) {
    out(JSON.stringify({ stage: 'rail', owner: policy.owner, host: opts.host ?? null, last: proj.last, lastInstall: lastInstall(policy, proj), lastByHost: proj.lastByHost, lastByKind: proj.lastByKind, kpis, entries: proj.entries.slice(-limit) }));
    return 0;
  }
  out(`${policy.title} · 주인 ${policy.owner} · 원장 ${proj.entries.length}건${opts.host ? ` · 호스트 ${opts.host}` : ''}`);
  out(`KPI ${Object.entries(kpis).map(([k, v]) => `${k}=${v ?? '—'}`).join(' · ')}`);
  for (const e of proj.entries.slice(-limit)) out(entryLine(e));
  if (!proj.entries.length) out('(원장 비어 있음)');
  return 0;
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
  const { liveHost, liveRailDoor, liveStateRoot } = await import('../kit/stage-ledger/rail-live.js');
  const stateRoot = deps.stateRoot ?? liveStateRoot();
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
  let worldInstall: { hosts: string[]; install: NonNullable<RailLedgerCliDeps['installHost']> } | undefined;
  if (opts.worldHosts) {
    const { resourceFacts } = await import('../kit/resource-facts/facts.js');
    const { createRailInstallDevice, worldRailTargets } = await import('../kit/stage-ledger/rail-world-install.js');
    const { readWorldPhase, worldPhaseRailRefusal } = await import('../world-phase/index.js');
    const localHost = deps.host ?? liveHost();
    try {
      // WORLD-PHASE-PRODUCER-MISSING: the refusal names its cause — no world.phase fact (and the producer door) or the phase
      // that forbids rail — instead of one line for both (graph:rail read «no reason given» on 59 of 60 runs since 12-02)
      const refusal = deps.railAllowed ? (deps.railAllowed() ? null : 'current world phase does not allow rail installation')
        : worldPhaseRailRefusal((deps.worldPhase ?? (() => readWorldPhase({ root: stateRoot })))());
      if (refusal) {
        err(`rail run: refused — ${refusal}`);
        return 78;
      }
      const hosts = worldRailTargets((deps.readWorldFacts ?? resourceFacts)(), localHost, opts.hosts ?? env.RAIL_HOSTS);
      worldInstall = { hosts, install: deps.installHost ?? createRailInstallDevice(localHost, opts.pinRepo) };
    } catch (error) {
      err(`rail run: ${error instanceof Error ? error.message : String(error)}`);
      return 2;
    }
  }
  const spawn = deps.spawn ?? ((a: readonly string[], e: RailEnv) => spawnSync(a[0]!, a.slice(1), { stdio: 'inherit', env: e as NodeJS.ProcessEnv }).status);
  const { out: _o, err: _e, spawn: _s, now: _n, facts, ...seams } = deps;
  const withPinOrLock = Boolean(
    opts.worldHosts || opts.railDir || opts.lock || opts.pin !== undefined || opts.pinRepo !== undefined
    || opts.useDesired || opts.expectedSha !== undefined || opts.rollbackOnFail,
  );
  if (!withPinOrLock) {
    const r = await liveRailDoor({ kind: 'rail', door: 'rail run', target: env.ELANOUS_TARGET ?? null }, async (id) => {
      const rc = spawn(argv, { ...env, ELANOUS_STAGE_REQUEST: id });
      return { value: rc, rc, detail: argv.join(' ').slice(0, 300) };
    }, { ...seams, env });
    if (r.refused) { err(`rail run: refused — ${r.reason}${r.incidentKey ? ` · incident ${r.incidentKey}` : ''}`); return 78; }
    return r.value === null ? 1 : r.value;
  }

  const railDir = opts.railDir ?? join(deps.stateRoot ?? liveStateRoot(), 'rail');
  const now = (deps.now ?? (() => new Date()))();
  const actor = (env.ELANOUS_ACTOR ?? env.ELANOUS_TRACK ?? '').trim();
  const lock = acquireRailLock(railDir, `rail:${actor || 'unknown'}`, now);
  if (!lock.ok) {
    err(`rail run: refused — ${lock.reason} (holder=${lock.holder})`);
    return 75;
  }

  try {
    const childEnv: Record<string, string | undefined> = { ...env, ELANOUS_RAIL_LOCK_HELD: '1' };
    let didPin = false;
    const expectedRaw = (opts.expectedSha ?? env.RAIL_EXPECTED_SHA ?? '').trim();
    if (expectedRaw && !isValidCommitSha(expectedRaw)) {
      err('rail run: invalid --expected-sha');
      return 2;
    }
    const expectedSha = expectedRaw ? normalizeCommitSha(expectedRaw) : null;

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
      const normalized = normalizeCommitSha(targetSha);
      if (expectedSha && expectedSha !== normalized) {
        err(`rail run: pinned SHA ${normalized} does not match expected ${expectedSha}`);
        return 2;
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
    }

    const r = await liveRailDoor({ kind: 'rail', door: 'rail run', target: childEnv.ELANOUS_TARGET ?? null }, async (id) => {
      if (worldInstall) {
        const sha = childEnv.RAIL_PINNED_SHA;
        if (!sha) return { value: 2, rc: 2, detail: 'world-host install requires a pinned or desired SHA' };
        const installEnv = Object.fromEntries(Object.entries({
          ...childEnv, ELANOUS_ACTOR: actor, ELANOUS_STAGE_REQUEST: id,
        }).filter((entry): entry is [string, string] => typeof entry[1] === 'string'));
        const results = await Promise.allSettled(worldInstall.hosts.map(async host =>
          worldInstall.install({ host, sha, env: installEnv })));
        const out = deps.out ?? ((line: string) => process.stdout.write(`${line}\n`));
        let failed = 0;
        const patches: { host: string; patchPath: string }[] = [];
        for (const [index, result] of results.entries()) {
          const host = worldInstall.hosts[index]!;
          if (result.status === 'fulfilled' && result.value.patchPath) {
            patches.push({ host, patchPath: result.value.patchPath });
            out(`${host}: saved dirty checkout patch=${result.value.patchPath}`);
          }
          if (result.status === 'fulfilled' && result.value.ok && result.value.installedSha === sha) {
            out(`${host}: installed=${sha}`);
          } else {
            failed++;
            err(`${host}: install failed (${result.status === 'fulfilled' ? result.value.detail ?? 'installed SHA mismatch' : 'device rejected the install'})`);
          }
        }
        const rc = failed ? 1 : 0;
        return { value: rc, rc, detail: `world-host install ${results.length - failed}/${results.length} verified at ${sha}`, ...(patches.length ? { patchPaths: patches } : {}) };
      }
      const rc = spawn(argv, { ...childEnv, ELANOUS_STAGE_REQUEST: id });
      return { value: rc, rc, detail: argv.join(' ').slice(0, 300) };
    }, { ...seams, env: childEnv });

    const exitCode = r.refused ? 78 : (r.value === null ? 1 : r.value);
    if (exitCode !== 0 && didPin && opts.rollbackOnFail) {
      const rb = rollbackDesiredSha({ railDir, by: actor, now, lockHeld: true });
      if (rb.ok) err(`rail run: rolled back DESIRED.json to ${rb.rolledBackTo} (from ${rb.rolledBackFrom ?? 'none'})`);
      else err(`rail run: rollback skipped — ${rb.reason}`);
    }
    if (r.refused) { err(`rail run: refused — ${r.reason}${r.incidentKey ? ` · incident ${r.incidentKey}` : ''}`); return 78; }
    return exitCode;
  } finally {
    lock.release();
  }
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
  if (!opts.json) out(`rail rollback: ${res.rolledBackTo} (from ${res.rolledBackFrom ?? 'none'}) gen=${res.record.gen}`);
  return 0;
}

export function registerRailLedgerCommand(program: Command): void {
  const cmd = program.command('rail').description('rail stage ledger — every install · rollback · self-update · update-all as one request row (actor · why · host) and one result row');
  cmd.command('ledger').description('rail stage ledger — who asked · why · what · rc (graphs/policies/stage-ledger/rail.yaml)')
    .option('--host <host>', 'only this host')
    .option('--json', 'machine-readable projection (last · lastByHost · lastByKind · kpis · entries)')
    .option('--limit <n>', 'entries shown', '20')
    .action((opts: { host?: string; json?: boolean; limit?: string }) => { process.exitCode = railLedgerView(opts); });
  cmd.command('run').description('the rail door for a wrapper: optional rail lock/DESIRED.json pin/rollback + request row (actor/why) → command → result row (rc)')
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
