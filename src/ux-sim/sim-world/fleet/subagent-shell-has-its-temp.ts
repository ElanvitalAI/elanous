// Done-when: A subagent that may write code runs its everyday commands on the real sandbox of its server: a file it leaves in /tmp is there for the next command, and mktemp works.
// Done-when: A test that writes to the temp folder passes there, and a commit is made.
// Done-when: What it leaves in /tmp stays its own: neither the server nor another body sees it, and a folder somebody else made there is refused.
//
// SUBAGENT-SHELL-HAS-ITS-TEMP (12-23). S: the shell of a subagent runs in a sandbox that lets it write to its own folders only. C: every command
// had an empty /tmp of its own and the guard refused to write there, so a test log was lost or refused. The scene of the sandbox played the
// sandbox itself, so it stayed green on servers that have none. Q: does a body work there? A: the real sandbox, the real tools, one real batch.
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import type { LLMProvider, LLMStreamEvent } from '../../../llm.js';
import { tierModel } from '../../../llm/model-defaults.js';
import { liveCapsuleAgentOptions } from '../../../worker/fleet-subagent-capsule.js';
import { resolveBwrapPath } from '../../../shell-primitive/sandbox.js';
import type { SimWorldScenario } from '../types.js';
import { ownBrain } from './GOAL-ENDLESS-BODY-STOPS-PROOF.js';
import { runLadderBatch } from './capsule-isolation-ladder.js';

const MODEL = tierModel('best');

/** Runs `commands` one after another in one body and gives back what its shell answered. */
async function body(root: string, commands: readonly string[]): Promise<{ exitCode: number | null; output: string }[]> {
  const live = await liveCapsuleAgentOptions(), said: { exitCode: number | null; output: string }[] = [];
  await ownBrain(() => runLadderBatch(root, [{ id: 'shell', goal: 'Run the commands.', isolationTags: ['verb:make', 'path:src'], files: ['src'] }], () => undefined, b => {
    const options = live(b);
    let turn = 0;
    const provider: LLMProvider = { name: 'zai', defaultModel: MODEL, available: () => true, async *chat() { /* unused */ },
      async *streamChat() {
        const command = commands[turn++];
        if (command) yield { type: 'tool_call', id: `c${turn}`, name: 'Bash', args: { command } } as LLMStreamEvent;
        else yield { type: 'text', delta: 'Done.' } as LLMStreamEvent;
      } };
    return { ...options, provider, definition: { ...options.definition, model: MODEL },
      dispatchTool: async (name, args) => { const r = await options.dispatchTool!(name, args); said.push(r as typeof said[number]); return r; } };
  }));
  return said;
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SUBAGENT-SHELL-HAS-ITS-TEMP',
  title: 'A subagent runs its everyday commands in the real sandbox, with a temp folder of its own',
  async run(ctx) {
    const others = mkdtempSync('/tmp/sim-others-'), name = `sim-own-${process.pid}-${ctx.seed}`;
    try {
      if (process.platform === 'linux') assert.ok(resolveBwrapPath(), 'this server has no bubblewrap, so no subagent can run a command here');
      const [log, read, temp, made, outside, commit, tested] = await body(join(ctx.universeRoot, 'one'), [
        `echo 'three pass' > /tmp/${name}.log`, `cat /tmp/${name}.log`, 'f=$(mktemp) && echo ok > "$f" && cat "$f"',
        `mkdir -p /tmp/${name}-dir && echo ok > /tmp/${name}-dir/a && cat /tmp/${name}-dir/a`, `echo x > ${others}/file`,
        'mkdir -p src && echo ok > src/part.ts && git add src/part.ts && git -c user.name=sim -c user.email=sim@example.invalid -c commit.gpgsign=false commit -qm part && git log -1 --format=%s',
        // a test that keeps its files in the temp folder, as most of ours do
        `echo 'import { expect, test } from "bun:test"; import { mkdtempSync, writeFileSync, readFileSync } from "node:fs"; import { tmpdir } from "node:os"; import { join } from "node:path"; test("part", () => { const f = join(mkdtempSync(join(tmpdir(), "part-")), "a"); writeFileSync(f, "ok"); expect(readFileSync(f, "utf8")).toBe("ok"); });' > src/part.test.ts && ${process.execPath} test ./src/part.test.ts`]);
      ctx.recorder.event('shell', { log, read, temp, made, outside, commit, tested });
      assert.deepEqual([log, temp, made, commit, tested].map(r => r?.exitCode), [0, 0, 0, 0, 0], JSON.stringify([log, temp, made, commit, tested]));
      assert.ok(tested!.output.includes('1 pass'), tested!.output);
      assert.ok(read?.output.includes('three pass'), `the next command did not find the file: ${read?.output}`);
      assert.ok(outside!.exitCode !== 0 && outside!.output.includes('workspace-requires-child-harness') && !existsSync(join(others, 'file')), `it wrote into the folder of somebody else: ${outside!.output}`);
      if (process.platform === 'linux') {
        assert.ok(!existsSync(`/tmp/${name}.log`), 'the server has the temp file of the body');
        const [other] = await body(join(ctx.universeRoot, 'two'), [`cat /tmp/${name}.log`]);
        assert.notEqual(other?.exitCode, 0, 'another body read the temp file');
      }
      return { ok: true };
    } catch (e) { return { ok: false, reason: 'a subagent could not work in its sandbox', diff: e instanceof Error ? e.message : String(e) }; }
    finally { for (const p of [others, `/tmp/${name}.log`, `/tmp/${name}-dir`]) rmSync(p, { recursive: true, force: true }); }
  },
}];
