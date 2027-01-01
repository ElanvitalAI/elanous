import { readFileSync, realpathSync, statSync } from 'node:fs';
import { resolve, relative, isAbsolute } from 'node:path';
import { spawn } from 'node:child_process';
import { parse } from 'yaml';
import { debug } from '../debug/log.js';
import { atLeast } from '../worker/work-limits.js';
import { failureMark } from './failure-mark.js';

export interface HeavyMakeRequest { testFiles: string[] }
export interface HeavyMakePolicy {
  wall_ms: number; tool_ms: number; test_ms: number;
  tokens: number; same_failures: number; output_chars: number;
}
export function loadHeavyMakePolicy(): HeavyMakePolicy {
  const raw = parse(readFileSync(new URL('../../graphs/policies/subagent-heavy-make.yaml', import.meta.url), 'utf8'));
  const keys = ['wall_ms', 'tool_ms', 'test_ms', 'tokens', 'same_failures', 'output_chars'] as const;
  for (const key of keys) {
    const ceiling = raw.limits?.[key];
    if (!Number.isSafeInteger(ceiling) || ceiling < 1 || !Number.isFinite(raw[key]) || raw[key] < 1)
      throw new Error(`Invalid heavy make policy: ${key}`);
    // Node timers cannot represent a delay above signed int32 milliseconds.
    raw[key] = Math.min(ceiling, key.endsWith('_ms') ? 2 ** 31 - 1 : Number.MAX_SAFE_INTEGER, Math.floor(raw[key]));
  }
  // A fleet launch may give a body more time than this file does (graphs/policies/work-limits.yaml).
  raw.wall_ms = atLeast(raw.wall_ms / 60_000, 'body_wall_min') * 60_000;
  for (const key of ['tool_ms', 'test_ms']) raw[key] = atLeast(raw[key] / 1000, 'command_max_sec') * 1000;
  return raw;
}
export function heavyTestFiles(request: HeavyMakeRequest): string[] {
  if (!Array.isArray(request.testFiles) || !request.testFiles.length || request.testFiles.some(f =>
    typeof f !== 'string' || !/^(?:[\w.-]+\/)*[\w.-]+\.test\.ts$/.test(f) || f.split('/').includes('..'))) {
    throw new Error('Heavy make requires explicit relative *.test.ts files');
  }
  return [...new Set([...request.testFiles, 'scripts/ratchets/always-ratchets.test.ts', 'test/rules-contract.test.ts'])];
}

/** The result, or the stop reason once `signal` aborts: a tool that does not answer its signal cannot hold a stopped body.
 *  `graceMs` = how long a tool that does answer has to end its command before the body goes on without it. */
export async function untilStopped<T>(pending: Promise<T>, signal: AbortSignal, graceMs = 0): Promise<T> {
  let abort: () => void = () => {};
  let timer: ReturnType<typeof setTimeout> | undefined;
  const stopped = new Promise<never>((_, reject) => {
    abort = () => { if (graceMs) timer = setTimeout(() => reject(signal.reason), graceMs); else reject(signal.reason); };
    signal.addEventListener('abort', abort, { once: true });
    if (signal.aborted) abort();
  });
  try { return await Promise.race([pending, stopped]); }
  finally { clearTimeout(timer); signal.removeEventListener('abort', abort); }
}

/** One in-process brain; bounded feedback, no second implementation harness. */
export class HeavyMake {
  readonly controller = new AbortController();
  readonly signal: AbortSignal;
  readonly files: string[];
  private timer: ReturnType<typeof setTimeout>;
  private tools = 0;
  private tokens = 0;
  constructor(readonly request: HeavyMakeRequest, readonly cwd: string, parent: AbortSignal,
    readonly policy = loadHeavyMakePolicy()) {
    this.files = heavyTestFiles(request);
    this.signal = AbortSignal.any([parent, this.controller.signal]);
    this.timer = setTimeout(() => this.stop('wall budget exhausted'), policy.wall_ms);
  }
  stop(reason: string): void { this.controller.abort(new Error(reason)); }
  check(): void { this.signal.throwIfAborted(); }
  usage(usage: { inputTokens?: number; outputTokens?: number }): void {
    this.tokens += Math.max(0, usage.inputTokens ?? 0) + Math.max(0, usage.outputTokens ?? 0);
    if (this.tokens >= this.policy.tokens) this.stop('token budget exhausted');
  }
  async tool<T>(run: (signal: AbortSignal) => Promise<T>): Promise<T> {
    this.check();
    this.tools++;
    const timer = setTimeout(() => this.stop('tool timeout; preserve patch for recovery'), this.policy.tool_ms);
    try { return await this.wait(run(this.signal)); } finally { clearTimeout(timer); }
  }
  wait<T>(pending: Promise<T>): Promise<T> { return untilStopped(pending, this.signal); }
  async run(work: () => Promise<string>, feedback: (text: string) => void): Promise<string> {
    try {
      let failure = '', same = 0; // a repair that changes what fails is progress; the same failure again and again is not
      for (let repair = 0; ; repair++) {
        this.check();
        const text = await this.wait(work());
        this.check();
        const checked = await this.verify();
        debug.log('agent.heavy-make', 'verified', { cwd: this.cwd, repair, green: checked.code === 0,
          files: this.files, tools: this.tools, tokens: this.tokens });
        if (checked.code === 0) return `${text}\n[heavy-make GREEN; patch ready for harvest; tests: ${this.files.join(', ')}]`;
        const now = failureMark(checked.output);
        same = now === failure ? same + 1 : 1;
        failure = now;
        if (same >= this.policy.same_failures) throw new Error(`the same tests failed the same way ${same} times; patch is not GREEN`);
        feedback(`Tests failed. Fix the implementation and rerun to completion. Explicit files: ${this.files.join(', ')}\n${checked.output}`);
      }
    } catch (error) {
      debug.log('agent.heavy-make', 'stopped', { cwd: this.cwd, tools: this.tools, tokens: this.tokens, reason: String(error) }, { level: 'warn' });
      throw error;
    } finally { clearTimeout(this.timer); }
  }
  private async verify(): Promise<{ code: number | null; output: string }> {
    this.check();
    for (const file of this.files) {
      const path = realpathSync(resolve(this.cwd, file));
      const rel = relative(realpathSync(this.cwd), path);
      if (rel.startsWith('..') || isAbsolute(rel) || !statSync(path).isFile()) throw new Error(`Invalid test file: ${file}`);
    }
    // argv only: never interpolate the file list into a shell. Drain and bound output in memory.
    const child = spawn('bun', ['test', ...this.files.map(f => `./${f}`)], {
      cwd: resolve(this.cwd), detached: process.platform !== 'win32', stdio: ['ignore', 'pipe', 'pipe'],
    });
    const kill = () => {
      try { if (process.platform !== 'win32' && child.pid) process.kill(-child.pid, 'SIGKILL'); else child.kill('SIGKILL'); }
      catch { /* already exited */ }
    };
    const timer = setTimeout(() => this.stop('test timeout; patch is not GREEN'), this.policy.test_ms);
    this.signal.addEventListener('abort', kill, { once: true });
    if (this.signal.aborted) kill();
    // Kept apart: the two streams arrive in another order on every run, and the same failure would read as a new one.
    const said = { out: '', err: '' };
    const append = (to: keyof typeof said) => (chunk: Buffer) => { said[to] = (said[to] + chunk.toString()).slice(-this.policy.output_chars); };
    child.stdout.on('data', append('out')); child.stderr.on('data', append('err'));
    try {
      const code = await new Promise<number | null>((accept, reject) => {
        child.on('error', reject); child.on('close', accept);
      });
      this.check();
      return { code, output: (said.out + said.err).slice(-this.policy.output_chars) };
    } finally {
      clearTimeout(timer); this.signal.removeEventListener('abort', kill); kill();
    }
  }
}
