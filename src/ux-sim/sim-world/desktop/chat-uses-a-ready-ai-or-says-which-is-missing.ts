// Partial evidence: Claude usage must not invoke usage when sign-in is not confirmed.
import { chmodSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { readAcpSubscriptionUsage } from '../../../llm/acp-llm/subscription-usage.js';
import { withNoAiNotice } from '../../../acp/no-ai-turn.js';
import { NoLlmProviderAvailableError } from '../../../llm.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CHAT-USES-A-READY-AI-OR-SAYS-WHICH-IS-MISSING',
  title: 'Claude usage does not start sign-in when status is unconfirmed',
  async run(ctx) {
    const bin = join(ctx.universeRoot, 'fake-claude');
    const log = join(ctx.universeRoot, 'claude-calls');
    writeFileSync(bin, `#!/bin/sh\necho "$*" >> '${log}'\nif [ "$1" = auth ]; then echo '{"loggedIn":false}'; else echo 'login started'; fi\n`);
    chmodSync(bin, 0o755);
    let failure = '';
    try { await readAcpSubscriptionUsage('claude', { command: bin }); } catch (e) { failure = String(e); }
    const calls = readFileSync(log, 'utf8').trim();
    ctx.recorder.event('claude-usage-signed-out', { calls, failure });
    if (calls !== 'auth status --json' || !failure.includes('sign-in is not confirmed')) {
      return { ok: false, reason: 'signed-out usage started or did not report missing sign-in', diff: `calls=${calls}; error=${failure}` };
    }
    const said: string[] = [];
    const turn = { sessionId: 'sim', userText: 'hello', isAborted: () => false, push: async (line: string) => { said.push(line); } };
    await withNoAiNotice(async () => { throw new NoLlmProviderAvailableError(); }, {
      route: () => ({ usable: false, provider: 'acp:claude', via: 'none', why: 'unavailable' }), machineLocale: () => 'en-US',
    })(turn);
    if (!said[0]?.includes('Claude needs to be connected or signed in.') || !said[0]?.includes('Connect AI Subscription')) {
      return { ok: false, reason: 'missing selected AI is not named', diff: said.join(' ') };
    }
    return { ok: true };
  },
}];
