// ── FileCaptureEngine (NT-A5) ──
//
// Engine for ShellMode ∈ { inline, bg }. Spawns the command with
// `child_process.spawn` and captures stdout/stderr via pipes. No
// PTY, no xterm emulator, no OSC 133 — this is the claude-code
// "quick Bash tool" path. Boundary = child exit event.
//
// Independent implementation; behaviour modelled on Claude Code's UX (no code taken).
// Shape: command result, bounded in-memory line buffer with disk
// spill, and byte caps on captured output.
//
// Design notes
// ────────────
// • We keep stdout / stderr separated here because (unlike a PTY)
//   there is no TTY merging — callers that want interleave get
//   `aggregated`, which reconstructs chunks in spawn order from the
//   per-stream timestamp queue.
// • CircularBuffer size = 1000 lines matches claude-code. Anything
//   older rolls off the live tail; the full history is on disk.
// • Disk spill kicks in at DEFAULT_MAX_MEMORY (8 MiB per stream)
//   — beyond that, we keep appending to a tmp file and only retain
//   the tail lines in memory for progress display. The returned
//   StreamOutput.text is head+tail-capped to `maxOutputBytes` (the
//   LLM-facing cap); the full on-disk path is returned separately
//   as ShellResult.outputFilePath for callers that want the full
//   record (e.g. a later ShellPoll tool read).
// • Commands are spawned with `bash -lc <string>` when `command` is
//   a string; array commands are direct argv with no shell involved
//   (cleaner, no quoting surprises — codex-style).

import { requirePosixShell } from '../platform/default-shell.js';
import { shellChildEnv } from './child-env.js';
import { withoutBareCodex } from '../oauth/bare-codex-home.js';
import { debug } from '../debug/log.js';
import { terminateTree, TERMINATE_TREE_GRACE_MS, TERMINATE_TREE_KILL_WAIT_MS } from '../shell-primitive/terminate-tree.js';
import { registerOwnedChildPid } from '../tui/defunct-reaper.js';
import {
  type ChildProcessWithoutNullStreams,
  type SpawnOptions,
} from 'node:child_process';
import { spawnGateway, type SpawnFunction } from '../shell-primitive/spawn-gateway.js';
import { chmodSync, closeSync, mkdtempSync, openSync, writeSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type {
  BoundaryEvent,
  BufferMark,
  CaptureEngine,
  OutputChunk,
  PromoteOpts,
  RunCtx,
  ShellHandle,
  ShellMode,
  ShellRequest,
  ShellResult,
  ShellStatus,
  StreamOutput,
  Unsubscribe,
} from './types.js';
import {
  DEFAULT_MAX_OUTPUT_BYTES,
  DEFAULT_TIMEOUTS,
} from './types.js';

const DEFAULT_MAX_MEMORY_BYTES = 8 * 1024 * 1024;   // 8 MiB — claude-code default
const CIRCULAR_LINE_LIMIT = 1000;
// Preserve the former file-engine timeout fallback as slack after the shared tree budget.
const TERMINATION_DEADLINE_MS = TERMINATE_TREE_GRACE_MS + TERMINATE_TREE_KILL_WAIT_MS + 3000;

export interface FileEngineOpts {
  now?: () => number;
  /** Override child_process.spawn for tests. */
  spawnFn?: SpawnFunction;
  /** Per-stream in-memory cap before disk spill. */
  maxMemoryBytes?: number;
  /** tmp dir factory — tests can inject a deterministic path. */
  tmpDir?: () => string;
}

export function createFileCaptureEngine(opts: FileEngineOpts = {}): CaptureEngine {
  return {
    kind: 'file',
    run(req, ctx) {
      return startRun(req, ctx, opts);
    },
  };
}

function startRun(req: ShellRequest, ctx: RunCtx, opts: FileEngineOpts): ShellHandle {
  const spawnFn = opts.spawnFn ?? undefined;
  const now = opts.now ?? Date.now;
  const maxMemory = opts.maxMemoryBytes ?? DEFAULT_MAX_MEMORY_BYTES;
  const tmpDir = opts.tmpDir ?? (() => tmpdir());

  const mode: Exclude<ShellMode, 'auto'> = resolveMode(req.mode);
  const id = `sh-${Math.random().toString(36).slice(2, 10)}`;
  const started = now();
  const timeoutMs = req.timeoutMs ?? DEFAULT_TIMEOUTS[mode];
  const maxOutputBytes = req.maxOutputBytes ?? DEFAULT_MAX_OUTPUT_BYTES;

  const chunkSubs = new Set<(c: OutputChunk) => void>();
  const boundarySubs = new Set<(ev: BoundaryEvent) => void>();
  const statusSubs = new Set<(s: ShellStatus) => void>();

  let status: ShellStatus = 'running';
  const setStatus = (next: ShellStatus) => {
    if (status === next) return;
    status = next;
    for (const cb of statusSubs) { try { cb(next); } catch { /* isolate */ } }
  };

  const bookmark: BufferMark = { row: 0, col: 0, ts: started, bytes: 0 };

  const stdout = createStreamSink('stdout', maxMemory, tmpDir);
  const stderr = createStreamSink('stderr', maxMemory, tmpDir);
  const aggregatedEntries: Array<{ bytes: string; ts: number }> = [];

  let settled = false;
  let terminating = false;
  let timedOut = false;
  let interrupted = false;
  let outcome: ShellResult['outcome'] = 'exit';

  const resolvers: Array<(r: ShellResult) => void> = [];
  const result = new Promise<ShellResult>((resolve) => { resolvers.push(resolve); });

  const unsubs: Unsubscribe[] = [];
  const child = spawnChild(req, spawnFn);
  unsubs.push(registerOwnedChildPid(child.pid));
  let exitCode: number | undefined;
  let failureReason: string | undefined;

  // spawn-error path: caller sees a settled-without-exit handle.
  child.once('error', (err) => {
    failureReason = String((err as Error)?.message ?? err);
    if (!terminating) outcome = 'spawn-error';
    finalize({ source: 'exit' });
  });

  const wireStream = (
    kind: 'stdout' | 'stderr',
    src: NodeJS.ReadableStream,
  ) => {
    const sink = kind === 'stdout' ? stdout : stderr;
    src.on('data', (buf: Buffer | string) => {
      if (settled) return;
      const bytes = typeof buf === 'string' ? buf : buf.toString('utf8');
      sink.append(bytes);
      aggregatedEntries.push({ bytes, ts: now() });
      const chunk: OutputChunk = { stream: kind, bytes, ts: now() };
      for (const cb of chunkSubs) { try { cb(chunk); } catch { /* isolate */ } }
    });
  };
  wireStream('stdout', child.stdout);
  wireStream('stderr', child.stderr);

  child.once('exit', (code, signal) => {
    if (settled) return;
    // Node's exit event fires before stdout/stderr 'end', so any
    // late buffered bytes are still pushed onto the sinks by then;
    // we wait one microtask so all 'data' handlers flush.
    queueMicrotask(() => {
      if (signal && code === null) {
        exitCode = 128 + signalToNumber(signal);
      } else if (code !== null) {
        exitCode = code;
      }
      finalize({ source: 'exit' });
    });
  });

  const hardTimer = setTimeout(() => stop('timeout', 'SIGTERM'), timeoutMs);
  unsubs.push(() => clearTimeout(hardTimer));

  if (req.signal) {
    const signal = req.signal;
    const onAbort = () => stop('aborted', 'SIGTERM');
    if (signal.aborted) onAbort();
    else {
      signal.addEventListener('abort', onAbort, { once: true });
      unsubs.push(() => signal.removeEventListener('abort', onAbort));
    }
  }

  function stop(reason: 'timeout' | 'aborted', firstSignal: 'SIGTERM' | 'SIGKILL') {
    if (settled || terminating) return;
    terminating = true;
    clearTimeout(hardTimer);
    timedOut = reason === 'timeout';
    interrupted = true;
    outcome = reason;
    const stoppedAt = now();

    const finishTermination = (errors: readonly string[]) => {
      if (settled) return;
      clearTimeout(deadline);
      if (errors.length > 0) {
        failureReason = `Process tree termination unconfirmed: ${errors.join('; ')}`;
        debug.log('shell.file.termination-unconfirmed', id, {
          pid: child.pid, group: process.platform !== 'win32', outcome, elapsedMs: now() - stoppedAt, errors,
        });
      }
      terminating = false;
      finalize({ source: 'exit' });
    };
    const deadline = setTimeout(
      () => finishTermination(['termination deadline exceeded']), TERMINATION_DEADLINE_MS,
    );
    void terminateTree(child, { group: true, descendants: true, firstSignal }).then(
      ({ terminated, errors }) => finishTermination(
        terminated || errors.length > 0 ? errors : ['process tree still present'],
      ),
      (error: unknown) => finishTermination([String(error)]),
    );
  }

  function finalize(end: { source: BoundaryEvent['source'] }) {
    if (settled || terminating) return;
    settled = true;
    for (const u of unsubs) { try { u(); } catch { /* ignore */ } }
    stdout.close();
    stderr.close();
    for (const cb of boundarySubs) {
      try {
        cb({ kind: 'cmd-end', source: end.source, at: now(), exitCode });
      } catch { /* isolate */ }
    }
    setStatus(interrupted && !timedOut ? 'killed' : 'completed');
    const r = buildResult(
      stdout,
      stderr,
      aggregatedEntries,
      started,
      now(),
      {
        exitCode,
        outcome,
        timedOut,
        interrupted,
        failureReason,
        maxOutputBytes,
        bookmark,
      },
    );
    try { ctx.onSettled?.(r); } catch { /* ignore */ }
    for (const rr of resolvers) rr(r);
  }

  const handle: ShellHandle = {
    id,
    mode,
    get status() { return status; },
    bookmark,
    kill(signal) {
      stop('aborted', signal === 'SIGKILL' ? 'SIGKILL' : 'SIGTERM');
    },
    background() {
      if (settled || status !== 'running') return false;
      setStatus('backgrounded');
      return true;
    },
    promote(_to: 'modal' | 'vw' | 'inline', _opts?: PromoteOpts) { return false; },
    write(bytes) {
      if (settled) return;
      try { child.stdin?.write(bytes); } catch { /* child closed stdin */ }
    },
    resize() { /* no-op: file engine has no PTY dims */ },
    onChunk(cb) { chunkSubs.add(cb); return () => chunkSubs.delete(cb); },
    onBoundary(cb) { boundarySubs.add(cb); return () => boundarySubs.delete(cb); },
    onStatus(cb) { statusSubs.add(cb); return () => statusSubs.delete(cb); },
    result,
  };

  // If stdin was provided, feed it now and close — common pattern
  // for non-interactive commands (echo "input" | cmd).
  if (req.stdin !== undefined) {
    try {
      child.stdin?.write(req.stdin);
      child.stdin?.end();
    } catch { /* ignore */ }
  }

  return handle;
}

// ── Stream sink — in-memory circular + disk spill ──

interface StreamSink {
  append(bytes: string): void;
  close(): void;
  /** Head-first serialization (up to `maxBytes`), with optional tail. */
  readonly allBytes: number;
  toStream(maxBytes: number): StreamOutput;
  readonly spillPath?: string;
}

function createStreamSink(
  kind: 'stdout' | 'stderr',
  maxMemoryBytes: number,
  tmpDirFn: () => string,
): StreamSink {
  const lines: string[] = [];
  let head = '';
  let tail = '';
  let allBytes = 0;
  let spillFd: number | null = null;
  let spilled = false;
  let spillPath: string | undefined;
  let partialLine = '';

  const writeAllSync = (fd: number, text: string) => {
    const buf = Buffer.from(text, 'utf8');
    let offset = 0;
    while (offset < buf.length) {
      const written = writeSync(fd, buf, offset, buf.length - offset);
      if (written <= 0) break;
      offset += written;
    }
  };

  const openSpill = () => {
    if (spilled) return;
    const dir = mkdtempSync(join(tmpDirFn(), 'shell-runner-'));
    chmodSync(dir, 0o700);
    spillPath = join(dir, `${kind}.log`);
    spillFd = openSync(spillPath, 'wx', 0o600);
    spilled = true;
    if (head) writeAllSync(spillFd, head);
  };

  return {
    append(bytes) {
      allBytes += Buffer.byteLength(bytes, 'utf8');
      if (spillFd !== null) {
        writeAllSync(spillFd, bytes);
      } else if (allBytes > maxMemoryBytes) {
        openSpill();
        if (spillFd !== null) writeAllSync(spillFd, bytes);
      } else {
        head += bytes;
      }
      // Maintain a tail ring of CIRCULAR_LINE_LIMIT lines so
      // progress consumers get recent lines without slurping disk.
      const combined = partialLine + bytes;
      const parts = combined.split('\n');
      partialLine = parts.pop() ?? '';
      for (const line of parts) {
        lines.push(line);
        if (lines.length > CIRCULAR_LINE_LIMIT) lines.shift();
      }
      tail = [...lines, partialLine].join('\n');
    },
    close() {
      if (spillFd !== null) {
        const fd = spillFd;
        spillFd = null;
        try { closeSync(fd); } catch { /* ignore */ }
      }
    },
    get allBytes() { return allBytes; },
    toStream(maxBytes) {
      if (allBytes <= maxBytes) {
        return { text: spilled ? tail : head };
      }
      // Head + tail preserve halves when output exceeds the cap.
      const half = Math.floor(maxBytes / 2);
      const headBytes = spilled
        ? tail.slice(0, half)
        : Buffer.from(head, 'utf8').subarray(0, half).toString('utf8');
      const tailBytes = spilled
        ? tail.slice(Math.max(0, tail.length - half))
        : Buffer.from(head, 'utf8').subarray(Math.max(0, allBytes - half)).toString('utf8');
      return { text: headBytes, truncatedAfterBytes: half, tail: tailBytes };
    },
    get spillPath() { return spillPath; },
  };
}

function buildResult(
  stdout: StreamSink,
  stderr: StreamSink,
  aggregated: Array<{ bytes: string; ts: number }>,
  started: number,
  ended: number,
  meta: {
    exitCode: number | undefined;
    outcome: ShellResult['outcome'];
    timedOut: boolean;
    interrupted: boolean;
    failureReason?: string;
    maxOutputBytes: number;
    bookmark: BufferMark;
  },
): ShellResult {
  const agg = aggregated
    .sort((a, b) => a.ts - b.ts)
    .map(e => e.bytes)
    .join('');
  const aggCapped = capString(agg, meta.maxOutputBytes);
  const r: ShellResult = {
    ...(meta.exitCode !== undefined ? { exitCode: meta.exitCode } : {}),
    ...(meta.failureReason !== undefined ? { failureReason: meta.failureReason } : {}),
    stdout: stdout.toStream(meta.maxOutputBytes),
    stderr: stderr.toStream(meta.maxOutputBytes),
    aggregated: aggCapped,
    durationMs: Math.max(0, ended - started),
    timedOut: meta.timedOut,
    interrupted: meta.interrupted,
    truncated:
      aggCapped.truncatedAfterBytes !== undefined ||
      stdout.allBytes > meta.maxOutputBytes ||
      stderr.allBytes > meta.maxOutputBytes,
    outcome: meta.outcome,
    bookmarkId: `m${meta.bookmark.ts}`,
  };
  if (stdout.spillPath || stderr.spillPath) {
    r.outputFilePath = stdout.spillPath ?? stderr.spillPath;
  }
  return r;
}

function capString(s: string, maxBytes: number): StreamOutput {
  const size = Buffer.byteLength(s, 'utf8');
  if (size <= maxBytes) return { text: s };
  const half = Math.floor(maxBytes / 2);
  const buf = Buffer.from(s, 'utf8');
  return {
    text: buf.subarray(0, half).toString('utf8'),
    truncatedAfterBytes: half,
    tail: buf.subarray(size - half).toString('utf8'),
  };
}

function spawnChild(
  req: ShellRequest,
  spawnFn: SpawnFunction | undefined,
): ChildProcessWithoutNullStreams {
  const spawnOpts: SpawnOptions = {
    cwd: req.cwd ?? process.cwd(),
    env: withoutBareCodex(shellChildEnv(process.env, req.env)) as NodeJS.ProcessEnv,
    stdio: ['pipe', 'pipe', 'pipe'],
    // own process group → terminateTree can kill the whole tree (and only it).
    detached: process.platform !== 'win32',
  };
  if (typeof req.command === 'string') {
    return spawnGateway(
      requirePosixShell('/bin/bash'),
      ['-lc', req.command],
      spawnOpts,
      spawnFn,
      req.runShellGrant,
    ) as ChildProcessWithoutNullStreams;
  }
  const [argv0, ...rest] = req.command as readonly string[];
  return spawnGateway(argv0 ?? '', rest, spawnOpts, spawnFn, req.runShellGrant) as ChildProcessWithoutNullStreams;
}

function resolveMode(mode: ShellMode | undefined): Exclude<ShellMode, 'auto'> {
  if (!mode || mode === 'auto') return 'inline';
  return mode;
}

function signalToNumber(signal: NodeJS.Signals): number {
  // Minimal mapping — matches bash's $? convention (128 + signal).
  const map: Record<string, number> = {
    SIGHUP: 1, SIGINT: 2, SIGQUIT: 3, SIGABRT: 6, SIGKILL: 9,
    SIGTERM: 15,
  };
  return map[signal] ?? 0;
}
