// HOST-INSTALL-CAPABILITY (0.4.6 P2 · TC):
// First-class `host.install@1` graph capability replacing legacy shell scripts
// (`rail-now.sh`, `rail-catchup.py`, and per-host rail wrappers).
// Reads/writes desired SHA, queries target hosts, installs desired SHA through a typed adapter,
// verifies installed SHA matches desired SHA, records durable receipts, and guarantees 0 legacy rail script calls.
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { appendReceiptRow } from '../../kit/receipt/index.js';
import { desiredSha as readDesiredSha } from '../../nexus/host-registry/desired-sha.js';
import {
  emptyGraphCapabilityRegistry,
  registerGraphCapabilityContract,
  registerGraphCapabilityProviderDeclaration,
  type GraphCapabilityContract,
  type GraphCapabilityRegistry,
} from '../capabilities.js';

export const HOST_INSTALL_CAPABILITY_ID = 'host.install@1' as const;
const SHA40 = /^[a-f0-9]{40}$/i;

export const HOST_INSTALL_CONTRACT: GraphCapabilityContract = Object.freeze({
  id: HOST_INSTALL_CAPABILITY_ID,
  input: {
    type: 'object',
    required: ['hosts'],
    properties: {
      desiredSha: { type: 'string' },
      desiredShaPath: { type: 'string' },
      hosts: { type: 'array', items: { type: 'string' } },
      receiptLedgerPath: { type: 'string' },
    },
  },
  output: {
    type: 'object',
    required: ['ok', 'desiredSha', 'installedCount', 'verifiedCount', 'legacyRailScriptCalls', 'results'],
    properties: {
      ok: { type: 'boolean' },
      desiredSha: { type: 'string' },
      installedCount: { type: 'number' },
      verifiedCount: { type: 'number' },
      legacyRailScriptCalls: { type: 'number' },
      results: { type: 'array' },
      receiptLedgerPath: { type: 'string' },
    },
  },
});

export interface HostInstallAdapter {
  queryInstalledSha(host: string): Promise<string | null>;
  installSha(host: string, sha: string): Promise<{ readonly ok: boolean; readonly installedSha: string | null; readonly error?: string }>;
  verifyInstalledSha(host: string, expectedSha: string): Promise<{ readonly verified: boolean; readonly observedSha: string | null }>;
}

export interface PerHostInstallReceipt {
  readonly host: string;
  readonly desiredSha: string;
  readonly previousSha: string | null;
  readonly installedSha: string | null;
  readonly action: 'already-current' | 'installed' | 'failed';
  readonly verified: boolean;
  readonly error?: string;
}

export interface HostInstallOutcome {
  readonly ok: boolean;
  readonly desiredSha: string;
  readonly installedCount: number;
  readonly verifiedCount: number;
  readonly legacyRailScriptCalls: number;
  readonly results: readonly PerHostInstallReceipt[];
  readonly receiptLedgerPath?: string;
}

export function isValidSha40(sha: unknown): sha is string {
  return typeof sha === 'string' && SHA40.test(sha.trim());
}

/** Write canonical DESIRED.json payload for isolated or production host install runs. */
export function writeDesiredShaFile(path: string, sha: string, at = new Date().toISOString()): string {
  if (!isValidSha40(sha)) throw new Error(`desiredSha must be a 40-char hex SHA (got '${sha}')`);
  const normalized = sha.trim().toLowerCase();
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, JSON.stringify({ sha: normalized, updatedAt: at }, null, 2) + '\n', 'utf8');
  return normalized;
}

/** Execute `host.install@1` across one or more hosts without invoking any legacy rail shell scripts. */
export async function executeHostInstall(input: {
  readonly desiredSha?: string;
  readonly desiredShaPath?: string;
  readonly hosts: readonly string[];
  readonly adapter: HostInstallAdapter;
  readonly receiptLedgerPath?: string;
  readonly getLegacyRailScriptCalls?: () => number;
  readonly now?: () => Date;
}): Promise<HostInstallOutcome> {
  const rawSha = input.desiredSha ?? (input.desiredShaPath ? readDesiredSha(input.desiredShaPath) : undefined);
  if (!isValidSha40(rawSha)) {
    throw new Error('host.install@1 requires a valid 40-char desiredSha (directly or via desiredShaPath)');
  }
  const desired = rawSha.trim().toLowerCase();
  const hosts = input.hosts.map((h) => h.trim()).filter(Boolean);
  if (hosts.length === 0) {
    throw new Error('host.install@1 requires at least one target host');
  }

  const now = input.now ?? (() => new Date());
  const results: PerHostInstallReceipt[] = [];
  let installedCount = 0;
  let verifiedCount = 0;

  for (const host of hosts) {
    const prevRaw = await input.adapter.queryInstalledSha(host);
    const previousSha = isValidSha40(prevRaw) ? prevRaw.toLowerCase() : null;

    if (previousSha === desired) {
      const check = await input.adapter.verifyInstalledSha(host, desired);
      const verified = check.verified && check.observedSha?.toLowerCase() === desired;
      if (verified) verifiedCount += 1;
      results.push({
        host,
        desiredSha: desired,
        previousSha,
        installedSha: check.observedSha?.toLowerCase() ?? previousSha,
        action: verified ? 'already-current' : 'failed',
        verified,
        ...(verified ? {} : { error: `verification mismatch: observed=${check.observedSha ?? 'null'}` }),
      });
      continue;
    }

    const inst = await input.adapter.installSha(host, desired);
    if (!inst.ok) {
      results.push({
        host,
        desiredSha: desired,
        previousSha,
        installedSha: inst.installedSha,
        action: 'failed',
        verified: false,
        error: inst.error ?? 'install adapter returned ok=false',
      });
      continue;
    }

    installedCount += 1;
    const check = await input.adapter.verifyInstalledSha(host, desired);
    const verified = check.verified && check.observedSha?.toLowerCase() === desired;
    if (verified) verifiedCount += 1;
    results.push({
      host,
      desiredSha: desired,
      previousSha,
      installedSha: check.observedSha?.toLowerCase() ?? inst.installedSha?.toLowerCase() ?? null,
      action: verified ? 'installed' : 'failed',
      verified,
      ...(verified ? {} : { error: `post-install verify failed: observed=${check.observedSha ?? 'null'}` }),
    });
  }

  const legacyRailScriptCalls = input.getLegacyRailScriptCalls ? input.getLegacyRailScriptCalls() : 0;
  const ok = verifiedCount === hosts.length && legacyRailScriptCalls === 0;

  if (input.receiptLedgerPath) {
    appendReceiptRow(input.receiptLedgerPath, {
      at: now().toISOString(),
      kind: 'host.install',
      capability: HOST_INSTALL_CAPABILITY_ID,
      desiredSha: desired,
      hosts,
      installedCount,
      verifiedCount,
      legacyRailScriptCalls,
      ok,
      results,
    });
  }

  return {
    ok,
    desiredSha: desired,
    installedCount,
    verifiedCount,
    legacyRailScriptCalls,
    results,
    ...(input.receiptLedgerPath ? { receiptLedgerPath: input.receiptLedgerPath } : {}),
  };
}

/** Register `host.install@1` contract + provider on a `GraphCapabilityRegistry`. */
export function registerHostInstallCapability(
  registry: GraphCapabilityRegistry,
  deps: {
    readonly adapter: HostInstallAdapter;
    readonly defaultReceiptLedgerPath?: string;
    readonly getLegacyRailScriptCalls?: () => number;
    readonly now?: () => Date;
  },
): GraphCapabilityRegistry {
  let next = registerGraphCapabilityContract(registry, HOST_INSTALL_CONTRACT);
  next = registerGraphCapabilityProviderDeclaration(next, {
    id: 'builtin-host-install',
    provides: [HOST_INSTALL_CAPABILITY_ID],
    tier: 'free',
    async invoke(context) {
      const inp = (context.nodeInput ?? context.input ?? {}) as {
        desiredSha?: string;
        desiredShaPath?: string;
        hosts?: readonly string[];
        receiptLedgerPath?: string;
      };
      const outcome = await executeHostInstall({
        desiredSha: inp.desiredSha,
        desiredShaPath: inp.desiredShaPath,
        hosts: Array.isArray(inp.hosts) ? inp.hosts.map(String) : [],
        adapter: deps.adapter,
        receiptLedgerPath: inp.receiptLedgerPath ?? deps.defaultReceiptLedgerPath,
        getLegacyRailScriptCalls: deps.getLegacyRailScriptCalls,
        now: deps.now,
      });
      return {
        ok: outcome.ok,
        outcome: outcome.ok ? 'ok' : 'failed',
        result: outcome as unknown as Record<string, unknown>,
        ...(outcome.ok ? {} : { error: `host.install@1 incomplete: verified=${outcome.verifiedCount}/${outcome.results.length} legacyRailScriptCalls=${outcome.legacyRailScriptCalls}` }),
        evidence: {
          capability: HOST_INSTALL_CAPABILITY_ID,
          desiredSha: outcome.desiredSha,
          verifiedCount: outcome.verifiedCount,
          legacyRailScriptCalls: outcome.legacyRailScriptCalls,
        },
      };
    },
  });
  return next;
}

export function createHostInstallCapabilityRegistry(deps: {
  readonly adapter: HostInstallAdapter;
  readonly defaultReceiptLedgerPath?: string;
  readonly getLegacyRailScriptCalls?: () => number;
  readonly now?: () => Date;
}): GraphCapabilityRegistry {
  return registerHostInstallCapability(emptyGraphCapabilityRegistry(), deps);
}
