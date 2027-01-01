// SUBAGENT-WRITES-STAY-IN-CAPSULE: a tool runs in the process around the capsule, with the login and the screen of that computer. So a helper holds the
// tools that are written down for it and no other. Real: the batch, the driver, the tool catalogue of the command line, the policy. Synthetic: the brain.
import { join } from 'node:path';
import { bodies } from '../fleet/GOAL-SUBAGENT-TOOLS-PROOF.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

// Written here a second time: who adds a tool to the policy is asked again whether it starts work, sends or writes outside the capsule.
const HELD = ['Bash', 'DirectiveSearch', 'DocsSearch', 'Edit', 'Glob', 'Grep', 'ListDir', 'PtyShellKill', 'PtyShellList', 'PtyShellPoll', 'PtyShellResize',
  'PtyShellScreenshot', 'PtyShellSend', 'PtyShellSnapshot', 'PtyShellStart', 'Read', 'WebSearch', 'Write', 'autopilot_missions', 'context_now', 'decisions_pending', 'elanous_skills_list',
  'fact_check', 'firecrawl', 'logs_query', 'memory_recall', 'ops_seats', 'ops_status', 'proact_meter', 'release_status', 'self_recall', 'session_manage'];
const WHERE_INSTALLED = ['AstGrep'];   // offered only on a computer that has the program
const OF_THE_LOOP = ['SubagentContext', 'restore_tool_output_chunk'];   // the helper's own notes and its own earlier answers

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CAPSULE-TOOLS-ARE-THE-WRITTEN-ONES',
  title: 'A helper is offered only the tools written down for it, and another one says what to do instead',
  async run(ctx) {
    const saved = process.env.TAVILY_API_KEY; process.env.TAVILY_API_KEY = 'sim';
    try {
      const { offered, got } = await bodies(ctx.universeRoot, { L2b: [
        // Called by name although not offered, each without what it would need to do anything.
        ['MergePullRequest', {}], ['OpenPullRequest', {}], ['schedule_manage', { action: 'list' }], ['a_tool_added_tomorrow', {}],
        ['session_manage', { action: 'delete' }], ['autopilot_missions', { action: 'approve' }],
        ['session_manage', { action: 'list' }], ['autopilot_missions', {}], ['Bash', { command: 'echo here' }]] });
      const extra = offered.L2b!.filter(n => ![...HELD, ...WHERE_INSTALLED].includes(n) && !OF_THE_LOOP.includes(n)), missing = HELD.filter(n => !offered.L2b!.includes(n));
      const instead = got.L2b!.map(text => text.includes('workspace-tool-refused') && /commit: the fleet pushes, opens the pull request/u.test(text));
      ctx.recorder.event('capsule.tools', { extra: extra.length, missing, instead });
      // Our own goal file may name one of a short list; a tool outside that list stays out even when it is named.
      const row = { id: 'C1', claim: 'the plan is drawn', security4: 'none', proof: { kind: 'sim', ref: 'x/Y', status: 'new' } };
      const asks = `\n\n## CONTRACT\n\`\`\`yaml\n${JSON.stringify({ contract: 'goal-contract@1', tools: ['creative_account', 'schedule_manage'], core: [row], edges: [], edges_none_reason: 'none' })}\n\`\`\`\n`;
      const other = await bodies(join(ctx.universeRoot, 'named'), { L2b: [['schedule_manage', { action: 'list' }]] }, asks);
      const more = other.offered.L2b!.filter(n => !offered.L2b!.includes(n)).join(' '), stillOut = other.got.L2b![0]!.includes('workspace-tool-refused');
      const want = [true, true, true, true, true, true, false, false, false];
      return !extra.length && !missing.length && JSON.stringify(instead) === JSON.stringify(want) && got.L2b!.at(-1)!.includes('here') && more === 'creative_account' && stillOut ? { ok: true }
        : simWorldFailure(JSON.stringify({ count: extra.length, extra: extra.slice(0, 12), missing, instead, more, stillOut, got: got.L2b!.map(t => t.slice(0, 160)) }), 'not-the-written-tools');
    } finally { if (saved === undefined) delete process.env.TAVILY_API_KEY; else process.env.TAVILY_API_KEY = saved; }
  },
}];
