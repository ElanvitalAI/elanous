// Partial evidence: a failed build with no workspace must not stand as a verified page.
import { withMadeNotice } from '../../../acp/made-notice.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'FIRST-ASK-MAKES-A-PAGE-REST-REMAINING',
  title: 'An unverified homepage claim is not left unqualified',
  async run(ctx) {
    let said = '';
    const kept: string[] = [];
    const turn = { sessionId: 'first', cwd: ctx.universeRoot, userText: 'Make me a homepage', isAborted: () => false,
      push: async (chunk: string) => { said += chunk; },
      pushToolCall: async (_call: { id: string; name: string; args: Record<string, unknown> }) => {},
      pushToolResult: async (_call: { id: string; name: string; result: unknown }) => {} };
    await withMadeNotice<typeof turn>(async (chat) => {
      await chat.pushToolCall({ id: 'build', name: 'app_build', args: {} });
      await chat.pushToolResult({ id: 'build', name: 'app_build', result: { error: 'build failed' } });
      await chat.push('I made it.');
    }, { machineLocale: () => 'en-US', keep: (_id, text) => kept.push(text) })(turn);
    ctx.recorder.event('homepage.unverified', { said, kept: kept.length });
    if (!said.includes('I could not verify the page') || kept.length !== 1)
      return simWorldFailure('failed build was not qualified', `failed build was not qualified: ${said}`);
    return { ok: true };
  },
}];
