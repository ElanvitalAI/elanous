// Pin the existing scene's observable checks before extending the parent scene.
import { simWorldScenarios as parent } from './chat-one-rule-book.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ELAN-ASK-RUN-A36CDE7F-4DF4-43CB-A327-4AB67D2A9D12-C2',
  title: 'The existing rule-book checks still pass',
  async run(ctx) {
    const checks: unknown[] = [];
    const recorder = { ...ctx.recorder, event(kind: string, data?: Readonly<Record<string, unknown>>) {
      ctx.recorder.event(kind, data);
      if (kind === 'desktop.check') checks.push({ name: data?.name, actual: data?.actual });
    } };
    const outcome = await parent[0]!.run({ ...ctx, recorder });
    if (!outcome.ok) return outcome;
    const expected = [
      { name: 'Two edits survive across the real chat and CLI turn paths', actual: {
        chatEditInTerminal: true, terminalEditInChat: true, bothInChat: true, bothInTerminal: true,
      } },
      { name: 'Both instruction names reconcile through one source', actual: {
        filesKeepTheirOwnWords: true, allEditsInChat: true, claudeEditInChat: true, claudeEditInTerminal: true,
      } },
    ];
    if (JSON.stringify(checks) !== JSON.stringify(expected)) {
      return simWorldFailure(`checks: ${JSON.stringify(checks)}; expected: ${JSON.stringify(expected)}`);
    }
    return { ok: true };
  },
}];
