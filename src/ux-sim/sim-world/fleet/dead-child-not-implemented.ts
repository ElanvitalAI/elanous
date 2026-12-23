// DEAD-CHILD-NOT-IMPLEMENTED: on 2026-12-23 repair children died in 9 seconds on an ended key, and the pull request they were to repair was
// read as their work: «implemented», then the same red gate until the run gave up. The harness, its change count, the words that leave the
// body and the conductor's harvest are real; the child, the server and the clock are synthetic.
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { effectiveInstanceRoot } from '../../../instance/resolve.js';
import { loadFleetConductorPolicy, nodeAutopsy, nodeHarvest, readLedger, type ConductorPorts } from '../../../kit/fleet-conductor/graph-nodes.js';
import { bodyGate } from '../../../kit/fleet-conductor/body-environment.js';
import { runSelfImplement } from '../../../self-implement/orchestrator.js';
import { defaultSeams } from '../../../self-implement/seams.js';
import { seams } from '../../../self-implement/test-seams.js';
import { readGraphRunFailure } from '../../../worker/child-harness-graph.js';
import { childHarnessIncompleteSummary, withImplementAbort } from '../../../worker/fleet-child-harness.js';
import type { SimWorldScenario, SimWorldScenarioContext } from '../types.js';

const SAID = '❌ 자격 없음 · 정적 키 임대 만료 · openrouter_api_key';
const NOW = new Date('2026-12-23T06:00:00Z');
const verdict = (got: unknown, want: unknown, reason: string) => JSON.stringify(got) === JSON.stringify(want) ? { ok: true as const } : { ok: false as const, reason, diff: JSON.stringify({ got, want }) };

/** One harness run that repairs an existing pull request; `child` is what the child does before it goes down. */
async function repair(root: string, child: (cwd: string) => void, toolCalls = 0) {
  const cwd = join(root, 'checkout');
  mkdirSync(cwd, { recursive: true });
  const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=Sim', '-c', 'user.email=sim@example.invalid', ...args], { cwd });
  git('init', '-q', '-b', 'main'); git('commit', '-qm', 'base', '--allow-empty');
  git('switch', '-qc', 'the-pull-request'); writeFileSync(join(cwd, 'probe.txt'), 'pending\n'); git('add', '.'); git('commit', '-qm', 'the change to repair');
  writeFileSync(join(cwd, 'left-by-an-earlier-round.txt'), 'x\n');
  let gates = 0;
  const { implement } = defaultSeams({ ptyAvailable: () => true, spawnSync: () => { throw Error('Unexpected fallback'); },
    runHeadlessGoalLoopPty: async () => { child(cwd); return { ok: true, reachedCompletion: false, transcript: `${SAID}\n`, toolCalls, timedOut: false, exitReason: 'child-exit', exitCode: 1, ptyId: 'sim' }; } });
  const base = seams({ implement: input => implement({ ...input, cwd }) });
  const run = await runSelfImplement({ feature: 'Repair the probe', memory: false, seams: { ...base, gate: async (...a: Parameters<typeof base.gate>) => { gates++; return base.gate(...a); } } });
  return { run, gates, detail: readGraphRunFailure(effectiveInstanceRoot(), 'si-pipeline', run.graphRunId!, { implement: 'agent' }) };
}

/** The conductor reads one body end: a goal placed on pad-1 that ended with `summary`. */
export function harvest(ctx: SimWorldScenarioContext, name: string, summary: string, again = false, executionPath: 'capsule' | 'subagent' = 'capsule') {
  const dir = join(ctx.universeRoot, 'state', name), policy = loadFleetConductorPolicy();
  mkdirSync(dir, { recursive: true });
  const batch = { id: 'b', host: 'pad-1', goals: ['g'], at: NOW.toISOString(), state: 'placed', account: null, executionPath, hostClass: 'local', explored: [], goalKinds: { g: 'implement' }, versionBrain: 'openrouter' };
  writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ pregates: {}, batches: { b: batch }, goals: { g: { id: 'g', title: 'g', version: 'sim', kind: 'implement', world: 'fleet', priority: 'P0', done: '', route: 'goal', why: '',
    status: 'placed', attempts: 0, at: NOW.toISOString(), triedHosts: [], goal: 'g', batch: 'b', isolationLevel: 'L3', ...(again ? { brainGone: true } : {}) } } }));
  const ports = { mail: () => true, readBatch: () => JSON.stringify({ plan: { slots: { slots: 1 } }, envelopes: [{ id: 'g', state: 'failed', summary, measurement: { minutes: 1 } }] }) } as unknown as ConductorPorts;
  const d = { dir, now: NOW, runId: 'sim', policy, ports };
  nodeHarvest(d); nodeAutopsy(d);
  const l = readLedger({ dir }), g = l.goals.g!;
  const three = [0, 1, 2].map(i => ({ ...l.batches.b!, id: `b${i}`, finishedAt: NOW.toISOString() }));
  return { goal: `${g.status}/${g.attempts}`, class: l.batches.b!.outcomes?.[0]?.class, avoid: [g.triedHosts, g.triedBrains ?? []], bodyStaysOpen: bodyGate(three, executionPath, NOW, policy.environment) };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'DEAD-CHILD-NOT-IMPLEMENTED', title: 'A child that died before its first step implemented nothing, says why, and its goal goes once to another brain and server',
  async run(ctx) {
    const { run, gates, detail } = await repair(join(ctx.universeRoot, 'dead'), () => {});
    const end = withImplementAbort({ state: 'blocked', reason: 'terminal aborted (failed)', turns: 1, sessionId: null, reply: '' }, detail, 'g');
    const summary = childHarnessIncompleteSummary({ ...end, reply: `${end.reply}\nCAPSULE_NO_CHANGE g base=${'a'.repeat(40)}` });
    const first = harvest(ctx, 'first', summary), second = harvest(ctx, 'second', summary, true);
    ctx.recorder.event('dead-child', { detail, first, second } as never);
    return verdict({ ok: run.ok, stage: run.stage, changed: run.implementTerminalStatus?.changed, gates, saysWhy: detail?.includes(SAID), first, second: [second.goal, second.class] },
      { ok: false, stage: 'aborted', changed: false, gates: 0, saysWhy: true, first: { goal: 'verified/0', class: 'environment', avoid: [['pad-1'], ['openrouter']], bodyStaysOpen: 'open' }, second: ['card/0', 'brain'] },
      'a dead child was read as work, or its goal did not go to another brain');
  },
}, {
  id: 'DEAD-CHILD-LEFT-WORK', title: 'A child that changed a file before it died still counts as implemented',
  async run(ctx) {
    const wrote = await repair(join(ctx.universeRoot, 'wrote'), cwd => writeFileSync(join(cwd, 'probe.txt'), 'repaired\n'));
    const worked = await repair(join(ctx.universeRoot, 'worked'), () => {}, 4);
    return verdict([wrote.gates > 0, worked.gates > 0], [true, true], 'work that was there was thrown away');
  },
}];
