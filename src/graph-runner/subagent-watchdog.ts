// Observation: bounded action rows + KPI summary in the body's artifact directory.
// Judgment: policy thresholds; heap growth is process-wide, not capsule attribution.
// Recovery: suppress duplicate effects, compact results, restart only after quiescence;
// an uncooperative tool escalates without creating a second writer.
import { createHash } from 'node:crypto';
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { debug } from '../debug/log.js';
import type { DispatchAgentOpts } from '../skills/tools/agent.js';

type Dispatch = (args: Record<string, unknown>, opts: DispatchAgentOpts) => Promise<{ output: unknown }>;
type Action = 'nudge' | 'compact' | 'restart' | 'escalate';
export function loadWatchdogPolicy() {
  const raw = parse(readFileSync(join(import.meta.dir, '../../graphs/policies/subagent-watchdog.yaml'), 'utf8'));
  const n = (key: string, min: number, max: number) => {
    if (typeof raw?.[key] !== 'number' || !Number.isFinite(raw[key])) throw new Error(`Invalid watchdog policy: ${key}`);
    return Math.min(max, Math.max(min, Math.floor(raw[key])));
  };
  return { repeats: n('repeat_calls', 2, 100), idle: n('no_progress_ms', 10, 86400000),
    poll: n('poll_ms', 1, 60000), grace: n('cancel_grace_ms', 1, 60000),
    output: n('output_bytes', 16, 16777216), heap: n('heap_growth_bytes', 1, 2147483648),
    restarts: n('max_restarts', 0, 3), checkpoint: n('checkpoint_chars', 64, 8192) };
}
export type WatchdogPolicy = ReturnType<typeof loadWatchdogPolicy>;
const stable = (value: unknown): unknown => Array.isArray(value) ? value.map(stable)
  : value && typeof value === 'object' ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => a.localeCompare(b)).map(([k, v]) => [k, stable(v)])) : value;

/** Live body entry; injected clock/heap are synthetic events, never an alternate implementation. */
export async function superviseSubagent(dispatch: Dispatch, args: Record<string, unknown>, opts: DispatchAgentOpts,
  artifacts: string, policy = loadWatchdogPolicy(), heap = () => process.memoryUsage().heapUsed) {
  mkdirSync(artifacts, { recursive: true });
  const rows = join(artifacts, 'watchdog.jsonl');
  const checkpointPath = join(artifacts, 'watchdog-checkpoint.json');
  let checkpoint = 'No completed tool. Inspect the worktree before continuing.';
  let stuck = 0, recovered = 0, attempts = 0, fruitless = 0;
  const seen = new Set<string>(); // every call with its answer, over all attempts: a new one is progress
  const row = (action: Action, reason: string) => {
    const data = { at: Date.now(), action, reason, attempt: attempts, checkpoint: checkpointPath };
    appendFileSync(rows, JSON.stringify(data) + '\n');
    debug.log('agent.watchdog', action, data);
  };
  try {
    for (;;) {
      opts.signal?.throwIfAborted();
      writeFileSync(checkpointPath, JSON.stringify({ completed: checkpoint, workdir: opts.cwd }));
      const controller = new AbortController();
      const signal = opts.signal ? AbortSignal.any([opts.signal, controller.signal]) : controller.signal;
      let lastKey = '', lastAnswer = '', repeated = 0, level = 0, moved = false, lastProgress = Date.now(), bytes = 0;
      const baseline = heap();
      let restart = false, active = 0, closed = false;
      const stopped = Promise.withResolvers<void>();
      const intervene = (reason: string) => {
        if (closed || signal.aborted) return;
        if (level === 0) stuck++;
        const since = moved ? 0 : fruitless;
        const action: Action = level++ === 0 ? 'nudge' : level === 2 ? 'compact'
          : since < policy.restarts ? 'restart' : 'escalate';
        if (action === 'restart') fruitless = since + 1;
        row(action, reason);
        if (action === 'restart' || action === 'escalate') {
          restart = action === 'restart';
          controller.abort(new Error(`Subagent watchdog: ${reason}`));
          stopped.resolve();
        }
        return { watchdog: action, instruction: 'Stop repeating this operation. Inspect existing files and choose a different next step.' };
      };
      const factory = opts.buildChildToolCatalog;
      const wrapped: DispatchAgentOpts = { ...opts, signal,
        ...(factory ? { buildChildToolCatalog: (cwd: string) => {
          const catalog = factory(cwd);
          return { ...catalog, dispatch: async (name: string, input: Record<string, unknown>) => {
            signal.throwIfAborted();
            if (closed) throw new Error('Watchdog attempt closed');
            const key = createHash('sha256').update(JSON.stringify([name, stable(input)])).digest('hex');
            if (key !== lastKey) { repeated = 0; lastAnswer = ''; }
            lastKey = key;
            active++;
            try {
              const result = await catalog.dispatch(name, input);
              signal.throwIfAborted();
              if (closed) throw new Error('Watchdog attempt closed');
              const text = JSON.stringify(result) ?? '';
              const answer = createHash('sha256').update(text).digest('hex');
              repeated = answer === lastAnswer ? repeated + 1 : 1;
              if (!seen.has(key + answer)) { seen.add(key + answer); moved = true; }
              lastAnswer = answer;
              bytes += Buffer.byteLength(text);
              // Checkpoints describe completed boundaries, never replay shell commands.
              checkpoint = `Completed ${name}; result: ${text.slice(0, policy.checkpoint)}. Inspect files; do not blindly replay effects.`;
              writeFileSync(checkpointPath, JSON.stringify({ completed: checkpoint, workdir: opts.cwd }));
              lastProgress = Date.now();
              if (bytes > policy.output) {
                writeFileSync(join(artifacts, 'watchdog-output.txt'), text);
                const notice = intervene('runaway-output');
                return { ...notice, outputFile: join(artifacts, 'watchdog-output.txt') };
              }
              // Reading the same thing again is waiting, not a loop, as long as the answer changes: so it is judged by the answer.
              if (repeated >= policy.repeats) return { ...intervene('repeated-tool'), result };
              return result;
            } finally { active--; }
          } };
        } } : {}),
      };
      const timer = setInterval(() => {
        try {
          if (active) lastProgress = Date.now(); // a running command has its own time limit
          if (Date.now() - lastProgress >= policy.idle) intervene('no-progress');
          else if (heap() - baseline >= policy.heap) intervene('process-heap-growth');
        } catch (error) { controller.abort(error); stopped.resolve(); }
      }, policy.poll);
      const onAbort = () => stopped.resolve();
      signal.addEventListener('abort', onAbort, { once: true });
      // Rejections are consumed even if a broken dispatcher never honours abort.
      const running = Promise.resolve().then(() => dispatch({ ...args,
        ...(attempts ? { prompt: `${args.prompt}\nResume from checkpoint: ${readFileSync(checkpointPath, 'utf8')}` } : {}),
      }, wrapped)).then(value => ({ value }), error => ({ error }));
      let graceTimer: ReturnType<typeof setTimeout> | undefined;
      try {
        let result = await Promise.race([running, stopped.promise.then(() => null)]);
        if (!result) result = await Promise.race([running, new Promise<null>(resolve => { graceTimer = setTimeout(() => resolve(null), policy.grace); })]);
        if (!result || active) {
          row('escalate', 'cancellation-not-quiescent');
          throw new Error('Subagent watchdog: cancellation not quiescent; no restart');
        }
        opts.signal?.throwIfAborted();
        if (restart) { attempts++; continue; }
        if (controller.signal.aborted) throw controller.signal.reason;
        if ('error' in result) throw result.error;
        if (stuck) recovered++;
        return result.value;
      } finally {
        closed = true;
        clearInterval(timer);
        clearTimeout(graceTimer);
        signal.removeEventListener('abort', onAbort);
      }
    }
  } finally {
    writeFileSync(join(artifacts, 'watchdog-kpi.json'), JSON.stringify({ runs: 1, stuck, recovered, restarts: attempts,
      stuckRate: stuck > 0 ? 1 : 0, recoveredRate: stuck ? recovered / stuck : 0 }));
  }
}
