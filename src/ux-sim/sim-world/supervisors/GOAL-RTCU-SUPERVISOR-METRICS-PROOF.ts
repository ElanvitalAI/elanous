// RTCU-SUPERVISOR-METRICS — synthetic supervisor runs and immune false-positive marks at the real
// attachComputerUseSupervisor + registerRtcuCommands entry points.
// Process lifecycle edges (setsid/double-fork/sync-busy/reaper/windows/inherited-fd): n/a, no process spawned.
import assert from 'node:assert/strict';
import { appendFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { Command } from 'commander';
import { registerRtcuCommands, type RtcuCliDeps } from '../../../cli/rtcu-cli.js';
import { attachComputerUseSupervisor, supervisorLedgerPath } from '../../../graph-runner/capability-providers/computer-use-supervisor.js';
import { recordMemory } from '../../../kit/immune/memory-ledger.js';
import type { RtcuSupervisorStats } from '../../../rtcu/supervisor-stats.js';
import { simWorldFailure, type SimWorldScenario, type SimWorldScenarioContext, type SimWorldScenarioOutcome } from '../types.js';

const SCENE_GRAPH = 'rtcu-sup-metrics';
const runSpec = (runId: string, nodeId: string, goal: string) =>
  ({ graphId: SCENE_GRAPH, runId, nodeId, goal, targetApp: 'FixtureApp', irreversible: [] });

async function runStatsCli(args: string[], deps: RtcuCliDeps = {}): Promise<string> {
  const out: string[] = [];
  const program = new Command().exitOverride();
  registerRtcuCommands(program, { ...deps, write: line => out.push(line) });
  await program.parseAsync(['rtcu', 'supervisor', 'stats', ...args], { from: 'user' });
  return out.join('\n');
}

export async function proveSupervisorMetrics(
  ctx: SimWorldScenarioContext,
  computeStats?: RtcuCliDeps['computeStats'],
): Promise<SimWorldScenarioOutcome> {
  try {
    const root = join(ctx.universeRoot, ctx.scenarioId);
    const t0 = Date.parse('2026-12-22T01:00:00Z');
    const okRun = attachComputerUseSupervisor(runSpec('r-ok', 'n1', 'Open settings'), { stateRoot: root, now: () => t0 });
    okRun.preflight();
    okRun.frame(1, 'f1');
    assert.equal(okRun.command({ line: 'click 10 20', frame_seq: 1 }), undefined);
    okRun.close('done');

    const repeatRun = attachComputerUseSupervisor(runSpec('r-repeat', 'n2', 'Submit form'), { stateRoot: root, now: () => t0 + 1_000 });
    repeatRun.preflight();
    repeatRun.frame(1, 'f2');
    let repeatVerdict;
    for (let i = 0; i < repeatRun.policy.repeat_frame_max; i++) repeatVerdict = repeatRun.command({ line: 'click 12 34', frame_seq: 1 });
    assert.equal(repeatVerdict?.kind, 'repeat-frame');
    const closedRepeat = repeatRun.close('needs-human', repeatVerdict);
    recordMemory({
      kind: 'b-memory', key: 'fp-r-repeat', at: new Date(t0 + 2_000).toISOString(),
      body: { status: 'false-positive', cardId: closedRepeat.card?.cardId, signature: { zone: 'hand', antigen: 'computer-use-stop', cause: 'repeat-frame|FixtureApp|h', target: 'FixtureApp' } },
    }, root);

    const scopeRun = attachComputerUseSupervisor(runSpec('r-scope', 'n3', 'Edit note'), { stateRoot: root, now: () => t0 + 3_000 });
    scopeRun.preflight();
    const scopeVerdict = scopeRun.command({ line: 'open OtherApp' });
    assert.equal(scopeVerdict?.kind, 'out-of-target');
    scopeRun.close('needs-human', scopeVerdict);

    const stats = JSON.parse(await runStatsCli(['--state-root', root, '--json'], { computeStats })) as RtcuSupervisorStats;
    assert.equal(stats.kind, 'rtcu.supervisor-stats@1');
    assert.equal(stats.runs, 3);
    assert.equal(stats.closedRuns, 3);
    assert.equal(stats.interventions, 2);
    assert.equal(stats.falsePositives, 1);
    assert.equal(stats.trueInterventions, 1);
    assert.equal(stats.layerUpSuggestions, 1);
    assert.ok(Math.abs(stats.interventionRate - 2 / 3) < 1e-9);
    assert.ok(Math.abs(stats.falsePositiveRate - 0.5) < 1e-9);
    assert.equal(stats.stopsByKind['repeat-frame'], 1);
    assert.equal(stats.stopsByKind['out-of-target'], 1);
    assert.equal(stats.outcomes.done, 1);
    assert.equal(stats.outcomes['needs-human'], 2);

    const textOut = await runStatsCli(['--state-root', root], { computeStats });
    assert.ok(textOut.includes('Runs: 3 attached, 3 closed') && textOut.includes('false positives: 1 (50.0%)'));
    ctx.recorder.event('rtcu.supervisor.stats', { ...stats });
    return { ok: true };
  } catch (error) {
    return simWorldFailure(error instanceof Error ? error.stack ?? error.message : String(error), 'supervisor stats proof failed');
  }
}

async function proveEmptyAndInvalidWindow(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  try {
    const emptyRoot = join(ctx.universeRoot, ctx.scenarioId);
    mkdirSync(emptyRoot, { recursive: true });
    const stats = JSON.parse(await runStatsCli(['--state-root', emptyRoot, '--json'])) as RtcuSupervisorStats;
    assert.equal(stats.runs, 0);
    assert.equal(stats.interventions, 0);
    assert.equal(stats.falsePositives, 0);
    await assert.rejects(() => runStatsCli(['--state-root', emptyRoot, '--since', 'not-a-window', '--json']), /Invalid --since window/);
    ctx.recorder.event('rtcu.supervisor.empty', { ...stats });
    return { ok: true };
  } catch (error) {
    return simWorldFailure(error instanceof Error ? error.stack ?? error.message : String(error), 'empty/invalid window edge failed');
  }
}

async function proveCorruptAndWindow(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  try {
    const root = join(ctx.universeRoot, ctx.scenarioId);
    const oldRun = attachComputerUseSupervisor(runSpec('r-old', 'n1', 'Old task'), { stateRoot: root, now: () => Date.parse('2026-12-20T00:00:00Z') });
    oldRun.close('done');
    const newRun = attachComputerUseSupervisor(runSpec('r-new', 'n2', 'New task'), { stateRoot: root, now: () => Date.parse('2026-12-22T06:00:00Z') });
    newRun.preflight();
    newRun.close('needs-human', newRun.command({ line: 'unknown_verb 1' }));
    appendFileSync(supervisorLedgerPath(root), JSON.stringify({ type: 'computer-use.attach', runId: 'undated' }) + '\n');

    const nowMs = Date.parse('2026-12-22T12:00:00Z');
    const windowed = JSON.parse(await runStatsCli(['--state-root', root, '--since', '24h', '--json'], { nowMs })) as RtcuSupervisorStats;
    assert.equal(windowed.runs, 1);
    assert.equal(windowed.interventions, 1);
    assert.equal(windowed.undatedRows, 1);
    assert.equal(windowed.stopsByKind.unclassifiable, 1);

    appendFileSync(supervisorLedgerPath(root), '{broken-json\n');
    await assert.rejects(() => runStatsCli(['--state-root', root, '--json']));
    ctx.recorder.event('rtcu.supervisor.window-corrupt', { ...windowed });
    return { ok: true };
  } catch (error) {
    return simWorldFailure(error instanceof Error ? error.stack ?? error.message : String(error), 'corrupt/window edge failed');
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  { id: 'GOAL-RTCU-SUPERVISOR-METRICS-PROOF', title: 'Aggregate supervisor interventions, stop kinds, and false-positive KPIs via rtcu supervisor stats', run: ctx => proveSupervisorMetrics(ctx) },
  { id: 'RTCU-SUPERVISOR-METRICS-EMPTY', title: 'Return zeroed KPIs for missing ledgers and fail closed on invalid --since windows', run: ctx => proveEmptyAndInvalidWindow(ctx) },
  { id: 'RTCU-SUPERVISOR-METRICS-CORRUPT-AND-WINDOW', title: 'Filter stale and undated rows by --since and fail closed on corrupt JSONL rows', run: ctx => proveCorruptAndWindow(ctx) },
];
