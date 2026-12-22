// Synthetic child terminal events at the production body handler and watchdog door.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fakeEnv } from '../../simkit/fake-env.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const cases = [
  ['GOAL-WATCHDOG-PRESERVE-CHILD-OUTCOME-PROOF', 'failed'],
  ['WATCHDOG-CHILD-DENIED', 'denied'],
  ['WATCHDOG-CHILD-DONE', 'done'],
  ['WATCHDOG-RESTART-CHILD-DONE', 'restart'],
  ['WATCHDOG-RESTART-CHILD-FAILED', 'restart-failed'],
] as const;

async function exercise(root: string, edge: string) {
  const { createBodyHandler, graphSubagentDoor } = await import('../../../graph-runner/body-handler.js');
  const { loadWatchdogPolicy } = await import('../../../graph-runner/subagent-watchdog.js');
  const work = join(root, 'work'); mkdirSync(work, { recursive: true });
  // Existing input is not a deliverable. Repeated reads trigger the real recovery ladder.
  writeFileSync(join(work, 'input.txt'), 'input');
  const restarts = edge.startsWith('restart');
  let attempts = 0;
  const denial = 'MCP grant denied: fixture.inspect';
  const failed = edge === 'failed' || edge === 'denied' || edge === 'restart-failed';
  const provider = { name: 'fake', defaultModel: 'fake', available: () => false, async *chat() {} };
  const door = graphSubagentDoor(async (args, opts) => {
    attempts++;
    if (restarts && attempts === 1) {
      const tools = opts.buildChildToolCatalog!(work);
      // Policy repeat threshold followed by nudge, compact, restart and abort observation.
      for (let i = 0; i < loadWatchdogPolicy().repeats + 3; i++) await tools.dispatch('Read', { file_path: 'input.txt' });
      throw new Error('Watchdog did not restart');
    }
    if (restarts) assert(String(args.prompt).includes('Resume from checkpoint:'));
    if (edge === 'denied') throw new Error(denial);
    if (!failed) writeFileSync(join(work, 'answer.txt'), 'Completed child deliverable');
    // The parity regression: text says Finished, but the failed tool produced no deliverable.
    return { output: 'Finished.' };
  }, provider, {}, () => 1);
  const result = await createBodyHandler({ doors: { subagent: door }, installed: () => true })({
    graphId: cases[0][0], runId: edge, nodeId: edge, outputs: {},
    input: { body: 'subagent', goal: 'Produce the child deliverable.', workdir: work },
    nodeInput: { allow_fallback: false }, signal: new AbortController().signal,
  });
  assert.equal(result.outcome, failed ? 'failed' : 'done');
  const receipt = result.result as { ok: boolean; artifacts: string[]; handoff: string | null; text: string };
  assert.equal(receipt.ok, !failed);
  assert(!receipt.artifacts.some(path => path.includes('watchdog-')), 'Supervisor artifacts became deliverables');
  if (failed) {
    assert.equal(receipt.handoff, null);
    assert.deepEqual(receipt.artifacts, []);
    if (edge === 'denied') assert.equal(receipt.text, denial);
    else assert(JSON.stringify(result.evidence).includes('empty result: the body wrote no file to hand over'));
  } else {
    assert(receipt.handoff);
    assert(receipt.artifacts.includes('answer.txt'));
    assert(!readFileSync(receipt.handoff, 'utf8').includes('watchdog-'));
  }
  const evidence = result.evidence as { diagnostics: string[] };
  const dir = evidence.diagnostics[0]!;
  const kpi = JSON.parse(readFileSync(join(dir, 'watchdog-kpi.json'), 'utf8'));
  assert.equal(attempts, restarts ? 2 : 1);
  assert.equal(kpi.restarts, restarts ? 1 : 0);
  if (restarts) {
    const rows = readFileSync(join(dir, 'watchdog.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
    assert.deepEqual(rows.map(row => row.action), ['nudge', 'compact', 'restart']);
  }
  return { outcome: result.outcome, receipt, kpi };
}
if (import.meta.main) {
  try { console.log(JSON.stringify(await exercise(process.argv[2]!, process.argv[3]!))); }
  catch (error) { console.error(error); process.exitCode = 1; }
}
export const simWorldScenarios: readonly SimWorldScenario[] = cases.map(([id, edge]) => ({
  id, title: `Watchdog preserves child outcome: ${edge}`, async run(ctx) {
    try {
      const output = execFileSync(process.execPath, [import.meta.path, ctx.universeRoot, edge], {
        encoding: 'utf8', env: fakeEnv({ PATH: process.env.PATH, HOME: ctx.universeRoot, TMPDIR: ctx.universeRoot,
          ELANOUS_STATE_DIR: join(ctx.universeRoot, 'state'), ELANOUS_STATE_DIR_SOURCE: 'explicit' }),
      });
      ctx.recorder.event('child-outcome', JSON.parse(output.trim().split('\n').at(-1)!));
      return { ok: true };
    } catch (error) { return simWorldFailure(String(error), 'Expected child outcome without supervisor deliverables'); }
  },
}));
