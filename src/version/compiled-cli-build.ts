// ELN-COMPILED-AT-INSTALL: compile the installed version of one of our own machines. Run by the dev rail in the background:
//   bun src/version/compiled-cli-build.ts <install root> [<version that is not current yet>]
import { spawnSync } from 'node:child_process';
import { closeSync, mkdirSync, mkdtempSync, openSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, statSync, writeFileSync, writeSync } from 'node:fs';
import { cpus, hostname, loadavg, setPriority, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { parse } from 'yaml';
import { closedParts } from '../closed-folder.js';
import { debug } from '../debug/log.js';
import { elanousInvocation } from '../instance/spawn-elanous.js';
import { withOpsValues } from '../kit/ops-values/reader.js';
import { COMPILED, COMPILED_READY, type CompiledReady } from './directory-lease.js';

export interface CompiledCliPolicy { enabled: boolean; timeoutMin: number; minFreeGb: number; maxLoadPerCore: number; waitMin: number; spreadMin: number; beforeSwitchMin: number; roots: string[]; entries: string[]; probes: string[][] }
const words = (v: unknown): v is string[] => Array.isArray(v) && v.length > 0 && v.every(x => typeof x === 'string');

export function compiledCliPolicy(root = resolve(import.meta.dir, '../..'), stateRoot?: string): CompiledCliPolicy {
  const raw = withOpsValues('compiled-cli.yaml', parse(readFileSync(join(root, 'graphs/policies/compiled-cli.yaml'), 'utf8')), { stateRoot }) as Record<string, unknown>;
  const { enabled, timeout_min: timeoutMin, min_free_gb: minFreeGb, max_load_per_core: maxLoadPerCore, wait_min: waitMin, spread_min: spreadMin, before_switch_min: beforeSwitchMin, roots, entries, probes } = raw;
  if (typeof enabled !== 'boolean' || !(Number(timeoutMin) > 0) || !(Number(minFreeGb) >= 0) || !(Number(maxLoadPerCore) > 0) || !(Number(waitMin) >= 0) || !(Number(spreadMin) >= 0) || !(Number(beforeSwitchMin) >= 0)
    || !words(roots) || !words(entries) || !Array.isArray(probes) || !probes.length || !probes.every(words)) throw new Error('compiled-cli.yaml: enabled, timeout_min, min_free_gb, max_load_per_core, wait_min, spread_min, before_switch_min, roots, entries and probes are needed');
  return { enabled, timeoutMin: Number(timeoutMin), minFreeGb: Number(minFreeGb), maxLoadPerCore: Number(maxLoadPerCore), waitMin: Number(waitMin), spreadMin: Number(spreadMin), beforeSwitchMin: Number(beforeSwitchMin), roots, entries, probes };
}

interface Ran { status: number | null; stdout: string; stderr: string }
export interface CompiledCliPorts {
  policy: CompiledCliPolicy;
  bun: string;
  bunVersion: string;
  /** memory a new process can get, in GB · null = not known on this system */
  freeGb: () => number | null;
  /** one-minute load for each core */
  load: () => number;
  /** 0..1, the same for one machine each time: our machines install within the same minutes and must not all build at once */
  place: number;
  sleep: (ms: number) => void;
  /** the source files whose path is built at run time: each is an entry, or the compiled file does not find it */
  sources: (pkg: string) => string[];
  run: (file: string, args: string[], o: { cwd: string; env?: Record<string, string | undefined>; timeoutMs: number }) => Ran;
}
export interface CompiledCliResult { outcome: 'ready' | 'source'; why: string; version: string; seconds: number }

/** The files `policy.entries` names (`<dir>/*.ts`) and the modules of the light routes: `light-cli.ts` and the agent registry build these paths at
 *  run time. Every other source file as an entry works too, but twenty commands then need 1.5 GB in place of 0.9. */
export function entryFiles(pkg: string, patterns: readonly string[]): string[] {
  const light = parse(readFileSync(join(pkg, 'graphs/policies/cli-lazy-import.yaml'), 'utf8')) as { routes?: { module?: string }[] };
  const out = new Set((light.routes ?? []).flatMap(r => r.module ? [r.module] : []));
  for (const p of patterns) {
    if (!p.endsWith('/*.ts')) { out.add(p); continue; }
    const dir = p.slice(0, -'/*.ts'.length);
    for (const f of readdirSync(join(pkg, dir))) if (/\.ts$/u.test(f) && !/\.(?:test|d)\.ts$/u.test(f)) out.add(`${dir}/${f}`);
  }
  for (const part of closedParts(pkg)) out.add(part);
  return [...out].sort();
}

function availableGb(): number | null {
  if (process.platform === 'darwin') {
    const said = spawnSync('/usr/bin/vm_stat', { encoding: 'utf8', timeout: 10_000 }).stdout ?? '', page = Number(/page size of (\d+)/u.exec(said)?.[1]);
    const pages = ['free', 'inactive', 'speculative'].map(k => Number(new RegExp(`^Pages ${k}:\\s+(\\d+)`, 'mu').exec(said)?.[1]));
    const gb = pages.reduce((sum, n) => sum + n, 0) * page / 1024 ** 3;
    return Number.isFinite(gb) ? gb : null;
  }
  try { const kb = /^MemAvailable:\s+(\d+)/mu.exec(readFileSync('/proc/meminfo', 'utf8')); return kb ? Number(kb[1]) / 1024 / 1024 : null; } catch { return null; }
}

function livePorts(): CompiledCliPorts {
  const policy = compiledCliPolicy();
  return { policy, bun: process.execPath, bunVersion: Bun.version, freeGb: availableGb, load: () => loadavg()[0]! / Math.max(1, cpus().length), place: Number(BigInt(Bun.hash(hostname())) % 1000n) / 1000, sleep: ms => Bun.sleepSync(ms), // wait: the two callers below say what for
    sources: pkg => entryFiles(pkg, policy.entries),
    run: (file, args, o) => { const r = spawnSync(file, args, { cwd: o.cwd, env: (o.env ?? process.env) as NodeJS.ProcessEnv, encoding: 'utf8', timeout: o.timeoutMs, maxBuffer: 64 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] });
      return { status: r.status, stdout: r.stdout ?? '', stderr: r.stderr ?? '' }; } };
}

/** One build per machine: a second one leaves. The file goes when its owner is gone. */
function oneAtATime(root: string): (() => void) | null {
  const lock = join(root, 'compiled-cli.lock');
  for (let i = 0; i < 2; i++) {
    try { const fd = openSync(lock, 'wx'); writeSync(fd, String(process.pid)); closeSync(fd); return () => rmSync(lock, { force: true }); } catch { /* held */ }
    let alive = true;
    try { const pid = Number(readFileSync(lock, 'utf8')); if (pid > 0) process.kill(pid, 0); else alive = Date.now() - statSync(lock).mtimeMs < 60_000; }
    catch (e) { alive = (e as NodeJS.ErrnoException).code === 'EPERM'; }
    if (alive) return null;
    rmSync(lock, { force: true });
  }
  return null;
}

/** `ahead` (COMPILED-BEFORE-SWITCH) = a version that is on disk and not yet `current`. The switch waits for it, so it waits for nothing itself: every
 *  minute there is one in which the old version serves, and the load that would hold it back is what the compiled file takes away. */
export function buildCompiledCli(installRoot: string, ports: CompiledCliPorts = livePorts(), ahead?: string): CompiledCliResult {
  const { policy } = ports, t0 = Date.now(), current = () => realpathSync(ahead ? join(installRoot, 'versions', ahead) : join(installRoot, 'current'));
  const leftMs = (most: number): number => ahead ? Math.min(most, policy.beforeSwitchMin * 60_000 - (Date.now() - t0)) : most; // 0 or less = the time is up
  const dir = current(), pkg = join(dir, 'node_modules/elanous'), next = join(dir, `${COMPILED}.next`), config = join(dir, 'compiled/tsconfig.json'), ready = join(dir, COMPILED_READY);
  const say = (outcome: CompiledCliResult['outcome'], why: string): CompiledCliResult => {
    const r = { outcome, why: why.slice(0, 600), version: dir.split('/').pop()!, seconds: Math.round((Date.now() - t0) / 1000) };
    try { writeFileSync(join(installRoot, 'compiled-cli.json'), `${JSON.stringify({ at: new Date().toISOString(), ...r })}\n`); } catch { /* the log line below stays */ }
    try { debug.log('compiled-cli', outcome, { ...r }); } catch { /* observe only */ }
    return r;
  };
  if (!policy.enabled) { rmSync(ready, { force: true }); return say('source', 'turned off'); }
  const done = oneAtATime(installRoot);
  if (!done) return say('source', 'another build runs');
  let state = '', isReady = false;
  try {
    // Only the version in use keeps its file (half a GB). A process that runs from an older one keeps it open.
    const others = (): void => { for (const v of readdirSync(join(dir, '..'))) if (join(dir, '..', v) !== dir) rmSync(join(dir, '..', v, 'compiled'), { recursive: true, force: true }); };
    if (!ahead && builtHere(dir, ports.bunVersion, policy.roots)) { isReady = true; others(); return say('ready', 'built before the switch'); }
    // A busy machine first gets its work done. The source runs meanwhile.
    if (!ahead) ports.sleep(Math.round(ports.place * policy.spreadMin * 60_000)); // wait: machines that installed in the same minutes do not all build at once
    for (let waited = 0; ; waited++) {
      const free = ports.freeGb(), load = ports.load();
      const why = free !== null && free < policy.minFreeGb ? `${free.toFixed(1)} GB of memory left, ${policy.minFreeGb} needed`
        : !ahead && load > policy.maxLoadPerCore ? `load ${load.toFixed(1)} for each core, ${policy.maxLoadPerCore} is the most` : '';
      if (!why) break;
      if (ahead || waited >= policy.waitMin) return say('source', why);
      ports.sleep(60_000); // wait: memory or load may be better in a minute, `wait_min` times at most
    }
    if (current() !== dir) return say('source', 'another version was installed before the build');
    if (!ahead) others(); // the version that still serves needs its own
    mkdirSync(join(next, '..'), { recursive: true });
    // `noCheck` is TypeScript's own switch. Types are checked after landing, so one wrong type anywhere on main would keep every machine on source.
    // The compiler keeps its run-time guards, and the probes below decide. The file stands alone: an installed copy ships no tsconfig.json.
    writeFileSync(config, JSON.stringify({ compilerOptions: { target: 'ES2022', module: 'ESNext', moduleResolution: 'bundler', jsx: 'react-jsx', esModuleInterop: true, strict: true, skipLibCheck: true, noCheck: true } }));
    const sources = ports.sources(pkg);
    const built = ports.run(ports.bun, ['compile', '--compile-in-place', '--no-compile-runtime', '--aot-allow-code-from-disk', '--external', '*.html', `--tsconfig-override=${config}`, '--outfile', next,
      'bin/elanous.mjs', ...sources], { cwd: pkg, timeoutMs: Math.max(1, leftMs(policy.timeoutMin * 60_000)) });
    if (built.status !== 0) {
      const lines = `${built.stdout}\n${built.stderr}`.replace(/\x1b\[[0-9;]*m/gu, '').split('\n').map(l => l.trim());
      const errors = lines.flatMap((l, i) => l.startsWith('error') ? [`${l.slice(0, 120)} ${lines.slice(i + 1, i + 9).find(x => x.startsWith('at '))?.replace(/^.*node_modules\/elanous\//u, '') ?? ''}`.trim()] : []);
      return say('source', `the build stopped (${built.status ?? 'time'}), ${errors.length} errors: ${errors.slice(0, 4).join(' · ')}`);
    }
    state = mkdtempSync(join(tmpdir(), 'compiled-cli-'));
    const env: Record<string, string | undefined> = { ...process.env, ELANOUS_COMPILED_CLI: '0' };
    delete env.NODE_ENV;
    for (const probe of policy.probes) {
      if (leftMs(1) <= 0) return say('source', `not ready within the ${policy.beforeSwitchMin} minutes the switch waits`);
      const [source, compiled] = [join(pkg, 'bin/elanous.mjs'), `--aot-program-file=${next}`].map(bin => { const child = elanousInvocation(probe, { bin, stateDir: state, cwd: state, env: env as NodeJS.ProcessEnv }); return ports.run(ports.bun, child.args, { cwd: state, env: child.env, timeoutMs: Math.max(1, leftMs(120_000)) }); });
      if (source!.status === null || source!.status !== compiled!.status || source!.stdout !== compiled!.stdout)
        return say('source', `${probe.join(' ')} answers differently: exit ${source!.status} and ${compiled!.status} · ${compiled!.stderr.trim().split('\n').find(l => /error/iu.test(l)) ?? ''}`);
    }
    if (current() !== dir) return say('source', 'another version was installed during the build');
    renameSync(next, join(dir, COMPILED));
    writeFileSync(`${ready}.next`, JSON.stringify({ bun: ports.bunVersion, platform: `${process.platform}-${process.arch}`, roots: policy.roots, bytes: statSync(join(dir, COMPILED)).size, scripts: sources } satisfies CompiledReady));
    renameSync(`${ready}.next`, ready);
    isReady = true;
    return say('ready', `${policy.probes.length} probes answer the same`);
  } catch (error) { return say('source', String(error)); }
  finally {
    rmSync(next, { force: true });
    if (!isReady) rmSync(ready, { force: true }); // an earlier build of this version is not trusted after a failed one
    if (state) rmSync(state, { recursive: true, force: true });
    done();
  }
}

/** The file is there, whole, and written for this Bun and these commands. */
function builtHere(dir: string, bun: string, roots: string[]): boolean {
  try {
    const kept = JSON.parse(readFileSync(join(dir, COMPILED_READY), 'utf8')) as CompiledReady;
    return kept.bun === bun && kept.platform === `${process.platform}-${process.arch}` && kept.roots.join() === roots.join() && statSync(join(dir, COMPILED)).size === kept.bytes;
  } catch { return false; }
}

/** The build of an install that came meanwhile has left, because this one ran: so this one builds that version too. */
export function buildInstalled(installRoot: string, ports: CompiledCliPorts = livePorts()): CompiledCliResult {
  for (let i = 0; ; i++) {
    const version = realpathSync(join(installRoot, 'current')), r = buildCompiledCli(installRoot, ports);
    if (r.outcome === 'ready' || i === 2 || realpathSync(join(installRoot, 'current')) === version) return r;
  }
}

if (import.meta.main) {
  try { setPriority(19); } catch { /* normal priority */ }
  const root = resolve(process.argv[2] ?? ''), ahead = process.argv[3], r = ahead ? buildCompiledCli(root, livePorts(), ahead) : buildInstalled(root);
  console.log(`compiled cli: ${r.outcome} · ${r.why} · ${r.version} · ${r.seconds} s`);
}
