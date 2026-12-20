// Resolve a seat only within the canonical seats directory and use the ordinary ELS socket door.
import { drivePane, heldHand } from '../seat/seat-drive-lease.js';
import { existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { homedir } from 'node:os';
import { readWorkspaceFile, type SeatConfig } from './workspace-config.js';
import { readSeatRegistry, readSeatRegistryV2, seatRegistryPath, seatRegistryEntry, seatRegistryV2Entry } from '../loops/seat-registry.js';
import { isHandSeat, resolveHandSupplyModel } from '../seat/hand-model-enforce.js';
import {
  buildCodexHandLaunchCommand,
  verifyCodexHandFirstTurnReadback,
} from '../seat/codex-hand-launch.js';
import {
  commitLazySeatReopenDelta,
  lazyReopenStatePath,
  loadLazySeatReopenRegistry,
  withLazyDirLock,
  type ElsResult,
  type LazyCommittedCounts,
  type LazySeatReopenRegistry,
} from './core.js';
import type { ElsRequest } from './protocol.js';

interface MutableLazyCommittedCounts {
  events: number;
  failures: number;
  assignments: number;
  restarts: number;
}

interface ActiveLazyLease {
  readonly registry: LazySeatReopenRegistry;
  readonly committed: MutableLazyCommittedCounts;
  flushChain: Promise<void>;
  refs: number;
  dirty: boolean;
}

const activeLazyLeases = new Map<string, ActiveLazyLease>();
const inProcessSeatQueues = new Map<string, Promise<void>>();

function acquireLazyLease(stateRoot: string): { path: string; lease: ActiveLazyLease } | null {
  const path = lazyReopenStatePath(stateRoot);
  const existing = activeLazyLeases.get(path);
  if (existing) {
    existing.refs++;
    return { path, lease: existing };
  }
  const registry = loadLazySeatReopenRegistry(path, { recordRestart: false });
  if (!registry) return null;
  const snap = registry.snapshot();
  const lease: ActiveLazyLease = {
    registry,
    committed: {
      events: snap.events.length,
      failures: snap.failures.length,
      assignments: snap.assignments.length,
      restarts: snap.restarts.length,
    },
    flushChain: Promise.resolve(),
    refs: 1,
    dirty: false,
  };
  activeLazyLeases.set(path, lease);
  return { path, lease };
}

async function flushLazyLease(entry: { path: string; lease: ActiveLazyLease } | null): Promise<void> {
  if (!entry) return;
  const { path, lease } = entry;
  const runFlush = async (): Promise<void> => {
    const snap = lease.registry.snapshot();
    const hasNew =
      lease.dirty
      || snap.events.length > lease.committed.events
      || snap.failures.length > lease.committed.failures
      || snap.assignments.length > lease.committed.assignments
      || snap.restarts.length > lease.committed.restarts;
    if (!hasNew) return;
    const base: LazyCommittedCounts = { ...lease.committed };
    const { committedCounts } = await commitLazySeatReopenDelta(path, base, lease.registry);
    lease.committed.events = committedCounts.events;
    lease.committed.failures = committedCounts.failures;
    lease.committed.assignments = committedCounts.assignments;
    lease.committed.restarts = committedCounts.restarts;
    lease.dirty = false;
  };
  const chained = lease.flushChain.then(runFlush, runFlush);
  lease.flushChain = chained.catch(() => {});
  await chained;
}

function releaseLazyLeaseRef(entry: { path: string; lease: ActiveLazyLease } | null): void {
  if (!entry) return;
  const { path, lease } = entry;
  lease.refs = Math.max(0, lease.refs - 1);
  if (lease.refs === 0) activeLazyLeases.delete(path);
}

export interface SeatLaunchOptions {
  readonly requireCodexProfile?: boolean;
  readonly codexHome?: string;
}

function isHandRole(role: string | undefined): boolean {
  return typeof role === 'string' && /^hand(?:-|$)/i.test(role.trim());
}

/** Cross-process ledger of codex panes whose readback failed AND whose cleanup `op:close` also failed. */
function unverifiedPanesFile(stateRoot: string): string {
  return join(stateRoot, 'els', 'unverified-codex-panes.json');
}

function readUnverifiedPanes(stateRoot: string): Set<string> {
  const file = unverifiedPanesFile(stateRoot);
  if (!existsSync(file)) return new Set();
  try {
    const parsed = JSON.parse(readFileSync(file, 'utf8')) as unknown;
    return Array.isArray(parsed) ? new Set(parsed.filter((v): v is string => typeof v === 'string')) : new Set();
  } catch {
    return new Set();
  }
}

function writeUnverifiedPanes(stateRoot: string, panes: ReadonlySet<string>): void {
  const file = unverifiedPanesFile(stateRoot);
  try {
    if (panes.size === 0) {
      if (existsSync(file)) rmSync(file, { force: true });
      return;
    }
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, JSON.stringify([...panes]), 'utf8');
  } catch { /* best-effort persistence */ }
}

function markUnverifiedPane(stateRoot: string, pane: string): void {
  const current = readUnverifiedPanes(stateRoot);
  current.add(pane);
  writeUnverifiedPanes(stateRoot, current);
}

function clearUnverifiedPane(stateRoot: string, pane: string): void {
  const current = readUnverifiedPanes(stateRoot);
  if (current.delete(pane)) writeUnverifiedPanes(stateRoot, current);
}

/** ELS-SEAT-MODEL-DECLARE + HAND-SPAWN-CODEX-PERMISSION:
 *  - `eln` starts on its declared provider/model.
 *  - `codex` hand seats (or codex seats with a declared profile) require a valid seat profile present in
 *    the active codex config.toml and launch with `-p <profile> -s danger-full-access` (fail-closed on missing profile). */
export function seatLaunchCommand(
  command: string,
  declared?: Pick<SeatConfig, 'provider' | 'model' | 'profile' | 'role'>,
  opts?: SeatLaunchOptions,
): { command: string[] } | { error: string } {
  if (command === 'codex') {
    if (declared && (declared.provider || declared.model)) {
      return { error: `provider/model is declared but runtime ${command} cannot take it` };
    }
    const needsProfile = opts?.requireCodexProfile === true
      || isHandRole(declared?.role)
      || declared?.profile !== undefined;
    if (!needsProfile) return { command: [command] };
    const built = buildCodexHandLaunchCommand({
      ...(declared?.profile !== undefined ? { profile: declared.profile } : {}),
      ...(opts?.codexHome ? { codexHome: opts.codexHome } : {}),
    });
    return built.ok ? { command: built.command } : { error: built.error };
  }
  if (!declared || (!declared.provider && !declared.model)) return { command: [command] };
  if (command !== 'eln') return { error: `provider/model is declared but runtime ${command} cannot take it` };
  if (!declared.provider) return { error: 'model is declared without provider; eln needs both' };
  return { command: [command, '--provider', declared.provider, ...(declared.model ? ['--model', declared.model] : [])] };
}

export interface OpenSeatOptions extends SeatLaunchOptions {
  readonly ws?: string;
  readonly expectedRuntime?: string;
  readonly expectedCwd?: string;
  readonly title?: string;
  readonly declaration?: Pick<SeatConfig, 'provider' | 'model' | 'profile' | 'role'>;
  readonly supplyModel?: (seat: string, root: string) => { readonly provider: string; readonly model: string } | null;
  /** First-turn readback probe run after opening a codex tab; on failure/error the pane is closed and close errors are surfaced. */
  readonly readback?: (info: { readonly seat: string; readonly pane: string; readonly command: readonly string[]; readonly cwd: string }) =>
    Promise<{ readonly exitCode: number | null; readonly stdout: string; readonly stderr: string }>
    | { readonly exitCode: number | null; readonly stdout: string; readonly stderr: string };
}

type ClosePaneOutcome = { readonly closed: true } | { readonly closed: false; readonly error: string };

async function closeOpenedPane(request: (r: ElsRequest) => Promise<ElsResult>, pane: string): Promise<ClosePaneOutcome> {
  try {
    const reply = await request({ op: 'close', pane, confirmed: true });
    if (reply.exitCode !== 0) {
      return { closed: false, error: reply.message || `close exitCode=${reply.exitCode}` };
    }
    return { closed: true };
  } catch (error) {
    return { closed: false, error: error instanceof Error ? error.message : String(error) };
  }
}

async function runCodexReadbackOrClose(
  seat: string,
  stateRoot: string,
  pane: string,
  command: readonly string[],
  cwd: string,
  request: (r: ElsRequest) => Promise<ElsResult>,
  readback: NonNullable<OpenSeatOptions['readback']>,
): Promise<{ readonly ok: true; readonly rc: 0 } | { readonly ok: false; readonly message: string }> {
  let probe: { readonly exitCode: number | null; readonly stdout: string; readonly stderr: string };
  let failureReason: string | undefined;
  try {
    probe = await readback({ seat, pane, command, cwd });
    const verdict = verifyCodexHandFirstTurnReadback({ seat, ...probe });
    if (verdict.ok) {
      clearUnverifiedPane(stateRoot, pane);
      return { ok: true, rc: 0 };
    }
    failureReason = verdict.reason;
  } catch (error) {
    failureReason = `first-turn readback error: ${error instanceof Error ? error.message : String(error)}`;
  }

  const cleanup = await closeOpenedPane(request, pane);
  if (cleanup.closed) {
    clearUnverifiedPane(stateRoot, pane);
    return { ok: false, message: `els seat: ${seat}: ${failureReason}` };
  }
  markUnverifiedPane(stateRoot, pane);
  return {
    ok: false,
    message: `els seat: ${seat}: ${failureReason}; failed to close unverified pane ${pane}: ${cleanup.error}`,
  };
}

export async function openSeat(seatArg: string, stateRoot: string, request: (r: ElsRequest) => Promise<ElsResult>, options?: OpenSeatOptions): Promise<ElsResult> {
  const seat = seatArg.toUpperCase();
  if (!/^[A-Z][A-Z0-9_-]{0,63}$/.test(seat)) return { exitCode: 2, message: 'els seat: invalid seat name' };
  if (isHandSeat(seat)) {
    const held = heldHand(seat, await (await import('./federation-client.js')).federationPaneRows(), true);
    if (held) return { exitCode: 1, message: held };
  }
  const seats = join(dirname(stateRoot), 'seats');
  const cwd = join(seats, seat);
  try {
    if (!lstatSync(cwd).isDirectory() || realpathSync(cwd) !== join(realpathSync(seats), seat)) throw new Error('invalid directory');
  } catch { return { exitCode: 1, message: `els seat: seat directory not found or unsafe: ${seat}` }; }
  const path = seatRegistryPath(stateRoot);
  const registry = readSeatRegistry(path);
  let runtime: string = 'eln';
  if (registry.status === 'ready') runtime = seatRegistryEntry(registry.registry, seat)?.runtime ?? 'eln';
  else if (registry.status === 'invalid') {
    const v2 = readSeatRegistryV2(path);
    if (v2.status !== 'ready') return { exitCode: 1, message: 'els seat: invalid seat registry' };
    const declared = seatRegistryV2Entry(v2.registry, seat)?.runtime;
    if (declared && declared !== 'eln') return { exitCode: 1, message: `els seat: runtime ${declared} does not specify a launch command` };
  }
  const command = runtime === 'claude-code' ? 'claude' : runtime;
  if (options?.expectedRuntime && options.expectedRuntime !== command) return { exitCode: 1, message: `els seat: registry runtime for ${seat} is ${command}, not ${options.expectedRuntime}` };
  if (options?.expectedCwd && options.expectedCwd !== cwd) return { exitCode: 1, message: `els seat: declared cwd for ${seat} differs from canonical seat directory` };
  const lazyPath = lazyReopenStatePath(stateRoot);
  const seatLockKey = `${lazyPath}:${seat}`;
  const runBody = async (): Promise<ElsResult> => {
    const lazyEntry = acquireLazyLease(stateRoot);
    let ws = options?.ws;
    try {
      const listed = await request({ op: 'ls' });
      const failWithLazyLog = async (message: string): Promise<ElsResult> => {
        if (lazyEntry) {
          lazyEntry.lease.dirty = true;
          lazyEntry.lease.registry.recordFailed(
            { seatId: seat, kind: isHandSeat(seat) ? 'hand' : 'coordinator', space: ws ?? 'HQ', host: 'local' },
            'on-assign',
            message,
          );
          await flushLazyLease(lazyEntry);
        }
        return { exitCode: 1, message };
      };
      if (listed.exitCode !== 0) return await failWithLazyLog(listed.message);
      let panes: { seat?: string | null; state?: string; pane?: string; ptyId?: string; address?: string }[];
      let workspaces: { name?: string }[];
      try { const list = JSON.parse(listed.message); panes = list.panes; workspaces = list.workspaces ?? []; if (!Array.isArray(panes) || !Array.isArray(workspaces)) throw new Error(); }
      catch { return await failWithLazyLog('els seat: invalid server list'); }
      const existing = panes.filter(p => p.seat === seat && p.state !== 'exited' && !!p.ptyId && !!p.pane);
      const holder = isHandSeat(seat) && drivePane(seat, { root: stateRoot });
      if (holder) return { exitCode: 1, message: `Seat ${seat} is already running at local pane ${holder}` };
      if (existing.length > 1) return await failWithLazyLog(`els seat: multiple live tabs for ${seat}; choose one explicitly`);

      let declared = options?.declaration;
      let declarationError: string | undefined;
      try {
        const declaration = readWorkspaceFile(dirname(stateRoot), homedir());
        const invalid = declaration.errors.length > 0 || !declaration.config;
        if (invalid) {
          declarationError = declaration.errors.join('\n') || 'els seat: invalid workspace declaration';
        } else {
          declared ??= Object.values(declaration.config!.seats).find(entry => entry.id.toUpperCase() === seat);
          ws ??= Object.entries(declaration.config!.spaces).find(([, spec]) => spec.seats.some(id => id.toUpperCase() === seat))?.[0]
            ?? (workspaces.some(space => space.name === seat) ? seat : 'HQ');
        }
      } catch (error) {
        declarationError = `els seat: cannot read workspace declaration: ${error instanceof Error ? error.message : String(error)}`;
      }

      if (existing.length === 1) {
        const existingPane = existing[0]!.pane!;
        if (readUnverifiedPanes(stateRoot).has(existingPane)) {
          const retryClose = await closeOpenedPane(request, existingPane);
          if (!retryClose.closed) {
            return {
              exitCode: 1,
              message: `els seat: ${seat}: unverified pane ${existingPane} from prior failed readback could not be closed: ${retryClose.error}`,
            };
          }
          clearUnverifiedPane(stateRoot, existingPane);
        } else {
          const existingRes: ElsResult = {
            exitCode: 0,
            message: JSON.stringify({ pane: existingPane, address: existing[0]!.address, existing: true }),
          };
          if (lazyEntry) {
            lazyEntry.lease.dirty = true;
            await lazyEntry.lease.registry.ensureOpenOnAssign(seat, async () => existingRes);
            await flushLazyLease(lazyEntry);
          }
          return existingRes;
        }
      }

      // els up already validated its declaration and names the workspace; only a bare `els seat` needs it.
      if (declarationError && !ws) return await failWithLazyLog(declarationError);

      // HAND-MODEL-ENFORCE: an undeclared eln hand seat launches directly on the live supply-plan model
      // instead of falling back to the installed default. Explicit federation declarations stay untouched.
      let launchDeclared: Pick<SeatConfig, 'provider' | 'model' | 'profile' | 'role'> | undefined = declared;
      if (command === 'eln' && !declared?.provider && !declared?.model && isHandSeat(seat)) {
        try {
          const supply = options?.supplyModel
            ? options.supplyModel(seat, dirname(stateRoot))
            : resolveHandSupplyModel(seat, { root: dirname(stateRoot) });
          if (supply) launchDeclared = { ...declared, ...supply };
        } catch { /* fail-open to bare eln when policy files are unavailable */ }
      }
      const requireCodexProfile = options?.requireCodexProfile
        ?? (command === 'codex' && (isHandRole(declared?.role) || declared?.profile !== undefined || seat.startsWith('HAND-')));
      const declaredModel = options?.declaration?.model;
      // Keep Codex profile validation and sandbox selection in the existing seat launch path.
      const modelAfterValidation = command === 'codex' || command === 'claude' ? declaredModel : undefined;
      const { model: _model, ...profileDeclaration } = launchDeclared ?? {};
      const launch = seatLaunchCommand(command, modelAfterValidation ? profileDeclaration : launchDeclared, {
        requireCodexProfile,
        ...(options?.codexHome ? { codexHome: options.codexHome } : {}),
      });
      if ('error' in launch) return await failWithLazyLog(`els seat: ${seat}: ${launch.error}`);
      const argv = modelAfterValidation
        ? [...launch.command, command === 'codex' ? '-m' : '--model', modelAfterValidation]
        : launch.command;

      const performOpen = async (): Promise<ElsResult> => {
        const created = await request({ op: 'new', ws: ws ?? 'HQ', cwd, title: options?.title ?? seat, command: argv, uniqueSeat: seat });
        if (created.exitCode !== 0) return created;
        let result: { pane?: unknown; existing?: unknown; [key: string]: unknown };
        try {
          result = JSON.parse(created.message);
          if (typeof result.pane !== 'string' || !result.pane) throw new Error();
        } catch { return { exitCode: 1, message: 'els seat: creation outcome unknown; inspect tabs before retrying' }; }
        const pane = result.pane;
        const existingPane = result.existing === true;
        if (options?.readback && command === 'codex' && !existingPane) {
          const checked = await runCodexReadbackOrClose(seat, stateRoot, pane, argv, cwd, request, options.readback);
          if (!checked.ok) return { exitCode: 1, message: checked.message };
          return { exitCode: 0, message: JSON.stringify({ ...result, existing: false, provider: command, readback: { rc: checked.rc, permissionDenied: false } }) };
        }
        // HAND-BUDGET-PER-PROVIDER-COST: the provider this launch runs on (eln = its --provider · another runtime = its own name)
        // — the hand pool prices the day budget by it. A reused pane says nothing (its launch is not this one).
        const launchProvider = existingPane ? undefined : command === 'eln' ? launchDeclared?.provider : command;
        return { exitCode: 0, message: JSON.stringify({ ...result, existing: existingPane, ...(launchProvider ? { provider: launchProvider } : {}) }) };
      };

      if (lazyEntry) {
        // Previously opened seat whose live pane exited (`existing.length === 0`) must requeue cleanly for reopen.
        if (lazyEntry.lease.registry.isOpened(seat) && !lazyEntry.lease.registry.hasInFlightOpen(seat)) {
          lazyEntry.lease.registry.requeueExited({
            seatId: seat,
            kind: isHandSeat(seat) ? 'hand' : 'coordinator',
            space: ws ?? 'HQ',
            host: 'local',
          });
        }
        lazyEntry.lease.dirty = true;
        let trackedRes: ElsResult | null = null;
        try {
          const outcome = await lazyEntry.lease.registry.ensureOpenOnAssign(seat, async () => {
            const r = await performOpen();
            if (r.exitCode !== 0) throw Object.assign(new Error(r.message), { elsResult: r });
            return r;
          });
          if (outcome.result) {
            trackedRes = outcome.result;
          } else if (outcome.alreadyOpen) {
            const refreshed = await request({ op: 'ls' });
            if (refreshed.exitCode !== 0) {
              trackedRes = { exitCode: 1, message: `els seat: ${seat}: live pane lookup failed after concurrent open: ${refreshed.message}` };
            } else {
              try {
                const parsed = JSON.parse(refreshed.message) as { panes?: { seat?: string | null; state?: string; pane?: string; ptyId?: string; address?: string }[] };
                const live = parsed.panes?.find(p => p.seat === seat && p.state !== 'exited' && !!p.ptyId && !!p.pane);
                if (live?.pane) trackedRes = { exitCode: 0, message: JSON.stringify({ pane: live.pane, address: live.address, existing: true }) };
                else trackedRes = { exitCode: 1, message: `els seat: ${seat}: concurrent open completed without a live pane` };
              } catch {
                trackedRes = { exitCode: 1, message: `els seat: ${seat}: invalid server list after concurrent open` };
              }
            }
          } else {
            trackedRes = await performOpen();
          }
        } catch (error) {
          const wrapped = (error as { elsResult?: ElsResult } | null)?.elsResult;
          trackedRes = wrapped ?? { exitCode: 1, message: error instanceof Error ? error.message : String(error) };
        }
        await flushLazyLease(lazyEntry);
        return trackedRes;
      }

      return await performOpen();
    } catch (error) {
      return { exitCode: 1, message: error instanceof Error ? error.message : String(error) };
    } finally {
      releaseLazyLeaseRef(lazyEntry);
    }
  };

  if (existsSync(lazyPath)) {
    const prev = inProcessSeatQueues.get(seatLockKey) ?? Promise.resolve();
    let release!: () => void;
    const current = new Promise<void>((resolve) => { release = resolve; });
    const tail = prev.then(() => current, () => current);
    inProcessSeatQueues.set(seatLockKey, tail);
    await prev.catch(() => {});
    try {
      return await withLazyDirLock(`${lazyPath}.${seat}.lock`, runBody);
    } finally {
      if (inProcessSeatQueues.get(seatLockKey) === tail) {
        inProcessSeatQueues.delete(seatLockKey);
      }
      release();
    }
  }
  return await runBody();
}
