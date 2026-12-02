import { afterEach, describe, expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { parseWorkspaceConfig } from '../els/workspace-config.js';
import {
  retargetFederationForHost,
  resolveHqAddressFromFederation,
  updateFederationHqDeclaration,
} from '../federation/hq-retarget.js';
import { loadHqStandbyPolicy, parseHqStandbyPolicy } from './standby-policy.js';
import {
  computeBundleChecksum,
  detectHqSilence,
  failbackToPrimary,
  isSecretPath,
  planStandbyMirrorEntries,
  promoteStandbyHq,
  replicateToStandby,
  validatePromotionApproval,
  type StandbyGeneration,
  type StandbyStateBundle,
  type WarmStandbyPorts,
} from './warm-standby.js';

const tmpDirs: string[] = [];
afterEach(() => {
  for (const d of tmpDirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const SAMPLE_FEDERATION_YAML = `version: 1
root: /hq
hosts:
  hq-a: { ssh: hq-a.internal }
  hq-b: { ssh: hq-b.internal }
  hq-c: { ssh: hq-c.internal }
  worker-1: { ssh: worker-1.internal }
hq:
  authorityLocation: hq-a
  address: ssh://hq-a.internal
  standby:
    warm: hq-b
    cloud: hq-c
services:
  els: { launchd: dev.elanous.els }
  nexus: { launchd: com.elanous.nexus }
loops:
  guardian: { space: SUP }
seats:
  OP: { role: lead }
  HAND-01: {}
  HAND-17: { host: worker-1, remote: { allowed: true, hosts: [worker-1] } }
spaces:
  OP: { coordinator: OP }
  HND: { seats: [HAND-01, HAND-17] }
`;

function sampleBundle(yamlText = SAMPLE_FEDERATION_YAML): StandbyStateBundle {
  return {
    mail: [
      { id: 1, from: 'OP', to: 'DSP', body: 'assign cell', atMs: 1_000 },
      { id: 2, from: 'DSP', to: 'HAND-01', body: 'claim ok', atMs: 2_000 },
    ],
    cells: [
      { id: 'CELL-1', status: 'yellow', owner: 'OP', writer: 'HAND-01', updatedAtMs: 2_000 },
    ],
    landLedger: [{ id: 'L-1', kind: 'land', payload: 'pr#1', atMs: 1_500 }],
    stageLedger: [{ id: 'S-1', kind: 'stage', payload: 'ready', atMs: 1_600 }],
    nexusLedger: [{ id: 'N-1', kind: 'nexus', payload: 'online', atMs: 1_700 }],
    memory: [{ id: 'M-1', kind: 'fact', payload: 'hq-baseline', atMs: 1_800 }],
    seatState: { 'OP/state.json': '{"ok":true}', 'HAND-01/wip.json': '{"cell":"CELL-1"}' },
    federationYaml: yamlText,
  };
}

describe('hq-standby policy YAML', () => {
  test('loads canonical graphs/policies/hq-standby.yaml with approval-required default', () => {
    const policy = loadHqStandbyPolicy();
    expect(policy.version).toBe(1);
    expect(policy.autoPromote.enabled).toBe(false);
    expect(policy.autoPromote.tier2AutoPromote).toBe(false);
    expect(policy.autoPromote.requireApprovalFrom).toEqual(['OP', 'CROWN']);
    expect(policy.replication.secretsMirrorMode).toBe('keykeeper-host-to-host');
    expect(policy.replication.sameBuildRequired).toBe(true);
    expect(policy.replication.artifacts).toContain('msg/messages.db');
    expect(policy.replication.artifacts).toContain('federation.yaml');
    expect(policy.replication.artifacts).toContain('seat-state');
    expect(policy.remoteHands.hqAddressSource).toBe('federation.yaml');
  });

  test('rejects invalid version or unknown secrets_mirror_mode fail-closed', () => {
    expect(() => parseHqStandbyPolicy('version: 2\n')).toThrow('version must be 1');
    const badMirror = `version: 1
silence_threshold_sec: 300
rpo_target_sec: 600
rto_target_sec: 300
auto_promote: { enabled: false, require_approval_from: [OP], approval_ttl_sec: 600, tier2_auto_promote: false }
replication: { artifacts: [msg/messages.db], secrets_mirror_mode: bucket, same_build_required: true, standby_services: [els] }
tiers: { tier1_warm_standby: { kind: warm-standby, verify_before_promote: true }, tier2_cloud_vm: { kind: cloud-vm, require_golden_image_pin: true, same_procedure: true } }
failback: { reverse_replicate_before_cutover: true, fence_demoted_host: true, verify_zero_loss: true }
remote_hands: { hq_address_source: federation.yaml, auto_reconnect: true, reconnect_backoff_sec: 5 }
`;
    expect(() => parseHqStandbyPolicy(badMirror)).toThrow('keykeeper-host-to-host');
  });
});

describe('federation.yaml HQ address, standby, and retargeting', () => {
  test('parses hq.address and hq.standby, rejects undeclared standby hosts', () => {
    const ok = parseWorkspaceConfig(SAMPLE_FEDERATION_YAML, '/hq/.elanous/federation.yaml', '/hq');
    expect(ok.errors).toEqual([]);
    expect(ok.config?.hq?.authorityLocation).toBe('hq-a');
    expect(ok.config?.hq?.address).toBe('ssh://hq-a.internal');
    expect(ok.config?.hq?.standby).toEqual({ warm: 'hq-b', cloud: 'hq-c' });
    expect(resolveHqAddressFromFederation(ok.config!)).toEqual({
      host: 'hq-a',
      address: 'ssh://hq-a.internal',
      source: 'hq.address',
    });

    const bad = parseWorkspaceConfig(
      SAMPLE_FEDERATION_YAML.replace('warm: hq-b', 'warm: unknown-host'),
      '/hq/.elanous/federation.yaml',
      '/hq',
    );
    expect(bad.errors.join('\n')).toContain('hq.standby.warm must name a declared host');
  });

  test('retargetFederationForHost moves authority & address and converts target-host seats to local', () => {
    const parsed = parseWorkspaceConfig(SAMPLE_FEDERATION_YAML, '/hq/.elanous/federation.yaml', '/hq').config!;
    const retargeted = retargetFederationForHost(parsed, 'hq-b', { address: 'ssh://hq-b.internal', previousHost: 'hq-a' });
    expect(retargeted.hq?.authorityLocation).toBe('hq-b');
    expect(retargeted.hq?.address).toBe('ssh://hq-b.internal');
    expect(retargeted.seats['HAND-17']?.host).toBe('worker-1');
    expect(resolveHqAddressFromFederation(retargeted)).toEqual({
      host: 'hq-b',
      address: 'ssh://hq-b.internal',
      source: 'hq.address',
    });
    expect(() => retargetFederationForHost(parsed, 'undeclared-box')).toThrow('not declared');
  });

  test('updateFederationHqDeclaration updates authority and address round-trip', () => {
    const updated = updateFederationHqDeclaration(SAMPLE_FEDERATION_YAML, {
      authorityLocation: 'hq-b',
      address: 'ssh://hq-b.internal',
      standby: { warm: 'hq-a', cloud: 'hq-c' },
    });
    const parsed = parseWorkspaceConfig(updated, '/hq/.elanous/federation.yaml', '/hq');
    expect(parsed.errors).toEqual([]);
    expect(parsed.config?.hq?.authorityLocation).toBe('hq-b');
    expect(parsed.config?.hq?.address).toBe('ssh://hq-b.internal');
  });

  test('standby mirror planner covers federation.yaml, nexus, land, stage, and seat-state while excluding secrets from survival', () => {
    const root = mkdtempSync(join(tmpdir(), 'hq-standby-plan-'));
    tmpDirs.push(root);
    const write = (rel: string, body: string) => {
      mkdirSync(join(root, rel, '..'), { recursive: true });
      writeFileSync(join(root, rel), body);
    };
    write('federation.yaml', SAMPLE_FEDERATION_YAML);
    write('nexus/ledger.jsonl', '{"seq":1}\n');
    write('land/ledger.jsonl', '{"pr":1}\n');
    write('stage/ledger.jsonl', '{"stage":"ok"}\n');
    write('seat-state/OP/state.json', '{}');
    write('seat-state/secrets/key.pem', 'secret');

    const planned = planStandbyMirrorEntries(root);
    const rels = planned.map(i => i.rel);
    expect(rels).toContain('federation.yaml');
    expect(rels).toContain('nexus/ledger.jsonl');
    expect(rels).toContain('land/ledger.jsonl');
    expect(rels).toContain('stage/ledger.jsonl');
    expect(rels).toContain('seat-state/OP/state.json');
    expect(planned.filter(i => i.survival).some(i => isSecretPath(i.rel))).toBe(false);
    expect(isSecretPath('seat-state/secrets/key.pem')).toBe(true);
    expect(isSecretPath('secret_api')).toBe(true);
    expect(isSecretPath('auth.json.bak')).toBe(true);
    expect(isSecretPath('oauth-token.json')).toBe(true);
    expect(isSecretPath('seat-state/OP/state.json')).toBe(false);
  });

  test('retired ~/.elanous-standby scripts are removed so standby promotion uses one mirror path only', () => {
    const repoRoot = resolve(import.meta.dir, '../..');
    for (const retired of [
      'scripts/hq/hq-standby.sh',
      'scripts/hq/standby-promote.ts',
      'scripts/hq/standby-snapshot.ts',
      'scripts/hq/standby-verify.ts',
      'scripts/hq/standby-role.ts',
    ]) {
      expect(existsSync(join(repoRoot, retired))).toBe(false);
    }
  });
});

describe('warm-standby fail-closed contracts', () => {
  function makePorts(overrides: Partial<WarmStandbyPorts> = {}): WarmStandbyPorts {
    let clock = 100_000;
    const bundle = sampleBundle();
    return {
      nowMs: () => { clock += 500; return clock; },
      readHostBuildSha: async () => 'sha-v1',
      readHostSnapshot: async () => ({ seq: 10, bundle }),
      writeHostSnapshot: async () => {},
      mirrorSecretsViaKeykeeper: async () => ({ ok: true }),
      checkStandbyServices: async () => ({ ok: true, missing: [] }),
      fenceHost: async () => ({ ok: true }),
      provisionCloudVm: async (host) => ({ ok: true, address: `ssh://${host}.cloud` }),
      restoreStateBundle: async (_host, b) => b,
      applyFederationUp: async () => ({ steps: [], changed: 1, failed: 0, person: 0, exitCode: 0 }),
      publishFederationDeclaration: async () => {},
      reconnectRemoteHand: async () => ({ ok: true }),
      ...overrides,
    };
  }

  test('refuses replication on build mismatch, down standby service, or secret leak in seatState', async () => {
    const policy = loadHqStandbyPolicy();
    const mismatch = await replicateToStandby(
      { sourceHost: 'hq-a', targetHost: 'hq-b' },
      policy,
      makePorts({ readHostBuildSha: async h => (h === 'hq-a' ? 'sha-v1' : 'sha-v2') }),
    );
    expect(mismatch.ok).toBe(false);
    expect(mismatch.reason).toBe('build-sha-mismatch');

    const downSvc = await replicateToStandby(
      { sourceHost: 'hq-a', targetHost: 'hq-b' },
      policy,
      makePorts({ checkStandbyServices: async () => ({ ok: false, missing: ['nexus'] }) }),
    );
    expect(downSvc.ok).toBe(false);
    expect(downSvc.reason).toBe('standby-services-down:nexus');

    const leaked = await replicateToStandby(
      { sourceHost: 'hq-a', targetHost: 'hq-b' },
      policy,
      makePorts({
        readHostSnapshot: async () => ({
          seq: 11,
          bundle: { ...sampleBundle(), seatState: { 'secrets/auth.pem': 'leaked' } },
        }),
      }),
    );
    expect(leaked.ok).toBe(false);
    expect(leaked.reason).toBe('secret-in-state-bundle');
  });

  test('silence detection obeys policy threshold and approval default vs YAML auto-promote', () => {
    const policy = loadHqStandbyPolicy();
    const healthy = detectHqSilence({ primaryHost: 'hq-a', lastHeartbeatAtMs: 1_000, nowMs: 1_000 + 299_000, tier: 'warm-standby' }, policy);
    expect(healthy.silent).toBe(false);
    expect(healthy.action).toBe('healthy');

    const silentDefault = detectHqSilence({ primaryHost: 'hq-a', lastHeartbeatAtMs: 1_000, nowMs: 1_000 + 300_000, tier: 'warm-standby' }, policy);
    expect(silentDefault.silent).toBe(true);
    expect(silentDefault.action).toBe('request-approval');

    const autoPolicy = { ...policy, autoPromote: { ...policy.autoPromote, enabled: true } };
    expect(detectHqSilence({ primaryHost: 'hq-a', lastHeartbeatAtMs: 1_000, nowMs: 1_000 + 300_000, tier: 'warm-standby' }, autoPolicy).action).toBe('auto-promote');
    expect(detectHqSilence({ primaryHost: 'hq-a', lastHeartbeatAtMs: 1_000, nowMs: 1_000 + 300_000, tier: 'cloud-vm' }, autoPolicy).action).toBe('request-approval');
  });

  test('promotion refuses missing/invalid approval, corrupted checksum, fence failure, and unpinned cloud image', async () => {
    const policy = loadHqStandbyPolicy();
    const bundle = sampleBundle();
    const generation: StandbyGeneration = {
      generationId: '20261201T000000Z-s10',
      seq: 10,
      sourceHost: 'hq-a',
      targetHost: 'hq-b',
      buildSha: 'sha-v1',
      capturedAtMs: 90_000,
      checksum: computeBundleChecksum(bundle),
      bundle,
    };

    const noApproval = await promoteStandbyHq(
      { previousHqHost: 'hq-a', targetHost: 'hq-b', tier: 'warm-standby', generation, outageAtMs: 95_000, remoteHands: ['HAND-17'] },
      policy,
      makePorts(),
    );
    expect(noApproval.ok).toBe(false);
    expect(noApproval.reason).toBe('approval-required');

    expect(validatePromotionApproval({ id: 'A1', approver: 'GUEST', targetHost: 'hq-b', tier: 'warm-standby', issuedAtMs: 99_000, reason: 'go' }, 'hq-b', 'warm-standby', 100_000, policy).ok).toBe(false);
    expect(validatePromotionApproval({ id: 'A2', approver: 'OP', targetHost: 'hq-b', tier: 'warm-standby', issuedAtMs: 1_000, reason: 'go' }, 'hq-b', 'warm-standby', 2_000_000, policy).reason).toBe('approval-expired');

    const approval = { id: 'A3', approver: 'OP', targetHost: 'hq-b', tier: 'warm-standby' as const, issuedAtMs: 99_000, reason: 'hq-a hard outage' };
    const badChecksum = await promoteStandbyHq(
      { previousHqHost: 'hq-a', targetHost: 'hq-b', tier: 'warm-standby', generation: { ...generation, checksum: '0'.repeat(64) }, outageAtMs: 95_000, approval, remoteHands: ['HAND-17'] },
      policy,
      makePorts(),
    );
    expect(badChecksum.ok).toBe(false);
    expect(badChecksum.reason).toBe('checksum-mismatch');

    const fenceFail = await promoteStandbyHq(
      { previousHqHost: 'hq-a', targetHost: 'hq-b', tier: 'warm-standby', generation, outageAtMs: 95_000, approval, remoteHands: ['HAND-17'] },
      policy,
      makePorts({ fenceHost: async () => ({ ok: false, detail: 'unreachable-arbiter' }) }),
    );
    expect(fenceFail.ok).toBe(false);
    expect(fenceFail.reason).toBe('fence-failed');

    const cloudApproval = { id: 'A4', approver: 'CROWN', targetHost: 'hq-c', tier: 'cloud-vm' as const, issuedAtMs: 99_000, reason: 'tier2 emergency' };
    const unpinnedCloud = await promoteStandbyHq(
      { previousHqHost: 'hq-b', targetHost: 'hq-c', tier: 'cloud-vm', generation, outageAtMs: 95_000, approval: cloudApproval, remoteHands: ['HAND-17'] },
      policy,
      makePorts(),
    );
    expect(unpinnedCloud.ok).toBe(false);
    expect(unpinnedCloud.reason).toBe('golden-image-unpinned');

    const wrongShaCloud = await promoteStandbyHq(
      {
        previousHqHost: 'hq-b', targetHost: 'hq-c', tier: 'cloud-vm', generation, outageAtMs: 95_000,
        approval: cloudApproval,
        goldenImage: { imageId: 'img-1', buildSha: 'sha-stale', pinnedAtMs: 80_000, verified: true },
        remoteHands: ['HAND-17'],
      },
      policy,
      makePorts(),
    );
    expect(wrongShaCloud.ok).toBe(false);
    expect(wrongShaCloud.reason).toBe('golden-image-build-mismatch');
  });

  test('failback refuses build mismatch and succeeds with zero loss when builds match', async () => {
    const policy = loadHqStandbyPolicy();
    const mismatch = await failbackToPrimary(
      { temporaryHqHost: 'hq-b', primaryHost: 'hq-a', remoteHands: ['HAND-17'] },
      policy,
      makePorts({ readHostBuildSha: async h => (h === 'hq-b' ? 'sha-v1' : 'sha-old') }),
    );
    expect(mismatch.ok).toBe(false);
    expect(mismatch.reason).toBe('failback-build-sha-mismatch');

    const ok = await failbackToPrimary(
      { temporaryHqHost: 'hq-b', primaryHost: 'hq-a', primaryAddress: 'ssh://hq-a.internal', remoteHands: ['HAND-17'] },
      policy,
      makePorts(),
    );
    expect(ok.ok).toBe(true);
    expect(ok.zeroDataLoss).toBe(true);
    expect(ok.totalMailRestored).toBe(2);
    expect(ok.totalCellsRestored).toBe(1);
    expect(ok.reconnectedHands).toEqual(['HAND-17']);
  });
});
