/**
 * NEXUS-STALL-NAMES-ITS-JOB — the daemon answers terminals, chat and pages on one event loop. When that loop stands still
 * for more than a second, one log line says so. It is always on, in every install.
 *
 * The function names come only in `-dev` installs (HQ and our own servers): the profiler briefly pauses the process for
 * each sample, and it has not yet run for days in a large daemon. In a published version the line holds the time only.
 * It may be turned on in published versions once HQ has run it for three days with no crash and no memory growth.
 *
 * How: JavaScriptCore's own sampling profiler looks at the stack 20 times a second. A timer empties it four times a second
 * and throws the samples away, unless the timer itself came more than a second late.
 *
 * What the line holds: function names and source lines. Never arguments, values, messages or paths outside the program.
 */
import * as jsc from 'bun:jsc';
import policy from '../../graphs/policies/nexus-loop-stall.yaml';
import { debug } from '../debug/log.js';
import { packageVersion } from '../version/code-revision.js';

const { stall_ms: stallMs, check_ms: checkMs, sample_interval_ms: sampleMs, slept_ms: sleptMs } = policy as Record<string, number>;

interface StackFrame { readonly name?: string; readonly sourceURL?: string; readonly line?: number }
export interface StackSample { readonly frames?: readonly StackFrame[] }
export interface LoopStall {
  readonly ms: number;
  readonly samples: number;
  /** The innermost functions of ours, with their share of the samples (%). */
  readonly running: readonly string[];
  /** The outermost ones: the job that was started. */
  readonly job: readonly string[];
}

function place(frame: StackFrame): string {
  const name = /^[\w$.<>() ]{1,80}$/.test(frame.name ?? '') ? frame.name! : '(anonymous)';
  const file = (frame.sourceURL ?? '').split(/[\\/]/).slice(-2).join('/');
  return `${name} ${file}:${frame.line ?? 0}`;
}

function top(places: readonly string[], limit: number): string[] {
  const counts = new Map<string, number>();
  for (const p of places) counts.set(p, (counts.get(p) ?? 0) + 1);
  return [...counts].sort((a, b) => b[1] - a[1]).slice(0, limit).map(([p, n]) => `${p} ${Math.round((n / places.length) * 100)}%`);
}

/** null = nothing to report (short, or the machine slept). */
export function describeStall(lateMs: number, samples: readonly StackSample[]): LoopStall | null {
  if (lateMs < stallMs!) return null;
  const stacks = samples.map((s) => (s.frames ?? []).filter((f) => f.sourceURL)).filter((frames) => frames.length > 0);
  if (stacks.length === 0 && lateMs >= sleptMs!) return null;
  return {
    ms: Math.round(lateMs),
    samples: stacks.length,
    running: top(stacks.map((frames) => place(frames[0]!)), 5),
    job: top(stacks.map((frames) => place(frames[frames.length - 1]!)), 3),
  };
}

type Profiler = { startSamplingProfiler(directory?: string, intervalUs?: number): void; samplingProfilerStackTraces(): { traces?: StackSample[] } };

/** Windows: not tried there yet. */
export function namesTheJob(version: string, platform: NodeJS.Platform = process.platform): boolean {
  return platform !== 'win32' && /-dev(\.|$)/.test(version);
}

/** Returns the stop function. Where the profiler is off or not available the line still comes, without names. */
export function startLoopStallReporter(report: (stall: LoopStall) => void = (stall) => {
  debug.log('nexus.loop', 'stalled', { ...stall }, { level: 'warn' });
}, version: string = packageVersion()): () => void {
  const profiler = jsc as unknown as Profiler;
  let sampling = false;
  if (namesTheJob(version)) {
    try { profiler.startSamplingProfiler(undefined, sampleMs! * 1_000); sampling = true; } catch { /* the line comes without names */ }
  }
  let due = performance.now() + checkMs!;
  const timer = setInterval(() => {
    const late = performance.now() - due;
    let samples: readonly StackSample[] = [];
    if (sampling) { try { samples = profiler.samplingProfilerStackTraces().traces ?? []; } catch { sampling = false; } }
    const stall = describeStall(late, samples);
    if (stall) report(stall);
    due = performance.now() + checkMs!;
  }, checkMs!);
  timer.unref();
  return () => clearInterval(timer);
}
