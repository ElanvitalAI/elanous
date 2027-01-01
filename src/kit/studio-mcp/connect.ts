import { isDeepStrictEqual } from 'node:util';
import { createHash } from 'node:crypto';
import { elanousStudioLocation, resolveStudioMcpServer, type StudioMcpLocateInput } from './locate.js';
import { seatsFile, type Gen3dRefusal } from '../compute-grant/client.js';
import { withFileLockSync } from '../../storage/file-lock.js';
import { jsonObject, keptFollows, writeKept } from '../../storage/kept-file.js';
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, isAbsolute, join } from 'node:path';
import product from '../../../graphs/policies/atelier-product.yaml';
import studioPolicy from '../../../graphs/policies/studio-mcp.yaml';
import { removeManagedBlock } from '../../codex-config/managed-block.js';
import {
  applyCodexMcpServer, codexMcpStatePath, undoCodexMcpServer, updateCodexMcpServerArgs, type McpServerSpec,
} from '../compute-grant/codex-mcp-setup.js';
import { codexConfigPath, codexHomeProblem, type CodexSetupDeps } from '../compute-grant/codex-setup.js';

export type StudioLocale = 'en' | 'ko';
export type StudioText = Record<StudioLocale, string>;
export type StudioOwner = 'elanous-desktop' | 'atelier';
export type Gen3dQuality = 'preview' | 'high';
export type { Gen3dRefusal };
export type CodexConnectRefusal = 'server-key-taken' | 'config-error';
export type SeatJobSpec = {
  id: string;
  engine: 'meshy' | 'runpod';
  stages?: Partial<Record<Gen3dQuality, string>>;
};
export type { CodexSetupDeps, McpServerSpec };

export const studioServerKey: string = product.mcp.server_key;
const policy = studioPolicy as {
  owners: StudioOwner[];
  commands: string[];
  chat: Record<string, { changes: StudioText; undo: StudioText }>;
  chat_client: string;
  tool_timeout_sec: number;
  default_quality: Gen3dQuality;
  qualities: Gen3dQuality[];
  title: StudioText;
  refusals: Record<Exclude<Gen3dRefusal, 'provider-credit-out'>, StudioText>;
  connect_refusals: Record<CodexConnectRefusal, StudioText>;
  seat_jobs: SeatJobSpec[];
};

export const studioMcpPolicy = { ...policy, server_key: studioServerKey };

function collectSeatsPaths(opts?: { seatsPath?: string; seatsPaths?: readonly string[] }): string[] {
  const raw = [
    ...(opts?.seatsPath !== undefined ? [opts.seatsPath] : []),
    ...(opts?.seatsPaths ?? []),
  ];
  for (const seatPath of raw) {
    if (!seatPath || !isAbsolute(seatPath)) {
      throw new Error('Studio MCP paths must be absolute');
    }
  }
  return [...new Set(raw)];
}

export function studioServerSpec(
  command: string,
  entry: string,
  opts?: { seatsPath?: string; seatsPaths?: readonly string[] },
): McpServerSpec {
  if (!isAbsolute(command) || !isAbsolute(entry)) {
    throw new Error('Studio MCP paths must be absolute');
  }
  const seatsPaths = collectSeatsPaths(opts);
  return {
    command,
    args: [entry, ...seatsPaths.flatMap((seatPath) => ['--seats', seatPath])],
    env: { ELECTRON_RUN_AS_NODE: '1' },
    tool_timeout_sec: Math.max(1, Math.floor(studioMcpPolicy.tool_timeout_sec)),
  };
}

export type CodexMcpStatus =
  | { status: 'codex-missing' | 'disconnected' | 'manual-config' }
  | { status: 'connected'; activeOwner: StudioOwner | 'unknown'; owners: readonly StudioOwner[] };

export interface CodexStatusDeps {
  kitDeps: CodexSetupDeps;
}

export interface CodexDisconnectDeps {
  kitDeps: CodexSetupDeps;
}

export interface CodexConnectDeps {
  kitDeps: CodexSetupDeps;
  command: string;
  entry: string;
  seatsPath?: string;
  locale?: StudioLocale;
}

export type CodexConnectResult =
  | { ok: true; changed: boolean; owners: StudioOwner[] }
  | { ok: false; code: CodexConnectRefusal; message: string; owners: StudioOwner[]; inconsistent?: true };

export type CodexDisconnectResult = {
  restored: boolean;
  owners: StudioOwner[];
  warning?: 'args-not-updated' | 'ledger-not-written';
};

function assertOwner(owner: StudioOwner): void {
  if (!studioMcpPolicy.owners.includes(owner)) throw new Error('Unknown Studio MCP owner');
}

function knownOwners(raw: readonly string[]): StudioOwner[] {
  return raw.filter((owner): owner is StudioOwner => studioMcpPolicy.owners.includes(owner as StudioOwner));
}

export function connectRefusalMessage(code: CodexConnectRefusal, locale: StudioLocale = 'en'): string {
  return studioMcpPolicy.connect_refusals[code][locale].replace('{key}', () => studioServerKey);
}

export const managedMarkers = () => ({
  startMarker: `# managed by elanous — MCP server «${studioServerKey}» (owners: .eln-mcp-${studioServerKey}.json · removed when the last owner disconnects)`,
  endMarker: `# end elanous MCP server «${studioServerKey}»`,
});

function hasManualServerTable(config: string): boolean {
  const outside = removeManagedBlock(config, managedMarkers()).content;
  const escaped = studioServerKey.replace(/[-]/g, '\\-');
  return new RegExp(`^\\s*\\[\\s*mcp_servers\\.(?:"${escaped}"|'${escaped}'|${escaped})\\s*[\\].]`, 'm').test(outside);
}

export interface StateRead {
  owners: StudioOwner[];
  activeOwner?: StudioOwner;
}

export interface OwnerLedger {
  v: 1;
  activeOwner?: StudioOwner;
  /** confirmed: the command config.toml held right after this owner's registration */
  commands: Partial<Record<StudioOwner, string>>;
  /** requested but not written (the kit kept another owner's command) */
  requested?: Partial<Record<StudioOwner, string>>;
  /** per-owner seats file paths merged into the server's --seats args */
  seatsPaths?: Partial<Record<StudioOwner, string>>;
}

function isKnownOwner(value: unknown): value is StudioOwner {
  return typeof value === 'string' && studioMcpPolicy.owners.includes(value as StudioOwner);
}

function ownerLedgerPath(deps: CodexSetupDeps): string {
  return `${codexMcpStatePath(studioServerKey, deps).replace(/\.json$/, '')}.owners.json`;
}

function readManagedBody(config: string): string | undefined {
  const { startMarker, endMarker } = managedMarkers();
  const start = config.indexOf(startMarker);
  if (start < 0) return undefined;
  const end = config.indexOf(endMarker, start + startMarker.length);
  if (end < 0) return undefined;
  return config.slice(start + startMarker.length, end);
}

function readManagedCommand(config: string): string | undefined {
  const body = readManagedBody(config);
  if (!body) return undefined;
  const match = /^\s*command\s*=\s*("(?:[^"\\]|\\.)*")\s*$/m.exec(body);
  if (!match?.[1]) return undefined;
  try {
    const parsed = JSON.parse(match[1]);
    return typeof parsed === 'string' ? parsed : undefined;
  } catch {
    return undefined;
  }
}

function readManagedArgs(config: string): string[] | undefined {
  const body = readManagedBody(config);
  if (!body) return undefined;
  const match = /^\s*args\s*=\s*(\[.*\])\s*$/m.exec(body);
  if (!match?.[1]) return undefined;
  try {
    const parsed = JSON.parse(match[1]);
    return Array.isArray(parsed) && parsed.every((item): item is string => typeof item === 'string')
      ? parsed
      : undefined;
  } catch {
    return undefined;
  }
}

function extractSeatsFromArgs(args: readonly string[]): string[] {
  const found: string[] = [];
  for (let i = 1; i < args.length; i++) {
    const arg = args[i]!;
    if (arg === '--seats') {
      const next = args[i + 1];
      if (next && !next.startsWith('--')) {
        found.push(next);
        i++;
      }
    } else if (arg.startsWith('--seats=')) {
      const value = arg.slice('--seats='.length);
      if (value) found.push(value);
    }
  }
  return [...new Set(found)];
}

function mergedServerArgs(
  entry: string,
  owners: readonly StudioOwner[],
  seatsPaths: Partial<Record<StudioOwner, string>>,
): string[] {
  const uniqueSeats: string[] = [];
  const seen = new Set<string>();
  for (const owner of owners) {
    const seatPath = seatsPaths[owner];
    if (seatPath && !seen.has(seatPath)) {
      seen.add(seatPath);
      uniqueSeats.push(seatPath);
    }
  }
  return [entry, ...uniqueSeats.flatMap((seatPath) => ['--seats', seatPath])];
}

function readState(deps: CodexSetupDeps): StateRead {
  try {
    const parsed = JSON.parse(readFileSync(codexMcpStatePath(studioServerKey, deps), 'utf8')) as {
      v?: unknown;
      key?: unknown;
      owners?: unknown;
      activeOwner?: unknown;
    };
    if (parsed?.v === 1 && parsed.key === studioServerKey && Array.isArray(parsed.owners)) {
      const owners = knownOwners(parsed.owners.filter((item): item is string => typeof item === 'string'));
      const activeOwner = isKnownOwner(parsed.activeOwner) && owners.includes(parsed.activeOwner)
        ? parsed.activeOwner
        : undefined;
      return { owners, activeOwner };
    }
  } catch { /* Missing or unreadable state file means no tracked owners. */ }
  return { owners: [] };
}

function readOwnerLedger(deps: CodexSetupDeps, strict = false): OwnerLedger {
  try {
    const parsed = JSON.parse(readFileSync(ownerLedgerPath(deps), 'utf8')) as {
      v?: unknown;
      activeOwner?: unknown;
      commands?: unknown;
    };
    if (parsed?.v === 1 && parsed.commands && typeof parsed.commands === 'object') {
      const commands: Partial<Record<StudioOwner, string>> = {};
      for (const [owner, command] of Object.entries(parsed.commands as Record<string, unknown>)) {
        if (isKnownOwner(owner) && typeof command === 'string') commands[owner] = command;
      }
      const requested: Partial<Record<StudioOwner, string>> = {};
      const rawRequested = (parsed as { requested?: unknown }).requested;
      if (rawRequested && typeof rawRequested === 'object') {
        for (const [owner, command] of Object.entries(rawRequested as Record<string, unknown>)) {
          if (isKnownOwner(owner) && typeof command === 'string') requested[owner] = command;
        }
      }
      let seatsPaths: Partial<Record<StudioOwner, string>> | undefined;
      const rawSeatsPaths = (parsed as { seatsPaths?: unknown }).seatsPaths;
      if (rawSeatsPaths && typeof rawSeatsPaths === 'object') {
        seatsPaths = {};
        for (const [owner, seatPath] of Object.entries(rawSeatsPaths as Record<string, unknown>)) {
          if (isKnownOwner(owner) && typeof seatPath === 'string' && isAbsolute(seatPath)) {
            seatsPaths[owner] = seatPath;
          }
        }
      }
      const activeOwner = isKnownOwner(parsed.activeOwner) ? parsed.activeOwner : undefined;
      return { v: 1, activeOwner, commands, requested, ...(seatsPaths !== undefined ? { seatsPaths } : {}) };
    }
    if (strict) throw new Error('Invalid Studio MCP owner ledger');
  } catch (error) {
    if (strict && (error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
  return { v: 1, commands: {} };
}

function writeOwnerLedger(deps: CodexSetupDeps, ledger: OwnerLedger): void {
  const path = ownerLedgerPath(deps);
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.${process.pid}.eln-tmp`;
  try {
    writeFileSync(tmp, `${JSON.stringify(ledger)}\n`, { mode: 0o600 });
    renameSync(tmp, path);
  } catch (error) {
    rmSync(tmp, { force: true });
    throw error;
  }
}

/**
 * One rule for the active owner: the owner whose recorded command equals the command in config.toml right now.
 * - a single tracked owner is the only holder of the registration, so it is active;
 * - no registered command, or any owner without a recorded command (an install from before the sidecar), is unknown;
 * - exactly one recorded command equal to the config command names that owner;
 * - several equal: trust a recorded active owner (ledger or kit) only when its own record equals the config command;
 * - otherwise unknown. Records are written only from confirmed registrations (see connectCodex).
 */
export function resolveActiveOwner(config: string, state: StateRead, ledger: OwnerLedger): StudioOwner | 'unknown' {
  if (state.owners.length === 1) return state.owners[0]!;
  const registeredCommand = readManagedCommand(config);
  if (!registeredCommand) return 'unknown';
  // An owner with neither a confirmed nor a requested command is from before the sidecar and could hold any command.
  if (state.owners.some(owner => !ledger.commands[owner] && !ledger.requested?.[owner])) return 'unknown';
  const matched = state.owners.filter(owner => ledger.commands[owner] === registeredCommand);
  if (matched.length === 1) return matched[0]!;
  if (matched.length > 1) {
    const trusted = [ledger.activeOwner, state.activeOwner].find(owner => owner !== undefined && matched.includes(owner));
    return trusted ?? 'unknown';
  }
  return 'unknown';
}

type ConfigTarget =
  | { kind: 'absent'; target: string }
  | { kind: 'file'; target: string }
  | { kind: 'symlink'; target: string }
  | { kind: 'invalid' };

function resolveCanonicalDir(dir: string): string | null {
  const tail: string[] = [];
  let cur = dir;
  for (;;) {
    try {
      lstatSync(cur);
    } catch (error) {
      if ((error as NodeJS.ErrnoException)?.code !== 'ENOENT') return null;
      const parent = dirname(cur);
      if (parent === cur) return null;
      tail.push(basename(cur));
      cur = parent;
      continue;
    }
    try {
      const real = realpathSync(cur);
      if (!statSync(real).isDirectory()) return null;
      return tail.length ? join(real, ...tail.reverse()) : real;
    } catch {
      return null;
    }
  }
}

function resolveConfigTarget(path: string): ConfigTarget {
  let entry;
  try {
    entry = lstatSync(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') return { kind: 'absent', target: path };
    return { kind: 'invalid' };
  }
  if (entry.isSymbolicLink()) {
    try {
      const real = realpathSync(path);
      return statSync(real).isFile() ? { kind: 'symlink', target: real } : { kind: 'invalid' };
    } catch {
      return { kind: 'invalid' };
    }
  }
  return entry.isFile() ? { kind: 'file', target: path } : { kind: 'invalid' };
}

function writeBytesAtomic(target: string, data: Buffer | string): void {
  mkdirSync(dirname(target), { recursive: true });
  const tmp = `${target}.${process.pid}.eln-tmp`;
  try {
    writeFileSync(tmp, data, { mode: 0o600 });
    renameSync(tmp, target);
  } catch (error) {
    rmSync(tmp, { force: true });
    throw error;
  }
}

function withStagedCodexTarget<T>(
  target: string,
  kitDeps: CodexSetupDeps,
  fn: (stagedDeps: CodexSetupDeps) => T,
): T {
  const statePath = codexMcpStatePath(studioServerKey, kitDeps);
  const stageDir = mkdtempSync(join(tmpdir(), 'eln-codex-link-'));
  try {
    const stagedConfig = join(stageDir, 'config.toml');
    const stagedState = join(stageDir, basename(statePath));
    const beforeConfig = readFileSync(target);
    writeFileSync(stagedConfig, beforeConfig, { mode: 0o600 });
    const beforeState = existsSync(statePath) ? readFileSync(statePath) : undefined;
    if (beforeState !== undefined) writeFileSync(stagedState, beforeState, { mode: 0o600 });

    const result = fn({
      ...kitDeps,
      env: { ...kitDeps.env, CODEX_HOME: stageDir },
    });

    const nextConfig = existsSync(stagedConfig) ? readFileSync(stagedConfig) : undefined;
    const nextState = existsSync(stagedState) ? readFileSync(stagedState) : undefined;
    const configChanged = nextConfig === undefined || !nextConfig.equals(beforeConfig);
    const stateChanged = (nextState === undefined) !== (beforeState === undefined)
      || (nextState !== undefined && beforeState !== undefined && !nextState.equals(beforeState));

    if (configChanged) {
      if (nextConfig === undefined) rmSync(target, { force: true });
      else writeBytesAtomic(target, nextConfig);
    }
    if (stateChanged) {
      try {
        if (nextState === undefined) rmSync(statePath, { force: true });
        else writeBytesAtomic(statePath, nextState);
      } catch (error) {
        if (configChanged) {
          try { writeBytesAtomic(target, beforeConfig); } catch { /* best-effort rollback */ }
        }
        throw error;
      }
    }
    return result;
  } finally {
    rmSync(stageDir, { recursive: true, force: true });
  }
}

function applyCodexServer(spec: McpServerSpec, kitDeps: CodexSetupDeps, owner: StudioOwner, target: ConfigTarget) {
  if (target.kind !== 'symlink') return applyCodexMcpServer(studioServerKey, spec, kitDeps, owner);
  try {
    return withStagedCodexTarget(target.target, kitDeps, (staged) =>
      applyCodexMcpServer(studioServerKey, spec, staged, owner));
  } catch (error) {
    return {
      ok: false as const,
      changed: false as const,
      owners: readState(kitDeps).owners,
      detail: `could not write ${target.target}: ${String((error as Error)?.message ?? error)}`,
    };
  }
}

function updateCodexServerArgs(args: readonly string[], kitDeps: CodexSetupDeps, target: ConfigTarget) {
  if (target.kind !== 'symlink') return updateCodexMcpServerArgs(studioServerKey, args, kitDeps);
  try {
    return withStagedCodexTarget(target.target, kitDeps, (staged) =>
      updateCodexMcpServerArgs(studioServerKey, args, staged));
  } catch (error) {
    return {
      ok: false as const,
      changed: false as const,
      detail: `could not write ${target.target}: ${String((error as Error)?.message ?? error)}`,
    };
  }
}

function undoCodexServer(kitDeps: CodexSetupDeps, owner: StudioOwner, target: ConfigTarget) {
  if (target.kind !== 'symlink') return undoCodexMcpServer(studioServerKey, kitDeps, owner);
  return withStagedCodexTarget(target.target, kitDeps, (staged) =>
    undoCodexMcpServer(studioServerKey, staged, owner));
}

// The ledger commits by rename last, so a failed write already preserves the previous bytes.
// Undo removes a new owner but leaves merged args intact when another owner remains.
function rollbackConnect(
  owner: StudioOwner, kit: CodexSetupDeps, previousOwners: StudioOwner[], prevConfig: string | undefined,
  spec: McpServerSpec, registered: string | undefined, target: ConfigTarget,
): boolean {
  try {
    if (!previousOwners.includes(owner)) undoCodexServer(kit, owner, target);
    const priorOwner = previousOwners[0];
    if (priorOwner && prevConfig) {
      const args = readManagedArgs(prevConfig);
      const command = readManagedCommand(prevConfig);
      if (!args || !command) return false;
      // A sole owner may have moved its executable since the last registration.
      if (command !== registered) {
        const restored = applyCodexServer({ ...spec, command, args }, kit, priorOwner, target);
        if (!restored.ok) return false;
      }
      if (!updateCodexServerArgs(args, kit, target).ok) return false;
    }
    const path = target.kind === 'invalid' ? codexConfigPath(kit.home, kit.env) : target.target;
    return prevConfig === undefined ? !existsSync(path) : readFileSync(path, 'utf8') === prevConfig;
  } catch { return false; }
}

/** Strips stray carriage returns inside or adjacent to our managed block on Windows CRLF configs so the kit's
 *  LF-based block updates and removal never leave bare `\r` bytes or extra `\r\n` lines, while leaving untouched
 *  configs byte-identical so exact restoration on last disconnect stays intact. */
function normalizeManagedBlockCrlf(path: string): boolean {
  let config: string;
  try { config = readFileSync(path, 'utf8'); } catch { return false; }
  if (hasManualServerTable(config)) return false;
  const { startMarker, endMarker } = managedMarkers();
  const start = config.indexOf(startMarker);
  if (start < 0) return false;
  const end = config.indexOf(endMarker, start + startMarker.length);
  if (end < 0) return false;
  const before = config.slice(0, start);
  const block = config.slice(start, end + endMarker.length);
  const after = config.slice(end + endMarker.length);
  const beforeHasCrSep = /(?:\r\n){2,}$/.test(before);
  const blockHasCr = block.includes('\r');
  const afterHasCr = /^(?:\r?\n)*\r/.test(after);
  if (!beforeHasCrSep && !blockHasCr && !afterHasCr) return false;
  const cleanBefore = before.replace(/(?:\r\n|\n){2,}$/, (sep) => (sep.startsWith('\r\n') ? '\r\n\n' : '\n\n'));
  const cleanBlock = block.replace(/\r\n?/g, '\n');
  const cleanAfter = after.replace(/^(?:\r?\n)+/, (lead) => lead.replace(/\r\n?/g, '\n'));
  const next = `${cleanBefore}${cleanBlock}${cleanAfter}`;
  if (next === config) return false;
  const tmp = `${path}.${process.pid}.eln-tmp`;
  let wroteTmp = false;
  try {
    writeFileSync(tmp, next, { mode: 0o600 });
    wroteTmp = true;
    renameSync(tmp, path);
    return true;
  } catch {
    if (wroteTmp) try { rmSync(tmp, { force: true }); } catch { /* best-effort cleanup */ }
    return false;
  }
}

/** Registers the Studio MCP server in Codex config.toml through the shared codex-mcp-setup kit. */
export async function connectCodex(owner: StudioOwner, deps: CodexConnectDeps): Promise<CodexConnectResult> {
  assertOwner(owner);
  const spec = studioServerSpec(
    deps.command,
    deps.entry,
    deps.seatsPath !== undefined ? { seatsPath: deps.seatsPath } : undefined,
  );
  const configPath = codexConfigPath(deps.kitDeps.home, deps.kitDeps.env);
  if (codexHomeProblem(deps.kitDeps.env) || !resolveCanonicalDir(dirname(configPath))) {
    return {
      ok: false,
      code: 'config-error',
      message: connectRefusalMessage('config-error', deps.locale ?? 'en'),
      owners: [],
    };
  }
  const target = resolveConfigTarget(configPath);
  if (target.kind === 'invalid') {
    return {
      ok: false,
      code: 'config-error',
      message: connectRefusalMessage('config-error', deps.locale ?? 'en'),
      owners: readState(deps.kitDeps).owners,
    };
  }
  try {
    mkdirSync(dirname(target.target), { recursive: true });
    return withFileLockSync(target.target + '.studio.lock', () =>
      connectLocked(owner, deps, spec, target), { breakDeadHolder: true });
  } catch {
    return { ok: false, code: 'config-error', message: connectRefusalMessage('config-error', deps.locale), owners: readState(deps.kitDeps).owners };
  }
}

type ValidTarget = Exclude<ConfigTarget, { kind: 'invalid' }>;

function connectLocked(owner: StudioOwner, deps: CodexConnectDeps, spec: McpServerSpec, target: ValidTarget): CodexConnectResult {
  let prevConfig: string | undefined;
  try {
    prevConfig = readFileSync(target.target, 'utf8');
  } catch { prevConfig = undefined; }
  const previousOwners = readState(deps.kitDeps).owners;
  const prev = readOwnerLedger(deps.kitDeps, true);
  const normalized = normalizeManagedBlockCrlf(target.target);
  const result = applyCodexServer(spec, deps.kitDeps, owner, target);
  const owners = knownOwners(result.owners);
  if (result.ok) {
    const commands: Partial<Record<StudioOwner, string>> = {};
    const requested: Partial<Record<StudioOwner, string>> = {};
    const seatsPaths: Partial<Record<StudioOwner, string>> = {};
    for (const current of owners) {
      if (prev.commands[current]) commands[current] = prev.commands[current];
      if (prev.requested?.[current]) requested[current] = prev.requested[current];
      if (prev.seatsPaths?.[current]) seatsPaths[current] = prev.seatsPaths[current];
    }
    const unrecordedOthers = owners.filter((o) => o !== owner && !seatsPaths[o]);
    if (prev.seatsPaths === undefined && unrecordedOthers.length === 1 && prevConfig) {
      const prevArgs = readManagedArgs(prevConfig);
      const prevSeats = prevArgs ? extractSeatsFromArgs(prevArgs).filter((p) => isAbsolute(p)) : [];
      if (prevSeats.length === 1) seatsPaths[unrecordedOthers[0]!] = prevSeats[0]!;
    }
    if (deps.seatsPath) seatsPaths[owner] = deps.seatsPath;
    else delete seatsPaths[owner];

    // Record this owner's command only from a confirmed registration: the command the config holds after the kit call.
    // A request the kit declined to write (changed:false with another command in place) keeps the earlier record.
    let currentConfig: string | undefined;
    try {
      currentConfig = readFileSync(target.target, 'utf8');
    } catch { currentConfig = undefined; }
    const registered = currentConfig ? readManagedCommand(currentConfig) : undefined;
    if (registered === spec.command) {
      commands[owner] = spec.command;
      delete requested[owner];
    } else {
      requested[owner] = spec.command;
    }
    const activeOwner = result.changed
      ? owner
      : prev.activeOwner && owners.includes(prev.activeOwner)
        ? prev.activeOwner
        : undefined;

    const registeredEntry = currentConfig ? readManagedArgs(currentConfig)?.[0] : undefined;
    const nextArgs = mergedServerArgs(registeredEntry ?? deps.entry, owners, seatsPaths);
    try {
      const argsUpdate = updateCodexServerArgs(nextArgs, deps.kitDeps, target);
      if (argsUpdate.ok) {
        writeOwnerLedger(deps.kitDeps, {
          v: 1,
          ...(activeOwner ? { activeOwner } : {}),
          commands,
          requested,
          seatsPaths,
        });
        return { ok: true, changed: normalized || result.changed || argsUpdate.changed, owners };
      }
    } catch { /* Both post-apply failures need the same rollback. */ }

    const restored = rollbackConnect(owner, deps.kitDeps, previousOwners, prevConfig, spec, registered, target);
    const actualOwners = readState(deps.kitDeps).owners;
    const consistent = restored && actualOwners.length === previousOwners.length
      && previousOwners.every(o => actualOwners.includes(o));
    return {
      ok: false, code: 'config-error', message: connectRefusalMessage('config-error', deps.locale),
      owners: actualOwners, ...(!consistent ? { inconsistent: true as const } : {}),
    };
  }
  const code: CodexConnectRefusal = result.detail.includes(`[mcp_servers.${studioServerKey}]`)
    ? 'server-key-taken'
    : 'config-error';
  return { ok: false, code, message: connectRefusalMessage(code, deps.locale ?? 'en'), owners };
}

export async function disconnectCodex(owner: StudioOwner, deps: CodexDisconnectDeps): Promise<CodexDisconnectResult> {
  assertOwner(owner);
  const configPath = codexConfigPath(deps.kitDeps.home, deps.kitDeps.env);
  const target = !codexHomeProblem(deps.kitDeps.env) && resolveCanonicalDir(dirname(configPath))
    ? resolveConfigTarget(configPath)
    : { kind: 'invalid' as const };
  if (target.kind === 'invalid') {
    return { restored: false, owners: readState(deps.kitDeps).owners };
  }
  if (target.kind === 'absent' && !existsSync(dirname(target.target))) return { restored: false, owners: [] };
  return withFileLockSync(target.target + '.studio.lock', () =>
    disconnectLocked(owner, deps, target), { breakDeadHolder: true });
}

function disconnectLocked(owner: StudioOwner, deps: CodexDisconnectDeps, target: ValidTarget): CodexDisconnectResult {
  normalizeManagedBlockCrlf(target.target);
  const result = undoCodexServer(deps.kitDeps, owner, target);
  const owners = knownOwners(result.owners);
  const outcome: CodexDisconnectResult = { restored: result.restored, owners };
  if (result.restored || owners.length === 0) {
    try { rmSync(ownerLedgerPath(deps.kitDeps), { force: true }); }
    catch { outcome.warning = 'ledger-not-written'; }
  } else {
    const prev = readOwnerLedger(deps.kitDeps);
    const commands: Partial<Record<StudioOwner, string>> = {};
    const requested: Partial<Record<StudioOwner, string>> = {};
    const seatsPaths: Partial<Record<StudioOwner, string>> = {};
    for (const current of owners) {
      if (prev.commands[current]) commands[current] = prev.commands[current];
      if (prev.requested?.[current]) requested[current] = prev.requested[current];
      if (prev.seatsPaths?.[current]) seatsPaths[current] = prev.seatsPaths[current];
    }
    const activeOwner = prev.activeOwner && owners.includes(prev.activeOwner) ? prev.activeOwner : undefined;
    if (prev.seatsPaths !== undefined) {
      try {
        const config = readFileSync(target.target, 'utf8');
        const entry = readManagedArgs(config)?.[0];
        if (!entry || !updateCodexServerArgs(mergedServerArgs(entry, owners, seatsPaths), deps.kitDeps, target).ok) {
          outcome.warning = 'args-not-updated';
        }
      } catch { outcome.warning = 'args-not-updated'; }
    }
    try {
      writeOwnerLedger(deps.kitDeps, {
        v: 1,
        ...(activeOwner ? { activeOwner } : {}),
        commands,
        requested,
        ...(prev.seatsPaths !== undefined ? { seatsPaths } : {}),
      });
    } catch { outcome.warning ??= 'ledger-not-written'; }
  }
  return outcome;
}

/** Reads the kit's current state from Codex config.toml and its ownership ledger. */
export async function codexStatus(deps: CodexStatusDeps): Promise<CodexMcpStatus> {
  if (codexHomeProblem(deps.kitDeps.env)) return { status: 'codex-missing' };
  let config: string;
  try {
    config = readFileSync(codexConfigPath(deps.kitDeps.home, deps.kitDeps.env), 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') return { status: 'disconnected' };
    return { status: 'codex-missing' };
  }
  if (hasManualServerTable(config)) return { status: 'manual-config' };
  if (config.includes(managedMarkers().startMarker)) {
    const state = readState(deps.kitDeps);
    if (state.owners.length > 0) {
      const activeOwner = resolveActiveOwner(config, state, readOwnerLedger(deps.kitDeps));
      return { status: 'connected', activeOwner, owners: state.owners };
    }
  }
  return { status: 'disconnected' };
}

interface ElanousStudioOptions {
  afterWrite?: (step: 'backup-temp' | 'backup' | 'ledger-temp' | 'ledger' | 'config') => void;
  configDir: string;
  locate?: StudioMcpLocateInput;
  seatsPath?: string;
  locale?: StudioLocale;
  /** The app connects by itself at its start: only free commands, only next to settings that already exist, and never
   *  again after the person removed the row. */
  automatic?: boolean;
}

type ElanousRefusal = CodexConnectRefusal | 'server-missing' | 'mcp-disabled';
type ElanousResult = { ok: true; changed: boolean } | { ok: false; code: ElanousRefusal; message: string };

function studioPaths(configDir: string) {
  if (!isAbsolute(configDir) || configDir !== configDir.trim()) throw new Error('Expected absolute config directory');
  const ledger = join(configDir, `.eln-mcp-${studioServerKey}.json`);
  return { path: join(configDir, 'config.json'), ledger, backup: ledger + '.bak', automatic: ledger + '.auto' };
}

const digest = (bytes: Buffer | string) => createHash('sha256').update(bytes).digest('hex');

type StudioFiles = ReturnType<typeof studioPaths>;

function readOwnership({ ledger }: StudioFiles) {
  if (!existsSync(ledger)) return;
  const state = JSON.parse(readFileSync(ledger, 'utf8'));
  if (state.v === 1 && state.key === studioServerKey && typeof state.after === 'string'
    && (state.before === null || typeof state.before === 'string')) {
    return state as { before: string | null; after: string; server?: unknown; previous?: unknown };
  }
}

/** What the marker says: '' = a connection was begun, 'done' = the row stood in the settings (or the person said no). After
 *  «done» a missing row is the person's wish, even when the file is byte for byte what it was before the connection. */
const settled = ({ automatic }: StudioFiles): boolean => existsSync(automatic) && readFileSync(automatic, 'utf8') === 'done';
const settle = (files: StudioFiles): void => { if (!settled(files)) writeBytesAtomic(files.automatic, 'done'); };

function owns(state: { server?: unknown; previous?: unknown }, row: unknown): boolean {
  return isDeepStrictEqual(state.server, row) || (state.previous !== undefined && isDeepStrictEqual(state.previous, row));
}

// Under the config lock, discard interrupted prepares before changing the live
// config. A blocked temp path must leave both the registration and undo data intact.
function clearStaging({ ledger, backup }: StudioFiles) {
  for (const file of [ledger, backup]) rmSync(file + '.tmp', { force: true });
}

// Only called under the shared config lock, with no managed row left.
// This also clears interrupted v1 reservations (empty ledger or backup).
function clearOwnership({ ledger, backup }: StudioFiles) {
  for (const file of [backup, ledger]) {
    rmSync(file, { force: true });
  }
}

function assertOwnershipRemovable({ ledger, backup }: StudioFiles) {
  for (const file of [backup, ledger]) {
    if (lstatSync(file, { throwIfNoEntry: false })?.isDirectory()) {
      throw new Error(`Cannot remove directory at ownership path: ${file}`);
    }
  }
}

type ConfigApi = typeof import('../../nexus/config/user-config.js');
async function withStudioConfig<T>(files: StudioFiles, action: (api: ConfigApi) => T) {
  const [api, dirs] = await Promise.all([import('../../nexus/config/user-config.js'), import('../../elanous-config-dir.js')]);
  const previous = dirs.getElanousConfigDirOverride();
  const source = dirs.getElanousConfigDirOverrideSource();
  // Keep the override synchronous. Hold the official writer's lock through
  // both publication and cleanup, including recovery after a dead writer.
  dirs.setElanousConfigDir(dirname(files.path));
  try {
    return withFileLockSync(files.path + '.lock', () => action(api), { breakDeadHolder: true });
  } finally {
    if (previous === undefined) dirs.resetElanousConfigDir();
    else dirs.setElanousConfigDir(previous, source);
  }
}

function serverList(mcp: unknown) {
  if (mcp === undefined) return [];
  if (!mcp || typeof mcp !== 'object' || Array.isArray(mcp)) throw new Error('Invalid MCP configuration');
  const servers = 'servers' in mcp ? mcp.servers : [];
  if (!Array.isArray(servers)) throw new Error('Invalid MCP servers');
  return servers;
}

type GuardConfigWrite = typeof import('../config-overwrite-guard/index.js').guardConfigWrite;

// withStudioConfig already holds config.json.lock. Use the same guarded atomic
// publication for regular files and symlinks, hashing exactly the bytes we write.
function writeStudioConfig(
  target: Exclude<ConfigTarget, { kind: 'invalid' }>,
  text: string,
  guardConfigWrite: GuardConfigWrite,
): void {
  guardConfigWrite(target.target, text, { what: 'write the NEXUS user config' });
  writeKept(target.target, text, jsonObject, { mode: 0o600, renew: true });
  try { chmodSync(target.target, 0o600); } catch { /* best-effort */ }
}

export async function connectElanousStudio(opts: ElanousStudioOptions): Promise<ElanousResult> {
  const refuse = (code: ElanousRefusal): ElanousResult => ({
    ok: false, code, message: studioPolicy.elanous_connect_refusals[code][opts.locale ?? 'en'].replace('{key}', studioServerKey),
  });
  try {
    const located = resolveStudioMcpServer(opts.locate ?? elanousStudioLocation());
    if ('missing' in located || !existsSync(located.command) || !existsSync(located.entry)) return refuse('server-missing');
    if (!isAbsolute(opts.configDir) || opts.configDir !== opts.configDir.trim()) throw new Error('Expected absolute config directory');
    const canonicalDir = resolveCanonicalDir(opts.configDir);
    if (!canonicalDir) return refuse('config-error');
    const files = studioPaths(canonicalDir);
    if (resolveConfigTarget(files.path).kind === 'invalid') return refuse('config-error');
    const { command, args, env } = studioServerSpec(located.command, located.entry, {
      seatsPath: opts.seatsPath ?? seatsFile(canonicalDir),
    });
    const [{ createStudioRegistry, chatCommands }, { guardConfigWrite }] = await Promise.all([
      import('./registry.js'), import('../config-overwrite-guard/index.js'),
    ]);
    const server = {
      id: studioServerKey, enabled: true, transport: 'stdio', command: [command, ...args], env,
      // 3D making costs money: only a person who presses «Connect» gives it.
      authorizedTools: chatCommands(),
      ...(opts.automatic ? {} : { askTools: [...createStudioRegistry().values()].filter(command => command.paid).map(command => command.id) }),
    };
    if (opts.automatic && !existsSync(files.path)) return { ok: true, changed: false };
    mkdirSync(canonicalDir, { recursive: true });
    return await withStudioConfig<ElanousResult>(files, api => {
      const { path, ledger, backup } = files;
      const target = resolveConfigTarget(path);
      if (target.kind === 'invalid') return refuse('config-error');
      const cfg = api.readUserConfig({ strict: true });
      const mcp = cfg.mcp ?? {};
      const servers = serverList(mcp);
      if (typeof mcp !== 'object') return refuse('config-error');
      if ('enabled' in mcp && mcp.enabled === false) return refuse('mcp-disabled');
      const matching = servers.filter(row => row?.id?.trim() === studioServerKey);
      if (matching.length) {
        const state = readOwnership(files);
        if (matching.length !== 1 || !state) return refuse('server-key-taken');
        const [row] = matching;
        // A user toggle alone preserves ownership. Never persist the comparison copy.
        const ownedRow = row.enabled === false ? { ...row, enabled: true } : row;
        const text = readFileSync(target.target), untouched = state.after === digest(text);
        if (!untouched && !owns(state, ownedRow)) {
          return refuse('server-key-taken');
        }
        if (row.enabled === false) return refuse('mcp-disabled');
        settle(files);
        const paid = (name: string) => !server.authorizedTools.includes(name);
        const tools = [...new Set([...(row.authorizedTools ?? []).filter((name: string) => !paid(name)), ...server.authorizedTools])];
        // An earlier version wrote a paid name only after a person pressed «Connect», so an app start keeps it, now asking each time.
        const askTools = opts.automatic && !row.askTools?.length && !(row.authorizedTools ?? []).some(paid) ? row.askTools
          : [...new Set([...(row.askTools ?? []).filter(paid), ...(row.authorizedTools ?? []).filter(paid), ...[...createStudioRegistry().values()].filter(command => command.paid).map(command => command.id)])];
        const gone = !Array.isArray(row.command) || !row.command.slice(0, 2).every((path: string) => existsSync(path));
        if (!gone && isDeepStrictEqual(tools, row.authorizedTools) && isDeepStrictEqual(askTools, row.askTools)) return { ok: true, changed: false };
        // Keep main’s command upgrades and moved-app repair. Paid names leave standing grants; only a human Connect adds
        // an approval list to a row that has none. The ownership ledger still makes interrupted writes recoverable.
        const grown = { ...row, ...(gone ? { command: server.command, env: server.env } : {}), authorizedTools: tools, ...(askTools === undefined ? {} : { askTools }) };
        servers[servers.indexOf(row)] = grown;
        const next = JSON.stringify({ ...cfg, stateGeneration: api.nextGeneration(cfg) }, null, 2);
        // `previous`: a stop between these two writes leaves the old row, and it is still ours.
        // The whole-file undo stays only while nobody else has changed the file since the first connection.
        writeBytesAtomic(ledger, JSON.stringify({ v: 1, key: studioServerKey, before: state.before, after: untouched ? digest(next) : state.after, server: grown, previous: row }));
        opts.afterWrite?.('ledger');
        writeStudioConfig(target, next, guardConfigWrite);
        opts.afterWrite?.('config');
        return { ok: true, changed: true };
      }
      if (opts.automatic) {
        // The person took the row out after an earlier connection (by hand, or with «Disconnect»). An app start does not
        // bring it back. Settings that still are what they were before the connection are a stop half way: that goes on.
        const left = readOwnership(files);
        const halfWay = left && target.kind !== 'absent' && left.before === digest(readFileSync(target.target));
        if (settled(files) || (!halfWay && (left || existsSync(files.automatic)))) return { ok: true, changed: false };
        writeBytesAtomic(files.automatic, '');
      }
      cfg.mcp = { ...mcp, servers: [...servers, server] };
      // No row means a previous prepare never committed, or undo already
      // committed. Always take the current user's bytes as the next baseline.
      clearStaging(files);
      clearOwnership(files);
      const original = target.kind === 'absent' ? null : readFileSync(target.target);
      if (original) {
        writeFileSync(backup + '.tmp', original, { flag: 'wx', mode: 0o600 });
        opts.afterWrite?.('backup-temp');
        renameSync(backup + '.tmp', backup);
        opts.afterWrite?.('backup');
      }
      const text = JSON.stringify({ ...cfg, stateGeneration: api.nextGeneration(cfg) }, null, 2);
      writeFileSync(ledger + '.tmp', JSON.stringify({
        v: 1, key: studioServerKey, before: original && digest(original), after: digest(text), server,
      }), { flag: 'wx', mode: 0o600 });
      opts.afterWrite?.('ledger-temp');
      renameSync(ledger + '.tmp', ledger);
      opts.afterWrite?.('ledger');
      writeStudioConfig(target, text, guardConfigWrite);
      opts.afterWrite?.('config');
      settle(files);
      return { ok: true, changed: true };
    });
  } catch { return refuse('config-error'); }
}

export async function disconnectElanousStudio({ configDir, locale = 'en' }: Pick<ElanousStudioOptions, 'configDir' | 'locale'>) {
  try {
    if (!isAbsolute(configDir) || configDir !== configDir.trim()) return { restored: false };
    const canonicalDir = resolveCanonicalDir(configDir);
    if (!canonicalDir) return { restored: false };
    const files = studioPaths(canonicalDir);
    if (resolveConfigTarget(files.path).kind === 'invalid') return { restored: false };
    const [{ restoreUserConfig }, { guardConfigWrite }] = await Promise.all([
      import('../../user-config.js'), import('../config-overwrite-guard/index.js'),
    ]);
    return await withStudioConfig(files, api => {
      const { path, backup } = files;
      const target = resolveConfigTarget(path);
      if (target.kind === 'invalid') return { restored: false };
      const cfg = api.readUserConfig({ strict: true });
      const servers = serverList(cfg.mcp);
      const matching = servers.filter(row => row?.id?.trim() === studioServerKey);
      clearStaging(files);
      if (!matching.length) {
        clearOwnership(files);
        return { restored: false };
      }
      const state = readOwnership(files);
      if (!state) return { restored: false };
      // Refuse an obstructed cleanup before touching the user's configuration.
      if ([files.ledger, files.backup].some(file => existsSync(file + '.tmp') && !lstatSync(file + '.tmp').isFile())) return { restored: false };
      assertOwnershipRemovable(files);
      if (target.kind !== 'absent' && state.after === digest(readFileSync(target.target))) {
        guardConfigWrite(target.target, state.before === null ? '{}' : readFileSync(backup, 'utf8'), { intent: 'restore' });
        if (state.before === null) rmSync(target.target);
        else {
          if (digest(readFileSync(backup)) !== state.before) return { restored: false };
          const staged = `${target.target}.${process.pid}.eln-tmp`;
          rmSync(staged, { force: true });
          writeFileSync(staged, '', { flag: 'wx', mode: 0o600 });
          try {
            if (!restoreUserConfig(staged, backup)) return { restored: false };
            renameSync(staged, target.target);
          } finally {
            rmSync(staged, { force: true });
          }
        }
        keptFollows(target.target); // a Studio that was taken out does not come back from the kept text
      } else {
        if (matching.length !== 1 || !owns(state, matching[0])) {
          const code = 'server-edited';
          return { restored: false, code, message: studioPolicy.elanous_connect_refusals[code][locale].replace('{key}', studioServerKey) };
        }
        servers.splice(servers.indexOf(matching[0]), 1);
        writeStudioConfig(target, JSON.stringify({ ...cfg, stateGeneration: api.nextGeneration(cfg) }, null, 2), guardConfigWrite);
      }
      clearOwnership(files);
      settle(files); // the person said no: an app start does not connect again
      return { restored: true };
    });
  } catch { return { restored: false }; }
}
