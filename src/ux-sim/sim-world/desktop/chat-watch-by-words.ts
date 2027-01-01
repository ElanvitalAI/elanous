import { strict as assert } from 'node:assert';
import { join } from 'node:path';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { elanousStateRoot } from '../../../autopilot/state-paths.js';
import { createDaemonRunTurn, DaemonSessionHistory } from '../../../boot/daemon-runtime.js';
import type { AcpTurnContext } from '../../../acp/server.js';
import { createSession, loadSession } from '../../../session/index.js';
import { createWatchPromise } from '../../../kit/watch-promise/index.js';
import { getElanousConfigDirOverride, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CHAT-WATCH-BY-WORDS',
  title: 'Chat watches a change and reports it once',
  async run(ctx) {
    const env = { ELANOUS_STATE_DIR: ctx.universeRoot, ELANOUS_STATE_DIR_SOURCE: 'explicit', ELANOUS_CONFIG_DIR: ctx.universeRoot,
      ELANOUS_SESSION_ROOT: join(ctx.universeRoot, 'sessions'), ELANOUS_TEST_FAKE_LLM: '1', ELANOUS_TEST_FAKE_LLM_RESPONSE: 'Done.' };
    const saved = Object.fromEntries([...Object.keys(env), 'ELANOUS_TEST_FAKE_LLM_TOOL_CALL'].map(k => [k, process.env[k]]));
    const previousConfig = getElanousConfigDirOverride();
    const previousSource = getElanousConfigDirOverrideSource();
    try {
      setElanousConfigDir(ctx.universeRoot, 'flag');
      Object.assign(process.env, env);
      const session = createSession();
      const other = createSession();
      const run = createDaemonRunTurn(new DaemonSessionHistory(), { tools: 'chat', toolCwd: ctx.universeRoot });
      async function say(text: string, args: Record<string, unknown>) {
        process.env.ELANOUS_TEST_FAKE_LLM_TOOL_CALL = JSON.stringify({ when: text, name: 'watch_promise', args });
        const results: Array<{ name: string; result: unknown }> = [];
        const noop = async () => {};
        await run({ sessionId: session.id, cwd: ctx.universeRoot, codexArgs: [], userText: text,
          promptBlocks: [{ type: 'text', text }], isAborted: () => false, push: noop, pushWithMeta: noop,
          pushToolCall: noop, pushToolResult: async call => { results.push(call); }, pushSessionUpdate: noop, pushUsage: noop,
          requestApproval: async () => 'allow-once' } as AcpTurnContext);
        const tool = results.find(r => r.name === 'watch_promise');
        assert.ok(tool, 'the real chat turn did not call watch_promise');
        return tool.result as Record<string, any>;
      }
      const missing = await say('Tell me when this changes', { verb: 'add' });
      assert.match(String(missing.error), /nothing to measure/i);
      const target = 'https://example.invalid/status';
      const added = await say('Tell me when this page changes', { verb: 'add', target });
      const stateRoot = getElanousConfigDirOverride() ?? ctx.universeRoot;
      assert.equal(stateRoot, ctx.universeRoot, 'chat watch must use the scenario universe, not an inherited config directory');
      assert.equal(elanousStateRoot(), stateRoot, 'explicit config directory must take precedence over the state stamp');
      const watchDir = join(stateRoot, 'watch-promises');
      const savedWatch = readdirSync(watchDir).filter(name => name.endsWith('.jsonl'))
        .flatMap(name => readFileSync(join(watchDir, name), 'utf8').trim().split('\n').map(line => JSON.parse(line)))
        .find(row => row.id === added.card?.id);
      assert.equal(savedWatch?.sessionId, session.id, 'chat must save the watch in the effective state root');
      if (stateRoot !== ctx.universeRoot) assert.equal(existsSync(join(ctx.universeRoot, 'watch-promises')), false);
      assert.equal(added.card?.target, target);
      assert.equal(added.card?.interval, '5 minutes');
      assert.ok(added.card?.end);
      const listed = await say('List my watches', { verb: 'list' });
      assert.equal(listed.watches?.length, 1);
      assert.equal(listed.watches[0].id, added.card.id);
      const at = new Date();
      at.setUTCDate(at.getUTCDate() + 1); at.setUTCHours(3, 0, 0, 0);
      const patrol = createWatchPromise();
      await patrol.patrolOnce(at, () => 'Before');
      const restart = createWatchPromise();
      const later = new Date(at.getTime() + 10 * 60_000);
      await restart.patrolOnce(later, () => 'After');
      await createWatchPromise().patrolOnce(new Date(later.getTime() + 10 * 60_000), () => 'After');
      const messages = loadSession(session.id)?.messages ?? [];
      const reports = messages.filter(m => m.toolCallId === `watch-promise:${added.card.id}`);
      assert.equal(reports.length, 1);
      assert.equal(reports[0]?.content, `Your watch changed: ${target}`);
      assert.equal((loadSession(other.id)?.messages ?? []).length, 0);
      const second = await say('Watch this page too', { verb: 'add', target });
      const stopped = await say('Stop watching that page', { verb: 'stop', target: second.card.id });
      assert.equal(stopped.message, 'Watch stopped.');
      const after = await say('List all watches', { verb: 'list' });
      assert.equal(after.watches.find((r: { id: string }) => r.id === second.card.id)?.status, 'stopped');
      ctx.recorder.event('chat.watch', { registered: true, missingExplained: true, reports: reports.length, otherChatReports: 0, stopped: true });
      ctx.recorder.event('simkit.metric', { tasks: 4, completed: 4 });
      return { ok: true };
    } finally {
      if (previousConfig === undefined) resetElanousConfigDir(); else setElanousConfigDir(previousConfig, previousSource);
      for (const [key, value] of Object.entries(saved)) { if (value === undefined) delete process.env[key]; else process.env[key] = value; }
    }
  },
}];
