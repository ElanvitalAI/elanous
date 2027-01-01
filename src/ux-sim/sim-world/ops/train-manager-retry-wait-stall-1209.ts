// TRAIN-MANAGER-RETRY-WAIT-STALL-1209 — a tick-lock holder past its run timeout is a failed trigger, not a skip that looks ok.
// run() drives the real tick door (src/loop-agent/cli.ts) against a synthetic universe: one holder installed, then a
// trigger run while that holder is older than the run timeout. The recipe (graphs/triggers/recipes.yaml
// train-manager-agent-tick) maps a non-zero tick exit to {"outcome":"fail"}; a zero exit is {"outcome":"ok"}.
import { Database } from 'bun:sqlite';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { runLockedTick } from '../../../kit/tick-lock/locked-tick.js';
import { registerAgentCommands } from '../../../loop-agent/cli.js';
import { agentHome } from '../../../loop-agent/memory.js';
import type { SimWorldScenario, SimWorldScenarioOutcome } from '../types.js';

const AGENT = 'train-manager';
const HOLDER_PID = 4242;
const HOLDER_STARTED_AT = '2026-12-09T13:00:00.000Z';
const YOUNG_STARTED_AT = '2026-12-09T13:30:00.000Z';
const NOW_MS = Date.parse('2026-12-09T13:40:00.000Z');
const RUN_TIMEOUT_SEC = 1800;   // the run timeout of train-manager-agent-tick today (graphs/triggers/recipes.yaml)
const YOUNG_AGE_SEC = 600;
const STALE_AGE_SEC = 2400;
const GUARDIAN_BODY = `[train-manager] tick 잠금 주인 pid ${HOLDER_PID} 가 ${STALE_AGE_SEC / 60}분째(실행 한도 ${RUN_TIMEOUT_SEC / 60}분 초과) 틱을 끝내지 못함 — 그 사이 트리거 실행은 모두 건너뜀. 정확한 pid(시작 ${HOLDER_STARTED_AT}) 확인 후 처치`;

const fail = (reason: string, diff: unknown): SimWorldScenarioOutcome => ({
  ok: false,
  reason,
  diff: typeof diff === 'string' ? diff : JSON.stringify(diff),
});

/** The installed trigger recipe: exit 0 → outcome ok, anything else → outcome fail. */
function triggerOutcome(code: number): 'ok' | 'fail' {
  return code === 0 ? 'ok' : 'fail';
}

/** The real CLI tick door, pointed at the synthetic universe (same entry the trigger runs). */
async function driveTick(universeRoot: string): Promise<{ code: number; out: string }> {
  const previous = {
    state: process.env.ELANOUS_STATE_DIR,
    home: process.env.HOME,
    exit: process.exitCode,
  };
  const lines: string[] = [];
  const log = console.log;
  const error = console.error;
  process.env.ELANOUS_STATE_DIR = universeRoot;
  // config follows the state dir (config-dir-unify). Setting ELANOUS_CONFIG_DIR makes the CLI exit before the tick.
  delete process.env.ELANOUS_CONFIG_DIR;
  process.env.HOME = universeRoot;
  process.exitCode = 0;
  // runLockedTick ages the holder from `new Date()`, not Date.now. Freeze the constructor for this drive only.
  const RealDate = Date;
  // A zero-arg `new Date()` is the scene clock. Built as a function so it stays a DateConstructor (a subclass is not).
  function FrozenDate(this: Date, ...args: readonly unknown[]): Date | string {
    const at = args.length === 0 ? NOW_MS : args[0] as number | string;
    const created = new RealDate(at);
    if (!new.target) return created.toString();
    Object.setPrototypeOf(created, FrozenDate.prototype);
    return created;
  }
  FrozenDate.prototype = RealDate.prototype;
  FrozenDate.now = () => NOW_MS;
  FrozenDate.parse = RealDate.parse;
  FrozenDate.UTC = RealDate.UTC;
  globalThis.Date = FrozenDate as unknown as DateConstructor;
  console.log = (...args: unknown[]) => { lines.push(args.map(String).join(' ')); };
  console.error = (...args: unknown[]) => { lines.push(args.map(String).join(' ')); };
  try {
    const { Command } = await import('commander');
    const program = new Command();
    program.exitOverride();
    registerAgentCommands(program.command('loop'));
    await program.parseAsync(['node', 'elanous', 'loop', 'agent', AGENT, 'tick', '--json']);
  } catch (cause) {
    lines.push(cause instanceof Error ? cause.message : String(cause));
    if (!process.exitCode) process.exitCode = 1;
  } finally {
    globalThis.Date = RealDate;
    console.log = log;
    console.error = error;
  }
  const code = Number(process.exitCode ?? 0);
  if (previous.state === undefined) delete process.env.ELANOUS_STATE_DIR; else process.env.ELANOUS_STATE_DIR = previous.state;
  if (previous.home === undefined) delete process.env.HOME; else process.env.HOME = previous.home;
  // a stale tick sets exitCode 1; the runner must not inherit it (non-zero = infra-error before the verdict)
  process.exitCode = previous.exit ?? 0;
  return { code, out: lines.join('\n') };
}

function guardianCards(universeRoot: string): Array<{ sender: string; recipient: string; body: string }> {
  const db = new Database(join(universeRoot, 'msg', 'messages.db'), { readonly: true });
  try {
    return db.query("SELECT sender, recipient, body FROM msg_messages WHERE recipient = 'GUARDIAN'").all() as Array<{ sender: string; recipient: string; body: string }>;
  } finally { db.close(); }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'TRAIN-MANAGER-RETRY-WAIT-STALL-1209',
  title: 'A tick lock holder past its run timeout fails the trigger and cards GUARDIAN once',
  async run(ctx) {
    const root = ctx.universeRoot;
    const home = agentHome(root, AGENT);
    mkdirSync(home, { recursive: true });
    let release: () => void = () => {};
    const installed = runLockedTick(home, () => new Promise<{ at: string }>(res => { release = () => res({ at: 'holder' }); }), () => new Date(HOLDER_STARTED_AT));
    await new Promise(r => setTimeout(r, 20));

    // A holder still inside the run timeout is a plain skip: the trigger stays ok and GUARDIAN is not carded.
    writeFileSync(join(home, 'tick-holder.json'), JSON.stringify({ pid: HOLDER_PID, startedAt: YOUNG_STARTED_AT }));
    const young = await driveTick(root);
    let youngParsed: { skipped?: string; stale?: boolean } = {};
    try { youngParsed = JSON.parse(young.out) as typeof youngParsed; } catch { /* compared below */ }
    if (young.code !== 0 || triggerOutcome(young.code) !== 'ok' || youngParsed.skipped !== 'tick-running' || youngParsed.stale === true) {
      release(); await installed;
      return fail('young-holder-not-a-plain-skip', { code: young.code, out: young.out });
    }

    // Installed holder, now past the 1800 s run timeout (the 12-09 shape: 40 min). The trigger run must fail.
    writeFileSync(join(home, 'tick-holder.json'), JSON.stringify({ pid: HOLDER_PID, startedAt: HOLDER_STARTED_AT }));
    const stalled = await driveTick(root);
    let stalledParsed: { skipped?: string; stale?: boolean; holder?: { pid?: number; startedAt?: string; ageSec?: number } } = {};
    try { stalledParsed = JSON.parse(stalled.out) as typeof stalledParsed; } catch { /* compared below */ }
    if (stalled.code !== 1 || triggerOutcome(stalled.code) !== 'fail' || stalledParsed.stale !== true
      || stalledParsed.holder?.pid !== HOLDER_PID || stalledParsed.holder?.startedAt !== HOLDER_STARTED_AT
      || stalledParsed.holder?.ageSec !== STALE_AGE_SEC) {
      release(); await installed;
      return fail('stale-holder-did-not-fail-the-trigger', { code: stalled.code, outcome: triggerOutcome(stalled.code), out: stalled.out, expectAgeSec: STALE_AGE_SEC, runTimeoutSec: RUN_TIMEOUT_SEC });
    }

    // A second trigger run of the same stuck holder must not emit a second card (appendOnce key = pid ⊕ start).
    const again = await driveTick(root);
    const cards = guardianCards(root);
    release();
    await installed;
    if (again.code !== 1 || cards.length !== 1 || cards[0]?.sender !== 'TRAIN-MANAGER' || cards[0]?.recipient !== 'GUARDIAN' || cards[0]?.body !== GUARDIAN_BODY) {
      return fail('guardian-card-not-exactly-one', { again: again.code, cards });
    }
    ctx.recorder.event('train-manager-retry-wait-stall', { outcome: 'fail', guardianCards: 1, youngAgeSec: YOUNG_AGE_SEC, ageSec: STALE_AGE_SEC, runTimeoutSec: RUN_TIMEOUT_SEC });
    ctx.recorder.event('simkit.metric', { tasks: 2, completed: 2, hints: 0, calls: 3, costUsd: 0, timeMs: STALE_AGE_SEC * 1000 });
    return { ok: true };
  },
}];
