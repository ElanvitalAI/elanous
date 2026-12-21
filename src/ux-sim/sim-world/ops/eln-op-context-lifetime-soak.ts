import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { runCompactPipeline } from '../../../compact/pipeline.js';
import type { LLMMessage } from '../../../llm/types.js';
import { runNextSoak } from '../../next-context-soak.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ELN-OP-CONTEXT-LIFETIME-SOAK',
  title: 'Four hours of OP context retention and bounded TUI requests',
  async run(ctx) {
    const { report, diff } = await runNextSoak(ctx.universeRoot, process.env.ELANOUS_SOAK_MUTATION === '1', ctx.seed);
    ctx.recorder.event('soak.requests', report);
    if (diff) return simWorldFailure(diff);
    if (report.simulatedMinutes !== 240 || report.turns !== 48 || report.compactions !== 2
      || report.overCap !== 0 || report.maxWireChars > 400_000) {
      return simWorldFailure('Unexpected four-hour wire measurements ' + JSON.stringify(report));
    }

    // Replay the same completed exchanges through two retention policies, carrying
    // each compacted history forward. The fake summary cannot echo any old ACK.
    const transcript = readFileSync(join(ctx.universeRoot, 'sessions', report.session + '.jsonl'), 'utf8')
      .trim().split('\n').map(line => JSON.parse(line) as LLMMessage & { replyFinal?: boolean })
      .filter(row => row.role === 'user' || row.replyFinal);
    for (const preserveLastN of [2, 4]) {
      let history: LLMMessage[] = [];
      for (let hour = 1; hour <= 4; hour++) {
        history.push(...transcript.slice((hour - 1) * 24, hour * 24));
        const { messages } = await runCompactPipeline(history, {
          sessionId: report.session,
          policy: { preserveLastN, archiveDir: ctx.universeRoot },
          provider: {
            summarize: async () => ({ summary: 'OP checkpoint', sourceMessageCount: history.length - preserveLastN }),
            getContextWindow: () => 100_000,
            getAutoCompactThreshold: () => 0.5,
          },
        });
        const users = messages.filter(m => m.role === 'user');
        const acks = JSON.stringify(messages).match(/ACK-\d+!/g) ?? [];
        const last = hour * 12;
        const expected = preserveLastN === 2 ? [`ACK-${last}!`] : [`ACK-${last - 1}!`, `ACK-${last}!`];
        ctx.recorder.event('soak.retention', { hour, preserveLastN, users: users.length, acks });
        if (users.length !== last || users.some((m, i) => m.content !== `SOAK-${i === 2 ? 10 : (i + 1) * 5}!`)
          || acks.join() !== expected.join()
          || messages.filter(m => m.role === 'system').length !== 1) {
          return simWorldFailure(`Context retention mismatch at hour ${hour}, preserveLastN=${preserveLastN}`);
        }
        history = messages;
      }
    }
    return { ok: true };
  },
}];
