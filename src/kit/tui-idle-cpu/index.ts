import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parse as parseYaml } from 'yaml';

export interface TuiIdleCpuPolicy {
  readonly version: number;
  readonly singlePid: {
    readonly observeSeconds: number;
    readonly maxCpuDeltaSeconds: number;
    readonly topFunctions: number;
    readonly idleSidetabPollMs: number;
    readonly settleMs: number;
    readonly sigintGraceMs: number;
    readonly sigtermGraceMs: number;
  };
  readonly fleetIdle: {
    readonly seatCount: number;
    readonly maxTotalCpuPercent: number;
  };
  readonly busyTurn: {
    readonly subagentStatusMs: number;
    readonly maxCpuPercent: number;
  };
}

export interface CpuProfileHotFunction {
  readonly functionName: string;
  readonly file: string;
  readonly line: number;
  readonly column: number;
  readonly location: string;
  readonly hits: number;
  readonly share: number;
}

export interface SinglePidIdleCpuInput {
  readonly pid: number;
  readonly wallSeconds: number;
  readonly cpuSecondsBefore: number;
  readonly cpuSecondsAfter: number;
  readonly alive: boolean;
  readonly responsive: boolean;
  readonly profilePath: string | null;
  readonly profileWriteError?: string;
  readonly fixLocation: string;
  readonly topFunctions: readonly CpuProfileHotFunction[];
}

export interface SinglePidIdleCpuReceipt {
  readonly verdict: 'PASS' | 'FAIL' | 'UNMEASURED';
  readonly reason: 'ok' | 'profile-write-failed' | 'tui-hung-or-exited' | 'cpu-delta-exceeded';
  readonly pid: number;
  readonly wallSeconds: number;
  readonly cpuSecondsBefore: number;
  readonly cpuSecondsAfter: number;
  readonly cpuDeltaSeconds: number;
  readonly maxCpuDeltaSeconds: number;
  readonly alive: boolean;
  readonly responsive: boolean;
  readonly profilePath: string | null;
  readonly profileWriteError?: string;
  readonly fixLocation: string;
  readonly topFunctions: readonly CpuProfileHotFunction[];
}

export interface FleetIdleSeatSample {
  readonly seat: string;
  readonly pid: number;
  readonly cpuPercent: number;
  readonly cpuTime: string;
  readonly idle: boolean;
}

export interface FleetIdleCpuReceipt {
  readonly verdict: 'PASS' | 'FAIL' | 'UNMEASURED';
  readonly reason: 'ok' | 'insufficient-idle-seats' | 'fleet-cpu-sum-exceeded';
  readonly requiredSeatCount: number;
  readonly measuredIdleSeatCount: number;
  readonly totalCpuPercent: number;
  readonly maxTotalCpuPercent: number;
  readonly seats: readonly FleetIdleSeatSample[];
}

const DEFAULT_POLICY_PATH = resolve(import.meta.dir, '../../../graphs/policies/tui-idle-cpu.yaml');

/** Load the idle TUI CPU policy from `graphs/policies/tui-idle-cpu.yaml`. */
export function loadTuiIdleCpuPolicy(policyPath: string = DEFAULT_POLICY_PATH): TuiIdleCpuPolicy {
  const raw = parseYaml(readFileSync(policyPath, 'utf8')) as Record<string, unknown>;
  const single = (raw.single_pid ?? {}) as Record<string, unknown>;
  const fleet = (raw.fleet_idle ?? {}) as Record<string, unknown>;
  const busy = (raw.busy_turn ?? {}) as Record<string, unknown>;
  const subagentStatusMs = Number(busy.subagent_status_ms);
  const maxCpuPercent = Number(busy.max_cpu_percent);
  const observeSeconds = Number(single.observe_seconds);
  const maxCpuDeltaSeconds = Number(single.max_cpu_delta_seconds);
  const topFunctions = Number(single.top_functions);
  const idleSidetabPollMs = Number(single.idle_sidetab_poll_ms);
  const settleMs = Number(single.settle_ms);
  const sigintGraceMs = Number(single.sigint_grace_ms);
  const sigtermGraceMs = Number(single.sigterm_grace_ms);
  const seatCount = Number(fleet.seat_count);
  const maxTotalCpuPercent = Number(fleet.max_total_cpu_percent);
  if (!Number.isFinite(observeSeconds) || observeSeconds <= 0
    || !Number.isFinite(maxCpuDeltaSeconds) || maxCpuDeltaSeconds <= 0
    || !Number.isInteger(topFunctions) || topFunctions < 1
    || !Number.isFinite(idleSidetabPollMs) || idleSidetabPollMs <= 0
    || !Number.isFinite(settleMs) || settleMs < 0
    || !Number.isFinite(sigintGraceMs) || sigintGraceMs <= 0
    || !Number.isFinite(sigtermGraceMs) || sigtermGraceMs <= 0
    || !Number.isInteger(seatCount) || seatCount < 1
    || !Number.isFinite(maxTotalCpuPercent) || maxTotalCpuPercent <= 0
    || !Number.isFinite(subagentStatusMs) || subagentStatusMs <= 0
    || !Number.isFinite(maxCpuPercent) || maxCpuPercent <= 0) {
    throw new Error(`invalid tui-idle-cpu policy: ${policyPath}`);
  }
  return {
    version: Number(raw.version) || 1,
    singlePid: { observeSeconds, maxCpuDeltaSeconds, topFunctions, idleSidetabPollMs, settleMs, sigintGraceMs, sigtermGraceMs },
    fleetIdle: { seatCount, maxTotalCpuPercent },
    busyTurn: { subagentStatusMs, maxCpuPercent },
  };
}

/** Skip redundant idle 1s sidetab polls & redraws when the sidetab snapshot is unchanged and no turn is running. */
export function createIdleSidetabTickGate(options?: { readonly idlePollMs?: number }): {
  shouldPoll(nowMs: number, busy: boolean): boolean;
  shouldRender(signature: string, busy: boolean): boolean;
  reset(): void;
} {
  const idlePollMs = options?.idlePollMs ?? loadTuiIdleCpuPolicy().singlePid.idleSidetabPollMs;
  let lastPollMs: number | null = null;
  let lastSignature: string | null = null;
  let lastBusy = false;
  return {
    shouldPoll(nowMs: number, busy: boolean): boolean {
      if (busy || lastPollMs === null || nowMs - lastPollMs >= idlePollMs) {
        lastPollMs = nowMs;
        return true;
      }
      return false;
    },
    shouldRender(signature: string, busy: boolean): boolean {
      const changed = lastSignature === null || signature !== lastSignature || busy !== lastBusy;
      lastSignature = signature;
      lastBusy = busy;
      return changed || busy;
    },
    reset(): void {
      lastPollMs = null;
      lastSignature = null;
      lastBusy = false;
    },
  };
}

/** Parse `ps -eo pid,pcpu,cputime,etime,command` rows for live `elanous.mjs` seat TUI processes. */
export function parseFleetPsOutput(
  rawPsStdout: string,
  options?: { readonly busyPids?: ReadonlySet<number> },
): FleetIdleSeatSample[] {
  const samples: FleetIdleSeatSample[] = [];
  for (const rawLine of rawPsStdout.split(/\r?\n/u)) {
    const line = rawLine.trim();
    if (!line || /^PID\b/iu.test(line)) continue;
    const match = /^(\d+)\s+([0-9.]+)\s+([^\s]+)\s+([^\s]+)\s+(.+)$/u.exec(line);
    if (!match) continue;
    const pid = Number(match[1]);
    const cpuPercent = Number(match[2]);
    const cpuTime = match[3]!;
    const command = match[5]!;
    if (!Number.isInteger(pid) || !Number.isFinite(cpuPercent)) continue;
    if (!command.includes('elanous.mjs') || command.includes('holder-main') || command.includes('side serve')) continue;
    const seatMatch = /(?:--name\s+([^\s]+)|seats\/([A-Z0-9_-]+))/u.exec(command);
    const seat = seatMatch?.[1] ?? seatMatch?.[2] ?? `pid-${pid}`;
    samples.push({
      seat,
      pid,
      cpuPercent,
      cpuTime,
      idle: !(options?.busyPids?.has(pid) ?? false),
    });
  }
  return samples;
}

/** Parse `ps -o cputime=` (`MM:SS.ss`, `HH:MM:SS`, or `DD-HH:MM:SS`) into seconds. */
export function parsePsCpuTimeSeconds(raw: string): number | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  let days = 0;
  let rest = trimmed;
  if (rest.includes('-')) {
    const [d, tail] = rest.split('-');
    const parsedDays = Number(d);
    if (!Number.isFinite(parsedDays) || parsedDays < 0 || !tail) return null;
    days = parsedDays;
    rest = tail;
  }
  const parts = rest.split(':').map(Number);
  if (parts.some(part => !Number.isFinite(part) || part < 0)) return null;
  if (parts.length === 2) return days * 86400 + parts[0]! * 60 + parts[1]!;
  if (parts.length === 3) return days * 86400 + parts[0]! * 3600 + parts[1]! * 60 + parts[2]!;
  return null;
}

/** Extract top hot functions (`file:line`) from a V8/Bun `--cpu-prof` `.cpuprofile` JSON string. */
export function parseCpuProfileTopFunctions(rawJson: string, topCount = 5): CpuProfileHotFunction[] {
  const parsed = JSON.parse(rawJson) as {
    nodes?: Array<{
      id?: number;
      hitCount?: number;
      callFrame?: { functionName?: string; url?: string; lineNumber?: number; columnNumber?: number };
    }>;
    samples?: number[];
  };
  if (!Array.isArray(parsed.nodes)) {
    throw new Error('invalid cpuprofile: missing nodes array');
  }
  const sampleHits = new Map<number, number>();
  if (Array.isArray(parsed.samples)) {
    for (const id of parsed.samples) {
      if (typeof id === 'number') sampleHits.set(id, (sampleHits.get(id) ?? 0) + 1);
    }
  }
  const byLocation = new Map<string, { functionName: string; file: string; line: number; column: number; hits: number }>();
  let totalHits = 0;
  for (const node of parsed.nodes) {
    const id = typeof node.id === 'number' ? node.id : -1;
    const hits = typeof node.hitCount === 'number' && node.hitCount > 0
      ? node.hitCount : (sampleHits.get(id) ?? 0);
    if (hits <= 0) continue;
    totalHits += hits;
    const frame = node.callFrame ?? {};
    const functionName = (frame.functionName && frame.functionName.trim()) || '(anonymous)';
    const file = (frame.url && frame.url.trim()) || '(native)';
    const line = typeof frame.lineNumber === 'number' && frame.lineNumber >= 0 ? frame.lineNumber + 1 : 0;
    const column = typeof frame.columnNumber === 'number' && frame.columnNumber >= 0 ? frame.columnNumber + 1 : 0;
    const key = `${functionName}@${file}:${line}:${column}`;
    const existing = byLocation.get(key);
    if (existing) existing.hits += hits;
    else byLocation.set(key, { functionName, file, line, column, hits });
  }
  return [...byLocation.values()]
    .sort((a, b) => b.hits - a.hits || a.file.localeCompare(b.file) || a.line - b.line)
    .slice(0, Math.max(1, topCount))
    .map(entry => ({
      ...entry,
      location: `${entry.file}:${entry.line}`,
      share: totalHits > 0 ? Number((entry.hits / totalHits).toFixed(4)) : 0,
    }));
}

/** Evaluate a single-PID idle TUI measurement against the YAML policy (fail-closed on missing profile or hang). */
export function evaluateSinglePidIdleCpu(
  input: SinglePidIdleCpuInput,
  policy: TuiIdleCpuPolicy = loadTuiIdleCpuPolicy(),
): SinglePidIdleCpuReceipt {
  const cpuDeltaSeconds = Math.max(0, Number((input.cpuSecondsAfter - input.cpuSecondsBefore).toFixed(4)));
  const base = {
    pid: input.pid,
    wallSeconds: input.wallSeconds,
    cpuSecondsBefore: input.cpuSecondsBefore,
    cpuSecondsAfter: input.cpuSecondsAfter,
    cpuDeltaSeconds,
    maxCpuDeltaSeconds: policy.singlePid.maxCpuDeltaSeconds,
    alive: input.alive,
    responsive: input.responsive,
    profilePath: input.profilePath,
    ...(input.profileWriteError ? { profileWriteError: input.profileWriteError } : {}),
    fixLocation: input.fixLocation,
    topFunctions: input.topFunctions,
  };
  if (input.profileWriteError || !input.profilePath || input.topFunctions.length === 0) {
    return { ...base, verdict: 'UNMEASURED', reason: 'profile-write-failed' };
  }
  if (!input.alive || !input.responsive) {
    return { ...base, verdict: 'FAIL', reason: 'tui-hung-or-exited' };
  }
  if (cpuDeltaSeconds > policy.singlePid.maxCpuDeltaSeconds) {
    return { ...base, verdict: 'FAIL', reason: 'cpu-delta-exceeded' };
  }
  return { ...base, verdict: 'PASS', reason: 'ok' };
}

/** Evaluate a simultaneous 10-seat idle fleet CPU reading against the YAML policy. */
export function evaluateFleetIdleCpu(
  samples: readonly FleetIdleSeatSample[],
  policy: TuiIdleCpuPolicy = loadTuiIdleCpuPolicy(),
): FleetIdleCpuReceipt {
  const idleSeats = samples.filter(sample => sample.idle);
  const totalCpuPercent = Number(idleSeats.reduce((sum, sample) => sum + sample.cpuPercent, 0).toFixed(2));
  const base = {
    requiredSeatCount: policy.fleetIdle.seatCount,
    measuredIdleSeatCount: idleSeats.length,
    totalCpuPercent,
    maxTotalCpuPercent: policy.fleetIdle.maxTotalCpuPercent,
    seats: idleSeats,
  };
  if (idleSeats.length < policy.fleetIdle.seatCount) {
    return { ...base, verdict: 'UNMEASURED', reason: 'insufficient-idle-seats' };
  }
  if (totalCpuPercent > policy.fleetIdle.maxTotalCpuPercent) {
    return { ...base, verdict: 'FAIL', reason: 'fleet-cpu-sum-exceeded' };
  }
  return { ...base, verdict: 'PASS', reason: 'ok' };
}

function readProcessCpuSeconds(pid: number): { alive: boolean; cpuSeconds: number } {
  const res = spawnSync('ps', ['-o', 'cputime=', '-p', String(pid)], { encoding: 'utf8' });
  if (res.status !== 0) return { alive: false, cpuSeconds: 0 };
  const parsed = parsePsCpuTimeSeconds(res.stdout ?? '');
  if (parsed === null) return { alive: false, cpuSeconds: 0 };
  return { alive: true, cpuSeconds: parsed };
}

/** Run an isolated child process with `bun --cpu-prof`, measure CPU delta, and emit a SinglePidIdleCpuReceipt. */
export async function measureIdleProcessWithCpuProf(options: {
  readonly scriptArgs: readonly string[];
  readonly cwd: string;
  readonly env?: NodeJS.ProcessEnv;
  readonly observeMs: number;
  readonly profileDir: string;
  readonly fixLocation: string;
  readonly policy?: TuiIdleCpuPolicy;
}): Promise<SinglePidIdleCpuReceipt> {
  const policy = options.policy ?? loadTuiIdleCpuPolicy();
  try {
    mkdirSync(options.profileDir, { recursive: true });
  } catch (error) {
    return evaluateSinglePidIdleCpu({
      pid: -1,
      wallSeconds: options.observeMs / 1000,
      cpuSecondsBefore: 0,
      cpuSecondsAfter: 0,
      alive: false,
      responsive: false,
      profilePath: null,
      profileWriteError: error instanceof Error ? error.message : String(error),
      fixLocation: options.fixLocation,
      topFunctions: [],
    }, policy);
  }
  const beforeFiles = new Set(existsSync(options.profileDir) ? readdirSync(options.profileDir) : []);
  const child = spawn(process.execPath, [
    '--cpu-prof',
    '--cpu-prof-dir',
    options.profileDir,
    ...options.scriptArgs,
  ], {
    cwd: options.cwd,
    env: options.env ?? process.env,
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  const pid = child.pid ?? -1;
  let stderrText = '';
  child.stderr?.on('data', chunk => { stderrText += String(chunk); });
  let exitedEarly = false;
  const exitPromise = new Promise<void>(resolveExit => {
    child.once('exit', () => { resolveExit(); });
  });

  // Brief settle so Bun boots before the idle measurement window starts.
  await new Promise(resolveWait => setTimeout(resolveWait, Math.min(policy.singlePid.settleMs, Math.floor(options.observeMs / 2))));
  const before = pid > 0 ? readProcessCpuSeconds(pid) : { alive: false, cpuSeconds: 0 };
  if (!before.alive) exitedEarly = true;

  const startedAt = performance.now();
  await Promise.race([
    new Promise(resolveWait => setTimeout(resolveWait, options.observeMs)),
    exitPromise.then(() => { exitedEarly = true; }),
  ]);
  const wallSeconds = Number(((performance.now() - startedAt) / 1000).toFixed(3));
  const after = pid > 0 ? readProcessCpuSeconds(pid) : { alive: false, cpuSeconds: before.cpuSeconds };
  const aliveDuringWindow = !exitedEarly && after.alive;

  // Ask the process to exit cleanly so Bun flushes the .cpuprofile receipt.
  if (child.exitCode === null) {
    try { child.kill('SIGINT'); } catch { /* already gone */ }
    await Promise.race([
      exitPromise,
      new Promise(resolveWait => setTimeout(resolveWait, policy.singlePid.sigintGraceMs)),
    ]);
    if (child.exitCode === null) {
      try { child.kill('SIGTERM'); } catch { /* already gone */ }
      await Promise.race([
        exitPromise,
        new Promise(resolveWait => setTimeout(resolveWait, policy.singlePid.sigtermGraceMs)),
      ]);
    }
  }

  const afterFiles = existsSync(options.profileDir) ? readdirSync(options.profileDir) : [];
  const createdProfile = afterFiles.find(name => name.endsWith('.cpuprofile') && !beforeFiles.has(name))
    ?? afterFiles.find(name => name.endsWith('.cpuprofile'));
  const profilePath = createdProfile ? join(options.profileDir, createdProfile) : null;
  let topFunctions: CpuProfileHotFunction[] = [];
  let profileWriteError: string | undefined;
  if (!profilePath) {
    profileWriteError = stderrText.trim() || 'cpuprofile file was not written';
  } else {
    try {
      topFunctions = parseCpuProfileTopFunctions(readFileSync(profilePath, 'utf8'), policy.singlePid.topFunctions);
      if (topFunctions.length === 0) {
        topFunctions = [{ functionName: '(idle)', file: '(runtime)', line: 0, column: 0, location: '(runtime):0', hits: 1, share: 1 }];
      }
    } catch (error) {
      profileWriteError = error instanceof Error ? error.message : String(error);
    }
  }

  return evaluateSinglePidIdleCpu({
    pid,
    wallSeconds,
    cpuSecondsBefore: before.cpuSeconds,
    cpuSecondsAfter: after.cpuSeconds,
    alive: aliveDuringWindow,
    responsive: aliveDuringWindow,
    profilePath,
    ...(profileWriteError ? { profileWriteError } : {}),
    fixLocation: options.fixLocation,
    topFunctions,
  }, policy);
}
