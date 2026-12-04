import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { defaultPluginScoutPolicyPath, loadPluginScoutPolicy, runPluginScoutCycle, type PluginScoutCandidate, type ScoutCliTarget } from '../../../plugins/scout/plugin-scout.js';
import type { SimWorldScenario } from '../types.js';

const repo = resolve(import.meta.dir, '../../../..');
const clis: readonly ScoutCliTarget[] = ['claude-code', 'codex', 'agy'];
const missingCommand = 'plugin-scout-tick has no real-environment single-cycle command in graphs/triggers/recipes.yaml';
const missing = 'scout cycle does not hand off allowed candidates to HAND-PLUGIN-AUTOINSTALL';

export function inspectionFieldsMatch(actual: Record<string, unknown> | null | undefined, expected: { license: string; permissions: string; maintenance: string; security: string }): boolean {
  return actual?.license === expected.license && actual?.permissions === expected.permissions && actual?.maintenance === expected.maintenance && actual?.security === expected.security;
}

export function secretNetworkFieldsMatch(actual: Record<string, unknown> | null | undefined): boolean {
  return actual?.secretAccess === 'fail' && actual?.network === 'fail';
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'HAND-PLUGIN-SCOUT',
  title: 'Plugin scouting persists inspection and forwards approved work',
  async run(ctx) {
    const policy = loadPluginScoutPolicy(defaultPluginScoutPolicyPath(repo));
    const ledgerPath = join(ctx.universeRoot, 'cycle.json');
    const interruptedPath = join(ctx.universeRoot, 'interrupted.json');
    const candidates: PluginScoutCandidate[] = clis.flatMap((cli) => [
      { id: `${cli}-allowed`, cli, source: 'official-market' as const, license: 'MIT', permissions: ['workspace:read'], accessesSecrets: false, networkScopes: ['api-allowlist'], stars: 120, tags: ['mail'] },
      { id: `${cli}-review`, cli, source: 'mcp-registry' as const, license: 'MIT', permissions: [], accessesSecrets: false, networkScopes: [], stars: 120, tags: ['other'] },
      { id: `${cli}-unlicensed`, cli, source: 'github' as const, license: null, permissions: [], accessesSecrets: false, networkScopes: [], stars: 120, tags: ['mail'] },
      { id: `${cli}-secret`, cli, source: 'github' as const, license: 'MIT', permissions: ['secrets:read'], accessesSecrets: true, networkScopes: ['arbitrary-egress'], stars: 120, tags: ['mail'] },
      { id: `${cli}-stale`, cli, source: 'official-market' as const, license: 'MIT', permissions: [], accessesSecrets: false, networkScopes: [], stars: 3, tags: ['mail'] },
    ].map((c) => ({ ...c, name: c.id, version: '1.0.0', repoUrl: `https://example.invalid/${c.id}`,
      approvalPolicy: c.id.endsWith('-allowed') ? 'automatic' : c.id.endsWith('-review') ? 'manual' : 'deny',
      marketplace: c.id === 'claude-code-allowed' ? 'enterprise-workspace' : 'public',
      lastCommitAt: c.id.endsWith('-stale') ? '2025-01-01T00:00:00.000Z' : '2026-11-20T00:00:00.000Z' })));

    const collectors = (['official-market', 'mcp-registry', 'github'] as const).map((source) => ({ name: source, collect: async () => candidates.filter((candidate) => candidate.source === source) }));
    await runPluginScoutCycle({ collectors, workTags: ['mail'], policy, ledgerPath, now: () => new Date('2026-12-01T00:00:00.000Z') });
    const saved = JSON.parse(readFileSync(ledgerPath, 'utf8'));
    let stopped = '';
    try {
      await runPluginScoutCycle({ collectors: [collectors[0]!, { name: 'interrupted', collect: async () => { throw new Error('registry unavailable'); } }], workTags: ['mail'], policy, ledgerPath: interruptedPath, now: () => new Date('2026-12-01T00:00:00.000Z') });
    } catch (error) { stopped = error instanceof Error ? error.message : String(error); }
    const interrupted = existsSync(interruptedPath) ? JSON.parse(readFileSync(interruptedPath, 'utf8')) : null;
    const checks: Record<string, boolean> = {};
    const recipes = parseYaml(readFileSync(join(repo, 'graphs/triggers/recipes.yaml'), 'utf8')) as Record<string, { command?: unknown }>;
    const command = recipes['plugin-scout-tick']?.command;
    checks.realCycleCommand = typeof command === 'string' && command.trim().length > 0;
    checks.coverage = JSON.stringify(saved.perCliCounts) === JSON.stringify({ 'claude-code': 5, codex: 5, agy: 5 }) && saved.coverageMet === true;
    checks.fixtureMetadata = [
      { id: 'codex-allowed', approvalPolicy: 'automatic', marketplace: 'public' },
      { id: 'codex-review', approvalPolicy: 'manual', marketplace: 'public' },
      { id: 'codex-secret', approvalPolicy: 'deny', marketplace: 'public' },
      { id: 'claude-code-allowed', approvalPolicy: 'automatic', marketplace: 'enterprise-workspace' },
    ].every((expected) => saved.candidates.some((r: { candidate: { id: string; approvalPolicy: string; marketplace: string } }) => r.candidate.id === expected.id && r.candidate.approvalPolicy === expected.approvalPolicy && r.candidate.marketplace === expected.marketplace));
    const expected = {
      allowed: { verdict: 'allow', checks: { license: 'pass', permissions: 'pass', maintenance: 'pass', security: 'pass' }, reasons: [] },
      review: { verdict: 'review', checks: { license: 'pass', permissions: 'pass', maintenance: 'pass', security: 'pass' }, reasons: [] },
      unlicensed: { verdict: 'reject', checks: { license: 'fail', permissions: 'pass', maintenance: 'pass', security: 'pass' }, reasons: ['license-missing'] },
      secret: { verdict: 'reject', checks: { license: 'pass', permissions: 'fail', maintenance: 'pass', security: 'fail' }, reasons: ['permission-blocked:secrets:read', 'security-secret-access', 'security-blocked-network:arbitrary-egress'] },
      stale: { verdict: 'reject', checks: { license: 'pass', permissions: 'pass', maintenance: 'fail', security: 'pass' }, reasons: ['maintenance-stale:699d', 'maintenance-low-stars:3'] },
    } as const;
    checks.inspections = clis.every((cli) => Object.entries(expected).every(([id, value]) => {
      const row = saved.candidates.find((item: { candidate: { id: string } }) => item.candidate.id === `${cli}-${id}`);
      return row && row.verdict === value.verdict && inspectionFieldsMatch(row.checks, value.checks) && JSON.stringify(row.rejectionReasons) === JSON.stringify(value.reasons);
    }));
    checks.secretAndNetworkColumns = clis.every((cli) => {
      const row = saved.candidates.find((item: { candidate: { id: string } }) => item.candidate.id === `${cli}-secret`);
      return secretNetworkFieldsMatch(row?.checks);
    });
    checks.installHandoff = saved.autoInstallReceipts.some((receipt: { candidateId: string; installed: boolean }) => receipt.candidateId === 'codex-allowed' && receipt.installed === true);
    checks.recommendations = Array.isArray(saved.recommendations) && saved.recommendations.some((r: { candidateId: string; hand: string; slot: string }) => r.candidateId === 'codex-allowed' && r.hand === 'HAND-MAIL' && r.slot === 'mail');
    checks.approvalPolicy = Array.isArray(saved.approvalDecisions) && [
      { candidateId: 'codex-allowed', decision: 'allow' },
      { candidateId: 'codex-review', decision: 'pending' },
      { candidateId: 'codex-secret', decision: 'deny' },
    ].every((expected) => saved.approvalDecisions.some((r: { candidateId: string; decision: string }) => r.candidateId === expected.candidateId && r.decision === expected.decision));
    checks.marketplaceForwarding = Array.isArray(saved.marketplaceForwards) && saved.marketplaceForwards.some((r: { candidateId: string }) => r.candidateId === 'claude-code-allowed');
    checks.interrupted = stopped === 'registry unavailable' && interrupted?.status === 'interrupted' && interrupted?.reason === 'registry unavailable' && typeof interrupted?.runId === 'string' && interrupted?.candidates?.length === 6;
    ctx.recorder.event('hand-plugin-scout.checks', { checks, realCycleCommand: command ?? null, stopped, interrupted, counts: saved.perCliCounts, receipts: saved.autoInstallReceipts });
    const failed = Object.entries(checks).filter(([, ok]) => !ok).map(([name]) => name);
    if (failed.length) return { ok: false, reason: !checks.coverage || !checks.fixtureMetadata || !checks.inspections ? `scout contract failed: ${failed.join(', ')}` : !checks.realCycleCommand ? missingCommand : !checks.installHandoff ? missing : `scout contract failed: ${failed.join(', ')}`, diff: `failed checks: ${failed.join(', ')}` };
    return { ok: true };
  },
}];
