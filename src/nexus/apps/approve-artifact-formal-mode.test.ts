// APPROVE-ARTIFACT-FORMAL-NO-TEST-SHA (0.4.12 P0):
// Verifies that formal member publication (`verifiedMemberIssuer: true`) NEVER requires
// `ELANOUS_APPROVED_TEST_APP_ARTIFACT_SHA256` (or `ELANOUS_APPROVED_TEST_APP_UNTIL`),
// delegates artifact confirmation strictly to server-side `deploymentApprovals`,
// refuses fail-closed when owner approval is absent/pending or provider is missing,
// and keeps `ELANOUS_APPROVED_TEST_APP_ARTIFACT_SHA256` strictly enforced in test mode.

import { afterEach, describe, expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import {
  createDynamicAppArtifactApprover,
  createDynamicAppPublisher,
  useVerifiedMemberIssuer,
  type DeploymentGrantBinding,
  type DeploymentGrantProvider,
  type DynamicOwner,
} from './dynamic-app-publish.js';
import type { DeploymentApprovalProvider } from './app-deployment-approval-intent.js';

const REPO_ROOT = resolve(import.meta.dir, '../../..');
const sha = (value: string) => createHash('sha256').update(value).digest('hex');
const cleanups: Array<() => void> = [];

afterEach(() => {
  while (cleanups.length > 0) {
    try { cleanups.pop()!(); } catch { /* ignore cleanup errors */ }
  }
});

const OWNER: DynamicOwner = { memberId: 'mem-formal-1', userSlug: 'formaluser' };
const VALID_DIGEST = 'c'.repeat(64);
const OTHER_DIGEST = 'd'.repeat(64);
const RELAY_KEY_ID = '11111111-1111-4111-8111-111111111111';
const APPROVAL_ID = '22222222-2222-4222-8222-222222222222';
const SOURCE_HEAD = 'a'.repeat(40);
const CLAIM_KEY = 'b'.repeat(64);

describe('APPROVE-ARTIFACT-FORMAL-NO-TEST-SHA (0.4.12 P0): formal approval vs test-only SHA env', () => {
  test('createDynamicAppArtifactApprover enforces strict mode separation between formal and test modes', () => {
    // Formal mode with deploymentApprovals wired: approves valid sealed SHA-256 without test env
    const formal = createDynamicAppArtifactApprover({
      verifiedMemberIssuer: true,
      hasDeploymentApprovals: true,
      testApprovedArtifactSha256: undefined,
    });
    expect(formal(OWNER, 'run-1', 'my-app', VALID_DIGEST)).toBe(true);
    expect(formal(OWNER, 'run-1', 'my-app', 'not-a-sha256')).toBe(false);

    // Formal mode WITHOUT deploymentApprovals fails closed even if test env is set
    const formalNoProvider = createDynamicAppArtifactApprover({
      verifiedMemberIssuer: true,
      hasDeploymentApprovals: false,
      testApprovedArtifactSha256: VALID_DIGEST,
    });
    expect(formalNoProvider(OWNER, 'run-1', 'my-app', VALID_DIGEST)).toBe(false);

    // Test mode requires exact test env SHA-256 match
    const testModeMissing = createDynamicAppArtifactApprover({
      verifiedMemberIssuer: false,
      hasDeploymentApprovals: true,
      testApprovedArtifactSha256: undefined,
    });
    expect(testModeMissing(OWNER, 'run-1', 'my-app', VALID_DIGEST)).toBe(false);

    const testModeMatch = createDynamicAppArtifactApprover({
      verifiedMemberIssuer: false,
      hasDeploymentApprovals: true,
      testApprovedArtifactSha256: VALID_DIGEST,
    });
    expect(testModeMatch(OWNER, 'run-1', 'my-app', VALID_DIGEST)).toBe(true);
    expect(testModeMatch(OWNER, 'run-1', 'my-app', OTHER_DIGEST)).toBe(false);
  });

  test('formal member mode completes startApproval -> pollApproval without ELANOUS_APPROVED_TEST_APP_ARTIFACT_SHA256 or test expiry', async () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'formal-approve-')));
    cleanups.push(() => rmSync(root, { recursive: true, force: true }));
    const sourceRoot = join(root, 'sources');
    const sealRoot = join(root, 'seals');
    const runtimeRoot = join(root, 'runtime');
    for (const dir of [sourceRoot, sealRoot, runtimeRoot]) mkdirSync(dir, { recursive: true, mode: 0o700 });

    let ownerConfirmed = false;
    const deploymentApprovals: DeploymentApprovalProvider = {
      async start() {
        return {
          approvalId: APPROVAL_ID,
          approvalUrl: `https://api.elanous.ai/v1/members/deployment-approvals/${APPROVAL_ID}`,
          pendingExpiresAt: new Date(Date.now() + 60_000).toISOString(), // Source: #37893 (fixture approval window)
        };
      },
      async poll(binding) {
        if (!ownerConfirmed) return { status: 'pending' as const };
        return { status: 'approved' as const, expiresAt: binding.expiresAt };
      },
    };

    const grants = new Map<string, DeploymentGrantBinding>();
    const deploymentGrants: DeploymentGrantProvider = {
      async issue(request) {
        const grant: DeploymentGrantBinding = {
          ...request,
          grantId: 'grant-formal-1',
          grantVersion: 1,
        };
        grants.set(grant.grantId, grant);
        return grant;
      },
      async introspect(grantId) { return grants.get(grantId) ?? null; },
      async revoke(grantId) { grants.delete(grantId); },
      async revokeIssued(grantId) { grants.delete(grantId); },
    };

    const verifiedMemberIssuer = useVerifiedMemberIssuer({});
    expect(verifiedMemberIssuer).toBe(true);

    const publisher = createDynamicAppPublisher({
      sourceRoot: join(root, 'sources'),
      sealRoot: join(root, 'seals'),
      runtimeRoot: join(root, 'runtime'),
      appHost: { handle: async () => undefined } as never,
      verifiedMemberIssuer,
      issuerClaimKey: CLAIM_KEY,
      issuerSourceHead: SOURCE_HEAD,
      relayKeyId: () => RELAY_KEY_ID,
      deploymentGrants,
      deploymentApprovals,
      approveArtifact: createDynamicAppArtifactApprover({
        verifiedMemberIssuer,
        hasDeploymentApprovals: true,
        testApprovedArtifactSha256: undefined,
      }),
    });
    cleanups.push(() => { void publisher.close(); });

    const reserved = publisher.reserve(OWNER, 'run-formal-1', 'demo-app');
    mkdirSync(reserved.sourceRoot, { mode: 0o700 });
    mkdirSync(join(reserved.sourceRoot, 'backend'), { mode: 0o700 });
    const backend = 'export default { fetch() { return new Response("ok"); } };\n';
    writeFileSync(join(reserved.sourceRoot, 'backend/server.ts'), backend, { mode: 0o600 });
    writeFileSync(join(reserved.sourceRoot, 'ARCHITECTURE.md'), '# demo\n', { mode: 0o600 });
    writeFileSync(join(reserved.sourceRoot, 'source-artifact.json'), JSON.stringify({
      schemaVersion: 'source-artifact@1',
      root: reserved.sourceRoot,
      files: { 'ARCHITECTURE.md': sha('# demo\n'), 'backend/server.ts': sha(backend) },
      metadata: { runtime: { startCommand: ['bun', 'backend/server.ts'], healthPath: '/health' } },
      executed: false,
      published: false,
    }), { mode: 0o600 });

    // 1. startApproval succeeds in formal mode with ZERO test env vars set
    const started = await publisher.startApproval(OWNER, 'run-formal-1', 'demo-app', () => true);
    expect(started.status).toBe('approval-pending');
    expect(started.approvalUrl).toBe(`https://api.elanous.ai/v1/members/deployment-approvals/${APPROVAL_ID}`);

    // 2. Before owner confirms in browser, pollApproval stays pending
    const pending = await publisher.pollApproval(OWNER, 'run-formal-1', 'demo-app', () => true);
    expect(pending.status).toBe('approval-pending');

    // 3. After owner confirms in browser, pollApproval returns approval-approved
    ownerConfirmed = true;
    const approved = await publisher.pollApproval(OWNER, 'run-formal-1', 'demo-app', () => true);
    expect(approved.status).toBe('approval-approved');
  });

  test('src/nexus/index.ts wires createDynamicAppArtifactApprover instead of unconditional test SHA env check', () => {
    const nexusIndex = readFileSync(join(REPO_ROOT, 'src/nexus/index.ts'), 'utf8');
    expect(nexusIndex).toContain('approveArtifact: createDynamicAppArtifactApprover(');
  });
});
