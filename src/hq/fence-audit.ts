// Read-only HQ fence inventory + host-agnostic config/fence resolution (HQ-HOST-AGNOSTIC-CONFIG · 0.4.3 P1).
import { existsSync, readFileSync } from 'node:fs';
import { hostname } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { debug } from '../debug/log.js';
import { getElanousConfigDir } from '../elanous-config-dir.js';
import { effectiveInstanceRoot } from '../instance/resolve.js';
import { FENCE_ROLES } from './hq.js';
import { inventoryCrontab, listSchedules, openSchedulesDb, parseCronLine, readOperationalCrontab } from '../domains/schedule-registry.js';
import { cronLaunchedActionsWithFence, listAllLoops, shellSegments, type LoopRegistryOptions } from '../loops/registry.js';

export interface HostConfigResolveOpts {
  readonly explicit?: string;
  readonly home?: string;
  readonly osHostname?: string;
  readonly packageRoot?: string;
  readonly exists?: (path: string) => boolean;
  readonly readText?: (path: string) => string;
}

/**
 * Single unified HQ config-dir resolver (~/.elanous vs ~/.elanous-hqcfg) with zero hardcoded hostnames:
 *   1. explicit override when provided
 *   2. ~/.elanous if ~/.elanous/config.json already declares `hq`
 *   3. ~/.elanous-hqcfg if ~/.elanous-hqcfg/config.json exists
 *   4. ~/.elanous default
 */
export function resolveHqConfigDir(opts: HostConfigResolveOpts = {}): string {
  if (opts.explicit && opts.explicit.trim() !== '') return resolve(opts.explicit.trim());
  const exists = opts.exists ?? existsSync;
  const readText = opts.readText ?? ((p: string) => readFileSync(p, 'utf8'));
  const primaryDir = opts.home ? join(opts.home, '.elanous') : getElanousConfigDir();
  const baseHome = opts.home ?? dirname(primaryDir);
  const primaryCfg = join(primaryDir, 'config.json');
  if (exists(primaryCfg)) {
    try {
      const parsed = JSON.parse(readText(primaryCfg)) as { hq?: unknown };
      if (parsed && typeof parsed === 'object' && parsed.hq && typeof parsed.hq === 'object') {
        return primaryDir;
      }
    } catch { /* fall through to legacy hqcfg check */ }
  }
  const hqCfgDir = join(baseHome, '.elanous-hqcfg');
  if (exists(join(hqCfgDir, 'config.json'))) return hqCfgDir;
  return primaryDir;
}

/**
 * Host-agnostic self identity resolver (replaces hardcoded `targets.self=<host>`):
 *   1. <home>/.elanous-hq/host (host-local identity file outside replicated state)
 *   2. <resolvedConfigDir>/config.json `hq.hostName`
 *   3. OS hostname stripped of `.local`
 */
export function resolveSelfHostName(opts: HostConfigResolveOpts = {}): string {
  const baseHome = opts.home ?? dirname(effectiveInstanceRoot());
  const exists = opts.exists ?? existsSync;
  const readText = opts.readText ?? ((p: string) => readFileSync(p, 'utf8'));
  const hostFile = join(baseHome, '.elanous-hq', 'host');
  if (exists(hostFile)) {
    try {
      const text = readText(hostFile).trim();
      if (text && !/[\r\n]/.test(text)) return text;
    } catch { /* fall through */ }
  }
  const cfgDir = resolveHqConfigDir(opts);
  const cfgPath = join(cfgDir, 'config.json');
  if (exists(cfgPath)) {
    try {
      const parsed = JSON.parse(readText(cfgPath)) as { hq?: { hostName?: unknown } };
      if (typeof parsed?.hq?.hostName === 'string' && parsed.hq.hostName.trim()) {
        return parsed.hq.hostName.trim();
      }
    } catch { /* fall through */ }
  }
  return (opts.osHostname ?? hostname()).replace(/\.local$/, '');
}

/** Resolve the bundled `hq-fence` executable: package `bin/hq-fence` first, then installed prefix, then config-dir bin. */
export function resolveBundledHqFenceBin(opts: HostConfigResolveOpts = {}): string | null {
  const baseHome = opts.home ?? dirname(effectiveInstanceRoot());
  const exists = opts.exists ?? existsSync;
  const pkgRoot = opts.packageRoot ?? resolve(import.meta.dir, '../..');
  const candidates = [
    join(pkgRoot, 'bin', 'hq-fence'),
    join(baseHome, '.local', 'share', 'elanous', 'current', 'node_modules', 'elanous', 'bin', 'hq-fence'),
    join(resolveHqConfigDir(opts), 'bin', 'hq-fence'),
  ];
  return candidates.find((p) => exists(p)) ?? null;
}

type SuggestedRole = 'cron' | 'seat-loop' | 'release-run' | 'conatus' | 'git-push' | 'ledger-cli' | 'unknown';
export interface UnfencedCron {
  raw: string;
  cron: string;
  command: string;
  recommendedRole: SuggestedRole;
  suggestedLine: string;
  /** Unknown roles are not executable fence arguments; the operator must choose a role. */
  manualReview?: true;
}

/** Only infer a specific role where the launched command names that activity. */
function roleFor(command: string): SuggestedRole {
  const launched = shellSegments(command).map(segment => segment.replace(/^cd\s+\S+\s*&&\s*/, '').replace(/(?:^|\s)(?:--message|--label|--note)\s+(?:'[^']*'|"[^"]*")/g, '')).join(' ');
  if (/(?:^|[\s;&|])(?:\S*\/)?git\s+push\b|(?:^|[\s/])git-push\b|tree-sync\.sh\b/i.test(launched)) return 'git-push';
  if (/(?:^|[\s/])(?:seat-loop|(?:op|tc|mk|ux)-seat|coord-bridge)(?:[.\s/-]|$)/i.test(launched)) return 'seat-loop';
  if (/(?:^|[\s/])(?:release-run|landing-heal)(?:[.\s/-]|$)|\brelease\s+(?:run|publish|place|rebalance)\b/i.test(launched)) return 'release-run';
  if (/(?:^|[\s/])conatus(?:[.\s/-]|$)/i.test(launched)) return 'conatus';
  if (/\b(?:ledger|checklist)\s+(?:set|write|update|add|create|delete)\b|(?:^|[\s/])ledger-cli(?:[.\s/-]|$)/i.test(launched)) return 'ledger-cli';
  if (/(?:^|[\s/])(?:steward|draft-cleanup|test-diet|contract-coordinator|market-posture|mission-request-judge)(?:[.\s/-]|$)/i.test(launched)) return 'cron';
  if (/\b(?:graph\s+run|harness\s+queue\s+tick|card\s+intake-scan|flow\s+tick)\b/i.test(launched)) return 'cron';
  return 'unknown';
}

const READ_ONLY = /^(?:hq (?:heartbeat|arbiter-check|seen|lease status|fence-audit)|(?:logs|config) (?:query|get|list)|loop (?:status|list)|card list|harness queue list)(?: |$)/i;
/** `hq fence --role <x>` with a role the CLI rejects never runs the payload fenced. */
function isFenceRole(role: string | undefined): boolean {
  return !!role && (FENCE_ROLES as readonly string[]).includes(role);
}
/** Strip leading global elanous CLI flags (`--config-dir`, `--state-dir`, `--state-root`, `--test`) before matching subcommands. */
function stripLeadingElanousOpts(args: readonly string[]): string[] {
  let i = 0;
  while (i < args.length) {
    const arg = args[i]!;
    if (arg === '--test' || arg.startsWith('--test=')) { i += 1; continue; }
    if (arg === '--config-dir' || arg === '--state-dir' || arg === '--state-root') { i += 2; continue; }
    if (arg.startsWith('--config-dir=') || arg.startsWith('--state-dir=') || arg.startsWith('--state-root=')) { i += 1; continue; }
    break;
  }
  return args.slice(i);
}
/** HOST-SCHEDULE-INTERNAL: the registry tick fences itself — it asks the HQ lease once and runs the `scope: hq` share only on
 *  the holder (src/hq/tick-gate.ts). Wrapping it in `hq fence` would also stop the host share on a standby. */
const SELF_FENCED = /^loop trigger tick(?: |$)/;
function isSelfFenced(script: string, args: string[]): boolean {
  return /^(?:elanous|elanous\.mjs|eln)$/.test(script.split('/').pop() ?? '') && SELF_FENCED.test(stripLeadingElanousOpts(args).slice(0, 3).join(' '));
}
function isReadOnly(script: string, args: string[]): boolean {
  if (/^(?:cd|echo|printf|date|true)$/.test(script.split('/').pop() ?? '')) return true;
  if (!/^(?:elanous|elanous\.mjs|eln)$/.test(script.split('/').pop() ?? '')) return false;
  return READ_ONLY.test(stripLeadingElanousOpts(args).slice(0, 3).join(' '));
}
const quote = (command: string) => `'${command.replaceAll("'", "'\"'\"'")}'`;

/** Reuse the installed loop inventory without touching the production schedule DB. A registry fenceRole
 * may describe only one job or segment, so each launched action is checked independently below. */
export function hqFenceAudit(deps: {
  read?: () => string;
  loops?: typeof listAllLoops;
  loopOptions?: LoopRegistryOptions;
  log?: typeof debug.log;
} = {}): UnfencedCron[] {
  // FU-MAIN-7BA8B0EF95CC8D4AA570-2605 — the audit's source is the *installed operational* crontab:
  // read through the exec axis (`crontab -l`), never through the isolated-universe schedule file,
  // so a state stamp (ELANOUS_STATE_DIR / --test) cannot silence the audit with a false "unfenced 0".
  const text = (deps.read ?? readOperationalCrontab)();
  const parsed = text.split('\n').map(raw => ({ raw, job: parseCronLine(raw) })).filter(
    (entry): entry is { raw: string; job: { cron: string; command: string } } => entry.job !== null,
  );
  // Inventory into an in-memory registry so the production schedule DB is never written by an audit.
  let schedules: ReturnType<typeof listSchedules> = [];
  try {
    const db = openSchedulesDb(':memory:');
    try {
      inventoryCrontab(db, { crontab: text });
      schedules = listSchedules(db);
    } finally { db.close(); }
  } catch { /* schedule metadata is advisory; the installed crontab is the source */ }
  // Registry rows are hints only: a fenceRole on one segment must not hide an unfenced sibling.
  // A broken graph or schedule inventory must not prevent auditing the installed crontab.
  let loops: ReturnType<typeof listAllLoops> = [];
  try { loops = (deps.loops ?? listAllLoops)({ ...deps.loopOptions, schedules }); } catch { /* cron inspection remains available */ }
  const results: UnfencedCron[] = [];
  for (const { raw, job: { cron, command } } of parsed) {
    const launches = cronLaunchedActionsWithFence(command);
    const unfenced = launches.filter(({ script, args, fenceRole }) => script && !isFenceRole(fenceRole) && !isReadOnly(script, args) && !isSelfFenced(script, args));
    if (!unfenced.length) continue;
    const unfencedCommand = unfenced.map(({ script, args }) => [script, ...args].join(' ')).join(' ; ');
    const registered = loops.find(loop => loop.cron === cron && loop.command === command);
    // An unfenced registered orchestrator can supply a role for an opaque launch.
    // If the aggregate inventory carries a fenceRole from another segment, do not
    // borrow that segment's classification for the unfenced sibling.
    const inferred = roleFor(unfencedCommand);
    const recommendedRole = inferred === 'unknown' && registered?.kind === 'orchestrator' && !registered.fenceRole ? 'cron' : inferred;
    results.push({ raw, cron, command, recommendedRole,
      ...(recommendedRole === 'unknown' ? { manualReview: true as const } : {}),
      suggestedLine: recommendedRole === 'unknown'
        ? `# manual review (unknown role): ${cron} ${command}`
        : `${cron} hq-fence ${recommendedRole} ${quote(command)}` });
  }
  try { (deps.log ?? debug.log.bind(debug))('hq.fence-audit', 'listed', {
    unfenced: results.length, unknownRole: results.filter(row => row.recommendedRole === 'unknown').length,
  }); } catch { /* observation is fail-soft */ }
  return results;
}

/**
 * HQ transfer step ③ (src/hq/transfer.ts) — one host's crontab is safe to move the lease across when:
 *   · no unfenced HQ write remains (`audit` = hqFenceAudit of that crontab is empty),
 *   · the lease heartbeat is active: either a live crontab `hq heartbeat` line OR an active (non-retired)
 *     `scope: host` heartbeat trigger driven by the registry tick (HQ-FENCE-HEARTBEAT-TRIGGER), and
 *   · the HQ work is fenced: either the registry tick line (HOST-SCHEDULE-INTERNAL — it fences its `scope: hq` share
 *     itself, so the HQ share moves in one tick) or, for the hosts not yet migrated, per-line `hq fence --role cron`.
 */
export interface HostTriggerRef {
  readonly graphId?: string;
  readonly id?: string;
  readonly scope?: string;
  readonly stage?: string;
  readonly command?: string;
  readonly file?: string;
}

export interface CronFenceVerdictOptions {
  /** Registered host triggers (e.g. `listTriggers(db)` or `elanous loop trigger list --json`). */
  readonly triggers?: readonly HostTriggerRef[];
}

/** True when the host's trigger registry carries an active (non-retired) `scope: host` `hq heartbeat` trigger. */
export function hasHostHeartbeatTrigger(triggers: readonly HostTriggerRef[] | undefined): boolean {
  if (!triggers?.length) return false;
  return triggers.some(t => {
    if (t.stage === 'retired') return false;
    if (t.scope !== 'host') return false;
    const id = (t.graphId ?? t.id ?? '').toLowerCase();
    const cmd = (t.command ?? '').toLowerCase();
    return id.includes('hq-heartbeat') || /\bhq[\s-]+heartbeat\b/.test(id) || /\bhq\s+heartbeat\b/.test(cmd);
  });
}

export interface CronFenceVerdict {
  ok: boolean;
  unfenced: number;
  heartbeat: boolean;
  heartbeatSource?: 'crontab' | 'host-trigger' | 'none';
  triggerTick: boolean;
  lineFenced: boolean;
  measurement: string;
}

export function cronFenceVerdict(crontab: string, audit: readonly unknown[], options?: CronFenceVerdictOptions): CronFenceVerdict {
  const live = crontab.split('\n').filter(line => line.trim() && !line.trimStart().startsWith('#'));
  const cronHeartbeat = live.some(line => /\bhq heartbeat\b/.test(line));
  const triggerTick = live.some(line => /\bloop trigger tick\b/.test(line));
  const lineFenced = live.some(line => /\bhq fence --role cron\b|(?:^|[\s/])hq-fence\s+cron\b/.test(line));
  // A host-scoped heartbeat trigger only fires when the registry tick is installed and driving it.
  const triggerHeartbeat = triggerTick && hasHostHeartbeatTrigger(options?.triggers);
  const heartbeat = cronHeartbeat || triggerHeartbeat;
  const heartbeatSource: 'crontab' | 'host-trigger' | 'none' = cronHeartbeat ? 'crontab' : triggerHeartbeat ? 'host-trigger' : 'none';
  const ok = audit.length === 0 && heartbeat && (triggerTick || lineFenced);
  const hbTag = heartbeatSource === 'host-trigger' ? 'true(trigger)' : String(heartbeat);
  return {
    ok,
    unfenced: audit.length,
    heartbeat,
    heartbeatSource,
    triggerTick,
    lineFenced,
    measurement: `unfenced=${audit.length} heartbeat=${hbTag} tick=${triggerTick} lineFenced=${lineFenced}`,
  };
}
