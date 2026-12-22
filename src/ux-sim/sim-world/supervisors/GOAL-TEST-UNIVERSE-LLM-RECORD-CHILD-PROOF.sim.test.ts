import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createSimWorldLlm, testFakeLlmProvider } from '../../fake-llm.js';
import type { SimWorldScenarioContext } from '../types.js';
import { budget, simWorldScenarios } from './GOAL-TEST-UNIVERSE-LLM-RECORD-CHILD-PROOF.js';

for (const scenario of simWorldScenarios) {
  test(scenario.title, async () => {
    const universeRoot = mkdtempSync(join(tmpdir(), 'brain-child-'));
    try {
      const context = { universeRoot, recorder: { event() {} } } as unknown as SimWorldScenarioContext;
      expect(await scenario.run(context)).toEqual({ ok: true });
    } finally { rmSync(universeRoot, { recursive: true, force: true }); }
  }, 30_000);
}

test('a fresh process sees the parent debit and its own debit is visible to the parent', async () => {
  const root = mkdtempSync(join(tmpdir(), 'brain-process-'));
  try {
    const config = { mode: 'real' as const, outboundAllowlist: ['llm'], budget };
    const recordingFile = join(root, 'llm-cassette.json');
    const parent = createSimWorldLlm(config, { recordingFile, sharedCredentialProvider: {
      ...testFakeLlmProvider, name: 'fixture-parent', available: () => true,
      async *streamChat() { yield { type: 'text', delta: 'parent' }; },
    } });
    await Array.fromAsync(parent.forNode('first').chat([]));
    const script = `
      import { createSimWorldLlm, testFakeLlmProvider } from ${JSON.stringify(join(import.meta.dir, '../../fake-llm.ts'))};
      const router = createSimWorldLlm({ mode: 'real', outboundAllowlist: ['llm'], budget: ${JSON.stringify({ ...config.budget, maxCalls: config.budget.maxCalls + 1 })} },
        { recordingFile: process.env.HOME + '/llm-cassette.json', sharedCredentialProvider: {
          ...testFakeLlmProvider, name: 'fixture-child', available: () => true,
          async *streamChat() { yield { type: 'text', delta: 'child' }; },
        } });
      const before = router.budgetSnapshot();
      const reply = await Array.fromAsync(router.forNode('second').chat([]));
      console.log(JSON.stringify([process.env.HOME, before.calls, before.maxCalls, reply]));
    `;
    const child = Bun.spawn([process.execPath, '-e', script], {
      env: { ...parent.childEnvironment(), TMPDIR: tmpdir() }, stdout: 'pipe', stderr: 'pipe',
    });
    const output = await new Response(child.stdout).text();
    expect(await child.exited, await new Response(child.stderr).text()).toBe(0);
    expect(JSON.parse(output)).toEqual([root, 1, 2, ['child']]);
    await expect(Array.fromAsync(parent.forNode('third').chat([]))).rejects.toThrow('call budget exceeded');
    const replay = createSimWorldLlm({ mode: 'replay' }, { recordingFile });
    expect(await Array.fromAsync(replay.forNode('second').chat([]))).toEqual(['child']);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
