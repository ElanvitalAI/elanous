import { strict as assert } from 'node:assert';
import { buildSessionRuntimeToolSpecs } from '../../../session-runtime/index.js';
import type { ToolRuntime } from '../../../tool-runtime/types.js';
import type { SimWorldScenario } from '../scenario.js';

const runtime = (id: string, name: string): ToolRuntime => ({
  id, spec: { name, description: name, parameters: { type: 'object' } }, run: async () => ({ ok: true }),
});

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'FU-MAIN-96576A7330ABD61EB72C-REST-REMAINING',
  title: 'Essential catalog retains its exact members without duplicate answers',
  async run(ctx) {
    try {
      const hostTools = ['ops_status', 'autopilot_missions', 'self_recall', 'memory_recall',
        'session_manage', 'schedule_manage', 'fact_check', 'se_build']
        .map(name => ({ name, description: name, parameters: { type: 'object' }, handler: async () => ({}) }));
      const runtimeTools = [
        ['bash', 'Bash'], ['run_shell', 'RunShell'], ['pty_shell_start', 'PtyShellStart'],
        ['pty_shell_poll', 'PtyShellPoll'], ['pty_shell_send', 'PtyShellSend'],
        ['pty_shell_kill', 'PtyShellKill'], ['pty_shell_list', 'PtyShellList'],
        ['run_tests', 'run_tests'], ['persistent_grounding', 'PersistentGrounding'],
      ].map(([id, name]) => runtime(id!, name!));
      const optionalTools = ['GetDashboardState', 'TerminalModalList', 'TerminalModalObserve',
        'TerminalModalFocus', 'TerminalModalDetach', 'TerminalModalKill']
        .map(name => ({ name, description: name, parameters: { type: 'object' } }));
      const expected = [
        'Glob', 'Grep', 'Read', 'ListDir', 'Edit', 'Write',
        'Agent', 'AgentOutput', 'AgentReply', 'AgentStop', 'AgentSend', 'AgentList', 'SelfImplement',
        'ops_status', 'autopilot_missions', 'self_recall', 'memory_recall', 'session_manage',
        'schedule_manage', 'fact_check', 'se_build', 'Bash', 'RunShell',
        'PtyShellStart', 'PtyShellPoll', 'PtyShellSend', 'PtyShellKill', 'PtyShellList',
        'run_tests', 'PersistentGrounding', 'GetDashboardState', 'TerminalModalList',
        'TerminalModalObserve', 'TerminalModalFocus', 'TerminalModalDetach', 'TerminalModalKill',
      ];
      const catalog = (tools: typeof runtimeTools) => buildSessionRuntimeToolSpecs({
        userText: '아무 문장', hostTools, runtimeTools: tools, optionalTools,
      }).map(spec => spec.name);
      assert.deepEqual(catalog(runtimeTools), expected);
      assert.deepEqual(catalog([...runtimeTools, runtime('persistent_grounding', 'PersistentGrounding')]), expected);
      const absent = buildSessionRuntimeToolSpecs({ userText: '아무 문장', hostTools: [], runtimeTools: [] }).map(spec => spec.name);
      assert.equal(absent.includes('PersistentGrounding'), false);
      const present = buildSessionRuntimeToolSpecs({ userText: '아무 문장', hostTools: [], runtimeTools: [runtime('persistent_grounding', 'PersistentGrounding')] }).map(spec => spec.name);
      assert.equal(present.filter(name => name === 'PersistentGrounding').length, 1);
      ctx.recorder.event('essential.catalog.proof', { exactMembers: expected.length, duplicate: 'deduplicated', absent: true, present: true });
      return { ok: true };
    } catch (error) {
      return { ok: false, diff: String(error) };
    }
  },
}];
