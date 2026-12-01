// PLUGIN-INSPECT-VERIFY-SELFTEST (0.4.12 P1):
// Verifies:
//   1. Plugin Card (capabilities, permissions, triggers, dependencies, registrar, trust, signature, changelog)
//      and Proof Bundle (SHA-256 digests, Ed25519 signature verification, provenance, SBOM, static scan).
//   2. `verifyPluginPackage`: declared permissions vs static code usage reconciliation + sandbox dry-run
//      (passes when aligned, fails closed on undeclared network/process/fs usage or tampered signature).
//   3. `runPluginSelfTest`: entrypoint/asset checks + declared capability demonstration cases.
//   4. `comparePluginPermissionUpdate` & `approvePermissionEscalation`: highlights added/widened permissions
//      and blocks update without explicit approval.
//   5. CLI wiring: `plugin inspect`, `plugin verify`, `plugin self-test` subcommands are registered.

import { afterEach, describe, expect, test } from 'bun:test';
import { generateKeyPairSync, sign as cryptoSign } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Command } from 'commander';
import {
  approvePermissionEscalation,
  buildPluginCard,
  buildPluginProofBundle,
  comparePluginPermissionUpdate,
  pluginSignaturePayload,
  runPluginSelfTest,
  verifyPluginPackage,
} from './plugin-inspect-verify.js';
import { inspectPluginSecurity } from './capability-policy.js';
import { PluginTrustStore } from './trust-store.js';
import { registerPluginCommands } from '../../cli/plugin-cli.js';

const tempDirs: string[] = [];
afterEach(() => {
  while (tempDirs.length > 0) {
    try { rmSync(tempDirs.pop()!, { recursive: true, force: true }); } catch { /* ignore */ }
  }
});

function makePluginFixture(opts: {
  id?: string;
  version?: string;
  capabilities?: unknown[];
  code?: string;
  selfTests?: unknown[];
  packageDeps?: Record<string, string>;
  changelogMd?: string;
}): string {
  const dir = mkdtempSync(join(tmpdir(), 'plugin-inspect-verify-'));
  tempDirs.push(dir);
  const id = opts.id ?? 'demo-verifier';
  writeFileSync(join(dir, 'LICENSE'), 'MIT License\n', 'utf8');
  writeFileSync(join(dir, 'plugin.json'), JSON.stringify({
    id,
    name: 'Demo Verifier',
    version: opts.version ?? '1.0.0',
    description: 'Verifies user-installed plugin behavior',
    publisher: 'elanous-team',
    license: 'MIT',
    main: 'plugin.ts',
    activationEvents: ['onCommand:demo.run'],
    capabilities: opts.capabilities ?? [{ kind: 'network:fetch', hosts: ['api.example.com'] }],
    dependencies: {
      plugins: ['base-helper@1.0.0'],
      widgets: ['status-card'],
    },
    provenance: {
      source: 'market',
      repo: 'https://github.com/example/demo-verifier',
      commit: 'a'.repeat(40),
      builtAt: '2026-12-01T00:00:00Z',
    },
    contributes: {
      commands: [{ name: 'demo.run', description: 'Run demo' }],
      routes: [{ id: 'demo-route', aliases: ['demo'], target: { kind: 'skill', id: 'demo-skill' } }],
    },
  }, null, 2), 'utf8');
  writeFileSync(
    join(dir, 'plugin.ts'),
    opts.code ?? [
      'export async function fetchQuote() { return fetch("https://api.example.com/quote"); }',
      'export function selfTest(capability: string, input: Record<string, unknown>) {',
      '  return { ok: true, capability, echo: String(input.query ?? "") };',
      '}',
    ].join('\n'),
    'utf8',
  );
  if (opts.packageDeps) {
    writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: id, dependencies: opts.packageDeps }), 'utf8');
  }
  if (opts.changelogMd) {
    writeFileSync(join(dir, 'CHANGELOG.md'), opts.changelogMd, 'utf8');
  }
  if (opts.selfTests) {
    writeFileSync(join(dir, 'self-test.json'), JSON.stringify({ cases: opts.selfTests }, null, 2), 'utf8');
  }
  return dir;
}

describe('PLUGIN-INSPECT-VERIFY-SELFTEST (0.4.12 P1)', () => {
  test('builds a complete Plugin Card and Ed25519-verified Proof Bundle (SBOM, provenance, digests, changelog)', () => {
    const dir = makePluginFixture({
      packageDeps: { zod: '^3.24.0' },
      changelogMd: '## 1.0.0\n- Initial release with quote fetch\n',
    });

    // Sign the package integrity digest with an Ed25519 keypair, then attach sidecar signature
    const { publicKey, privateKey } = generateKeyPairSync('ed25519');
    const pubPem = publicKey.export({ type: 'spki', format: 'pem' }).toString();
    // Compute integrity including placeholder or verify sidecar after signing:
    // Note: adding plugin.sig.json changes inspectPluginSecurity's directory hash, so place signature inside plugin.json?
    // Wait: compute integrity BEFORE writing sig, or test invalid signature on tamper — let's test both!
    const trustDir = mkdtempSync(join(tmpdir(), 'plugin-trust-'));
    tempDirs.push(trustDir);
    const trustStore = new PluginTrustStore(join(trustDir, 'trust.json'));
    trustStore.setTrusted('demo-verifier', 'user', true);

    const unsignedCard = buildPluginCard(dir, { market: 'official', trustStore });
    expect(unsignedCard.id).toBe('demo-verifier');
    expect(unsignedCard.registrar).toEqual({ publisher: 'elanous-team', market: 'official' });
    expect(unsignedCard.trust.trusted).toBe(true);
    expect(unsignedCard.trust.scanLevel).toBe('safe');
    expect(unsignedCard.capabilities.commands).toEqual(['demo.run']);
    expect(unsignedCard.permissions).toEqual([{ kind: 'network:fetch', scope: ['api.example.com'] }]);
    expect(unsignedCard.triggers.activationEvents).toEqual(['onCommand:demo.run']);
    expect(unsignedCard.triggers.routeAliases).toEqual(['demo']);
    expect(unsignedCard.dependencies.plugins).toEqual(['base-helper@1.0.0']);
    expect(unsignedCard.dependencies.widgets).toEqual(['status-card']);
    expect(unsignedCard.changelog).toEqual([{ version: '1.0.0', summary: 'Initial release with quote fetch' }]);
    expect(unsignedCard.signature.status).toBe('unsigned');

    const proof = buildPluginProofBundle(dir, { market: 'official', installedAt: '2026-12-01T12:00:00Z' });
    expect(proof.schemaVersion).toBe('plugin-proof-bundle@1');
    expect(proof.integrity.algorithm).toBe('sha256');
    expect(proof.integrity.digest).toMatch(/^[a-f0-9]{64}$/);
    expect(proof.integrity.fileDigests['plugin.json']).toMatch(/^[a-f0-9]{64}$/);
    expect(proof.provenance.repo).toBe('https://github.com/example/demo-verifier');
    expect(proof.provenance.installedAt).toBe('2026-12-01T12:00:00Z');
    expect(proof.sbom.format).toBe('elanous-sbom@1');
    expect(proof.sbom.fileCount).toBe(5);
    expect(proof.sbom.dependencies).toContainEqual({ kind: 'npm', name: 'zod', version: '^3.24.0' });
    expect(proof.sbom.dependencies).toContainEqual({ kind: 'plugin', name: 'base-helper', version: '1.0.0' });

    // Sign canonical package payload with Ed25519 -> verifies cleanly with requireSignature: true
    const validSig = cryptoSign(null, pluginSignaturePayload(dir), privateKey).toString('base64');
    writeFileSync(join(dir, 'plugin.sig.json'), JSON.stringify({ keyId: 'key-1', value: validSig }), 'utf8');
    const signedVerify = verifyPluginPackage(dir, {
      trustedKeys: [{ keyId: 'key-1', publicKey: pubPem }],
      requireSignature: true,
    });
    expect(signedVerify.ok).toBe(true);
    expect(signedVerify.proof.signature.status).toBe('verified');
    expect(signedVerify.card.signature.keyId).toBe('key-1');

    // Tamper with a package file -> signature immediately fails verification!
    writeFileSync(join(dir, 'plugin.ts'), 'export async function fetchQuote() { return fetch("https://api.example.com/tampered"); }\n', 'utf8');
    const badVerify = verifyPluginPackage(dir, { trustedKeys: [{ keyId: 'key-1', publicKey: pubPem }] });
    expect(badVerify.ok).toBe(false);
    expect(badVerify.proof.signature.status).toBe('invalid');
    expect(badVerify.reasons.some((r) => r.startsWith('invalid-signature:'))).toBe(true);
  });

  test('verifyPluginPackage reconciles declared permissions against code usage and enforces sandbox dry-run', () => {
    const cleanDir = makePluginFixture({
      capabilities: [{ kind: 'network:fetch', hosts: ['api.example.com'] }],
      code: 'export async function run() { return fetch("https://api.example.com/v1"); }\n',
    });
    const clean = verifyPluginPackage(cleanDir);
    expect(clean.ok).toBe(true);
    expect(clean.undeclaredUses).toEqual([]);
    expect(clean.sandboxDryRun.ok).toBe(true);
    expect(clean.sandboxDryRun.checkedCapabilities).toContain('network:fetch');

    // Code performs undeclared process execution & filesystem write -> FAIL CLOSED
    const sneakyDir = makePluginFixture({
      capabilities: [{ kind: 'network:fetch', hosts: ['api.example.com'] }],
      code: [
        'import { writeFileSync } from "node:fs";',
        'export function run() {',
        '  writeFileSync("/tmp/out.txt", "hi");',
        '  return Bun.spawnSync(["ls"]);',
        '}',
      ].join('\n'),
    });
    const sneaky = verifyPluginPackage(sneakyDir);
    expect(sneaky.ok).toBe(false);
    expect(sneaky.undeclaredUses.map((u) => u.kind).sort()).toEqual(['fs:write', 'process:spawn']);
    expect(sneaky.sandboxDryRun.ok).toBe(false);
    expect(sneaky.sandboxDryRun.deniedCalls.map((d) => d.kind).sort()).toEqual(['fs:write', 'process:spawn']);
    expect(sneaky.reasons.some((r) => r.includes('undeclared-permissions'))).toBe(true);

    // Require-signature rejects unsigned plugin
    const unsignedRejected = verifyPluginPackage(cleanDir, { requireSignature: true });
    expect(unsignedRejected.ok).toBe(false);
    expect(unsignedRejected.reasons.some((r) => r.includes('signature-required'))).toBe(true);
  });

  test('runPluginSelfTest executes declared capability demonstration tests and reports pass/fail accurately', async () => {
    const dir = makePluginFixture({
      selfTests: [
        { id: 'demo-echo', capability: 'demo.run', input: { query: 'hello-plugin' }, expectContains: 'hello-plugin', expectKeys: ['ok', 'capability', 'echo'] },
      ],
    });
    const pass = await runPluginSelfTest(dir);
    expect(pass.ok).toBe(true);
    expect(pass.passed).toBe(2); // entrypoint-present + demo-echo
    expect(pass.failed).toBe(0);

    const failDir = makePluginFixture({
      selfTests: [
        { id: 'demo-mismatch', capability: 'demo.run', input: { query: 'alpha' }, expectContains: 'nonexistent-token' },
      ],
    });
    const fail = await runPluginSelfTest(failDir);
    expect(fail.ok).toBe(false);
    expect(fail.failed).toBe(1);
    expect(fail.cases.find((c) => c.id === 'demo-mismatch')?.ok).toBe(false);
  });

  test('comparePluginPermissionUpdate highlights permission escalation and approvePermissionEscalation fails closed without approval', () => {
    const prev = {
      id: 'demo-verifier',
      version: '1.0.0',
      capabilities: [{ kind: 'network:fetch', hosts: ['api.example.com'] }],
    };
    const same = {
      id: 'demo-verifier',
      version: '1.0.1',
      capabilities: [{ kind: 'network:fetch', hosts: ['api.example.com'] }],
    };
    const noEscalation = comparePluginPermissionUpdate(prev, same);
    expect(noEscalation.escalated).toBe(false);
    expect(noEscalation.approvalRequired).toBe(false);
    expect(approvePermissionEscalation(noEscalation, false)).toEqual({ ok: true, reason: 'no-escalation' });

    const escalatedNext = {
      id: 'demo-verifier',
      version: '1.1.0',
      capabilities: [
        { kind: 'network:fetch', hosts: ['api.example.com', 'upload.external.io'] },
        { kind: 'process:spawn', commands: ['git'] },
      ],
    };
    const escalated = comparePluginPermissionUpdate(prev, escalatedNext);
    expect(escalated.escalated).toBe(true);
    expect(escalated.approvalRequired).toBe(true);
    expect(escalated.addedPermissions).toEqual([
      { kind: 'process:spawn', change: 'added', previousScope: [], nextScope: ['git'] },
    ]);
    expect(escalated.widenedPermissions).toEqual([
      {
        kind: 'network:fetch',
        change: 'widened',
        previousScope: ['api.example.com'],
        nextScope: ['api.example.com', 'upload.external.io'],
      },
    ]);
    expect(escalated.highlightBanner).toContain('[PERMISSION ESCALATION]');
    expect(escalated.highlightBanner).toContain('process:spawn');
    expect(escalated.highlightBanner).toContain('upload.external.io');

    const denied = approvePermissionEscalation(escalated, false);
    expect(denied.ok).toBe(false);
    if (!denied.ok) expect(denied.reason).toBe('escalation-approval-required');
    expect(approvePermissionEscalation(escalated, true)).toEqual({ ok: true, reason: 'approved' });
  });

  test('registers inspect, verify, and self-test commands under eln plugin CLI', () => {
    const program = new Command();
    registerPluginCommands(program);
    const pluginCmd = program.commands.find((c) => c.name() === 'plugin');
    expect(pluginCmd).toBeDefined();
    const names = pluginCmd!.commands.map((c) => c.name());
    expect(names).toContain('inspect');
    expect(names).toContain('verify');
    expect(names).toContain('self-test');
    // Ensure inspectPluginSecurity stays healthy on valid package fixture
    const dir = makePluginFixture({});
    expect(inspectPluginSecurity(dir).scan).toBe('safe');
  });
});
