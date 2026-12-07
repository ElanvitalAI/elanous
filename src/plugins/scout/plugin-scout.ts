// HAND-PLUGIN-SCOUT (0.4.5 P0 · TC):
// Automated plugin scouting across Claude Code, codex, and agy:
//   1. Collect candidates from official marketplaces, MCP registries, and GitHub (omni-crawl / fc-dev).
//   2. Inspect license, requested permissions, maintenance health, and security posture via graphs/policies/plugin-scout.yaml.
//   3. Recommend matches for active hand work, persist candidate table + rejection reasons, and hand off approved items to auto-install.
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { effectiveStateRoot } from '../../instance/resolve.js';

export type ScoutCliTarget = 'claude-code' | 'codex' | 'agy';
export type ScoutSourceKind = 'official-market' | 'mcp-registry' | 'github';

export interface PluginScoutPolicy {
  readonly version: number;
  readonly supportedClis: readonly ScoutCliTarget[];
  readonly minCandidatesPerCli: number;
  readonly allowedLicenses: readonly string[];
  readonly blockedLicenses: readonly string[];
  readonly minStars: number;
  readonly maxDaysSinceActivity: number;
  readonly blockedPermissions: readonly string[];
  readonly blockedNetworkScopes: readonly string[];
  readonly autoInstallMinScore: number;
}

export interface PluginScoutCandidate {
  readonly id: string;
  readonly name: string;
  readonly cli: ScoutCliTarget;
  readonly source: ScoutSourceKind;
  readonly version: string;
  readonly repoUrl: string;
  readonly license: string | null;
  readonly permissions: readonly string[];
  readonly stars: number;
  readonly lastCommitAt: string;
  readonly accessesSecrets: boolean;
  readonly networkScopes: readonly string[];
  readonly tags: readonly string[];
}

export interface PluginCheckColumns {
  readonly license: 'pass' | 'fail';
  readonly permissions: 'pass' | 'fail';
  readonly maintenance: 'pass' | 'fail';
  readonly security: 'pass' | 'fail';
}

export type PluginScoutVerdict = 'allow' | 'review' | 'reject';

export interface InspectedPluginCandidate {
  readonly candidate: PluginScoutCandidate;
  readonly verdict: PluginScoutVerdict;
  readonly score: number;
  readonly checks: PluginCheckColumns;
  readonly matchedTags: readonly string[];
  readonly rejectionReasons: readonly string[];
}

export interface ScoutAutoInstallReceipt {
  readonly candidateId: string;
  readonly cli: ScoutCliTarget;
  readonly version: string;
  readonly installed: boolean;
  readonly detail: string;
}

export interface PluginScoutCycleReport {
  readonly schema: 1;
  readonly runAt: string;
  readonly perCliCounts: Readonly<Record<ScoutCliTarget, number>>;
  readonly coverageMet: boolean;
  readonly candidates: readonly InspectedPluginCandidate[];
  readonly allowed: readonly InspectedPluginCandidate[];
  readonly rejected: readonly InspectedPluginCandidate[];
  readonly autoInstallReceipts: readonly ScoutAutoInstallReceipt[];
}

export interface PluginScoutCollector {
  readonly name: string;
  collect(): Promise<readonly PluginScoutCandidate[]>;
}

export interface RunPluginScoutCycleInput {
  readonly collectors: readonly PluginScoutCollector[];
  readonly workTags: readonly string[];
  readonly policy: PluginScoutPolicy;
  readonly ledgerPath?: string;
  readonly autoInstall?: (entry: InspectedPluginCandidate) => Promise<ScoutAutoInstallReceipt>;
  readonly now?: () => Date;
}

export function defaultPluginScoutPolicyPath(repoRoot: string): string {
  return join(resolve(repoRoot), 'graphs', 'policies', 'plugin-scout.yaml');
}

export function loadPluginScoutPolicy(policyPath: string): PluginScoutPolicy {
  const raw = parseYaml(readFileSync(policyPath, 'utf8')) as Record<string, unknown>;
  const asStringList = (key: string): string[] => {
    const val = raw[key];
    if (!Array.isArray(val) || !val.every((x) => typeof x === 'string')) {
      throw new Error(`plugin-scout policy missing string list '${key}'`);
    }
    return val;
  };
  const asNumber = (key: string): number => {
    const val = Number(raw[key]);
    if (!Number.isFinite(val)) throw new Error(`plugin-scout policy missing numeric '${key}'`);
    return val;
  };
  return {
    version: asNumber('version'),
    supportedClis: asStringList('supported_clis') as ScoutCliTarget[],
    minCandidatesPerCli: asNumber('min_candidates_per_cli'),
    allowedLicenses: asStringList('allowed_licenses'),
    blockedLicenses: asStringList('blocked_licenses'),
    minStars: asNumber('min_stars'),
    maxDaysSinceActivity: asNumber('max_days_since_activity'),
    blockedPermissions: asStringList('blocked_permissions'),
    blockedNetworkScopes: asStringList('blocked_network_scopes'),
    autoInstallMinScore: asNumber('auto_install_min_score'),
  };
}

export function inspectPluginCandidate(
  candidate: PluginScoutCandidate,
  policy: PluginScoutPolicy,
  workTags: readonly string[],
  now: Date,
): InspectedPluginCandidate {
  const reasons: string[] = [];
  const allowedLic = new Set(policy.allowedLicenses.map((l) => l.toUpperCase()));
  const blockedLic = new Set(policy.blockedLicenses.map((l) => l.toUpperCase()));
  const blockedPerm = new Set(policy.blockedPermissions.map((p) => p.toLowerCase()));
  const blockedNet = new Set(policy.blockedNetworkScopes.map((n) => n.toLowerCase()));

  // 1. License inspection
  const licNorm = (candidate.license ?? '').trim().toUpperCase();
  let licenseOk = true;
  if (!licNorm || licNorm === 'NONE' || licNorm === 'NOASSERTION') {
    licenseOk = false;
    reasons.push('license-missing');
  } else if (blockedLic.has(licNorm)) {
    licenseOk = false;
    reasons.push(`license-blocked:${licNorm}`);
  } else if (!allowedLic.has(licNorm)) {
    licenseOk = false;
    reasons.push(`license-not-approved:${licNorm}`);
  }

  // 2. Permissions inspection
  const badPerms = candidate.permissions.filter((p) => blockedPerm.has(p.trim().toLowerCase()));
  const permissionsOk = badPerms.length === 0;
  for (const p of badPerms) reasons.push(`permission-blocked:${p}`);

  // 3. Maintenance health inspection
  const lastMs = Date.parse(candidate.lastCommitAt);
  const msPerDay = 86_400_000; // 출처: ISO-8601 calendar day duration in ms
  const ageDays = Number.isFinite(lastMs) ? Math.max(0, (now.getTime() - lastMs) / msPerDay) : Number.POSITIVE_INFINITY;
  let maintenanceOk = true;
  if (!Number.isFinite(ageDays) || ageDays > policy.maxDaysSinceActivity) {
    maintenanceOk = false;
    reasons.push(`maintenance-stale:${Math.round(ageDays)}d`);
  }
  if (!Number.isFinite(candidate.stars) || candidate.stars < policy.minStars) {
    maintenanceOk = false;
    reasons.push(`maintenance-low-stars:${candidate.stars}`);
  }

  // 4. Security posture inspection
  const badNet = candidate.networkScopes.filter((n) => blockedNet.has(n.trim().toLowerCase()));
  let securityOk = true;
  if (candidate.accessesSecrets) {
    securityOk = false;
    reasons.push('security-secret-access');
  }
  for (const n of badNet) {
    securityOk = false;
    reasons.push(`security-blocked-network:${n}`);
  }

  const checks: PluginCheckColumns = {
    license: licenseOk ? 'pass' : 'fail',
    permissions: permissionsOk ? 'pass' : 'fail',
    maintenance: maintenanceOk ? 'pass' : 'fail',
    security: securityOk ? 'pass' : 'fail',
  };

  const workSet = new Set(workTags.map((t) => t.trim().toLowerCase()));
  const matchedTags = candidate.tags.filter((t) => workSet.has(t.trim().toLowerCase()));
  const basePassScore = (licenseOk ? 25 : 0) + (permissionsOk ? 25 : 0) + (maintenanceOk ? 20 : 0) + (securityOk ? 20 : 0);
  const relevanceBonus = matchedTags.length > 0 ? Math.min(10, matchedTags.length * 5) : 0;
  const score = basePassScore + relevanceBonus;

  let verdict: PluginScoutVerdict;
  if (reasons.length > 0) {
    verdict = 'reject';
  } else if (score >= policy.autoInstallMinScore && matchedTags.length > 0) {
    verdict = 'allow';
  } else {
    verdict = 'review';
  }

  return {
    candidate,
    verdict,
    score,
    checks,
    matchedTags,
    rejectionReasons: reasons,
  };
}

export async function runPluginScoutCycle(input: RunPluginScoutCycleInput): Promise<PluginScoutCycleReport> {
  const now = input.now ? input.now() : new Date();
  const collected: PluginScoutCandidate[] = [];
  const seenKey = new Set<string>();

  for (const collector of input.collectors) {
    const batch = await collector.collect();
    for (const item of batch) {
      const key = `${item.cli}:${item.id}`;
      if (seenKey.has(key)) continue;
      seenKey.add(key);
      collected.push(item);
    }
  }

  const inspected = collected
    .map((c) => inspectPluginCandidate(c, input.policy, input.workTags, now))
    .sort((a, b) => b.score - a.score || a.candidate.id.localeCompare(b.candidate.id));

  const perCliCounts: Record<ScoutCliTarget, number> = {
    'claude-code': 0,
    codex: 0,
    agy: 0,
  };
  for (const row of inspected) {
    perCliCounts[row.candidate.cli] = (perCliCounts[row.candidate.cli] ?? 0) + 1;
  }

  const coverageMet = input.policy.supportedClis.every(
    (cli) => (perCliCounts[cli] ?? 0) >= input.policy.minCandidatesPerCli,
  );
  const allowed = inspected.filter((r) => r.verdict === 'allow');
  const rejected = inspected.filter((r) => r.verdict === 'reject');

  const autoInstallReceipts: ScoutAutoInstallReceipt[] = [];
  if (input.autoInstall) {
    for (const entry of allowed) {
      autoInstallReceipts.push(await input.autoInstall(entry));
    }
  }

  const report: PluginScoutCycleReport = {
    schema: 1,
    runAt: now.toISOString(),
    perCliCounts,
    coverageMet,
    candidates: inspected,
    allowed,
    rejected,
    autoInstallReceipts,
  };

  if (input.ledgerPath) {
    mkdirSync(dirname(input.ledgerPath), { recursive: true });
    const tmp = `${input.ledgerPath}.${process.pid}.${Date.now()}.tmp`;
    writeFileSync(tmp, `${JSON.stringify(report, null, 2)}\n`, 'utf8');
    renameSync(tmp, input.ledgerPath);
  }

  return report;
}

if (import.meta.main) {
  try {
    const contextPath = process.env.ELANOUS_GRAPH_CONTEXT;
    const context = contextPath
      ? JSON.parse(readFileSync(contextPath, 'utf8')) as { input?: { vars?: { stateRoot?: string } } }
      : undefined;
    const root = context?.input?.vars?.stateRoot ?? process.env.ELANOUS_STATE_DIR ?? effectiveStateRoot();
    const dir = join(root, 'plugin-scout');
    const policy = loadPluginScoutPolicy(defaultPluginScoutPolicyPath(resolve(import.meta.dir, '../../..')));
    // Catalog crawlers can hand off normalized candidates without granting the scout install privileges.
    let feed: { candidates: PluginScoutCandidate[]; workTags?: string[] } = { candidates: [] };
    let feedMissing = false;
    try {
      feed = JSON.parse(readFileSync(join(dir, 'candidates.json'), 'utf8')) as typeof feed;
      if (!Array.isArray(feed.candidates)) throw new Error('plugin-scout feed must contain a candidates array');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      feedMissing = true;
    }
    const report = await runPluginScoutCycle({
      policy,
      collectors: [{ name: 'candidate-feed', collect: async () => feed.candidates }],
      workTags: feed.workTags ?? [],
      ledgerPath: join(dir, 'latest.json'),
    });
    console.log(JSON.stringify({
      outcome: report.coverageMet ? 'ok' : 'fail',
      perCliCounts: report.perCliCounts,
      ...(feedMissing ? { reason: 'candidate feed missing' } : !report.coverageMet ? { reason: 'candidate coverage below policy' } : {}),
    }));
  } catch (error) {
    console.log(JSON.stringify({ outcome: 'error', error: error instanceof Error ? error.message : String(error) }));
  }
}
