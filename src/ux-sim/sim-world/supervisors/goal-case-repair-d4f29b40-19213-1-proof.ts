// The real capsule driver and claim judge run against a fake agent in the isolated universe.
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { AgentRegistry } from '../../../agent/registry.js';
import { createSubagentCapsuleFleetDriver } from '../../../worker/fleet-subagent-capsule.js';
import type { RunCapsuleBody } from '../../../worker/residence-hands.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-CASE-REPAIR-D4F29B40-19213-1-PROOF',
  title: 'Unaccepted access claims retain the judge explanation',
  async run(ctx) {
    try {
      const dir = join(ctx.universeRoot, 'unrecognized-access');
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, 'blocked.txt'), '$ git fetch\nfatal: Could not resolve host\n');
      const registry = new AgentRegistry(), prompts: string[] = [];
      const task = registry.register({ name: 'test', systemPrompt: '' }, 'goal');
      const say = () => { task.state = 'done'; return { task, events: (async function* () {
        yield { type: 'done' as const, text: `CHILD_HARNESS_END blocked access: Git repository write access; refusal recorded in artifacts/blocked.txt ${'x'.repeat(400)} sk-proj-abcdefghijklmnop123456789` };
      })() }; };
      registry.spawn = (() => say()) as typeof registry.spawn;
      registry.canResume = () => true;
      registry.resume = ((_id: string, text: string) => { prompts.push(text); return say(); }) as typeof registry.resume;
      let run!: RunCapsuleBody;
      createSubagentCapsuleFleetDriver(registry, () => ({ definition: { name: 'test', systemPrompt: '' }, tools: [], dispatchTool: async () => '' }), undefined, {}, {},
        ((body: RunCapsuleBody) => { run = body; return {} as never; }) as never);
      // source: 내부 문서 `SIMKIT` — the continuation is deliberately exhausted in the isolated scene.
      const result = await run({ goal: 'goal', cwd: dir, signal: new AbortController().signal, continues: 1,
        workdir: { workspace: { level: 'L0', tag: 'test' }, body: { id: 'test', artifactsDir: dir } } as never });
      assert.equal(result.state, 'blocked');
      assert.equal(result.turns, 2);
      assert.equal(prompts.length, 1);
      assert.match(prompts[0]!, /do not run it again/);
      assert.match(result.reason, /no recognized refused command.*blocked\.txt/i);
      assert.match(result.reason, /do not run it again/i);
      assert.doesNotMatch(result.reason, /the body is blocked on access|sk-proj-abcdefghijklmnop123456789/);
      return { ok: true as const };
    } catch (error) {
      return { ok: false as const, reason: 'unaccepted access claim lost its explanation', diff: String(error) };
    }
  },
}];
