// CHILD-GETS-THE-WHOLE-CONTEXT (12-23): nothing a parent hands to a body is cut. A goal its brain has room for arrives whole; a longer one
// stands whole in a file of the body, and the brain is told to read it. Real: the batch entry, the capsule driver, the tools. Synthetic: the brain.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { LLMProvider, LLMStreamEvent } from '../../../llm.js';
import { tierModel } from '../../../llm/model-defaults.js';
import { WorkerRegistryStore } from '../../../nexus/worker-registry/store.js';
import { createWorkerFleet } from '../../../worker/fleet.js';
import { loadFleetBatchPolicy, runFleetBatch, type BatchEnvelope } from '../../../worker/fleet-batch.js';
import { createChildHarnessFleetDriver, realChildHarnessHost } from '../../../worker/fleet-child-harness.js';
import { currentElanWorkdirFacts, loadElanWorkdirPolicy, resolveElanWorkdirContract } from '../../../worker/workdir-contract.js';
import { liveCapsuleAgentOptions } from '../../../worker/fleet-subagent-capsule.js';
import { fitGoal } from '../../../worker/fit-goal.js';
import type { SimWorldScenario } from '../types.js';
import { ownBrain } from './GOAL-ENDLESS-BODY-STOPS-PROOF.js';
import { runLadderBatch } from './capsule-isolation-ladder.js';

const MODEL = tierModel('best'), LAST = 'the last line: 판을 끝까지 읽었다', MIDDLE = 'the middle line: 가운데 조건';
const goalOf = (lines: number): string => ['Work on it.', ...Array.from({ length: lines }, (_, i) => i === lines >> 1 ? MIDDLE : `line ${i} of the context`), LAST].join('\n');

/** What a body's brain is given for `goal`, and what its own shell finds in the file the goal names (null = it names none). */
async function body(root: string, goal: string): Promise<{ given: string; found: string | null }> {
  const live = await liveCapsuleAgentOptions();
  let given = '', found: string | null = null;
  await ownBrain(() => runLadderBatch(root, [{ id: 'long', goal, isolationTags: ['verb:make', 'path:src'], files: ['src'] }], () => undefined, b => {
    const options = live(b);
    let turn = 0;
    const provider: LLMProvider = { name: 'zai', defaultModel: MODEL, available: () => true, async *chat() { /* unused */ },
      async *streamChat(messages) {
        const text = JSON.stringify(messages);
        if (turn++ === 0) given = messages.map(m => typeof m.content === 'string' ? m.content : m.content.map(c => 'text' in c ? c.text : '').join('\n')).join('\n');
        const file = /All of it is in (\S+)\. Read that file/.exec(given)?.[1];
        if (turn === 1 && file) { yield { type: 'tool_call', id: 'read', name: 'Bash', args: { command: `grep -n 'middle line' ${file}; tail -n 1 ${file}` } } as LLMStreamEvent; return; }
        if (turn === 2 && file) found = text;
        yield { type: 'text', delta: 'Done.' } as LLMStreamEvent;
      } };
    return { ...options, provider, definition: { ...options.definition, model: MODEL } };
  }));
  return { given, found };
}

/** One real child harness process with the arguments the driver made. It prints `print`; `args` = the arguments it was started with. */
export async function childHarness(root: string, goal: string, print: { out?: string; err?: string }, params: Record<string, unknown>): Promise<{ envelope: BatchEnvelope; args: string[]; goalFile: string | null }> {
  const repo = join(root, 'repo'), seen = join(root, 'args.json'), store = new WorkerRegistryStore(':memory:');
  mkdirSync(repo, { recursive: true });
  const git = (cwd: string, args: readonly string[]) => execFileSync('git', ['-C', cwd, '-c', 'user.name=sim', '-c', 'user.email=sim@example.invalid', '-c', 'commit.gpgsign=false', ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  git(repo, ['init', '-q', '-b', 'main']); writeFileSync(join(repo, 'part.ts'), ''); git(repo, ['add', '.']); git(repo, ['commit', '-qm', 'base']); git(repo, ['update-ref', 'refs/remotes/origin/main', 'HEAD']);
  let scratch = '';
  const driver = createChildHarnessFleetDriver({ ...realChildHarnessHost, git, rssBytes: () => null, prExists: () => false, start: (argv, cwd, env) => {
    scratch = env.TMPDIR ?? '';
    const code = `await Bun.write(${JSON.stringify(seen)}, JSON.stringify(process.argv.slice(1))); console.error(${JSON.stringify(print.err ?? '')}); console.log(${JSON.stringify(print.out ?? '')});`;
    return spawn(process.execPath, ['-e', code, ...argv], { cwd, stdio: ['ignore', 'pipe', 'pipe'] });
  } }, { afterDone: null, rulesGatePolicy: null, shipToHqPolicy: null, salvagePushPolicy: null,
    env: { ...process.env, ELANOUS_UNIVERSE_HEAD_SHA: undefined, ELANOUS_UNIVERSE_PATCH_HASH: undefined } });
  const workdir = resolveElanWorkdirContract({ ...currentElanWorkdirFacts({ run: 'child', repo }), universe: 'sim', stateRoot: join(root, 'state'), configDir: join(root, 'config'), prodRoot: join(root, 'prod'), stateDirSource: 'sim' }, loadElanWorkdirPolicy());
  try {
    const r = await runFleetBatch({ goals: [{ id: 'child', goal, isolationTags: ['verb:make'] }], kind: 'child-harness', params: { repo, workdir, ...params }, owner: 'sim', fleet: createWorkerFleet({ store, drivers: [driver] }),
      host: { hostname: 'synthetic', totalRamMb: 16384, freeRamMb: 16384, cpus: 8 }, policy: { ...loadFleetBatchPolicy(), refuseLocalOnHq: false }, sleep: () => Bun.sleep(1) });
    let args: string[] = [], goalFile: string | null = null;
    try { args = JSON.parse(readFileSync(seen, 'utf8')) as string[]; } catch { /* it never started */ }
    try { goalFile = readFileSync(join(scratch, 'goal-whole.md'), 'utf8'); } catch {
      // it had room; a graph that writes code is given its goal as a file
      const at = args.indexOf('--feature-file'); if (at >= 0) goalFile = readFileSync(args[at + 1]!, 'utf8');
    }
    return { envelope: r.envelopes[0]!, args, goalFile };
  } finally { store.close(); }
}
/** What a real child harness hands to HQ after it failed with several lines to say. */
export const FOUND = 'FIRST: the reader opens the wrong file\nSECOND: src/a.ts line 12 is the cause\nthe test is still red';
export const failedChild = async (root: string, graph: boolean, detail = FOUND, reply = `${FOUND}\nCHILD_HARNESS_END blocked a person decides`, stage = 'parked'): Promise<BatchEnvelope> => (await childHarness(root, 'Repair it.',
  { out: JSON.stringify(graph ? { runId: 'r', stage, ok: false, detail } : { sessionId: 's', reply }) }, graph ? { deliverable: 'code' } : { runtime: 'eln' })).envelope;

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CHILD-GETS-THE-WHOLE-CONTEXT',
  title: 'A body sees the last line of a long context: whole in its prompt, or in a file it reads',
  async run(ctx) {
    try {
      const short = await body(`${ctx.universeRoot}/short`, goalOf(600)), long = await body(`${ctx.universeRoot}/long`, goalOf(9_000));
      ctx.recorder.event('context', { short: short.given.length, long: long.given.length, read: long.found !== null });
      assert.ok(short.given.includes(goalOf(600)) && short.found === null, 'a goal with room for it did not arrive whole');
      assert.ok(!long.given.includes(MIDDLE), 'the long goal filled the brain');
      assert.ok(long.given.includes(LAST), 'the end of the long goal was dropped from the prompt');
      assert.ok(long.found?.includes(MIDDLE) && long.found.includes(LAST), `the file does not hold the whole goal: ${long.found?.slice(-400)}`);
      // The same text fits a brain with a larger window.
      const middle = goalOf(2_500);
      assert.equal(fitGoal(middle, MODEL, ctx.universeRoot), middle);
      assert.notEqual(fitGoal(middle, undefined, ctx.universeRoot), middle);
      // What a server counts is the argument, not the text: quotes double in it, and the words around the parts are in it too. The driver's
      // own arguments start a real process, for a body that takes its goal as text and for one that takes it inside JSON.
      const quoted = Array.from({ length: 6_000 }, (_, i) => `line ${i} "a\\b" "c" "d"`).join('\n');
      for (const [name, params] of [['agent', { runtime: 'eln', model: MODEL }], ['graph', { deliverable: 'document', model: MODEL }]] as const) {
        const r = await childHarness(join(ctx.universeRoot, name), `${quoted}\n${LAST}`, { out: '{}' }, params), most = Math.max(0, ...r.args.map(a => Buffer.byteLength(a)));
        ctx.recorder.event('argument', { name, most, whole: r.goalFile?.length });
        assert.ok(most > 20_000 && most <= 110_000, `${name}: the largest argument has ${most} bytes · ${r.envelope.summary.slice(0, 300)}`);
        assert.ok(r.goalFile?.includes(quoted) && r.goalFile.includes(LAST), `${name}: the file does not hold the whole goal`);
      }
      // The last line of the error output arrives whole, however long.
      const long1 = `error: START ${'x'.repeat(6_000)} END`, died = (await childHarness(join(ctx.universeRoot, 'died'), 'Repair it.', { err: `warming up\n${long1}\n` }, { deliverable: 'code' })).envelope.summary;
      assert.ok(died.includes(`last error line: ${long1}`) && !died.includes('warming up'), `the last error line was cut: ${died.slice(0, 200)}`);
      return { ok: true };
    } catch (e) { return { ok: false, reason: 'a body lost part of its context', diff: e instanceof Error ? e.message : String(e) }; }
  },
}];
