// Partial evidence: notification quiet hours through the actual ACP daemon turn and a fake brain.
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { setElanousConfigDir, resetElanousConfigDir } from '../../../elanous-config-dir.js';
import { DaemonSessionHistory, createDaemonRunTurn } from '../../../boot/daemon-runtime.js';
import type { AcpTurnContext } from '../../../acp/server.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CHAT-SETTINGS-BY-WORDS', title: 'Change notification quiet hours from chat',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'settings'); mkdirSync(root, { recursive: true });
    const keys = ['ELANOUS_TEST_FAKE_LLM', 'ELANOUS_TEST_FAKE_LLM_AS_PROVIDER', 'ELANOUS_TEST_FAKE_LLM_TOOL_CALL', 'ELANOUS_TEST_FAKE_LLM_RESPONSE', 'ELANOUS_SESSION_ROOT'] as const;
    const saved = Object.fromEntries(keys.map(k => [k, process.env[k]]));
    setElanousConfigDir(root);
    Object.assign(process.env, {
      ELANOUS_TEST_FAKE_LLM: '1', ELANOUS_TEST_FAKE_LLM_AS_PROVIDER: '1', ELANOUS_SESSION_ROOT: join(root, 'sessions'),
      ELANOUS_TEST_FAKE_LLM_RESPONSE: 'I have checked the setting.',
      ELANOUS_TEST_FAKE_LLM_TOOL_CALL: JSON.stringify([
        { when: 'Please turn quiet hours off', name: 'NotificationQuietHours', args: { action: 'set', value: 'off' } },
        { when: 'What are my notification quiet hours', name: 'NotificationQuietHours', args: { action: 'read' } },
      ]),
    });
    try {
      const run = createDaemonRunTurn(new DaemonSessionHistory(), { tools: 'chat', toolCwd: root });
      const results: unknown[] = [];
      const noop = async () => {};
      async function turn(userText: string) {
        const context: AcpTurnContext = {
          sessionId: 'settings-chat', cwd: root, codexArgs: [], userText, promptBlocks: [{ type: 'text', text: userText }], audience: 'operator',
          isAborted: () => false, push: noop, pushWithMeta: noop, pushToolCall: noop,
          pushToolResult: async call => { results.push(call.result); }, pushSessionUpdate: noop, pushUsage: noop,
          requestApproval: async () => 'allow-once',
        };
        await run(context);
      }
      await turn('Please turn quiet hours off');
      await turn('What are my notification quiet hours');
      const observed = JSON.stringify(results);
      ctx.recorder.event('notification.quiet-hours', { results });
      if (!observed.includes('Notification quiet hours set to off (Korean time).') || !observed.includes('Notification quiet hours: off (Korean time).'))
        return simWorldFailure('quiet hours were not changed and read by chat', observed);
      return { ok: true as const };
    } finally {
      resetElanousConfigDir();
      for (const key of keys) { const value = saved[key]; if (value === undefined) delete process.env[key]; else process.env[key] = value; }
    }
  },
}];
