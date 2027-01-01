import { spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'AN-INCOMPLETE-TURN-NEVER-ENDS-WITH-ZERO',
  title: 'Agent exit safety preserves incomplete status',
  async run(ctx) {
    const state = join(ctx.universeRoot, 'state');
    mkdirSync(state, { recursive: true });
    writeFileSync(join(state, 'config.json'), JSON.stringify({
      onboarding: { completed: true }, llm: { provider: 'auto', model: '', memoryJudge: { enabled: false } },
    }));
    const agent = new URL('../../../cli/agent-cli.ts', import.meta.url).href;
    for (const [finishReason, expected, incomplete] of [['length', 1, true], ['stop', 0, false]] as const) {
      const script = `
        const { Command } = await import('commander');
        const { registerAgentCommands, setCliRunTurnForTesting } = await import(${JSON.stringify(agent)});
        setCliRunTurnForTesting(async ({ sessionId }) => {
          // Keep an outside handle alive so the real watchdog must fire.
          // source: docs/conductor/SIMKIT.md
          setInterval(() => {}, 10000);
          return { text: 'reply', provider: 'test', model: 'test', finishReason: ${JSON.stringify(finishReason)},
            meta: { id: sessionId }, usedTokens: 0, droppedMessages: 0, memoryIds: [] };
        });
        const program = new Command();
        registerAgentCommands(program);
        await program.parseAsync(['bun', 'elanous', 'agent', '--json', 'hello']);
      `;
      const result = spawnSync(process.execPath, ['-e', script], {
        env: { ...process.env, HOME: ctx.universeRoot, ELANOUS_CONFIG_DIR: state, ELANOUS_STATE_DIR: state, ELANOUS_STATE_DIR_SOURCE: 'explicit', NODE_ENV: 'test', TEST_STATE_DIR: state },
        encoding: 'utf8',
        // source: .rules/30-harness/testing-gates.md §R-TST36
        timeout: 30000,
      });
      let answer: { incomplete?: boolean } = {};
      try { answer = JSON.parse(result.stdout); } catch { /* malformed output is a failure */ }
      ctx.recorder.event('agent-exit', { finishReason, status: result.status, incomplete: answer.incomplete });
      if (result.error || result.status !== expected || answer.incomplete !== incomplete) {
        return { ok: false, reason: `${finishReason} exit mismatch`, diff: `expected exit ${expected} incomplete ${incomplete}; got ${result.status} ${answer.incomplete}: ${result.error ?? result.stderr}` };
      }
    }
    return { ok: true };
  },
}, {
  id: 'GOAL-LAND-REPAIR-64702-PROOF',
  title: 'Agent exit safety with explicit child state provenance',
  run(ctx) { return simWorldScenarios[0]!.run(ctx); },
}];
