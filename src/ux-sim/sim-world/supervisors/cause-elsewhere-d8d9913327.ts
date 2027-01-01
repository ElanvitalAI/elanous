// CAUSE-ELSEWHERE-D8D9913327 — preload-isolation clears inherited ELANOUS_SUBAGENT_DEPTH
// Drives the real `bun test` + `test/preload-isolation.ts` + `dispatchAgent` path inside ctx.universeRoot.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'CAUSE-ELSEWHERE-D8D9913327',
    title: 'preload-isolation clears inherited ELANOUS_SUBAGENT_DEPTH',
    async run(ctx) {
      const repo = resolve(import.meta.dir, '../../../..');
      const universeState = join(ctx.universeRoot, 'state');
      mkdirSync(universeState, { recursive: true });
      const fixturePath = join(ctx.universeRoot, 'agent-depth-isolation.test.ts');
      const agentPath = join(repo, 'src/skills/tools/agent.ts');
      const fixture = [
        "import { expect, test } from 'bun:test';",
        `import { dispatchAgent } from ${JSON.stringify(agentPath)};`,
        "const fakeProvider = {",
        "  name: 'fake-sim-provider',",
        "  defaultModel: 'fake-sim-model',",
        "  available: () => true,",
        "  async *streamChat() { yield { type: 'text' as const, delta: 'ordinary-launch-ok' }; },",
        "  async *chat() {},",
        "};",
        "test('preload clears inherited ELANOUS_SUBAGENT_DEPTH and preserves other isolation invariants', async () => {",
        "  expect(process.env.ELANOUS_SUBAGENT_DEPTH).toBeUndefined();",
        "  expect(process.env.ELANOUS_CAPSULE_PROD_DISPATCH).toBeUndefined();",
        `  expect(process.env.ELANOUS_STATE_DIR).toBe(${JSON.stringify(universeState)});`,
        "  expect(process.env.ELANOUS_STATE_DIR_SOURCE).toBe('explicit');",
        "  const ordinary = await dispatchAgent(",
        "    { description: 'ordinary launch', prompt: 'run ordinary task' },",
        "    { provider: fakeProvider as any, awaitResult: true, parentSessionId: 'sim-d8d9913327', resolveAgentDef: () => ({ name: 'general-purpose', systemPrompt: 'test', tools: [] }) },",
        "  );",
        "  expect(ordinary.output).toContain('ordinary-launch-ok');",
        "  expect(ordinary.output).not.toContain('NOT SPAWNED');",
        "  process.env.ELANOUS_SUBAGENT_DEPTH = '1';",
        "  try {",
        "    const nested = await dispatchAgent(",
        "      { description: 'explicit nested launch', prompt: 'should be refused' },",
        "      { provider: fakeProvider as any, awaitResult: true, parentSessionId: 'sim-d8d9913327-nested', resolveAgentDef: () => ({ name: 'general-purpose', systemPrompt: 'test', tools: [] }) },",
        "    );",
        "    expect(nested.output).toContain('NOT SPAWNED — nested fan-out refused');",
        "  } finally {",
        "    delete process.env.ELANOUS_SUBAGENT_DEPTH;",
        "  }",
        "});",
      ].join('\n');
      writeFileSync(fixturePath, fixture);

      const childEnv: NodeJS.ProcessEnv = {
        ...process.env,
        ELANOUS_SUBAGENT_DEPTH: '1',
        ELANOUS_CAPSULE_PROD_DISPATCH: '1',
        ELANOUS_STATE_DIR: universeState,
        ELANOUS_STATE_DIR_SOURCE: 'explicit',
      };
      delete childEnv.ELANOUS_RUN_ID;

      const result = spawnSync(process.execPath, ['test', fixturePath], {
        cwd: repo,
        encoding: 'utf8',
        env: childEnv,
      });
      const output = `${result.stdout ?? ''}\n${result.stderr ?? ''}`;
      assert.equal(result.status, 0, `bun test failed with inherited ELANOUS_SUBAGENT_DEPTH=1:\n${output}`);
      assert.ok(output.includes('1 pass'), `expected 1 pass in bun test output:\n${output}`);

      ctx.recorder.event('preload-subagent-depth-cleared', {
        exitCode: result.status,
        fixturePath,
      });
      return { ok: true };
    },
  },
  {
    id: 'GOAL-LAND-REPAIR-64785-PROOF',
    title: 'Child state provenance and inherited agent depth isolation',
    async run(ctx) {
      const check = spawnSync(process.execPath, ['test', 'src/instance/state-dir-provenance-ratchet.test.ts'], {
        cwd: resolve(import.meta.dir, '../../../..'), encoding: 'utf8',
      });
      const output = `${check.stdout ?? ''}\n${check.stderr ?? ''}`;
      if (check.status !== 0 || !output.includes('6 pass') || !output.includes('0 fail')) {
        return { ok: false, diff: `State provenance ratchet failed: ${check.error?.message ?? output}` };
      }
      return simWorldScenarios[0]!.run(ctx);
    },
  },
];
