// HAND-PLUGIN-AUTOINSTALL (0.4.5 P0 · HAND-MESSAGING §7 ③):
// Reconciles and auto-installs/upgrades Elanous plugins (MCP · hooks · skills) and enterprise space market
// plugins (ENT-MARKET-SERVE) on hand/mission boot across agy, Claude Code, and codex CLIs with durable receipts.
import { createHash } from 'node:crypto';
import {
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';
import { INSTALLED_PLUGINS_FILENAME, KNOWN_MARKETPLACES_FILENAME } from '../plugins/adapters/claude-package.js';

export type HandCliRuntime = 'agy' | 'claude-code' | 'codex';

export interface LocalHandPluginSource {
  readonly kind: 'local';
  readonly pluginId: string;
  readonly version: string;
  readonly sourceDir: string;
  readonly marketplace?: string;
  readonly expectedSha256?: string;
}

export interface EnterpriseMarketPluginSource {
  readonly kind: 'enterprise-market';
  readonly pluginId: string;
  readonly version: string;
  readonly orgSlug: string;
  readonly marketplace: string;
  readonly bundleDir?: string;
  readonly expectedSha256?: string;
  readonly fetchBundle?: (req: {
    readonly pluginId: string;
    readonly version: string;
    readonly orgSlug: string;
  }) => Promise<{ readonly dir: string; readonly sha256?: string }>;
}

export type HandPluginSource = LocalHandPluginSource | EnterpriseMarketPluginSource;

export type HandPluginAction = 'installed' | 'upgraded' | 'up-to-date' | 'failed';

export interface HandPluginItemReceipt {
  readonly pluginId: string;
  readonly marketplace: string;
  readonly sourceKind: HandPluginSource['kind'];
  readonly orgSlug?: string;
  readonly runtime: HandCliRuntime;
  readonly desiredVersion: string;
  readonly previousVersion: string | null;
  readonly installedVersion: string | null;
  readonly sha256: string | null;
  readonly installPath: string | null;
  readonly action: HandPluginAction;
  readonly error?: string;
}

export interface HandPluginReconcileReceipt {
  readonly schema: 1;
  readonly seat: string;
  readonly runtime: HandCliRuntime;
  readonly reconciledAt: string;
  readonly ok: boolean;
  readonly installedCount: number;
  readonly upgradedCount: number;
  readonly upToDateCount: number;
  readonly failedCount: number;
  readonly items: readonly HandPluginItemReceipt[];
}

export interface ReconcileHandPluginsInput {
  readonly seat: string;
  readonly runtime: HandCliRuntime;
  readonly cliHome: string;
  readonly sources: readonly HandPluginSource[];
  readonly receiptDir?: string;
  readonly now?: () => Date;
}

const PLUGIN_ID_PATTERN = /^[a-z0-9][a-z0-9._-]{0,63}$/i;
const MARKETPLACE_PATTERN = /^[a-z0-9][a-z0-9._-]{0,63}$/i;
const VERSION_PATTERN = /^[0-9A-Za-z][0-9A-Za-z._+-]{0,63}$/;
const DEFAULT_MARKETPLACE = 'elanous-builtin';

function assertSafeIdentifier(value: string, pattern: RegExp, label: string): string {
  const trimmed = value.trim();
  if (!pattern.test(trimmed) || trimmed.includes('..')) {
    throw new Error(`invalid ${label}: ${value}`);
  }
  return trimmed;
}

function assertInsideRoot(root: string, target: string): string {
  const resolvedRoot = resolve(root);
  const resolvedTarget = resolve(target);
  if (resolvedTarget !== resolvedRoot && !resolvedTarget.startsWith(`${resolvedRoot}${sep}`)) {
    throw new Error(`path escapes root: ${target}`);
  }
  return resolvedTarget;
}

function hashDirectoryDeterministic(dir: string): string {
  const hash = createHash('sha256');
  const walk = (current: string): void => {
    const entries = readdirSync(current).sort();
    for (const name of entries) {
      const full = join(current, name);
      const st = lstatSync(full);
      if (st.isSymbolicLink()) throw new Error(`symlinks are not permitted in plugin bundle: ${relative(dir, full)}`);
      const rel = relative(dir, full).replace(/\\/g, '/');
      if (st.isDirectory()) {
        hash.update(`D:${rel}\n`);
        walk(full);
      } else if (st.isFile()) {
        hash.update(`F:${rel}:${st.size}\n`);
        hash.update(readFileSync(full));
        hash.update('\n');
      }
    }
  };
  walk(dir);
  return hash.digest('hex');
}

function atomicWriteJson(path: string, data: unknown): void {
  mkdirSync(resolve(path, '..'), { recursive: true });
  const tmp = `${path}.${process.pid}.${Date.now()}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(data, null, 2)}\n`, 'utf8');
  renameSync(tmp, path);
}

function readJsonSafe<T>(path: string): T | null {
  if (!existsSync(path)) return null;
  try {
    return JSON.parse(readFileSync(path, 'utf8')) as T;
  } catch {
    return null;
  }
}

interface InstalledLedgerEntry {
  readonly version: string;
  readonly sha256: string;
  readonly installPath: string;
  readonly marketplace: string;
  readonly sourceKind: HandPluginSource['kind'];
  readonly orgSlug?: string;
  readonly updatedAt: string;
}

function pluginsDirForRuntime(cliHome: string, runtime: HandCliRuntime): string {
  return join(resolve(cliHome), 'plugins', runtime === 'claude-code' ? '' : '');
}

function installTargetDir(cliHome: string, runtime: HandCliRuntime, pluginId: string): string {
  const base = pluginsDirForRuntime(cliHome, runtime);
  return assertInsideRoot(base, join(base, pluginId));
}

function readInstalledState(
  cliHome: string,
  runtime: HandCliRuntime,
  pluginId: string,
  marketplace: string,
): InstalledLedgerEntry | null {
  const pluginsRoot = pluginsDirForRuntime(cliHome, runtime);
  if (runtime === 'claude-code') {
    const ledger = readJsonSafe<{ plugins?: Record<string, Array<{ version?: string; sha256?: string; installPath?: string; sourceKind?: HandPluginSource['kind']; orgSlug?: string; updatedAt?: string }>> }>(
      join(pluginsRoot, INSTALLED_PLUGINS_FILENAME),
    );
    const key = `${pluginId}@${marketplace}`;
    const row = ledger?.plugins?.[key]?.[0];
    if (!row?.version || !row?.installPath || !existsSync(row.installPath)) return null;
    return {
      version: row.version,
      sha256: row.sha256 ?? '',
      installPath: row.installPath,
      marketplace,
      sourceKind: row.sourceKind ?? 'local',
      ...(row.orgSlug ? { orgSlug: row.orgSlug } : {}),
      updatedAt: row.updatedAt ?? '',
    };
  }
  const ledgerName = runtime === 'agy' ? 'installed.json' : 'registry.json';
  const ledger = readJsonSafe<{ plugins?: Record<string, InstalledLedgerEntry> }>(join(pluginsRoot, ledgerName));
  const row = ledger?.plugins?.[pluginId];
  if (!row?.version || !row?.installPath || !existsSync(row.installPath)) return null;
  return row;
}

function writeRuntimeManifestAndLedger(
  cliHome: string,
  runtime: HandCliRuntime,
  pluginId: string,
  marketplace: string,
  entry: InstalledLedgerEntry,
): void {
  const pluginsRoot = pluginsDirForRuntime(cliHome, runtime);
  mkdirSync(pluginsRoot, { recursive: true });

  if (runtime === 'claude-code') {
    const claudeDir = join(entry.installPath, '.claude-plugin');
    mkdirSync(claudeDir, { recursive: true });
    const manifestPath = join(claudeDir, 'plugin.json');
    const existingManifest = readJsonSafe<Record<string, unknown>>(join(entry.installPath, 'plugin.json')) ?? {};
    atomicWriteJson(manifestPath, {
      ...existingManifest,
      id: pluginId,
      name: typeof existingManifest.name === 'string' ? existingManifest.name : pluginId,
      version: entry.version,
      marketplace,
      sha256: entry.sha256,
    });

    const installedPath = join(pluginsRoot, INSTALLED_PLUGINS_FILENAME);
    const prevInstalled = readJsonSafe<{ plugins?: Record<string, Array<Record<string, unknown>>> }>(installedPath) ?? {};
    const nextPlugins = { ...(prevInstalled.plugins ?? {}) };
    nextPlugins[`${pluginId}@${marketplace}`] = [
      {
        version: entry.version,
        sha256: entry.sha256,
        installPath: entry.installPath,
        scope: 'hand',
        sourceKind: entry.sourceKind,
        ...(entry.orgSlug ? { orgSlug: entry.orgSlug } : {}),
        updatedAt: entry.updatedAt,
      },
    ];
    atomicWriteJson(installedPath, { plugins: nextPlugins });

    const marketsPath = join(pluginsRoot, KNOWN_MARKETPLACES_FILENAME);
    const prevMarkets = readJsonSafe<Record<string, unknown>>(marketsPath) ?? {};
    if (!prevMarkets[marketplace]) {
      prevMarkets[marketplace] = {
        source: {
          source: entry.sourceKind === 'enterprise-market' ? 'enterprise-market' : 'local',
          url: entry.orgSlug ? `enterprise://${entry.orgSlug}/${marketplace}` : `local://${marketplace}`,
        },
      };
      atomicWriteJson(marketsPath, prevMarkets);
    }
    return;
  }

  // agy & codex keep plugin.json at plugin root with synchronized version + sha256
  const rootManifestPath = join(entry.installPath, 'plugin.json');
  const existingManifest = readJsonSafe<Record<string, unknown>>(rootManifestPath) ?? {};
  atomicWriteJson(rootManifestPath, {
    ...existingManifest,
    id: pluginId,
    name: typeof existingManifest.name === 'string' ? existingManifest.name : pluginId,
    version: entry.version,
    marketplace,
    runtime,
    sha256: entry.sha256,
  });

  const ledgerName = runtime === 'agy' ? 'installed.json' : 'registry.json';
  const ledgerPath = join(pluginsRoot, ledgerName);
  const prev = readJsonSafe<{ schema?: number; runtime?: string; plugins?: Record<string, InstalledLedgerEntry> }>(ledgerPath) ?? {};
  atomicWriteJson(ledgerPath, {
    schema: 1,
    runtime,
    plugins: {
      ...(prev.plugins ?? {}),
      [pluginId]: entry,
    },
  });
}

function stageAndSwapInstall(sourceDir: string, targetDir: string): void {
  const parent = resolve(targetDir, '..');
  mkdirSync(parent, { recursive: true });
  const stageDir = `${targetDir}.stage.${process.pid}.${Date.now()}`;
  const backupDir = `${targetDir}.bak.${process.pid}.${Date.now()}`;
  let swapped = false;
  try {
    cpSync(sourceDir, stageDir, { recursive: true, dereference: false });
    if (existsSync(targetDir)) {
      renameSync(targetDir, backupDir);
    }
    renameSync(stageDir, targetDir);
    swapped = true;
    if (existsSync(backupDir)) rmSync(backupDir, { recursive: true, force: true });
  } catch (error) {
    rmSync(stageDir, { recursive: true, force: true });
    if (!swapped && existsSync(backupDir) && !existsSync(targetDir)) {
      renameSync(backupDir, targetDir);
    }
    throw error;
  }
}

export async function reconcileHandPlugins(input: ReconcileHandPluginsInput): Promise<HandPluginReconcileReceipt> {
  const nowIso = (input.now ? input.now() : new Date()).toISOString();
  const items: HandPluginItemReceipt[] = [];

  for (const source of input.sources) {
    const marketplaceRaw = source.kind === 'enterprise-market'
      ? source.marketplace
      : (source.marketplace ?? DEFAULT_MARKETPLACE);
    let pluginId = source.pluginId;
    let marketplace = marketplaceRaw;
    let desiredVersion = source.version;
    let previousVersion: string | null = null;
    try {
      pluginId = assertSafeIdentifier(source.pluginId, PLUGIN_ID_PATTERN, 'pluginId');
      marketplace = assertSafeIdentifier(marketplaceRaw, MARKETPLACE_PATTERN, 'marketplace');
      desiredVersion = assertSafeIdentifier(source.version, VERSION_PATTERN, 'version');
      const current = readInstalledState(input.cliHome, input.runtime, pluginId, marketplace);
      previousVersion = current?.version ?? null;

      let resolvedSourceDir: string;
      let expectedSha = source.expectedSha256;
      if (source.kind === 'local') {
        resolvedSourceDir = resolve(source.sourceDir);
      } else {
        if (source.bundleDir) {
          resolvedSourceDir = resolve(source.bundleDir);
        } else if (source.fetchBundle) {
          const fetched = await source.fetchBundle({
            pluginId,
            version: desiredVersion,
            orgSlug: source.orgSlug,
          });
          resolvedSourceDir = resolve(fetched.dir);
          if (!expectedSha && fetched.sha256) expectedSha = fetched.sha256;
        } else {
          throw new Error(`enterprise market source ${pluginId} requires bundleDir or fetchBundle`);
        }
      }

      if (!existsSync(resolvedSourceDir) || !lstatSync(resolvedSourceDir).isDirectory()) {
        throw new Error(`plugin source directory not found: ${resolvedSourceDir}`);
      }

      const computedSha = hashDirectoryDeterministic(resolvedSourceDir);
      if (expectedSha && expectedSha !== computedSha) {
        throw new Error(`plugin sha256 mismatch for ${pluginId}@${desiredVersion}`);
      }

      const targetDir = installTargetDir(input.cliHome, input.runtime, pluginId);

      if (current && current.version === desiredVersion && current.sha256 === computedSha) {
        items.push({
          pluginId,
          marketplace,
          sourceKind: source.kind,
          ...(source.kind === 'enterprise-market' ? { orgSlug: source.orgSlug } : {}),
          runtime: input.runtime,
          desiredVersion,
          previousVersion,
          installedVersion: current.version,
          sha256: current.sha256,
          installPath: current.installPath,
          action: 'up-to-date',
        });
        continue;
      }

      stageAndSwapInstall(resolvedSourceDir, targetDir);
      const entry: InstalledLedgerEntry = {
        version: desiredVersion,
        sha256: computedSha,
        installPath: targetDir,
        marketplace,
        sourceKind: source.kind,
        ...(source.kind === 'enterprise-market' ? { orgSlug: source.orgSlug } : {}),
        updatedAt: nowIso,
      };
      writeRuntimeManifestAndLedger(input.cliHome, input.runtime, pluginId, marketplace, entry);

      items.push({
        pluginId,
        marketplace,
        sourceKind: source.kind,
        ...(source.kind === 'enterprise-market' ? { orgSlug: source.orgSlug } : {}),
        runtime: input.runtime,
        desiredVersion,
        previousVersion,
        installedVersion: desiredVersion,
        sha256: computedSha,
        installPath: targetDir,
        action: current ? 'upgraded' : 'installed',
      });
    } catch (error) {
      items.push({
        pluginId,
        marketplace,
        sourceKind: source.kind,
        ...(source.kind === 'enterprise-market' ? { orgSlug: source.orgSlug } : {}),
        runtime: input.runtime,
        desiredVersion,
        previousVersion,
        installedVersion: previousVersion,
        sha256: null,
        installPath: null,
        action: 'failed',
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  const installedCount = items.filter((i) => i.action === 'installed').length;
  const upgradedCount = items.filter((i) => i.action === 'upgraded').length;
  const upToDateCount = items.filter((i) => i.action === 'up-to-date').length;
  const failedCount = items.filter((i) => i.action === 'failed').length;

  const receipt: HandPluginReconcileReceipt = {
    schema: 1,
    seat: input.seat,
    runtime: input.runtime,
    reconciledAt: nowIso,
    ok: failedCount === 0,
    installedCount,
    upgradedCount,
    upToDateCount,
    failedCount,
    items,
  };

  if (input.receiptDir) {
    const safeSeat = input.seat.replace(/[^A-Za-z0-9._-]/g, '_');
    const receiptPath = join(resolve(input.receiptDir), `hand-plugin-receipt-${safeSeat}-${input.runtime}.json`);
    atomicWriteJson(receiptPath, receipt);
  }

  return receipt;
}
