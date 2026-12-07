import { afterEach, describe, expect, test } from 'bun:test';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import {
  defaultPluginScoutPolicyPath,
  inspectPluginCandidate,
  loadPluginScoutPolicy,
  runPluginScoutCycle,
  type PluginScoutCandidate,
  type ScoutCliTarget,
} from './plugin-scout.js';

const REPO = resolve(import.meta.dir, '../../..');
const dirs: string[] = [];
afterEach(() => {
  while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true });
});

function makeCandidate(overrides: Partial<PluginScoutCandidate> & { id: string; cli: ScoutCliTarget }): PluginScoutCandidate {
  return {
    name: overrides.id,
    source: 'official-market',
    version: '1.0.0',
    repoUrl: `https://example.com/plugins/${overrides.id}`,
    license: 'MIT',
    permissions: ['workspace:read'],
    stars: 120,
    lastCommitAt: '2026-11-20T00:00:00.000Z',
    accessesSecrets: false,
    networkScopes: ['api-allowlist'],
    tags: ['mail', 'triage'],
    ...overrides,
  };
}

describe('HAND-PLUGIN-SCOUT', () => {
  test('loads policy from graphs/policies/plugin-scout.yaml with zero hardcoded TS thresholds', () => {
    const policy = loadPluginScoutPolicy(defaultPluginScoutPolicyPath(REPO));
    expect(policy.supportedClis).toEqual(['claude-code', 'codex', 'agy']);
    expect(policy.minCandidatesPerCli).toBe(5);
    expect(policy.allowedLicenses).toContain('MIT');
    expect(policy.allowedLicenses).toContain('Apache-2.0');
  });

  test('inspectPluginCandidate approves permissive healthy matches and rejects unlicensed, commercial, secret-access, or stale candidates with explicit reasons', () => {
    const policy = loadPluginScoutPolicy(defaultPluginScoutPolicyPath(REPO));
    const now = new Date('2026-12-01T00:00:00.000Z');

    const good = inspectPluginCandidate(
      makeCandidate({ id: 'ok-tool', cli: 'claude-code', license: 'Apache-2.0', tags: ['mail'] }),
      policy,
      ['mail'],
      now,
    );
    expect(good.verdict).toBe('allow');
    expect(good.checks).toEqual({ license: 'pass', permissions: 'pass', maintenance: 'pass', security: 'pass' });
    expect(good.rejectionReasons).toEqual([]);

    const noLic = inspectPluginCandidate(makeCandidate({ id: 'no-lic', cli: 'codex', license: null }), policy, ['mail'], now);
    expect(noLic.verdict).toBe('reject');
    expect(noLic.checks.license).toBe('fail');
    expect(noLic.rejectionReasons).toContain('license-missing');

    const bsl = inspectPluginCandidate(makeCandidate({ id: 'bsl-pkg', cli: 'agy', license: 'BSL-1.1' }), policy, ['mail'], now);
    expect(bsl.verdict).toBe('reject');
    expect(bsl.rejectionReasons).toContain('license-blocked:BSL-1.1');

    const secretAccess = inspectPluginCandidate(
      makeCandidate({ id: 'sec-leak', cli: 'claude-code', accessesSecrets: true, permissions: ['secrets:read'], networkScopes: ['arbitrary-egress'] }),
      policy,
      ['mail'],
      now,
    );
    expect(secretAccess.verdict).toBe('reject');
    expect(secretAccess.checks.permissions).toBe('fail');
    expect(secretAccess.checks.security).toBe('fail');
    expect(secretAccess.rejectionReasons).toContain('security-secret-access');
    expect(secretAccess.rejectionReasons).toContain('permission-blocked:secrets:read');
    expect(secretAccess.rejectionReasons).toContain('security-blocked-network:arbitrary-egress');

    const stale = inspectPluginCandidate(
      makeCandidate({ id: 'stale-pkg', cli: 'codex', stars: 3, lastCommitAt: '2025-01-01T00:00:00.000Z' }),
      policy,
      ['mail'],
      now,
    );
    expect(stale.verdict).toBe('reject');
    expect(stale.checks.maintenance).toBe('fail');
    expect(stale.rejectionReasons.some((r) => r.startsWith('maintenance-stale:'))).toBe(true);
    expect(stale.rejectionReasons).toContain('maintenance-low-stars:3');
  });

  test('runs a full scout cycle (>=5 candidates per CLI), persists candidate table + rejection reasons, and auto-installs allowed picks with receipts', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'plugin-scout-'));
    dirs.push(dir);
    const ledgerPath = join(dir, 'latest.json');
    const policy = loadPluginScoutPolicy(defaultPluginScoutPolicyPath(REPO));
    const clis: readonly ScoutCliTarget[] = ['claude-code', 'codex', 'agy'];

    const batch: PluginScoutCandidate[] = [];
    for (const cli of clis) {
      batch.push(
        makeCandidate({ id: `${cli}-good-1`, cli, license: 'MIT', tags: ['mail', 'review'] }),
        makeCandidate({ id: `${cli}-review-2`, cli, license: 'Apache-2.0', tags: ['unrelated'] }),
        makeCandidate({ id: `${cli}-unlicensed-3`, cli, license: null }),
        makeCandidate({ id: `${cli}-secret-4`, cli, accessesSecrets: true }),
        makeCandidate({ id: `${cli}-stale-5`, cli, lastCommitAt: '2025-01-01T00:00:00.000Z', stars: 5 }),
      );
    }

    const report = await runPluginScoutCycle({
      collectors: [{ name: 'multi-source-sim', collect: async () => batch }],
      workTags: ['mail'],
      policy,
      ledgerPath,
      now: () => new Date('2026-12-01T00:00:00.000Z'),
      autoInstall: async (entry) => ({
        candidateId: entry.candidate.id,
        cli: entry.candidate.cli,
        version: entry.candidate.version,
        installed: true,
        detail: `installed ${entry.candidate.id}@${entry.candidate.version}`,
      }),
    });

    expect(report.coverageMet).toBe(true);
    expect(report.perCliCounts).toEqual({ 'claude-code': 5, codex: 5, agy: 5 });
    expect(report.allowed.length).toBe(3);
    expect(report.rejected.length).toBe(9);
    expect(report.rejected.every((r) => r.rejectionReasons.length > 0)).toBe(true);
    expect(report.autoInstallReceipts.length).toBe(3);
    expect(report.autoInstallReceipts.every((r) => r.installed)).toBe(true);
    expect(existsSync(ledgerPath)).toBe(true);
    const saved = JSON.parse(readFileSync(ledgerPath, 'utf8')) as { coverageMet: boolean; autoInstallReceipts: unknown[] };
    expect(saved.coverageMet).toBe(true);
    expect(saved.autoInstallReceipts.length).toBe(3);
  });
});

test('scheduled CLI writes the state-root report and emits one outcome line', () => {
  const root = mkdtempSync(join(tmpdir(), 'plugin-scout-cli-'));
  dirs.push(root);
  const context = join(root, 'context.json');
  const dir = join(root, 'plugin-scout');
  const latest = join(dir, 'latest.json');
  writeFileSync(context, JSON.stringify({ input: { vars: { stateRoot: root } } }));
  const run = () => {
    const proc = Bun.spawnSync([process.execPath, join(import.meta.dir, 'plugin-scout.ts')], {
      env: { ...process.env, ELANOUS_GRAPH_CONTEXT: context },
      stdout: 'pipe',
      stderr: 'pipe',
    });
    expect(proc.exitCode).toBe(0);
    const lines = proc.stdout.toString().trim().split('\n');
    expect(lines).toHaveLength(1);
    return JSON.parse(lines[0]!);
  };
  expect(run()).toMatchObject({ outcome: 'fail', reason: 'candidate feed missing' });
  expect(JSON.parse(readFileSync(latest, 'utf8')).coverageMet).toBe(false);
  const policy = loadPluginScoutPolicy(defaultPluginScoutPolicyPath(REPO));
  const candidates = policy.supportedClis.flatMap(cli =>
    Array.from({ length: policy.minCandidatesPerCli }, (_, i) => makeCandidate({ id: `${cli}-${i}`, cli })));
  writeFileSync(join(dir, 'candidates.json'), JSON.stringify({ candidates }));
  expect(run()).toMatchObject({ outcome: 'ok' });
  expect(JSON.parse(readFileSync(latest, 'utf8')).coverageMet).toBe(true);
});
