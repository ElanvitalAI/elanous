// VAULT-CREDENTIAL-DOCTOR · `eln secret status [--json]` — batch credential status, values 0.
// Registered under the existing `secret` command in secret-cli.ts.

import type { Command } from 'commander';
import { lstatSync, readdirSync } from 'node:fs';
import { homedir, hostname } from 'node:os';
import { elanousConfigDir } from '../nexus/config/paths.js';
import {
  collectSecretInventory,
  type InventoryFlag,
  type InventoryFs,
  type InventoryVaultRow,
} from '../nexus/config/secrets/vault/inventory.js';
import { readVaultMeta, type VaultItemKind, type VaultItemMeta } from '../nexus/config/secrets/vault/meta.js';
import { defaultVaultDir, vaultEnvelopePath } from '../nexus/config/secrets/vault/store.js';
import { defaultVaultEventSink, vaultEvent, type VaultEventSink } from '../nexus/config/secrets/vault/events.js';
import { readLeaseRecords, secretLeaseStorePath, type LeaseRecord } from '../secret/lease-store.js';
import { readStaticLeaseRecords, staticLeaseStatus, type StaticLeaseRecord } from '../secret/static-lease.js';

export type SecretStatusState = 'valid' | 'expiring' | 'expired' | 'missing';

export interface SecretStatusItem {
  readonly name: string;
  readonly kind: VaultItemKind;
  readonly provider: string;
  readonly status: SecretStatusState;
  readonly expiry: string | null;
  readonly users: readonly string[];
  readonly flags: readonly InventoryFlag[];
}

export interface SecretStatusReport {
  readonly version: 1;
  readonly generatedAt: string;
  readonly host: string;
  readonly items: readonly SecretStatusItem[];
  readonly summary: {
    readonly total: number;
    readonly valid: number;
    readonly expiring: number;
    readonly expired: number;
    readonly missing: number;
  };
}

export interface SecretStatusCliDeps {
  home?: string;
  configDir?: string;
  vaultDir?: string;
  fs?: InventoryFs;
  now?: () => Date;
  uid?: number;
  host?: string;
  expiringWithinMs?: number;
  emit?: VaultEventSink;
  output?: { log: (line: string) => void; error: (line: string) => void };
  setExitCode?: (code: number) => void;
  readStaticLeases?: (configDir: string) => readonly StaticLeaseRecord[];
  readOauthLeases?: (path: string) => readonly LeaseRecord[];
}

const nodeInventoryFs: InventoryFs = {
  lstat(path) {
    try { return lstatSync(path); } catch { return undefined; }
  },
  readdir(path) { return readdirSync(path); },
};

function classifyStatus(row: InventoryVaultRow): SecretStatusState {
  if (row.presence === 'missing' || row.presence === 'empty') return 'missing';
  if (row.flags.includes('expired')) return 'expired';
  if (row.flags.includes('expiring')) return 'expiring';
  return 'valid';
}

function oauthAccountFromId(id: string, provider: string): string | undefined {
  const prefix = `oauth:${provider}:`;
  return id.startsWith(prefix) ? id.slice(prefix.length) : undefined;
}

function collectUsers(
  row: InventoryVaultRow,
  staticLeases: readonly StaticLeaseRecord[],
  oauthLeases: readonly LeaseRecord[],
  externalPathsByProvider: ReadonlyMap<string, readonly string[]>,
  nowMs: number,
): readonly string[] {
  const users = new Set<string>();
  users.add(row.ownerHost);
  for (const host of row.allowedHosts) users.add(host);
  for (const lease of staticLeases) {
    if (staticLeaseStatus(lease, nowMs) !== 'active') continue;
    if (lease.id === row.id || `cred:${lease.id}` === row.id) users.add(lease.target);
  }
  if (row.kind === 'oauth') {
    const account = oauthAccountFromId(row.id, row.provider);
    for (const lease of oauthLeases) {
      if (lease.revokedAt !== undefined || lease.expiresAt <= nowMs) continue;
      if (lease.provider !== row.provider) continue;
      if (account && lease.account !== account) continue;
      users.add(lease.target.kind === 'host' ? lease.target.host : lease.target.path);
    }
  }
  for (const extPath of externalPathsByProvider.get(row.provider) ?? []) users.add(extPath);
  return [...users].sort();
}

export interface CollectSecretStatusInput {
  readonly home: string;
  readonly configDir: string;
  readonly vaultDir: string;
  readonly items: readonly VaultItemMeta[];
  readonly envelopePath: (id: string) => string;
  readonly fs: InventoryFs;
  readonly now: Date;
  readonly uid: number;
  readonly host: string;
  readonly expiringWithinMs?: number;
  readonly staticLeases: readonly StaticLeaseRecord[];
  readonly oauthLeases: readonly LeaseRecord[];
}

export function collectSecretStatus(input: CollectSecretStatusInput): SecretStatusReport {
  const inventory = collectSecretInventory({
    home: input.home,
    configDir: input.configDir,
    vaultDir: input.vaultDir,
    items: input.items,
    envelopePath: input.envelopePath,
    fs: input.fs,
    now: input.now,
    uid: input.uid,
    host: input.host,
    ...(input.expiringWithinMs !== undefined ? { expiringWithinMs: input.expiringWithinMs } : {}),
  });

  const externalPathsByProvider = new Map<string, string[]>();
  for (const ext of inventory.external) {
    const list = externalPathsByProvider.get(ext.provider) ?? [];
    list.push(ext.path);
    externalPathsByProvider.set(ext.provider, list);
  }

  const nowMs = input.now.getTime();
  const counts = { valid: 0, expiring: 0, expired: 0, missing: 0 };
  const items: SecretStatusItem[] = inventory.items.map((row) => {
    const status = classifyStatus(row);
    counts[status] += 1;
    return {
      name: row.id,
      kind: row.kind,
      provider: row.provider,
      status,
      expiry: row.expiresAt ?? null,
      users: collectUsers(row, input.staticLeases, input.oauthLeases, externalPathsByProvider, nowMs),
      flags: row.flags,
    };
  });

  return {
    version: 1,
    generatedAt: input.now.toISOString(),
    host: input.host,
    items,
    summary: { total: items.length, ...counts },
  };
}

export function renderSecretStatus(report: SecretStatusReport): string[] {
  const s = report.summary;
  const lines = [
    `secret status · host=${report.host} · total=${s.total} · valid=${s.valid} · expiring=${s.expiring} · expired=${s.expired} · missing=${s.missing} · values=0`,
  ];
  for (const item of report.items) {
    lines.push([
      item.name,
      item.status,
      `expiry=${item.expiry ?? '-'}`,
      `users=${item.users.join(',') || '-'}`,
    ].join('\t'));
  }
  return lines;
}

export function registerSecretStatusCommand(secret: Command, deps: SecretStatusCliDeps = {}): Command {
  const io = deps.output ?? console;
  const exit = deps.setExitCode ?? ((code: number) => { process.exitCode = code; });
  return secret.command('status')
    .description('Report credential name, status, expiry, and usage locations (never values).')
    .option('--json', 'machine-readable output')
    .allowExcessArguments(false)
    .action((opts: { json?: boolean }) => {
      const now = (deps.now ?? (() => new Date()))();
      const emit = deps.emit ?? defaultVaultEventSink;
      const configDir = deps.configDir ?? elanousConfigDir();
      const vaultDir = deps.vaultDir ?? defaultVaultDir();

      let items: readonly VaultItemMeta[];
      try {
        items = readVaultMeta(vaultDir).items;
      } catch (error) {
        const code = error instanceof Error && /^VAULT_[A-Z_]+$/.test(error.message) ? error.message : 'VAULT_META_UNREADABLE';
        io.error(`secret status: vault metadata unreadable (${code})`);
        emit(vaultEvent('inventory', { reason: code }, now, 'warn'));
        exit(1);
        return;
      }

      let oauthLeases: readonly LeaseRecord[];
      try {
        oauthLeases = (deps.readOauthLeases ?? readLeaseRecords)(secretLeaseStorePath(configDir));
      } catch {
        io.error('secret status: oauth lease store unreadable');
        emit(vaultEvent('inventory', { reason: 'OAUTH_LEASE_STORE_UNREADABLE' }, now, 'warn'));
        exit(1);
        return;
      }

      const staticLeases = (deps.readStaticLeases ?? readStaticLeaseRecords)(configDir);
      const report = collectSecretStatus({
        home: deps.home ?? (process.env.HOME || homedir()),
        configDir,
        vaultDir,
        items,
        envelopePath: (id) => vaultEnvelopePath(vaultDir, id),
        fs: deps.fs ?? nodeInventoryFs,
        now,
        uid: deps.uid ?? (typeof process.getuid === 'function' ? process.getuid() : -1),
        host: deps.host ?? hostname().toLowerCase().replace(/\.local$/, ''),
        ...(deps.expiringWithinMs !== undefined ? { expiringWithinMs: deps.expiringWithinMs } : {}),
        staticLeases,
        oauthLeases,
      });

      const risky = report.summary.expiring + report.summary.expired + report.summary.missing;
      emit(vaultEvent('inventory', {
        items: report.summary.total,
        external: 0,
        risky,
        flags: {
          valid: report.summary.valid,
          expiring: report.summary.expiring,
          expired: report.summary.expired,
          missing: report.summary.missing,
        },
      }, now, risky > 0 ? 'warn' : 'info'));

      if (opts.json) io.log(JSON.stringify(report, null, 2));
      else for (const line of renderSecretStatus(report)) io.log(line);
      exit(0);
    });
}
