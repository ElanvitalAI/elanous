import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadHostTagSchema, tagError } from '../../kit/resource-facts/host-tags.js';
import { readReceiptRows } from '../../kit/receipt/index.js';
import {
  HOST_INSTALL_CAPABILITY_ID,
  createHostInstallCapabilityRegistry,
  executeHostInstall,
  writeDesiredShaFile,
  type HostInstallAdapter,
} from './host-install.js';

const temps: string[] = [];
afterEach(() => {
  while (temps.length) rmSync(temps.pop()!, { recursive: true, force: true });
});

function createInMemoryHostAdapter(initial: Record<string, string | null>): {
  readonly adapter: HostInstallAdapter;
  readonly state: Map<string, string | null>;
} {
  const state = new Map<string, string | null>(Object.entries(initial));
  const adapter: HostInstallAdapter = {
    async queryInstalledSha(host) {
      return state.get(host) ?? null;
    },
    async installSha(host, sha) {
      state.set(host, sha);
      return { ok: true, installedSha: sha };
    },
    async verifyInstalledSha(host, expectedSha) {
      const observedSha = state.get(host) ?? null;
      return { verified: observedSha === expectedSha, observedSha };
    },
  };
  return { adapter, state };
}

describe('HOST-INSTALL-CAPABILITY', () => {
  test('installs and verifies identical desired SHA across 2 test-universe hosts with receipt and 0 legacy rail script calls', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'host-install-cap-'));
    temps.push(dir);
    const desiredPath = join(dir, 'DESIRED.json');
    const ledgerPath = join(dir, 'receipts', 'host-install.jsonl');
    const targetSha = 'a1b2c3d4e5f60718293a4b5c6d7e8f9012345678';
    const oldSha = '0000000000000000000000000000000000000001';
    writeDesiredShaFile(desiredPath, targetSha, '2026-12-01T00:00:00.000Z');

    let legacyRailScriptCalls = 0;
    const { adapter, state } = createInMemoryHostAdapter({
      'sim-worker-1': oldSha,
      'sim-worker-2': null,
    });

    const outcome = await executeHostInstall({
      desiredShaPath: desiredPath,
      hosts: ['sim-worker-1', 'sim-worker-2'],
      adapter,
      receiptLedgerPath: ledgerPath,
      getLegacyRailScriptCalls: () => legacyRailScriptCalls,
      now: () => new Date('2026-12-01T00:01:00.000Z'),
    });

    expect(outcome.ok).toBe(true);
    expect(outcome.desiredSha).toBe(targetSha);
    expect(outcome.installedCount).toBe(2);
    expect(outcome.verifiedCount).toBe(2);
    expect(outcome.legacyRailScriptCalls).toBe(0);
    expect(state.get('sim-worker-1')).toBe(targetSha);
    expect(state.get('sim-worker-2')).toBe(targetSha);

    const receipts = readReceiptRows(ledgerPath);
    expect(receipts.length).toBe(1);
    expect(receipts[0]).toMatchObject({
      kind: 'host.install',
      capability: HOST_INSTALL_CAPABILITY_ID,
      desiredSha: targetSha,
      installedCount: 2,
      verifiedCount: 2,
      legacyRailScriptCalls: 0,
      ok: true,
    });

    // Re-running when already at desired SHA skips install and still verifies both hosts
    const second = await executeHostInstall({
      desiredSha: targetSha,
      hosts: ['sim-worker-1', 'sim-worker-2'],
      adapter,
      getLegacyRailScriptCalls: () => legacyRailScriptCalls,
    });
    expect(second.ok).toBe(true);
    expect(second.installedCount).toBe(0);
    expect(second.verifiedCount).toBe(2);
    expect(second.results.every((r) => r.action === 'already-current' && r.verified)).toBe(true);
  });

  test('registers host.install@1 in GraphCapabilityRegistry and rejects legacy rail script usage', async () => {
    const { adapter } = createInMemoryHostAdapter({ 'sim-a': null, 'sim-b': null });
    let legacyCalls = 1; // Simulate unauthorized legacy rail-now.sh / rail-catchup.py invocation
    const reg = createHostInstallCapabilityRegistry({
      adapter,
      getLegacyRailScriptCalls: () => legacyCalls,
    });
    const provider = reg.providers.find((p) => p.provides.includes(HOST_INSTALL_CAPABILITY_ID));
    expect(provider).toBeDefined();

    const targetSha = 'ffffffffffffffffffffffffffffffffffffffff';
    const inv = await provider!.invoke({
      graphId: 'test-host-install',
      runId: 'run-1',
      nodeId: 'install',
      capabilityId: HOST_INSTALL_CAPABILITY_ID,
      nodeInput: { desiredSha: targetSha, hosts: ['sim-a', 'sim-b'] },
    } as never);
    expect(inv.ok).toBe(false);
    expect((inv.result as { legacyRailScriptCalls?: number } | undefined)?.legacyRailScriptCalls).toBe(1);
  });
});

test('the host registry admits the dotnet capability tag', () => {
  expect(tagError('capability:dotnet', loadHostTagSchema())).toBeNull();
});
