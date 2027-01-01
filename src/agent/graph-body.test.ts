// SUBAGENT-GRAPH-BODY — a structured subagent task runs as the body graph (work → route decision → verify) through the real
// graph runner; a plain question keeps the tool loop. Stub steps stand in for the subagent's LLM; routes and texts are literals.
import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chooseSubagentBody, countStepLines, declaredOutputs, loadSubagentGraphBodyPolicy, parseSubagentGraphBodyPolicy,
  runSubagentGraphBody, SubagentGraphBodyNotStarted, type SubagentGraphBodyDeps } from './graph-body.js';

const roots: string[] = [];
afterEach(() => { for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true }); });

const policy = loadSubagentGraphBodyPolicy().policy!;
const MARKERS = ['outputs:', 'done when:'];

/** A fake subagent: each step returns the next scripted answer; «tools» counts a tool call per step unless told otherwise. */
function fake(answers: readonly string[], opts: { cap?: number; toolsPerStep?: number } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'subagent-graph-body-'));
  roots.push(root);
  const users: string[] = [];
  let i = 0; let tools = 0;
  const deps: SubagentGraphBodyDeps = {
    taskId: 'task-1', agent: 'general-purpose', root,
    async runOnce() { tools += opts.toolsPerStep ?? 1; return answers[Math.min(i++, answers.length - 1)]!; },
    pushUser(text) { users.push(text); },
    toolCount: () => tools,
    classify: (text, delta) => (delta === 0 && text.startsWith('I will') ? 'preface' : text.startsWith('PROGRESS') ? 'incomplete' : text.startsWith('BLOCKED') ? 'abnormal' : 'done'),
    continuePrompt: 'CONTINUE', prefacePrompt: 'DO IT NOW',
    continueCap: opts.cap ?? 8, // 출처: #42281 worker-capability.yaml subagent.continue_inside_cap
    incompleteLine: (reason, n) => `[subagent incomplete · reason: ${reason} · continued ${n}x]`,
  };
  return { deps, users, steps: () => i };
}

describe('which body', () => {
  test('numbered steps or declared outputs → graph · a plain question → loop', () => {
    expect(chooseSubagentBody('1. read the file\n2. fix the bug\n3. run the test', policy)).toMatchObject({ body: 'graph', steps: 3 });
    expect(chooseSubagentBody('Fix the flaky test.\nOutputs: PR link, test log', policy)).toMatchObject({ body: 'graph', outputs: ['PR link', 'test log'] });
    expect(chooseSubagentBody('What does src/agent/runner.ts export?', policy)).toMatchObject({ body: 'loop' });
    expect(chooseSubagentBody('1. a\n2. b', policy).body).toBe('loop');
    expect(chooseSubagentBody('1. a\n2. b\n3. c', { ...policy, enabled: false }).body).toBe('loop');
    expect(chooseSubagentBody('1. a\n2. b\n3. c', null)).toMatchObject({ body: 'loop', reason: 'policy unreadable' });
  });

  test('step lines and declared outputs are read from the task text', () => {
    expect(countStepLines('1. a\n2) b\n- [ ] c\n- [x] d\n- plain bullet\n10. e')).toBe(5);
    expect(declaredOutputs('Do it.\nDone when:\n- report.md\n- `summary.json`\n\nOutputs: a, b', MARKERS)).toEqual(['report.md', 'summary.json', 'a', 'b']);
  });

  test('a completion condition is not an output the answer must repeat, a name under it still is', () => {
    const read = (text: string) => declaredOutputs(text, MARKERS, ['done when:']);
    expect(read('Done when: a finished goal reports its memory, and names the source.')).toEqual([]);
    expect(read('Done when:\n- the gate is green\n- report.md')).toEqual(['report.md']);
    expect(read('Done when: a.md, b.md\nOutputs: test log')).toEqual(['a.md', 'b.md', 'test log']);
  });

  test('the policy loader lists every missing key', () => {
    expect(parseSubagentGraphBodyPolicy('enabled: yes\n').errors).toEqual([
      'enabled: true | false is required', 'template: a repo-relative graph path is required', 'min_step_lines: a positive integer is required',
      'output_markers: a list of line markers is required', 'condition_markers: a list of line markers is required', 'max_reworks: an integer ≥ 0 is required',
      'code_template: a repo-relative graph path is required', 'edit_tools: a list of tool names is required', 'idle_ms: a positive integer is required', 'tool_ms: a positive integer is required', 'stop_grace_ms: a positive integer is required',
    ]);
  });
});

describe('the body graph runs through runGraph', () => {
  const STRUCTURED = '1. read\n2. change\n3. test';

  test('an interim report continues inside, then the final answer is verified and returned', async () => {
    const f = fake(['PROGRESS: read the file', 'Final: changed and tested']);
    const r = await runSubagentGraphBody(STRUCTURED, chooseSubagentBody(STRUCTURED, policy), policy, f.deps);
    expect(r.status).toBe('done');
    expect(r.path).toEqual(['work', 'route', 'work', 'route', 'verify', 'done']);
    expect(r.text).toBe('Final: changed and tested');
    expect(f.users).toEqual(['CONTINUE']);
    expect(typeof r.runId).toBe('string');
  });

  test('a missing declared output sends the work back once (rework), then passes', async () => {
    const task = 'Fix it.\nOutputs: test log';
    const f = fake(['Done, fixed.', 'Done, fixed. test log: 12 pass']);
    const r = await runSubagentGraphBody(task, chooseSubagentBody(task, policy), policy, f.deps);
    expect(r.path).toEqual(['work', 'route', 'verify', 'work', 'route', 'verify', 'done']);
    expect(f.users).toEqual(['Your answer is missing declared outputs: test log. Produce them now, then give the final answer.']);
    expect(r.text).toBe('Done, fixed. test log: 12 pass');
  });

  test('a preface without tool calls gets «do it now» · the same reply twice stops with an incomplete line', async () => {
    const f = fake(['I will look at it', 'PROGRESS a', 'PROGRESS a'], { toolsPerStep: 0 });
    const r = await runSubagentGraphBody(STRUCTURED, chooseSubagentBody(STRUCTURED, policy), policy, f.deps);
    expect(f.users).toEqual(['DO IT NOW', 'CONTINUE']);
    expect(r.terminal).toBe('stopped');
    expect(r.path.slice(-2)).toEqual(['stopped', 'done']);
    expect(r.text).toBe('[subagent incomplete · reason: same reply twice — no progress · continued 2x]\nPROGRESS a');
  });

  test('answers with work between them do not use up the continue cap', async () => {
    const f = fake(['PROGRESS 1', 'PROGRESS 2', 'PROGRESS 3', 'PROGRESS 4', 'All done.'], { cap: 2, toolsPerStep: 1 }); // 출처: this test, a cap below the number of answers
    const r = await runSubagentGraphBody(STRUCTURED, chooseSubagentBody(STRUCTURED, policy), policy, f.deps);
    expect(f.steps()).toBe(5);
    expect(r.text).toContain('All done.');
  });

  test('the same incomplete reply with tool calls between steps continues to completion', async () => {
    const f = fake(['PROGRESS', 'PROGRESS', 'PROGRESS', 'All done.'], { cap: 2, toolsPerStep: 1 });
    const r = await runSubagentGraphBody(STRUCTURED, chooseSubagentBody(STRUCTURED, policy), policy, f.deps);
    expect(f.steps()).toBe(4);
    expect(r.status).toBe('done');
    expect(r.terminal).toBe('done');
    expect(r.text).toBe('All done.');
  });

  test('the continue cap stops a body that answers without working, and says so', async () => {
    const f = fake(['PROGRESS 1', 'PROGRESS 2', 'PROGRESS 3', 'PROGRESS 4'], { cap: 2, toolsPerStep: 0 }); // 출처: #42281 literal small cap for the test
    const r = await runSubagentGraphBody(STRUCTURED, chooseSubagentBody(STRUCTURED, policy), policy, f.deps);
    expect(f.steps()).toBe(3);
    expect(r.terminal).toBe('stopped');
    expect(r.path.slice(-2)).toEqual(['stopped', 'done']);
    expect(r.text).toBe('[subagent incomplete · reason: continue cap 2 spent · continued 2x]\nPROGRESS 3');
  });

  test('a blocked answer finishes as is (no verify, no incomplete line)', async () => {
    const f = fake(['BLOCKED: needs a person to approve']);
    const r = await runSubagentGraphBody(STRUCTURED, chooseSubagentBody(STRUCTURED, policy), policy, f.deps);
    expect(r.path).toEqual(['work', 'route', 'done']);
    expect(r.text).toBe('BLOCKED: needs a person to approve');
  });

  test('a ledger failure before the first node is surfaced and does not start the fallback loop', async () => {
    const f = fake(['unreachable']);
    f.deps.runGraph = async () => { throw new Error('graph event ledger is unwritable'); };
    await expect(runSubagentGraphBody(STRUCTURED, chooseSubagentBody(STRUCTURED, policy), policy, f.deps))
      .resolves.toMatchObject({ status: 'error', text: expect.stringContaining('graph event ledger is unwritable') });
    expect(f.steps()).toBe(0);
  });

  test('a graph that cannot start throws NotStarted (the caller runs the tool loop; nothing ran)', async () => {
    const f = fake(['x']);
    const missing = { ...policy, template: join(tmpdir(), 'no-such-subagent-body.yaml') };
    await expect(runSubagentGraphBody(STRUCTURED, chooseSubagentBody(STRUCTURED, policy), missing, f.deps)).rejects.toBeInstanceOf(SubagentGraphBodyNotStarted);
    expect(f.steps()).toBe(0);
  });
});
