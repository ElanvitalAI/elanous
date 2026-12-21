// NEXUS · UserConfig read/write (Phase N-3 PR μ)
//
// Single JSON file at `~/.elanous/config.json`. Loaded at boot; mutations
// go through writeUserConfigPatch (which round-trips: load → patch → write).
// File is created lazily on first write — boot tolerates missing file.

import fs, { chmodSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import {
  USER_CONFIG_VERSION,
  type UserConfig,
} from './types.js';
import { userConfigPath } from './paths.js';
import { withFileLockSync } from '../../storage/file-lock.js';
import { guardConfigWrite } from '../../kit/config-overwrite-guard/index.js';

function defaultUserConfig(): UserConfig {
  return { version: USER_CONFIG_VERSION, global: {}, tabs: {} };
}

function loadUserConfig(path: string, strict = false): UserConfig {
  let raw: string;
  try {
    raw = readFileSync(path, 'utf-8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return defaultUserConfig();
    throw error;
  }

  const parsed = JSON.parse(raw) as Partial<UserConfig> | null;
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('NEXUS user config must be a JSON object');
  }
  if (parsed.version !== undefined && parsed.version !== USER_CONFIG_VERSION) {
    throw new Error('Unsupported NEXUS user config version');
  }
  if (strict && parsed.global !== undefined
    && (!parsed.global || typeof parsed.global !== 'object' || Array.isArray(parsed.global))) {
    throw new Error('NEXUS global config must be a JSON object');
  }
  // The shared config may predate the NEXUS version field. Keep its keys
  // when initializing the NEXUS sections, including keys owned by other readers.
  return {
    ...parsed,
    version: USER_CONFIG_VERSION,
    global: parsed.global ?? {},
    tabs: parsed.tabs ?? {},
  };
}

export function readUserConfig(options?: { strict?: boolean }): UserConfig {
  try {
    return loadUserConfig(userConfigPath(), options?.strict);
  } catch (error) {
    if (options?.strict) throw error;
    return defaultUserConfig();
  }
}

export function writeUserConfig(cfg: UserConfig): void {
  const path = userConfigPath();
  mkdirSync(dirname(path), { recursive: true });
  withFileLockSync(path + '.lock', () => {
    const current = loadUserConfig(path);
    persist(path, { ...cfg, stateGeneration: nextGeneration(current), wslBaseline: current.wslBaseline });
  });
}

export function nextGeneration(cfg: UserConfig): number {
  const current = cfg.stateGeneration;
  if (typeof current !== 'number' || !Number.isSafeInteger(current) || current < 0) return 1;
  if (current === Number.MAX_SAFE_INTEGER) throw new Error('State generation exhausted');
  return current + 1;
}

/** Use the store's own root, including explicit device and isolated project roots. */
export function publishStateChange(root: string, target: string, publish: () => void): void {
  const path = join(root, basename(userConfigPath()));
  withFileLockSync(path + '.lock', () => {
    const cfg = loadUserConfig(path, true);
    cfg.stateGeneration = nextGeneration(cfg);
    // Both record writers publish atomically. Keep the previous inode until
    // the config commits, while the writer and config locks are still held.
    const backup = target + '.rollback-' + process.pid;
    let previous = false;
    try {
      fs.linkSync(target, backup);
      previous = true;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
    let published = false;
    try {
      persist(path, cfg, () => { publish(); published = true; });
    } catch (error) {
      if (published) {
        if (previous) fs.renameSync(backup, target);
        else rmSync(target, { force: true });
      } else if (previous) rmSync(backup);
      throw error;
    }
    if (previous) rmSync(backup);
  });
}

function persist(path: string, cfg: UserConfig, publish?: () => void): void {
  const text = JSON.stringify(cfg, null, 2);
  // OPS-CONFIG-OVERWRITE-GUARD — readUserConfig falls back to `{version, global, tabs}` on a version mismatch or a
  // parse error; writing that back would wipe llm/onboarding. The guard refuses it on the ops config.
  guardConfigWrite(path, text, { what: 'write the NEXUS user config' });
  // Atomic (tmp → rename): an in-place write let a concurrent reader see a truncated file, parse-fail to defaults,
  // and save those defaults back — the shape of the 253-byte wipe.
  const tmp = `${path}.tmp-${process.pid}`;
  // Stage the guarded config before publishing a seat or project. A rejected
  // config must not leave a new record behind, nor a failed record advance it.
  try {
    writeFileSync(tmp, text, { mode: 0o600 });
    publish?.();
    fs.renameSync(tmp, path);
  } catch (error) {
    rmSync(tmp, { force: true });
    throw error;
  }
  try { chmodSync(path, 0o600); } catch { /* best-effort */ }
}

/** Convenience: load → mutate → save in a single operation. Returns
 *  the post-mutation value of the field for callers that want to
 *  echo back. Return false from the mutation to skip persistence.
 *
 *  FU3 (PLAN-config-unification-elanous-root-2026-05-10 closing): the
 *  full read-modify-write is wrapped in a cross-process file lock so
 *  simultaneous patchers (NEXUS daemon + CLI · or two daemons) cannot
 *  lose each other's updates. Lock path is shared with Path A's
 *  saveUserConfig so the two writers serialize against each other. */
export function patchUserConfig(mutate: (cfg: UserConfig) => void | false): UserConfig {
  return updateConfig(mutate, false);
}

/** A completed transfer establishes the same baseline on both sides, including legacy absence. */
export function importWindowsConfig(settings: UserConfig, expectedGeneration: number, vault: string): UserConfig {
  return updateConfig(cfg => {
    const global = { ...cfg.global, ...settings.global };
    const tabs = { ...cfg.tabs, ...settings.tabs };
    // Compare under the same lock as product writes. Only our own seat
    // publications count toward the expected generation.
    const concurrent = (cfg.stateGeneration ?? 0) !== expectedGeneration;
    Object.assign(cfg, settings, { global, tabs,
      stateGeneration: concurrent ? cfg.stateGeneration : settings.stateGeneration,
      wslBaseline: { generation: settings.stateGeneration, vault, concurrent },
    });
  }, true);
}

function updateConfig(mutate: (cfg: UserConfig) => void | false, importing: boolean): UserConfig {
  const path = userConfigPath();
  mkdirSync(dirname(path), { recursive: true });
  return withFileLockSync(path + '.lock', () => {
    // A read failure must never turn into an overwrite with read-only defaults.
    const cfg = loadUserConfig(path);
    const next = importing ? undefined : nextGeneration(cfg);
    if (mutate(cfg) !== false) {
      if (!importing) cfg.stateGeneration = next;
      persist(path, cfg);
    }
    return cfg;
  });
}

// ---------------------------------------------------------------------------
// Switch-id <-> UserConfig path resolution
// ---------------------------------------------------------------------------

/** Resolve a switch id like 'tabs.daemon:1.httpPort' into the value
 *  stored in UserConfig (or undefined if unset). The first segment must
 *  be 'global' or 'tabs'. For tabs, the second segment is the tab id
 *  (literal · NOT a wildcard) and the rest is the field path. */
export function readSwitchValue(cfg: UserConfig, switchId: string, options?: { strict?: boolean }): unknown {
  const parts = switchId.split('.');
  if (parts.length < 2) return undefined;
  if (parts[0] === 'global') {
    return readNested(cfg.global as Record<string, unknown>, parts.slice(1), options?.strict);
  }
  if (parts[0] === 'tabs') {
    const tabId = parts[1];
    if (!tabId) return undefined;
    const tabCfg = cfg.tabs[tabId];
    if (!tabCfg) return undefined;
    if (parts.length === 2) return tabCfg;
    return readNested(tabCfg as Record<string, unknown>, parts.slice(2), options?.strict);
  }
  return undefined;
}

export function writeSwitchValue(cfg: UserConfig, switchId: string, value: unknown): void {
  const parts = switchId.split('.');
  if (parts.length < 2) throw new Error(`invalid switch id: ${switchId}`);
  if (parts[0] === 'global') {
    writeNested(cfg.global as Record<string, unknown>, parts.slice(1), value);
    return;
  }
  if (parts[0] === 'tabs') {
    const tabId = parts[1];
    if (!tabId) throw new Error(`invalid switch id: ${switchId}`);
    if (!cfg.tabs[tabId]) cfg.tabs[tabId] = {};
    if (parts.length === 2) {
      // Replacing the whole TabUserConfig is unusual but allowed.
      cfg.tabs[tabId] = value as Record<string, unknown>;
      return;
    }
    writeNested(cfg.tabs[tabId] as Record<string, unknown>, parts.slice(2), value);
    return;
  }
  throw new Error(`unsupported switch scope: ${parts[0]}`);
}

function readNested(obj: Record<string, unknown>, path: string[], strict = false): unknown {
  let cur: unknown = obj;
  for (const seg of path) {
    if (cur === undefined) return undefined;
    if (strict && (cur === null || typeof cur !== 'object' || Array.isArray(cur))) {
      throw new Error('Invalid NEXUS switch path');
    }
    if (cur == null || typeof cur !== 'object') return undefined;
    cur = (cur as Record<string, unknown>)[seg];
  }
  return cur;
}

function writeNested(obj: Record<string, unknown>, path: string[], value: unknown): void {
  let cur = obj;
  for (let i = 0; i < path.length - 1; i += 1) {
    const seg = path[i];
    if (typeof cur[seg] !== 'object' || cur[seg] == null) cur[seg] = {};
    cur = cur[seg] as Record<string, unknown>;
  }
  cur[path[path.length - 1]] = value;
}

/** Remove the value at `switchId`. No-op when the path does not exist.
 *  Mirrors `writeSwitchValue` semantics for path scoping ('global.X' or
 *  'tabs.<id>.X'). Used by `elanous nexus config unset`. */
export function unsetSwitchValue(cfg: UserConfig, switchId: string): void {
  const parts = switchId.split('.');
  if (parts.length < 2) throw new Error(`invalid switch id: ${switchId}`);
  if (parts[0] === 'global') {
    deleteNested(cfg.global as Record<string, unknown>, parts.slice(1));
    return;
  }
  if (parts[0] === 'tabs') {
    const tabId = parts[1];
    if (!tabId) throw new Error(`invalid switch id: ${switchId}`);
    const tabCfg = cfg.tabs[tabId];
    if (!tabCfg) return;
    if (parts.length === 2) {
      delete cfg.tabs[tabId];
      return;
    }
    deleteNested(tabCfg as Record<string, unknown>, parts.slice(2));
    return;
  }
  throw new Error(`unsupported switch scope: ${parts[0]}`);
}

function deleteNested(obj: Record<string, unknown>, path: string[]): void {
  let cur: Record<string, unknown> | null = obj;
  for (let i = 0; i < path.length - 1; i += 1) {
    const seg = path[i];
    const next = cur[seg];
    if (typeof next !== 'object' || next === null) return;
    cur = next as Record<string, unknown>;
  }
  delete cur[path[path.length - 1]];
}
