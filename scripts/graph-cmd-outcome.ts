#!/usr/bin/env bun
// LAND-TICK-FAIL-REASON-VISIBLE — the one result line of a trigger tick recipe that runs one child command.
//
// S: four tick recipes (graphs/triggers/recipes.yaml gate-desk-dispatch · gate-desk-agent-tick · land-graph-tick ·
//    land-steward-tick) were `<cmd> --json >/dev/null && echo '{"outcome":"ok"}' || echo '{"outcome":"fail"}'`.
// C: 12-07 20:15~21:4x the land tick failed 17+ times in a row; the run and trigger ledgers kept only «node tick routed to failed
//    (outcome fail) without a reason» — the exit code and stderr were thrown away, so the owner card could not say what to fix.
// Q: how does a failed tick carry its reason (exit code · stderr's last line) into the run → launch → alarm card path?
// A: `bun scripts/graph-cmd-outcome.ts -- <argv…>` runs the child (only the last failure_why.tail_bytes of its stdout and stderr
//    are kept — memory stays bounded however loud the tick) and prints ONE
//    line: `{"outcome":"ok"}` · `{"outcome":"fail","rc":N,"why":"exit N: <stderr last line>"}` (graph-runner childFailureWhy ·
//    secrets masked · capped by graphs/policies/trigger-registry.yaml failure_why.max_chars). A signal death or a stop by the
//    parent says so in `why`. It exits 0 itself — the outcome word is the graph edge (as the old `|| echo` form did).
//
// 세 얼굴: 관측 = 결과 줄의 rc·why → graph run reason(failedRunReason) → trigger launch error / 판단 근거 = failure_why.max_chars
//   ⊕ 반복 경보 k(memo.k) / 수복과 인계 = 반복 경보 카드(memoAlarm → alarmSeat) ⊕ RUN-DOCTOR 가 읽는 launch·fire error.
import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { childFailureWhy, clipWhy, parseFailureWhyMax, parseFailureWhyTailBytes } from '../src/graph-runner/failure-reason.js';

export interface CmdOutcome { readonly outcome: 'ok' | 'fail'; readonly rc?: number | null; readonly why?: string }

/**
 * The last `limit` bytes of one stream (review core#7.1): older bytes are dropped as new ones arrive, so a loud or long child never
 * grows the wrapper's memory. Once anything was dropped, the first (partial) line of the tail is dropped too — a cut JSON line
 * must not read as a text reason.
 */
export class TailBuffer {
  private chunks: Buffer[] = [];
  private held = 0;
  private cut = false;
  constructor(private readonly limit: number) {}
  get size(): number { return this.held; }
  push(chunk: Buffer): void {
    this.chunks.push(chunk);
    this.held += chunk.length;
    while (this.held > this.limit && this.chunks.length) {
      const over = this.held - this.limit;
      const first = this.chunks[0]!;
      if (first.length <= over) { this.chunks.shift(); this.held -= first.length; }
      else { this.chunks[0] = Buffer.from(first.subarray(over)); this.held -= over; }
      this.cut = true;
    }
  }
  text(): string {
    const s = Buffer.concat(this.chunks).toString('utf8');
    if (!this.cut) return s;
    const nl = s.indexOf('\n');
    return nl < 0 ? '' : s.slice(nl + 1);
  }
}

export interface CmdOutcomeOptions {
  /** Character cap of `why` (failure_why.max_chars). */
  readonly max: number;
  /** Trailing bytes kept of stdout and of stderr, each (failure_why.tail_bytes · 0 = keep nothing). */
  readonly tailBytes: number;
  readonly env?: NodeJS.ProcessEnv;
  readonly cwd?: string;
  /** Observation port: bytes held now (both tails) vs bytes the child has written so far — called per chunk. */
  readonly observe?: (o: { readonly held: number; readonly seen: number }) => void;
}

/** Signals the parent (graph runner timeout · abort) may send — passed on to the child, then reported as a stop. */
const PASSED_ON: readonly NodeJS.Signals[] = ['SIGTERM', 'SIGINT', 'SIGHUP'];

/** Run `argv` once and say how it ended — never throws, never rejects · holds at most 2 × tailBytes of output. */
export function runCmdOutcome(argv: readonly string[], o: CmdOutcomeOptions): Promise<CmdOutcome> {
  const [cmd, ...args] = argv;
  if (!cmd) return Promise.resolve({ outcome: 'fail', rc: null, why: 'graph-cmd-outcome: no command after --' });
  return new Promise(resolve => {
    const out = new TailBuffer(o.tailBytes); const err = new TailBuffer(o.tailBytes);
    let seen = 0;
    let stoppedBy: NodeJS.Signals | null = null;
    let settled = false;
    const child = spawn(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'], env: o.env ?? process.env, ...(o.cwd ? { cwd: o.cwd } : {}) });
    const passOn = (sig: NodeJS.Signals): void => { stoppedBy = sig; try { child.kill(sig); } catch { /* already gone */ } };
    for (const sig of PASSED_ON) process.on(sig, passOn);
    const settle = (r: CmdOutcome): void => {
      if (settled) return;
      settled = true;
      for (const sig of PASSED_ON) process.off(sig, passOn);
      resolve(r);
    };
    const take = (tail: TailBuffer) => (c: Buffer): void => {
      tail.push(c);
      seen += c.length;
      o.observe?.({ held: out.size + err.size, seen });
    };
    child.stdout?.on('data', take(out));
    child.stderr?.on('data', take(err));
    child.on('error', e => settle({ outcome: 'fail', rc: null, why: clipWhy(`spawn failed: ${e.message}`, o.max) }));
    child.on('close', (code, signal) => {
      if (code === 0 && !stoppedBy) { settle({ outcome: 'ok' }); return; }
      settle({ outcome: 'fail', rc: code, why: childFailureWhy({ rc: code, signal: signal ?? stoppedBy, timedOut: stoppedBy !== null,
        stdout: out.text(), stderr: err.text(), max: o.max }) });
    });
  });
}

/**
 * The why cap and the tail size from the shipped trigger-registry policy next to this script. Unreadable → the why is the exit
 * code alone (nothing kept · uncut) and the wrapper says so on stderr — never fatal, never unbounded.
 */
export function loadWhyPolicy(policyFile = join(import.meta.dir, '..', 'graphs', 'policies', 'trigger-registry.yaml')): { max: number; tailBytes: number } {
  try {
    const doc: unknown = parse(readFileSync(policyFile, 'utf8'));
    return { max: parseFailureWhyMax(doc), tailBytes: parseFailureWhyTailBytes(doc) };
  } catch (e) {
    process.stderr.write(`graph-cmd-outcome: ${e instanceof Error ? e.message : String(e)} — why is the exit code alone\n`);
    return { max: Number.POSITIVE_INFINITY, tailBytes: 0 };
  }
}

if (import.meta.main) {
  // `bun <script> -- <argv…>`: bun itself consumes that first `--` (it never reaches process.argv) — accept it either way.
  const rest = process.argv.slice(2);
  const argv = rest[0] === '--' ? rest.slice(1) : rest;
  const r = argv.length === 0
    ? { outcome: 'fail', rc: null, why: 'graph-cmd-outcome: usage: graph-cmd-outcome.ts -- <command> [args…]' } satisfies CmdOutcome
    : await runCmdOutcome(argv, loadWhyPolicy());
  console.log(JSON.stringify(r));
  process.exitCode = 0;
}
