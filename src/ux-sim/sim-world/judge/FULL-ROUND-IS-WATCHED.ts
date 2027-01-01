// 12-28: no full round of the judge ended for 47 minutes and nobody was told. Each one-cell run renews the judge's state file, and the watch read that too.
// A round that was cut renews the time in last-tick.json as well (11:15 UTC that day), so the report of a cut round names the last full one.
// Real: the judge's agent.yaml, the run doctor's stall check, the files on disk, both ways a round is cut. Synthetic: the times of the full rounds.
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { butlerHome } from '../../../judge-butler/memory.js';
import { stallIncident, stalledLoopAgents } from '../../../kit/loop-threads/index.js';
import { startTickWatchdog } from '../../../kit/tick-clock/progress.js';
import { judgeButlerTickWith, type JudgeButlerTickIo } from '../../../loop-agent/v3/kind-runners.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const ID = 'FULL-ROUND-IS-WATCHED', DEFS = resolve(import.meta.dir, '../../../../graphs/loop-agents'), MIN = 60_000;

/** A round that hangs until the watchdog ends its process. */
if (import.meta.main) {
  const home = process.argv[2]!, startedAt = Number(process.argv[3]);
  startTickWatchdog({ file: join(home, 'tick-progress.json'), report: join(home, 'last-tick.json'), startedAt, deadlineMs: Date.now() + 300 });
  await new Promise(() => {}); // the watchdog's thread keeps the process alive until it ends it
}

/** A round whose time is over before it can collect: it writes its report and ends itself. */
const outOfTime = (stateRoot: string, startedAt: number, now: number) => judgeButlerTickWith({
  nowMs: () => now, processStartMs: () => startedAt, early: () => ({ tick_progress_interval_sec: 1, tick_wall_budget_sec: 60, tick_collect_stage_min_sec: 1, tick_watchdog_grace_sec: 1e6 }),
  lock: () => ({ held: false, release() {} }), beat: () => {},
} as unknown as JudgeButlerTickIo)({ stateRoot });

export const simWorldScenarios: readonly SimWorldScenario[] = [{ id: ID, title: 'A judge whose full round does not end is reported to OP, however many one-cell runs it makes', async run(ctx) {
  const stateRoot = mkdtempSync(join(ctx.universeRoot, 'full-round-')), home = butlerHome(stateRoot), end = Date.parse('2026-12-28T08:52:00.000Z') + ctx.seed * MIN, failures: string[] = [];
  mkdirSync(home, { recursive: true });
  const at = (ms: number) => new Date(ms).toISOString();
  /** What the run doctor reports `minutes` after the last full round; the last one-cell run was a minute before. */
  const reported = (minutes: number) => {
    const now = end + minutes * MIN;
    writeFileSync(join(home, 'state.json'), JSON.stringify({ lastTickAt: at(now - MIN) }));
    return stalledLoopAgents(stateRoot, DEFS, now).filter(s => s.agent === 'judge-butler').map(s => [stallIncident(s).key, s.owner, s.ageMin]);
  };
  const want = (label: string, expected: unknown, actual: unknown) => { if (JSON.stringify(actual) !== JSON.stringify(expected)) failures.push(`${label}: expected ${JSON.stringify(expected)}, observed ${JSON.stringify(actual)}`); };

  want('a judge that never ended a round here is not reported', [], reported(47));
  writeFileSync(join(home, 'last-tick.json'), JSON.stringify({ at: at(end) }));
  want('the usual 25 minutes between two rounds are no alarm', [], reported(25));
  want('47 minutes without a full round are reported', [['loop-stalled:judge-butler', 'OP', 47]], reported(47));

  // Cut rounds, one after the other: neither counts as a full round.
  const report = () => JSON.parse(readFileSync(join(home, 'last-tick.json'), 'utf8')) as { at: string; killedBy?: string; deferred?: string[] };
  const killed = spawnSync(process.execPath, [import.meta.path, home, String(end + 25 * MIN)], { encoding: 'utf8', timeout: 20_000 });
  want('the watchdog cut the round', ['SIGKILL', 'wall-watchdog'], [killed.signal, report().killedBy]);
  want('a round cut by the watchdog is no full round', [['loop-stalled:judge-butler', 'OP', 50]], reported(50));
  await outOfTime(stateRoot, end + 50 * MIN, end + 74 * MIN);
  want('the next round ended itself without collecting', [at(end + 74 * MIN), ['collect']], [report().at, report().deferred]);
  want('a round out of time is no full round either', [['loop-stalled:judge-butler', 'OP', 75]], reported(75));
  writeFileSync(join(home, 'last-tick.json'), JSON.stringify({ at: at(end + 99 * MIN) }));
  want('a full round ends the alarm', [], reported(100));

  ctx.recorder.event('full-round-watched', { end: at(end) });
  return failures.length ? simWorldFailure(failures.join(' ')) : { ok: true };
} }];
