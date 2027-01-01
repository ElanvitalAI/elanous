// SIM-WORLD-KERNEL (S1) — runs the reserved world packs scenario × engine with one seed (SIM-WORLD §4).
//   eln --test sim world run memory|ta|graph|supervisors|all --seed N [--engine legacy|graph|both] [--only ID]
// Packs: src/ux-sim/worlds/sim-world-<world>.yaml rows { id, module }; the module exports `simWorldScenarios`
// (and optionally `simWorldDevices`, the device registration hook). Expectations: src/ux-sim/worlds/sim-world-expect.json.
// Each scenario run gets its own test universe (<run>/.universe/<dir>) set as the test state root while it runs;
// a non-empty pack runs in its own OS network sandbox process (scripts/sim-world-runner.ts), because fake-clock is
// process-global (fake-clock.ts:16) — worlds run in parallel processes, scenarios inside a world run serially; with
// isolate: 'inline' every world shares this process, so worlds run serially too. A scenario id may appear in one pack only.
// Every skip / refuse / infra branch becomes a summary event (and a debug.log row); none is a silent pass.
import { withSimSceneMark } from '../../kit/sim-scene-mark/index.js';
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { availableParallelism, loadavg } from 'node:os';
import { loadSimKitPolicy } from '../simkit/policy.js';
import { debug } from '../../debug/log.js';
import { getTestStateRoot, setTestStateRoot } from '../../nexus/paths.js';
import { followSceneStateRoot } from './state-root.js';
import { getElanousConfigDirOverride, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir } from '../../elanous-config-dir.js';
import { isOperationalEnv } from '../operational-env.js';
import { withIsolatedOperationalEnv } from '../isolated-operational-env.js';
import { sandboxedRunnerCommand, sandboxIsolationEvents } from '../world.js';
import { compareDeviceResponseShapes, deviceFidelityStatus } from '../device-fidelity.js';
import { classifySimWorldOutcome, judgeSimWorldScenario, resolveSimWorldExpectation, SIM_WORLD_RED_VERDICTS } from './expect.js';
import { readSimWorldExpectTable } from './expect-load.js';
import { checkSimWorldRatchet } from './ratchet.js';
import { canonicalJson, createSimWorldRecorder, SIM_WORLD_RECORD_FILES, type SimWorldRecorderOptions } from './recorder.js';
import { loadSimWorldPack } from './pack-loader.js';
import { preparePavilionThree } from './desktop/pavilion-three.js';
import { pinProductFiles, productReader } from './product-files.js';
export { loadSimWorldPack } from './pack-loader.js';
import { beginSceneChildren, endProgramsWithStateIn, reapSceneChildren } from './scene-children.js';
import { declaredNeedsMissing, declaredToolsMissing, NEEDS_DATABASE, pagesPackagesMissing, undeclaredToolMissing } from './scene-tools.js';
import { type SimWorldDeviceDef, type SimWorldEngine, type SimWorldEngineOption, type SimWorldExpectTable,
  type SimWorldPackId, type SimWorldReservedId, type SimWorldScenario, type SimWorldSummary, type SimWorldVerdict, type SimWorldVerdictRecord } from './types.js';
import { DEFAULT_SIM_WORLD_PACK_ROOT, discoverSimWorldIds } from './world-registry.js';

const REPO_ROOT = resolve(import.meta.dir, '../../..');
export const SIM_WORLD_PACK_ROOT = DEFAULT_SIM_WORLD_PACK_ROOT;
const HOST_LOST = /\b(?:ECONN(?:RESET|REFUSED|ABORTED)|ETIMEDOUT|EHOSTUNREACH|ENETUNREACH|ENOMEM|ENOSPC|EMFILE)\b|out of memory|connection (?:reset|refused|closed)/iu;
const VERDICTS: readonly SimWorldVerdict[] = ['pass', 'xfail', 'promoted', 'promote-required', 'regression', 'ratchet-violation', 'infra-error', 'unlisted',
  'wrong-reason-red', 'unmeasured', 'malformed', 'contract-violation'];

export type SimWorldKernelEvent = SimWorldSummary['events'][number];
type Row = SimWorldVerdictRecord & { readonly dir: string; readonly wallMs: number };
export interface SimWorldPackRequest {
  readonly world: SimWorldPackId;
  readonly seed: number;
  readonly engine: SimWorldEngineOption;
  readonly only: string | null;
  readonly runDir: string;
  readonly packRoot: string;
  readonly sourceRoot?: string;
  readonly expectFile: string;
  readonly expectBaseFile: string | null;
}
export interface SimWorldRunOptions extends Omit<SimWorldPackRequest, 'world' | 'runDir' | 'packRoot' | 'expectFile'> {
  readonly worldId: SimWorldReservedId;
  readonly stateRoot: string;
  readonly runId: string;
  readonly packRoot?: string;
  readonly expectFile?: string;
  /** Repository tree whose scene modules and product files are measured. */
  readonly sourceRoot?: string;
  /** 'sandbox' (default) spawns one network-zero process per non-empty pack; 'inline' runs in this process. */
  readonly isolate?: 'sandbox' | 'inline';
  /** With worldId 'all': run exactly these worlds (a replay restores the recorded list, not the current registry). */
  readonly worlds?: readonly SimWorldPackId[];
  /** Test seam for the disk-failure axis. */
  readonly recorderFs?: SimWorldRecorderOptions['fs'];
  /** Per-world wall budget; defaults to SIM_WORLD_WALL_BUDGET_MS. */
  readonly wallBudgetMs?: number;
  /** SIM-RUNNER-WALL-CAP: hard wall cap for one sandboxed pack process; past it the runner is killed (default SIM_WORLD_PACK_KILL_MS). */
  readonly packKillMs?: number;
  /** Test seam for host capacity observations; production reads the operating system. */
  readonly hostCapacity?: () => { readonly cpus: number; readonly load: number };
  /** Repository whose refs/remotes/origin/main is recorded as summary.mainSha; defaults to this checkout. */
  readonly mainRefRoot?: string;
  /** Sandbox pack runner; defaults to the OS network-zero runner (tests inject a failing one). */
  readonly runPack?: (request: SimWorldPackRequest) => Promise<{ readonly rows: (SimWorldVerdictRecord & { readonly dir: string; readonly wallMs: number })[]; readonly events: SimWorldKernelEvent[] }>;
  /** SIMKIT-PORT-FIXTURES: extra env for the sandboxed pack process (the run's config dir and port block). Inline mode applies it
   *  to this process for the run and restores it after. */
  readonly env?: Readonly<Record<string, string>>;
  /** Explicit config root for the scene runner. */
  readonly configDir?: string;
}

export const isReservedSimWorldId = (id: string, packRoot: string = SIM_WORLD_PACK_ROOT): id is SimWorldReservedId =>
  id === 'all' || discoverSimWorldIds(packRoot).includes(id);

function kernelEvent(events: SimWorldKernelEvent[], kind: string, world: SimWorldPackId | null, detail: string): void {
  events.push({ kind, world, detail });
  debug.log('ux.sim.world-kernel', kind, { world, detail });
}

// Expectation table and deterministic RNG belong to the kernel, not the pack loader.
const readTable = (file: string): SimWorldExpectTable => readSimWorldExpectTable(file);
function resolveExpectationFile(file: string): string {
  if (existsSync(file)) return file;
  const directory = dirname(file);
  if (!existsSync(directory)) return file;
  const wanted = basename(file).toLowerCase();
  const matches = readdirSync(directory).filter((name) => name.toLowerCase() === wanted);
  if (matches.length > 1) throw new Error(`sim-world expectation path is ambiguous by case: ${file}`);
  return matches.length === 1 ? join(directory, matches[0]!) : file;
}
const firstLine = (text: string) => text.split('\n').find((line) => line.trim())?.trim() ?? '(empty diff)';
function seededRandom(key: string): () => number {
  let state = createHash('sha256').update(key).digest().readUInt32LE(0);
  return () => { state = (state + 0x6d2b79f5) >>> 0; let t = state; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

/** Run one pack in this process. The sandbox runner calls this; tests call it with isolate: 'inline'. */
export async function runSimWorldPackInProcess(request: SimWorldPackRequest, recorderFs?: SimWorldRecorderOptions['fs']):
  Promise<{ readonly rows: Row[]; readonly events: SimWorldKernelEvent[] }> {
  const expectFile = resolveExpectationFile(request.expectFile);
  const expectBaseFile = request.expectBaseFile ? resolveExpectationFile(request.expectBaseFile) : null;
  return runLoadedSimWorldPack({ ...request, expectFile, expectBaseFile }, recorderFs, loadSimWorldPack(request.world, request.packRoot));
}

async function runLoadedSimWorldPack(request: SimWorldPackRequest, recorderFs: SimWorldRecorderOptions['fs'] | undefined,
  pack: ReturnType<typeof loadSimWorldPack>, tables?: { head: SimWorldExpectTable; base: SimWorldExpectTable | null }): Promise<{ readonly rows: Row[]; readonly events: SimWorldKernelEvent[] }> {
  const { world, seed } = request;
  const rows: Row[] = [];
  const events: SimWorldKernelEvent[] = [];
  const head = tables?.head ?? readTable(request.expectFile);
  const base = tables ? tables.base : request.expectBaseFile ? readTable(request.expectBaseFile) : null;
  const selected = pack.scenarios.filter((row) => request.only === null || row.id === request.only);
  if (selected.length < pack.scenarios.length) kernelEvent(events, 'only-filtered', world, `${pack.scenarios.length - selected.length} skipped by --only ${request.only}`);
  const engines: SimWorldEngine[] = request.engine === 'both' ? ['legacy', 'graph'] : [request.engine];
  const modules = new Map<string, { scenarios: readonly SimWorldScenario[]; devices: readonly SimWorldDeviceDef[] } | Error>();
  const devices = new Map<string, SimWorldDeviceDef | 'conflict'>();
  // SCENE-TOOL-ROUTED-BEFORE-RUN: a declared tool this host lacks is answered before the scene module is loaded.
  // Loading first ran the module (and any side effect at import) on a host that could not measure the scene.
  const lackingOf = new Map(selected.map((row) => [row, declaredToolsMissing(row.tools) ?? declaredNeedsMissing(row.needs)] as const));
  const runnable = selected.filter((row) => {
    const lacking = lackingOf.get(row);
    if (!lacking) return true;
    kernelEvent(events, 'tool-missing-before-run', world, `${row.id}: ${lacking}`);
    const shares = selected.some((other) => other.module === row.module && !lackingOf.get(other));
    if (!shares) modules.set(row.module, new Error(lacking));
    return shares;
  });
  for (const module of new Set(runnable.map((row) => row.module))) {
    try {
      const loaded = await import(join(request.sourceRoot ?? REPO_ROOT, module)) as { simWorldScenarios?: unknown; simWorldDevices?: unknown };
      if (!Array.isArray(loaded.simWorldScenarios)) throw new Error('module does not export simWorldScenarios[]');
      const defs = (Array.isArray(loaded.simWorldDevices) ? loaded.simWorldDevices : []) as SimWorldDeviceDef[];
      for (const def of defs) {
        const prior = devices.get(def.id);
        if (prior && prior !== def) { devices.set(def.id, 'conflict'); kernelEvent(events, 'device-conflict', world, `${def.id} exported by more than one module`); }
        else devices.set(def.id, def);
      }
      modules.set(module, { scenarios: loaded.simWorldScenarios as SimWorldScenario[], devices: defs });
    } catch (error) {
      modules.set(module, error instanceof Error ? error : new Error(String(error)));
      kernelEvent(events, 'module-load-failed', world, `${module}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  for (const row of selected) {
    for (const engine of engines) {
      const dirName = request.engine === 'both' ? `${row.id}@${engine}` : row.id;
      const lacking = lackingOf.get(row);
      const loaded = modules.get(row.module);
      // A missing declared tool is already a complete infra result; do not let imported scenario metadata
      // turn that result into an engine skip. A missing routing entry is also recorded, never thrown raw.
      const scenario = lacking || loaded === undefined || loaded instanceof Error ? undefined : loaded.scenarios.find((item) => item.id === row.id);
      if (!lacking && scenario?.engines && !scenario.engines.includes(engine)) {
        kernelEvent(events, 'engine-unsupported', world, `${row.id} does not run on ${engine}`);
        continue;
      }
      const recorder = createSimWorldRecorder({ dir: join(request.runDir, dirName), world, scenario: row.id, engine, seed, ...(recorderFs ? { fs: recorderFs } : {}) });
      const universeRoot = join(request.runDir, '.universe', dirName);
      let actual: SimWorldVerdictRecord['actual'];
      let diff: string | null = null;
      let observedReason: string | null = null;
      let brainTurn: SimWorldVerdictRecord['brainTurn'];
      // Only the pack row may say that a database is needed: the same words out of a scene are its failure like any other.
      const own = (text: string): string => !lacking && text.startsWith(NEEDS_DATABASE) ? `the scene itself says: ${text}` : text;
      const contractProblems: string[] = [];
      const productFiles = new Set<string>();
      const prior = getTestStateRoot();
      const created: [SimWorldDeviceDef, unknown][] = [];
      const startedAt = performance.now();
      try {
        const lacking = lackingOf.get(row);
        if (lacking) throw new Error(lacking);
        if (loaded === undefined) throw new Error(`${row.module} was not routed`);
        if (loaded instanceof Error) throw new Error(`module load failed: ${loaded.message}`);
        if (!scenario) throw new Error(`${row.module} does not export scenario ${row.id}`);
        mkdirSync(universeRoot, { recursive: true });
        // ORPHAN-SIM-PROCESS-GROUP: groups left by a dead runner are reaped before the next scene starts.
        const stale = beginSceneChildren(dirName);
        if (stale.length > 0) recorder.event('kernel.scene-children-reaped', { when: 'dead-runner', groups: stale.length });
        setTestStateRoot(universeRoot);
        const deviceCtx = { world, scenarioId: row.id, seed, engine, universeRoot, recorder };
        for (const id of scenario.devices ?? []) {
          const def = devices.get(id);
          if (!def || def === 'conflict') throw new Error(`device ${id} is ${def ? 'exported by more than one module' : 'not registered'}`);
          created.push([def, await def.create(deviceCtx)]);
        }
        const instances = new Map(created.map(([def, instance]) => [def.id, instance]));
        // SCENE-HAS-NO-REVIEW-WINDOW: operating windows read on the wall clock (land-review-hold absence delegation) are closed while a scene runs.
        const raw: unknown = await withSimSceneMark(async () => scenario.run({ ...deviceCtx, readProduct: productReader(request.sourceRoot ?? REPO_ROOT, recorder, productFiles), random: seededRandom(`${seed}:${world}:${row.id}:${engine}`), ...(request.only ? { only: request.only } : {}),
          device: <T>(id: string): T => { if (!instances.has(id)) throw new Error(`device ${id} is not listed by ${row.id}`); return instances.get(id) as T; } }));
        const outcome = classifySimWorldOutcome(raw);
        if (raw && typeof raw === 'object' && 'brainTurn' in raw) {
          const turn = raw.brainTurn as Record<string, unknown> | null;
          if (turn && turn.status === 'completed' && typeof turn.id === 'string' && turn.id.trim() && typeof turn.provider === 'string' && turn.provider.trim())
            brainTurn = { status: 'completed', id: turn.id, provider: turn.provider };
          else if (turn && turn.status === 'timeout' && typeof turn.reason === 'string' && turn.reason.trim())
            brainTurn = { status: 'timeout', reason: turn.reason };
        }
        actual = outcome.actual;
        if (actual === 'fail' && outcome.diff !== null) recorder.event('kernel.failure-text', { text: outcome.diff.slice(0, 2000) });
        diff = outcome.diff === null ? null : firstLine(outcome.diff);
        observedReason = outcome.reason;
        const undeclared = actual === 'fail' ? undeclaredToolMissing(outcome.diff) ?? pagesPackagesMissing(outcome.diff, REPO_ROOT) : null;
        if (undeclared) { actual = 'infra-error'; diff = undeclared; }
        for (const [def, instance] of created) {
          for (const contract of def.contracts ?? []) {
            if (!/^src\/ux-sim\/[A-Za-z0-9/._-]+\.json$/u.test(contract.recording) || contract.recording.includes('..'))
              throw new Error(`device ${def.id} contract ${contract.name}: recording must be a JSON file under src/ux-sim/`);
            const shapes = compareDeviceResponseShapes({ recording: JSON.parse(readFileSync(join(REPO_ROOT, contract.recording), 'utf8')) as unknown,
              call: contract.call, label: `${dirName}.${def.id}.${contract.name}`, responses: await contract.responses(instance) });
            const status = deviceFidelityStatus(shapes.deviceId, [shapes.recordingId]);
            recorder.event('kernel.device-fidelity', { device: def.id, contract: contract.name, fidelity: status.verdict, problems: shapes.problems });
            if (status.verdict !== 'green') contractProblems.push(...(shapes.problems.length ? shapes.problems : [`fidelity ${status.verdict}`]).map((line) => `${def.id}/${contract.name}${line.startsWith('#') ? line : ` ${line}`}`));
          }
        }
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        const tool = undeclaredToolMissing(message) ?? pagesPackagesMissing(message, REPO_ROOT);
        // SCENE-ASSERT-IS-RED: an assertion of the scene that does not hold is what the scene measured, not a broken runner.
        // An assertion about a lost connection, memory or disk says nothing about the scene either.
        const measured = tool === null && !HOST_LOST.test(message) && error instanceof Error && (error.name === 'AssertionError' || (error as { code?: unknown }).code === 'ERR_ASSERTION');
        actual = measured ? 'fail' : 'infra-error';
        if (measured) recorder.event('kernel.failure-text', { text: own(message).slice(0, 2000) });
        diff = tool ?? firstLine(message);
      } finally {
        // Precheck 5: devices are disposed inside the scenario's universe, and the process-global test root is
        // restored on every path (including a throw from dispose itself).
        try {
          for (const [def, instance] of created.reverse()) {
            try { await def.dispose?.(instance); }
            catch (error) { actual = 'infra-error'; diff = firstLine(`device ${def.id} dispose failed: ${error instanceof Error ? error.message : String(error)}`); }
          }
        } finally {
          setTestStateRoot(prior ?? null);
          // ORPHAN-SIM-PROCESS-GROUP: every detached child the scene registered dies with the scene, whatever its outcome
          // (the runner's leash covers the runner itself dying — no reliance on the scene's own finally).
          const reaped = reapSceneChildren();
          if (reaped.length > 0) recorder.event('kernel.scene-children-reaped', { when: 'scene-end', groups: reaped.length });
          // … and every program that lives in the scene's own folder, registered or not.
          try {
            const ended = endProgramsWithStateIn(universeRoot);
            if (ended > 0) recorder.event('kernel.scene-programs-ended', { programs: ended });
          } catch (error) { recorder.event('kernel.scene-programs-left', { detail: firstLine(error instanceof Error ? error.message : String(error)) }); }
        }
      }
      if (diff !== null) diff = own(diff);
      if (actual === 'infra-error') { recorder.event('kernel.infra-error', { detail: diff }); kernelEvent(events, 'scenario-infra-error', world, `${dirName}: ${diff}`); }
      const expectation = resolveSimWorldExpectation(head, base, world, row.id, engine);
      let verdict = judgeSimWorldScenario({ ...expectation, actual, observedReason });
      if (actual !== 'infra-error' && contractProblems.length > 0) {
        verdict = 'contract-violation';
        diff = contractProblems[0]!;
        kernelEvent(events, 'contract-violation', world, `${dirName}: ${contractProblems.length} problem(s), first ${contractProblems[0]}`);
      }
      const declared = scenario?.brainPath;
      const brainPath = {
        door: declared?.door === 'real' ? 'real' as const : 'scripted' as const,
        network: declared?.network === 'real' ? 'real' as const : 'scripted' as const,
        provider: declared?.provider === 'real' ? 'real' as const : 'scripted' as const,
      };
      let record: SimWorldVerdictRecord = { world, scenario: row.id, engine, seed, expected: expectation.expected, actual, verdict, diffFirstLine: diff, observedReason, brainPath, ...(brainTurn ? { brainTurn } : {}) };
      let written = recorder.finalize(record);
      // A failed recorder is not a green run and must never publish proof.
      if (written.ok) {
        let problem: string | null;
        const green = actual === 'pass' && (verdict === 'pass' || verdict === 'promoted');
        try { problem = pinProductFiles(request.expectFile, world, row.id, engine, [...productFiles].sort(), green); }
        catch (error) { problem = `product files expected a writable expectation, observed ${String(error)}`; }
        if (problem) {
          record = { ...record, verdict: 'contract-violation', diffFirstLine: problem };
          kernelEvent(events, 'contract-violation', world, `${dirName}: ${problem}`);
          written = recorder.finalize(record);
        }
      }
      if (!written.ok) {
        record = { ...record, actual: 'infra-error', verdict: 'infra-error', diffFirstLine: `recorder write failed: ${written.error}` };
        kernelEvent(events, 'recorder-write-failed', world, `${dirName}: ${written.error}`);
      }
      rows.push({ ...record, dir: written.dir, wallMs: Math.round(performance.now() - startedAt) });
    }
  }
  // Rule 14 (absent ≠ PASS): scenarios were selected but none executed (e.g. all engine-unsupported) → the world is
  // unmeasured and the run fails, instead of a green run with zero counts. An empty pack (0 selected) stays pack-empty.
  if (selected.length > 0 && rows.length === 0)
    kernelEvent(events, 'world-unmeasured', world, `${selected.length} scenario(s) selected, 0 executed (engine ${request.engine}) — nothing was measured`);
  return { rows, events };
}

function stripOperationalEnv(env: Record<string, string | undefined>): void {
  for (const key of Object.keys(env)) if (isOperationalEnv(key)) delete env[key];
}

/** Apply the isolated environment for one inline pack run and restore it even on throw. */
async function withEnv<T>(env: Readonly<Record<string, string>> | undefined, configDir: string | undefined, run: () => Promise<T>): Promise<T> {
  return withIsolatedOperationalEnv(async () => {
    const prior = { ...process.env };
    const overrides = { ...env };
    stripOperationalEnv(overrides);
    stripOperationalEnv(process.env);
    delete overrides.ELANOUS_CONFIG_DIR;
    delete process.env.ELANOUS_CONFIG_DIR;
    const priorConfig = getElanousConfigDirOverride();
    const priorSource = getElanousConfigDirOverrideSource();
    if (configDir) setElanousConfigDir(configDir, 'flag');
    Object.assign(process.env, overrides);
    if (configDir) followSceneStateRoot();
    try { return await run(); }
    finally {
      if (priorConfig === undefined) resetElanousConfigDir();
      else setElanousConfigDir(priorConfig, priorSource);
      if (prior.ELANOUS_STATE_DIR === undefined) delete process.env.ELANOUS_STATE_DIR; else process.env.ELANOUS_STATE_DIR = prior.ELANOUS_STATE_DIR;
      for (const key of Object.keys(process.env)) if (key === 'ELANOUS_CONFIG_DIR' || isOperationalEnv(key) || (env && key in env)) delete process.env[key];
      for (const [key, value] of Object.entries(prior)) if ((key === 'ELANOUS_CONFIG_DIR' || isOperationalEnv(key) || (env && key in env)) && value !== undefined) process.env[key] = value;
    }
  });
}

/** SIM-RUNNER-WALL-CAP: one pack process past this wall time is killed (a hung scene must not spin a gate slot for hours). */
export const SIM_WORLD_PACK_KILL_MS = 900_000;

// SIM-RUNNER-WALL-CAP: live sandbox runners of this process, each the leader of its own process group (spawned detached, so a
// Linux unshare/bwrap fork's grandchildren die with it). When the parent ends — normal exit, or SIGTERM/SIGINT/SIGHUP from a
// gate supervisor or timeout, where Node does not run 'exit' by default — every live group is killed first.
// 12-16 a runner outlived its killed parent as an orphan at 150% CPU (ppid 1).
const liveSandboxRunners = new Set<number>();
const REAP_SIGNALS = ['SIGTERM', 'SIGINT', 'SIGHUP'] as const;
let reapOnExitArmed = false;
function killRunnerGroup(pid: number): void {
  try { process.kill(-pid, 'SIGKILL'); } catch { try { process.kill(pid, 'SIGKILL'); } catch { /* already gone */ } }
}
function reapLiveRunners(): void { for (const pid of liveSandboxRunners) killRunnerGroup(pid); liveSandboxRunners.clear(); }
function armReapOnExit(): void {
  if (reapOnExitArmed) return;
  reapOnExitArmed = true;
  process.once('exit', reapLiveRunners);
  for (const signal of REAP_SIGNALS) {
    const onSignal = () => {
      reapLiveRunners();
      // Keep the process's own shutdown: another listener (the CLI's graceful shutdown) handles the signal as before;
      // with none, restore the default action and re-raise so the process still ends by that signal.
      if (process.listenerCount(signal) === 1) { process.removeListener(signal, onSignal); process.kill(process.pid, signal); }
    };
    process.on(signal, onSignal);
  }
}

/** Same JSON request through the network-zero runner (scripts/sim-world-runner.ts). */
export async function runPackInSandbox(request: SimWorldPackRequest, stateRoot: string, extraEnv: Readonly<Record<string, string>> = {},
  killMs: number = SIM_WORLD_PACK_KILL_MS, runnerPath: string = join(REPO_ROOT, 'scripts/sim-world-runner.ts'), configDir?: string): Promise<{ rows: Row[]; events: SimWorldKernelEvent[] }> {
  const pavilionIds = new Set(['PAVILION-COMMANDS-IN-ELANOUS', 'PAVILION-COMMAND-SCENE-RUNS-ON-EVERY-CHECK-SERVER', 'FU-EDGE-RTCU-KILL-SWITCH-HOTKEY']);
  const needsThree = (request.world === 'desktop' || request.world === 'supervisors') &&
    loadSimWorldPack(request.world, request.packRoot).scenarios.some(row => pavilionIds.has(row.id) && (request.only === null || request.only === row.id));
  if (needsThree) mkdirSync(request.runDir, { recursive: true });
  const prepared = needsThree ? await preparePavilionThree(request.runDir) : undefined;
  try {
  const runner = runnerPath;
  const sandbox = sandboxedRunnerCommand(stateRoot, process.cwd());
  // A proxy-only fallback cannot constrain a gh child that ignores the proxy or supplies its own environment.
  // Refuse before starting the pack, rather than describe that run as network-isolated.
  if (sandbox.isolation !== 'os') throw new Error('sim pack requires OS network isolation; refusing to run with an in-process network guard');
  const { command, args } = sandbox;
  return await new Promise((resolveRun, reject) => {
    const env: NodeJS.ProcessEnv = { ...process.env, ...(sandbox.env ?? {}), ...extraEnv, ...(prepared ? { PAVILION_PREPARED_THREE: prepared.path } : {}) };
    stripOperationalEnv(env);
    delete env.ELANOUS_CONFIG_DIR;
    const configArgs = configDir ? ['--config-dir', configDir] : [];
    const child = spawn(command, [...args, runner, `--sim-launcher-pid=${process.pid}`, ...configArgs], { cwd: process.cwd(), stdio: ['ignore', 'pipe', 'pipe'], detached: true,
      env: { ...env, ELANOUS_SIM_WORLD_PARENT_PID: String(process.pid),
      ELANOUS_SIM_WORLD_STATE_ROOT: stateRoot, ELANOUS_SIM_WORLD_OS_SANDBOXED: '1', ELANOUS_SIM_WORLD_KERNEL_REQUEST: JSON.stringify(request) } });
    armReapOnExit();
    const pid = child.pid;
    if (pid !== undefined) liveSandboxRunners.add(pid);
    // JOB-OVERRUN-REAPER: the runner leads its own group — registered so the overrun reaper ends it from outside if this parent's
    // timer never fires (the parent hung · or was killed with SIGKILL and left it as an orphan). Fail-open.
    if (pid !== undefined) {
      try {
        (require('../../kit/job-overrun/live.js') as typeof import('../../kit/job-overrun/live.js')).registerJob({ kind: 'sim-runner',
          job: `${request.world}${request.only ? `/${request.only}` : ''}#${pid}`, pid, pgid: pid, cmd: [command, ...args, runner].join(' '), by: 'sim-world-kernel' });
      } catch { /* fail-open */ }
    }
    let capped = false;
    // The child leads its own group: the kill reaches the runner and anything the sandbox wrapper forked.
    const cap = setTimeout(() => { capped = true; if (pid !== undefined) killRunnerGroup(pid); else child.kill('SIGKILL'); }, killMs);
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk: Buffer) => { stdout += chunk.toString('utf8'); });
    child.stderr.on('data', (chunk: Buffer) => { stderr += chunk.toString('utf8'); });
    child.once('error', (error) => { clearTimeout(cap); if (pid !== undefined) liveSandboxRunners.delete(pid); reject(error); });
    child.once('close', (code) => {
      clearTimeout(cap);
      if (pid !== undefined) liveSandboxRunners.delete(pid);
      const isoTail = sandboxIsolationEvents(sandbox).map((e) => ` [${e.kind}: ${e.detail}]`).join('');
      if (capped) return reject(new Error(`sandbox runner killed at wall cap ${killMs}ms (scene hung · ${request.world}${request.only ? `/${request.only}` : ''}): ${firstLine(stderr || stdout) || 'no output'}${isoTail}`));
      if (code !== 0) return reject(new Error(`sandbox runner exited ${code}: ${firstLine(stderr || stdout)}${isoTail}`));
      try {
        const out = JSON.parse(stdout.trim().split('\n').at(-1) ?? '') as { rows: Row[]; events: SimWorldKernelEvent[] };
        // SIM-ISOLATION-AUTO-UNBLOCK: the summary says how this measurement was isolated (and what lifted / would restore it)
        for (const e of sandboxIsolationEvents(sandbox)) kernelEvent(out.events, e.kind, request.world, e.detail);
        resolveRun(out);
      }
      catch { reject(new Error(`sandbox runner returned invalid JSON: ${firstLine(stdout)}${isoTail}`)); }
    });
  });
  } finally { await prepared?.cleanup(); }
}

/** Quality bar 5: each world finishes on minim5 in under 3 minutes. Over budget is a warning event, not a failure. */
const SIM_WORLD_WALL_BUDGET_MS = 180_000;

/** Read a recorded run's summary.json and return the options that replay it (same world id, seed, engine, only, base table). */
export function simWorldReplayOptions(stateRoot: string, replayOf: string, packRoot: string = SIM_WORLD_PACK_ROOT):
  Pick<SimWorldRunOptions, 'worldId' | 'seed' | 'engine' | 'only' | 'expectBaseFile' | 'worlds'> {
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/u.test(replayOf)) throw new Error(`sim world replay run id is invalid: ${replayOf}`);
  const file = join(stateRoot, 'sim-world', replayOf, 'summary.json');
  if (!existsSync(file)) throw new Error(`sim world replay has no recorded summary: ${file}`);
  const recorded = JSON.parse(readFileSync(file, 'utf8')) as Partial<SimWorldSummary>;
  if (recorded.schema !== 'sim-world.summary/1' || !Number.isSafeInteger(recorded.seed) || !Array.isArray(recorded.worlds) || !recorded.engine)
    throw new Error(`sim world replay summary is malformed: ${file}`);
  // A one-world record replays as that world; a longer one replays as `all` over the RECORDED list — comparing its length with the
  // current registry would restore only the first world once a world is added (JUD-B #114066).
  const registered = new Set(discoverSimWorldIds(packRoot));
  const known = recorded.worlds.filter((world): world is SimWorldPackId => registered.has(world));
  if (recorded.worlds.length === 0 || known.length !== recorded.worlds.length) throw new Error(`sim world replay summary names a world this build does not register: ${file}`);
  const worldId: SimWorldReservedId = known.length === 1 ? known[0]! : 'all';
  // A summary from before expectBase was recorded has none: replay then runs without a base table, as it did.
  return { worldId, ...(worldId === 'all' ? { worlds: known } : {}), seed: recorded.seed!, engine: recorded.engine, only: recorded.only ?? null, expectBaseFile: recorded.expectBase?.path ?? null };
}

// #126458 JUD-B #127000/#127050: hash the *resolved* expect table (legacy single file or discovered
// fragments) — hashing the raw legacy path ENOENTs on a fragment-only tree.
const tableSha256 = (file: string) => createHash('sha256').update(JSON.stringify(readSimWorldExpectTable(file))).digest('hex');

// OP #127293 / JUD-C #127291/#127292: summaries written before `hashKind` recorded the RAW file hash (a legacy
// single file only — fragment trees crashed before r8). Replay compares those against the raw bytes when the
// base path is still a plain file; a fragment-only tree has none, so it falls back to the table hash.
const rawFileSha256 = (file: string): string | null => {
  if (!existsSync(file) || !statSync(file).isFile()) return null;
  return createHash('sha256').update(readFileSync(file)).digest('hex');
};

function firstDiffLine(recorded: string, replayed: string): string {
  const left = recorded.split('\n');
  const right = replayed.split('\n');
  const index = left.findIndex((line, at) => line !== right[at]);
  const at = index < 0 ? left.length : index;
  return `line ${at + 1}: recorded ${JSON.stringify(left[at] ?? null)} · replayed ${JSON.stringify(right[at] ?? null)}`;
}

/** Run the reserved world id and write <stateRoot>/sim-world/<runId>/summary.json (with --replay: diff against that run). */
export async function runSimWorlds(options: SimWorldRunOptions & { readonly replayOf?: string }): Promise<SimWorldSummary & { readonly summaryPath: string }> {
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/u.test(options.runId)) throw new Error(`sim world run id is invalid: ${options.runId}`);
  const runDir = join(options.stateRoot, 'sim-world', options.runId);
  if (existsSync(runDir)) throw new Error(`sim world run already exists: ${runDir}`);
  mkdirSync(runDir, { recursive: true });
  const packRoot = options.packRoot ?? (options.sourceRoot ? join(options.sourceRoot, 'src/ux-sim/worlds') : SIM_WORLD_PACK_ROOT);
  const worlds: SimWorldPackId[] = options.worldId === 'all' ? [...(options.worlds ?? discoverSimWorldIds(packRoot))] : [options.worldId];
  const expectFile = resolveExpectationFile(options.expectFile ?? join(packRoot, 'sim-world-expect.json'));
  const expectBaseFile = options.expectBaseFile ? resolveExpectationFile(options.expectBaseFile) : null;
  const events: SimWorldKernelEvent[] = [];
  const base = expectBaseFile ? readTable(expectBaseFile) : null;
  const head = readTable(expectFile);
  if (base) {
    for (const violation of checkSimWorldRatchet(base, head))
      kernelEvent(events, `ratchet-${violation.kind}`, null, violation.key);
  }
  const engines: SimWorldEngine[] = options.engine === 'both' ? ['legacy', 'graph'] : [options.engine];
  const packs = new Map(worlds.map((world) => [world, loadSimWorldPack(world, packRoot)] as const));
  // Precheck 5 (SIM-RUN-ALL-PRECHECK-DUP-87): a meta-run over several worlds records each world under <run>/<world>/<scn>, so one
  // scenario id in two packs no longer shares a record dir. 12-17: 87 ids sat in two or more packs (union · worker · supervisors
  // re-register their scenes on purpose) and `sim world run all` refused before running anything. A shared id is an info line; a
  // goal contract whose proof ref spans two packs is the contract's own red (sim-world/contract-proof-owner.test.ts).
  const perWorld = worlds.length > 1;
  const worldRunDir = (world: SimWorldPackId) => perWorld ? join(runDir, world) : runDir;
  if (perWorld) {
    const owners = new Map<string, SimWorldPackId[]>();
    for (const [world, pack] of packs) for (const row of pack.scenarios) owners.set(row.id, [...(owners.get(row.id) ?? []), world]);
    const shared = [...owners].filter(([, in_]) => in_.length > 1);
    if (shared.length) kernelEvent(events, 'scenario-id-shared', null,
      `${shared.length} scenario id(s) in two or more packs (records kept apart per world): ${shared.slice(0, 5).map(([id, in_]) => `${id} (${in_.join(', ')})`).join(' · ')}${shared.length > 5 ? ' …' : ''}`);
  }
  const inline = (options.isolate ?? 'sandbox') === 'inline';
  const runWorld = async (world: SimWorldPackId) => {
    const startedAt = performance.now();
    const request: SimWorldPackRequest = { world, seed: options.seed, engine: options.engine, only: options.only, runDir: worldRunDir(world),
      packRoot, expectFile, expectBaseFile, ...(options.sourceRoot ? { sourceRoot: options.sourceRoot } : {}) };
    const pack = packs.get(world)!;
    const local: SimWorldKernelEvent[] = [];
    let result: { readonly rows: Row[]; readonly events: SimWorldKernelEvent[] };
    if (pack.scenarios.length === 0) {
      kernelEvent(local, 'pack-empty', world, `sim-world-${world}.yaml has no scenarios`);
      result = { rows: [], events: local };
    } else if (inline) result = await withEnv(options.env, options.configDir, () => runLoadedSimWorldPack(request, options.recorderFs, pack, { head, base }));
    else {
      try { result = await (options.runPack ?? ((packRequest: SimWorldPackRequest) => runPackInSandbox(packRequest, options.stateRoot, options.env, options.packKillMs, undefined, options.configDir)))(request); }
      catch (error) {
        const detail = error instanceof Error ? error.message : String(error);
        kernelEvent(local, 'sandbox-failed', world, detail);
        // Only the scenarios this run selected (--only) × requested engines failed to run; unselected rows are not reported.
        const selected = pack.scenarios.filter((row) => options.only === null || row.id === options.only);
        result = { rows: selected.flatMap((row) => engines.map((engine): Row => ({ world, scenario: row.id, engine, seed: options.seed,
          expected: null, actual: 'infra-error', verdict: 'infra-error', diffFirstLine: firstLine(detail), observedReason: null,
          dir: join(worldRunDir(world), options.engine === 'both' ? `${row.id}@${engine}` : row.id), wallMs: 0 }))), events: local };
      }
    }
    return { ...result, world, wallMs: Math.round(performance.now() - startedAt) };
  };
  // Sandbox mode: one process per world, so worlds run in parallel. Inline mode shares this process's test root and
  // fake clock, so worlds run one after another (precheck 5).
  const results: Awaited<ReturnType<typeof runWorld>>[] = [];
  if (inline) for (const world of worlds) results.push(await runWorld(world));
  else {
    // Use the existing SimKit parallel policy as a hard ceiling. A busy host still gets one worker.
    const policy = loadSimKitPolicy().run.parallel;
    const { cpus, load } = options.hostCapacity?.() ?? { cpus: availableParallelism(), load: loadavg()[0] };
    const width = Number.isFinite(load) && load >= 0 && Number.isSafeInteger(cpus) && cpus > 0
      ? Math.max(1, Math.min(policy, Math.floor(cpus - load))) : 1;
    kernelEvent(events, 'world-concurrency', null, `workers ${width} · policy ${policy} · cpus ${cpus} · load ${load}`);
    let next = 0;
    const ordered: Awaited<ReturnType<typeof runWorld>>[] = new Array(worlds.length);
    await Promise.all(Array.from({ length: Math.min(width, worlds.length) }, async () => {
      for (;;) {
        const index = next++;
        if (index >= worlds.length) return;
        ordered[index] = await runWorld(worlds[index]!);
      }
    }));
    results.push(...ordered);
  }
  const worldWallMs: Partial<Record<SimWorldPackId, number>> = {};
  for (const result of results) {
    events.push(...result.events);
    worldWallMs[result.world] = result.wallMs;
    const budget = options.wallBudgetMs ?? SIM_WORLD_WALL_BUDGET_MS;
    if (result.wallMs > budget) {
      const slowest = [...result.rows].sort((left, right) => right.wallMs - left.wallMs).slice(0, 3).map((row) => `${row.scenario}@${row.engine} ${row.wallMs}ms`);
      kernelEvent(events, 'world-over-budget', result.world, `${result.wallMs}ms > ${budget}ms · slowest ${slowest.join(', ') || '(no scenarios)'}`);
    }
  }
  const scenarios = results.flatMap((result) => result.rows);
  if (options.only !== null && scenarios.length === 0) kernelEvent(events, 'only-matched-nothing', null, options.only);
  let replay: SimWorldSummary['replay'] = null;
  if (options.replayOf) {
    const recordedRun = join(options.stateRoot, 'sim-world', options.replayOf);
    const recordedSummary = JSON.parse(readFileSync(join(recordedRun, 'summary.json'), 'utf8')) as SimWorldSummary;
    const recorded = recordedSummary.scenarios;
    // a meta-run recorded <world>/<scn> (precheck 5) — rebuilt from the row's own world, not from its absolute dir, so a run dir
    // moved to another state root still replays world by world
    const recordedPerWorld = (recordedSummary.worlds?.length ?? 0) > 1;
    const mismatches: { dir: string; file: string; firstDiff: string }[] = [];
    for (const row of recorded) {
      const leaf = row.dir.slice(row.dir.lastIndexOf('/') + 1);
      const nested = join(row.world, leaf);
      // the replay writes this run's layout; the record may predate precheck 5's per-world dirs (a flat multi-world run) — use the
      // nested record when it exists, else the flat one (both inside the recorded run)
      const dirName = perWorld ? nested : leaf;
      const recordedDir = recordedPerWorld && existsSync(join(recordedRun, nested)) ? nested : leaf;
      for (const file of SIM_WORLD_RECORD_FILES) {
        const before = join(recordedRun, recordedDir, file);
        const after = join(runDir, dirName, file);
        const left = existsSync(before) ? readFileSync(before, 'utf8') : null;
        const right = existsSync(after) ? readFileSync(after, 'utf8') : null;
        if (left === null || right === null) mismatches.push({ dir: dirName, file, firstDiff: left === null ? 'missing in the recorded run' : 'missing in the replay' });
        else if (left !== right) mismatches.push({ dir: dirName, file, firstDiff: firstDiffLine(left, right) });
      }
    }
    const recordedBase = (JSON.parse(readFileSync(join(recordedRun, 'summary.json'), 'utf8')) as Partial<SimWorldSummary>).expectBase ?? null;
    // OP #127293: an old record (no hashKind) hashed the raw file; a new one (hashKind 'table-sha256/1') hashes the
    // resolved table. Compare like with like; a fragment-only base has no raw file, so an old record falls back to
    // the table hash there (the only thing computable without ENOENT).
    const replayTableSha = options.expectBaseFile ? tableSha256(options.expectBaseFile) : null;
    const replayBaseSha = !options.expectBaseFile ? null
      : recordedBase?.hashKind === 'table-sha256/1' ? replayTableSha
      : rawFileSha256(options.expectBaseFile) ?? replayTableSha;
    if ((recordedBase?.sha256 ?? null) !== replayBaseSha)
      mismatches.push({ dir: '.', file: 'expect-base', firstDiff: `recorded ${recordedBase ? `${recordedBase.path} sha256 ${recordedBase.sha256}` : 'none'} · replayed ${options.expectBaseFile ? `${options.expectBaseFile} sha256 ${replayBaseSha}` : 'none'}` });
    if (scenarios.length !== recorded.length) mismatches.push({ dir: '.', file: 'summary.json', firstDiff: `recorded ${recorded.length} scenario runs · replayed ${scenarios.length}` });
    for (const mismatch of mismatches) kernelEvent(events, 'replay-mismatch', null, `${mismatch.dir}/${mismatch.file}: ${mismatch.firstDiff}`);
    replay = { of: options.replayOf, mismatches };
  }
  const counts = Object.fromEntries(VERDICTS.map((verdict) => [verdict, scenarios.filter((row) => row.verdict === verdict).length])) as Record<SimWorldVerdict, number>;
  // The main reference this tree is judged against — never the checkout HEAD (a feature branch is not main).
  const sha = spawnSync('git', ['rev-parse', '--verify', '--quiet', 'refs/remotes/origin/main^{commit}'], { cwd: options.mainRefRoot ?? REPO_ROOT, encoding: 'utf8' });
  const mainSha = sha.status === 0 && /^[0-9a-f]{40}$/u.test(sha.stdout.trim()) ? sha.stdout.trim() : null;
  if (mainSha === null) kernelEvent(events, 'main-sha-unmeasured', null, `refs/remotes/origin/main not found${sha.stderr?.trim() ? `: ${firstLine(sha.stderr)}` : ''}`);
  const headRun = spawnSync('git', ['rev-parse', '--verify', '--quiet', 'HEAD^{commit}'], { cwd: options.sourceRoot ?? REPO_ROOT, encoding: 'utf8' });
  const sourceHead = headRun.status === 0 && /^[0-9a-f]{40}$/u.test(headRun.stdout.trim()) ? headRun.stdout.trim() : null;
  const fatal = events.some((event) => event.kind.startsWith('ratchet-') || ['only-matched-nothing', 'sandbox-failed', 'replay-mismatch', 'world-unmeasured'].includes(event.kind));
  const summary: SimWorldSummary = { schema: 'sim-world.summary/1', runId: options.runId, seed: options.seed, engine: options.engine, only: options.only,
    worlds, mainSha, sourceHead, expectBase: options.expectBaseFile ? { path: resolve(options.expectBaseFile), sha256: tableSha256(options.expectBaseFile), hashKind: 'table-sha256/1' } : null,
    counts, scenarios, worldWallMs, replay, events, ok: !fatal && !scenarios.some((row) => SIM_WORLD_RED_VERDICTS.includes(row.verdict)) };
  const summaryPath = join(runDir, 'summary.json');
  writeFileSync(summaryPath, `${canonicalJson(summary, 2)}\n`);
  return { ...summary, summaryPath };
}
