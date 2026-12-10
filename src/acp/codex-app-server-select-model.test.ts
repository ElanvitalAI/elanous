// REVIEW-CAP-ZERO-1209 (12-09 20:4x P0): terra reviews over the ACP channel (codex app-server) died with
// «agent.selectSessionModel is not a function» — three in a row put terra on a 60-min failure streak and the review stage at cap 0.
import { describe, expect, test } from 'bun:test';
import { CodexAppServerAgent, codexTurnStartParams } from './codex-app-server-agent.js';

describe('REVIEW-CAP-ZERO-1209 codex app-server model selection', () => {
  test('the AcpAgent surface the reviewer calls exists', () => {
    expect(typeof (CodexAppServerAgent.prototype as unknown as { selectSessionModel?: unknown }).selectSessionModel).toBe('function');
  });
  test('turn/start carries the selected model · absent when none was selected', () => {
    expect(codexTurnStartParams('t1', [], undefined, 'gpt-6.1-terra')).toEqual({ threadId: 't1', input: [], model: 'gpt-6.1-terra' });
    expect(codexTurnStartParams('t1', [], undefined, undefined)).toEqual({ threadId: 't1', input: [] });
  });
  test('an unknown session selects nothing', async () => {
    const agent = new CodexAppServerAgent({ backendId: 'codex-app-server' } as ConstructorParameters<typeof CodexAppServerAgent>[0]);
    expect(await agent.selectSessionModel('no-such-session' as never, 'gpt-6.1-terra')).toBeNull();
  });
});
