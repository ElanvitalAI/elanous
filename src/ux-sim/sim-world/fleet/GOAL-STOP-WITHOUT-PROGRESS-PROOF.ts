// STOP-WITHOUT-PROGRESS — CEO 2026-12-23: a body that gets better goes on; only one that is finished, or that stands still, stops. Real:
// the continue loop of a child harness with a real git checkout, heavy make with real test processes, the subagent loop, the watchdog,
// the recovery ladder and the split plan. Only the brains and the clock limits are synthetic.
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { HeavyMake, loadHeavyMakePolicy } from '../../../agent/heavy-make.js';
import { recoverSubagent } from '../../../agent/recovery.js';
import { dispatchParentMissionCorrection } from '../../../agent-mission/mission-hand-reply.js';
import { createMissionOutStore, runMissionOutWorker } from '../../../agent-mission/mission-out.js';
import { AgentRegistry } from '../../../agent/registry.js';
import { loadWatchdogPolicy, superviseSubagent } from '../../../graph-runner/subagent-watchdog.js';
import type { LLMProvider, LLMStreamEvent } from '../../../llm.js';
import { folderMark } from '../../../worker/blocked-claim.js';
import { continueChildHarness } from '../../../worker/child-harness-continue.js';
import { loadFleetDecomposePolicy, verifyPlan } from '../../../worker/fleet-decompose.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const SCENES = ['harness', 'heavy', 'subagent', 'watchdog', 'recovery', 'split', 'corrections'] as const;
export type Scene = typeof SCENES[number];
const write = (file: string, text: string) => { mkdirSync(dirname(file), { recursive: true }); writeFileSync(file, text); };
const same = (got: unknown, want: unknown) => JSON.stringify(got) === JSON.stringify(want) ? null : JSON.stringify({ got, want });

/** Ten turns that each change the checkout end when the work is done; a body that changes nothing ends after its first turn and four more.
 *  After a change the four start again. A cap of 0 is the switch «never continue»: one turn, whatever it changed. */
async function harness(root: string) {
  const git = (cwd: string, args: string[]) => execFileSync('git', ['-C', cwd, '-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { encoding: 'utf8' });
  git(root, ['init', '-q']); write(join(root, 'a.txt'), 'start'); git(root, ['add', '.']); git(root, ['commit', '-qm', 'start']);
  const run = async (works: 'edits' | 'files' | 'commits' | null, until = Infinity, continueCap = 4) => {
    let turn = 0;
    const end = await continueChildHarness({ goal: 'g', policy: { continueCap, mostCap: Infinity, argv: ['body', '{goal}'] }, mark: () => folderMark(root, args => git(root, [...args])), run: async () => {
      turn++;
      if (works && turn <= until) write(join(root, works === 'files' ? `new-${turn}-${until}-${continueCap}.txt` : 'a.txt'), `${works} ${turn} of ${until} ${continueCap}`);
      if (works === 'commits') { git(root, ['add', '.']); git(root, ['commit', '-qm', `t${turn}`]); }
      return { out: JSON.stringify({ sessionId: 's', reply: works && turn === 10 ? 'CHILD_HARNESS_END done all' : 'still working' }), exitCode: 0 };
    } });
    return [end.state, end.turns];
  };
  return same([await run('edits'), await run('files'), await run('commits'), await run(null), await run('files', 3), await run('files', Infinity, 0)],
    [['done', 10], ['done', 10], ['done', 10], ['budget', 5], ['budget', 7], ['budget', 1]]);
}

/** Five repairs, each with another failure, reach green; the same failure ends after the policy's count. */
async function heavy(root: string) {
  const policy = { ...loadHeavyMakePolicy(), same_failures: 3 };
  for (const file of ['scripts/ratchets/always-ratchets.test.ts', 'test/rules-contract.test.ts']) write(join(root, file), "import { test } from 'bun:test'; test('rule', () => {});");
  write(join(root, 'unit.test.ts'), "import { expect, test } from 'bun:test'; import { n } from './n'; test('n', () => { expect(n).toBe(6); });");
  const run = async (works: boolean) => {
    let n = 0;
    try { await new HeavyMake({ testFiles: ['unit.test.ts'] }, root, new AbortController().signal, policy).run(async () => { n++; write(join(root, 'n.ts'), `export const n = ${works ? n : 1};`); return 'x'; }, () => {}); return ['green', n]; }
    catch (error) { return [String(error).includes('failed the same way') ? 'same' : String(error), n]; }
  };
  return same([await run(true), await run(false)], [['green', 6], ['same', 3]]);
}

/** Twelve unfinished answers with work between them do not end the body; unfinished answers without any work do. */
async function subagent() {
  const run = async (works: boolean, opts: { prompt?: string; sameReply?: boolean } = {}) => {
    let step = 0;
    const provider: LLMProvider = { name: 'fake', defaultModel: 'fake', available: () => true, async *chat() {}, async *streamChat() {
      step++;
      if (works && step % 2 === 1 && step < 25) yield { type: 'tool_call', id: `c${step}`, name: 'Edit', args: { step } } as LLMStreamEvent;
      else yield { type: 'text', delta: step >= 25 ? 'All parts are done.' : opts.sameReply ? 'I could not finish yet.' : `I could not finish part ${step} yet.` } as LLMStreamEvent;
    } };
    const { task, events } = new AgentRegistry().spawn({ definition: { name: 'implementer', systemPrompt: 'Work.', tools: ['Edit'] }, prompt: opts.prompt ?? 'Edit the parts', provider,
      tools: [{ name: 'Edit', description: 'edit', parameters: { type: 'object' } }], dispatchTool: async () => 'ok' });
    for await (const _ of events) { /* drain */ }
    return [task.toolCallCount ?? 0, /All parts are done|cap 8 spent|same reply twice — no progress/.exec(task.result ?? '')?.[0]];
  };
  return same([
    await run(true),
    await run(false),
    await run(true, { sameReply: true }),
    await run(false, { sameReply: true }),
    await run(true, { prompt: '1. Read\n2. Edit\n3. Verify', sameReply: true }),
    await run(false, { prompt: '1. Read\n2. Edit\n3. Verify', sameReply: true }),
  ], [
    [12, 'All parts are done'],
    [0, 'cap 8 spent'],
    [12, 'All parts are done'],
    [0, 'same reply twice — no progress'],
    [12, 'All parts are done'],
    [0, 'same reply twice — no progress'],
  ]);
}

/** Asking for the same state again is no loop while the answer changes, and a running command is no standstill. */
async function watchdog(root: string) {
  const policy = { ...loadWatchdogPolicy(), idle: 60, poll: 5, grace: 50 };
  const run = async (kind: 'waiting' | 'loop' | 'long') => {
    let asked = 0, attempts = 0;
    const ended = await superviseSubagent(async (_args, opts) => {
      attempts++;
      const { dispatch } = opts.buildChildToolCatalog!(root);
      for (let i = 0; i < (kind === 'long' ? 1 : 12); i++) await dispatch('Status', { job: 1 });
      return { output: 'Done' };
    }, { prompt: 'Wait for the tests' }, { cwd: root, buildChildToolCatalog: () => ({ specs: [], workingDirectory: root, dispatch: async () => {
      asked++;
      if (kind === 'long') await new Promise(resolve => setTimeout(resolve, 200)); // 출처: this scene — longer than the idle limit above
      return kind === 'waiting' ? `${Math.floor((asked - 1) / 4)} files tested` : 'ok'; // the fifth answer is the first new one
    } }) } as never, root, policy, () => 0).then(() => 'done', () => 'cut');
    return [asked, attempts, ended];
  };
  return same([await run('waiting'), await run('loop'), await run('long')], [[12, 1, 'done'], [14, 2, 'cut'], [1, 1, 'done']]);
}

/** Six different failures are six steps forward; the same one three times goes up. */
async function recovery() {
  const run = async (works: boolean) => {
    let n = 0;
    const task = { id: 't', prompt: 'p', definition: { name: 'x' }, messages: [], controller: new AbortController() } as never;
    try {
      return [await recoverSubagent(task, { provider: { name: 'synthetic' } as never }, async () => { n++; if (works && n === 7) return 'ok'; throw new Error(`tests failed: ${works ? 'abcdefg'[n] : 'same'}`); },
        { policy: { attempts: 3, backoffMs: 0, maxBackoffMs: 0, timeoutMs: 60_000, settleMs: 10, receiptChars: 1000 }, wait: async () => {} }), n];
    } catch { return ['up', n]; }
  };
  // The same through the real runner: one test command, red with fewer failures each time, and red the same way each time.
  const body = async (works: boolean) => {
    let n = 0, turn = 0;
    const provider: LLMProvider = { name: 'fake', defaultModel: 'fake', available: () => true, async *chat() {}, async *streamChat() {
      if (++turn % 2) yield { type: 'tool_call', id: `t${turn}`, name: 'Bash', args: { command: 'bun test a.test.ts' } } as LLMStreamEvent;
      else yield { type: 'text', delta: 'The tests ran.' } as LLMStreamEvent;
    } };
    const { events, task } = new AgentRegistry().spawn({ definition: { name: 'implementer', systemPrompt: 'Work.', tools: ['Bash'] }, prompt: 'Make the tests pass', provider,
      recovery: { policy: { attempts: 3, backoffMs: 0, maxBackoffMs: 0, timeoutMs: 60_000, settleMs: 10, receiptChars: 1000 }, wait: async () => {} },
      tools: [{ name: 'Bash', description: 'run', parameters: { type: 'object' } }],
      dispatchTool: async () => { n++; return works && n === 7 ? { exitCode: 0, output: '0 fail' } : { exitCode: 1, output: `${works ? 7 - n : 5} fail [${n}.0ms]` }; } });
    for await (const _ of events) { /* drain */ }
    return [task.state, n];
  };
  return same([await run(true), await run(false), await body(true), await body(false)], [['ok', 7], ['up', 3], ['done', 7], ['error', 3]]);
}

/** A piece that needs five files is one piece. */
async function split() {
  const piece = (id: string, files: string[]) => ({ id, title: id, files, doneWhen: 'it works', dependsOn: [], sim: `eln sim new fleet/${id}` });
  return same(verifyPlan({ subcells: [piece('P-1', ['a.ts', 'b.ts', 'c.ts', 'd.ts', 'e.ts']), piece('P-2', ['f.ts'])] } as never, loadFleetDecomposePolicy()).reasons, []);
}

/** A parent that corrects a running mission five times is heard five times. */
async function corrections(root: string) {
  const store = createMissionOutStore(root), outputPath = join(root, 'out.tmp'), heard: string[] = [];
  const { missionId } = store.create({ agent: 'codex', prompt: 'work', cwd: root, outputPath, targetOutputPath: join(root, 'out.md') });
  await runMissionOutWorker(root, missionId, async (_record, prompt) => {
    heard.push(/correction-\d/.exec(prompt)?.[0] ?? 'start');
    if (heard.length <= 5) await dispatchParentMissionCorrection({ stateRoot: root, missionId, text: `correction-${heard.length}`, scope: 'a.ts', stop: true, priority: 'P0' }, { store });
    writeFileSync(outputPath, 'answer');
    return { code: 0 };
  });
  return same([heard, store.read(missionId)?.status], [['start', 'correction-1', 'correction-2', 'correction-3', 'correction-4', 'correction-5'], 'completed']);
}

export const redOf = (scene: Scene, root: string): Promise<string | null> => ({ harness, heavy, subagent, watchdog, recovery, split, corrections })[scene](root);

export const simWorldScenarios: readonly SimWorldScenario[] = SCENES.map((scene, i) => ({
  id: `GOAL-STOP-WITHOUT-PROGRESS-PROOF${i ? `-${scene.toUpperCase()}` : ''}`,
  title: `Work that moves goes on, work that stands still stops: ${scene}`,
  async run(ctx) { const root = join(ctx.universeRoot, scene); mkdirSync(root, { recursive: true }); const red = await redOf(scene, root); return red ? simWorldFailure(red) : { ok: true }; },
}));
