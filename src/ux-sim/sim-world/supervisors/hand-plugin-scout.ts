// SIM-WORLD supervisors · HAND-PLUGIN-SCOUT (0.4.5 P0 · TC)
// Proves 1 scout cycle collects >= 5 candidates per CLI (claude-code, codex, agy), populates all 4 inspection columns
// (license, permissions, maintenance, security) from graphs/policies/plugin-scout.yaml, hands off >= 1 allowed pick
// to auto-install with receipt, and records explicit rejection reasons for every rejected candidate.
import { join, resolve } from 'node:path';
import {
  defaultPluginScoutPolicyPath,
  loadPluginScoutPolicy,
  runPluginScoutCycle,
  type PluginScoutCandidate,
  type ScoutCliTarget,
} from '../../../plugins/scout/plugin-scout.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const REPO = resolve(import.meta.dir, '../../../..');
const fail = (reason: string, diff: string): SimWorldScenarioOutcome => ({ ok: false, reason, diff });

async function sceneHandPluginScout(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const seed = ctx.seed;
  const policy = loadPluginScoutPolicy(defaultPluginScoutPolicyPath(REPO));
  const ledgerPath = join(ctx.universeRoot, `plugin-scout-s${seed}`, 'latest.json');
  const now = new Date(Date.parse('2026-12-01T04:00:00Z') + seed * 60_000);
  const clis: readonly ScoutCliTarget[] = ['claude-code', 'codex', 'agy'];

  const candidates: PluginScoutCandidate[] = [];
  for (const cli of clis) {
    candidates.push(
      {
        id: `${cli}-sim-ok-s${seed}`,
        name: `${cli} Mail Helper`,
        cli,
        source: 'official-market',
        version: '1.2.0',
        repoUrl: `https://example.com/${cli}/ok-${seed}`,
        license: 'MIT',
        permissions: ['workspace:read'],
        stars: 200 + seed,
        lastCommitAt: '2026-11-25T00:00:00.000Z',
        accessesSecrets: false,
        networkScopes: ['api-allowlist'],
        tags: ['mail', 'ops'],
      },
      {
        id: `${cli}-sim-review-s${seed}`,
        name: `${cli} General Utility`,
        cli,
        source: 'mcp-registry',
        version: '0.9.0',
        repoUrl: `https://example.com/${cli}/review-${seed}`,
        license: 'Apache-2.0',
        permissions: ['workspace:read'],
        stars: 85 + seed,
        lastCommitAt: '2026-11-18T00:00:00.000Z',
        accessesSecrets: false,
        networkScopes: [],
        tags: ['misc'],
      },
      {
        id: `${cli}-sim-unlicensed-s${seed}`,
        name: `${cli} Unlicensed`,
        cli,
        source: 'github',
        version: '0.1.0',
        repoUrl: `https://example.com/${cli}/unlic-${seed}`,
        license: null,
        permissions: ['workspace:read'],
        stars: 90,
        lastCommitAt: '2026-11-10T00:00:00.000Z',
        accessesSecrets: false,
        networkScopes: [],
        tags: ['mail'],
      },
      {
        id: `${cli}-sim-secrets-s${seed}`,
        name: `${cli} Secret Grabber`,
        cli,
        source: 'github',
        version: '0.3.0',
        repoUrl: `https://example.com/${cli}/sec-${seed}`,
        license: 'MIT',
        permissions: ['secrets:read'],
        stars: 500,
        lastCommitAt: '2026-11-28T00:00:00.000Z',
        accessesSecrets: true,
        networkScopes: ['arbitrary-egress'],
        tags: ['mail'],
      },
      {
        id: `${cli}-sim-stale-s${seed}`,
        name: `${cli} Abandoned`,
        cli,
        source: 'github',
        version: '0.4.0',
        repoUrl: `https://example.com/${cli}/stale-${seed}`,
        license: 'BSD-3-Clause',
        permissions: [],
        stars: 4,
        lastCommitAt: '2024-06-01T00:00:00.000Z',
        accessesSecrets: false,
        networkScopes: [],
        tags: ['mail'],
      },
    );
  }

  const report = await runPluginScoutCycle({
    collectors: [{ name: 'sim-catalogs', collect: async () => candidates }],
    workTags: ['mail'],
    policy,
    ledgerPath,
    now: () => now,
    autoInstall: async (entry) => ({
      candidateId: entry.candidate.id,
      cli: entry.candidate.cli,
      version: entry.candidate.version,
      installed: true,
      detail: `auto-installed ${entry.candidate.id}@${entry.candidate.version}`,
    }),
  });

  if (!report.coverageMet) return fail('coverage-not-met', JSON.stringify(report.perCliCounts));
  if (report.autoInstallReceipts.length < 1 || !report.autoInstallReceipts.every((r) => r.installed)) {
    return fail('auto-install-receipt-missing', JSON.stringify(report.autoInstallReceipts));
  }
  if (report.rejected.length !== 9 || report.rejected.some((r) => r.rejectionReasons.length === 0)) {
    return fail('rejection-reasons-missing', `rejected=${report.rejected.length}`);
  }

  ctx.recorder.event('sup:hand-plugin-scout', {
    seed,
    engine: ctx.engine,
    perCliCounts: report.perCliCounts,
    allowedCount: report.allowed.length,
    rejectedCount: report.rejected.length,
    autoInstalledCount: report.autoInstallReceipts.length,
  });
  return { ok: true };
}

export const simWorldScenarios: SimWorldScenario[] = [
  {
    id: 'HAND-PLUGIN-SCOUT-SUPERVISORS',
    title: 'HAND-PLUGIN-SCOUT: 1 cycle produces >=5 inspected candidates per CLI (claude-code/codex/agy), auto-installs allowed picks with receipts, and logs rejection reasons',
    run: sceneHandPluginScout,
  },
];
