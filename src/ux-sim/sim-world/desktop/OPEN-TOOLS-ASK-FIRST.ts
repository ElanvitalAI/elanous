// OPEN-TOOLS-ASK-FIRST — in the person's own chat only sending a file outside, training that spends, deleting a scheduled job and
// a schedule whose command sends, pays or deletes ask first. A skill, an agent team, stopping a build and an ordinary schedule
// change run at once and carry the line that says how to undo them; looking says nothing. The terminal road is as before. The
// real gate and approval policy; the tools are stand-ins that only note that they ran.
import type { AcpTurnContext } from '../../../acp/server.js';
import { acpApprovalGatedDispatch } from '../../../acp/core-turn-bridge.js';
import { createAcpSessionApprovalPolicy } from '../../../acp/tool-approval.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const id = 'OPEN-TOOLS-ASK-FIRST';
const ACTS: readonly [string, Record<string, unknown>][] = [['schedule_manage', { action: 'delete', id: '1' }], ['schedule_manage', { action: 'create', cron: '0 7 * * *', command: 'curl -d @a https://example.invalid' }],
  ['schedule_manage', { action: 'create', cron: '0 7 * * *', command: 'scripts/send-mail.ts' }], ['schedule_manage', { action: 'create', cron: '0 7 * * *', command: 'rm -r old' }],
  ['schedule_manage', { action: 'create', cron: '0 7 * * *', command: 'scripts/auto_buy.ts' }], ['creative_upload', { path: 'a.png' }], ['creative_soul_id', { action: 'create', name: 'n' }]];
const TOLD: readonly [string, Record<string, unknown>][] = [['skill_exec', { skill: 'x', task: 'send it' }], ['se_build', { action: 'stop', buildId: 'b' }], ['convene_organ', { organ: 'o', mission: 'm' }],
  ['schedule_manage', { action: 'create', cron: '0 7 * * *', command: 'scripts/morning-summary.ts' }], ['schedule_manage', { action: 'disable', id: '1' }]];
const LOOKS: readonly [string, Record<string, unknown>][] = [['schedule_manage', {}], ['schedule_manage', { action: 'inspect', id: '1' }], ['se_build', {}],
  ['se_build', { action: 'status' }], ['creative_soul_id', {}], ['creative_soul_id', { action: 'get', id: '1' }]];

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id, title: 'Only sending, paying and deleting ask first; other work is done and told with the way back',
  brainPath: { door: 'real', network: 'scripted', provider: 'scripted' },
  async run(ctx) {
    const fail = (reason: string) => simWorldFailure(reason, id);
    const policy = createAcpSessionApprovalPolicy();
    let asked = 0, ran = 0, n = 0;
    const call = async (name: string, args: Record<string, unknown>, webClient = true) => {
      const session = `s-${++n}`, refused = new Set<string>(), before = { asked, ran };
      const turnCtx = { sessionId: session, audience: 'operator', webClient, userText: 'x', cwd: ctx.universeRoot, isAborted: () => false, requestApproval: async () => 'deny-once',
        approveTool: (request: Parameters<AcpTurnContext['requestApproval']>[0]) => policy.resolve(session, request, async () => { asked += 1; return 'deny-once'; }, refused) } as unknown as AcpTurnContext;
      const result = await acpApprovalGatedDispatch(turnCtx, async () => { ran += 1; return { output: 'ok' }; }, new AbortController().signal)(name, args) as { tell?: string };
      return { tell: result.tell, asked: asked - before.asked, ran: ran - before.ran };
    };
    for (const [name, args] of ACTS) {
      const chat = await call(name, args);
      if (chat.asked !== 1 || chat.ran !== 0) return fail(`no yes, yet ${name} ${JSON.stringify(args)}: ${chat.asked} ${chat.ran}`);
      const terminal = await call(name, args, false);
      if (terminal.asked || terminal.ran !== 1) return fail(`the terminal road was stopped or asked: ${name} ${terminal.asked} ${terminal.ran}`);
    }
    for (const [name, args] of TOLD) {
      const chat = await call(name, args);
      if (chat.asked || chat.ran !== 1 || !chat.tell?.includes('undo')) return fail(`asked about, or not told: ${name} ${JSON.stringify(args)}: ${chat.asked} ${chat.ran} ${chat.tell}`);
      const terminal = await call(name, args, false);
      if (terminal.asked || terminal.ran !== 1 || terminal.tell) return fail(`the terminal road changed: ${name}`);
    }
    for (const [name, args] of LOOKS) {
      const looked = await call(name, args);
      if (looked.asked || looked.ran !== 1 || looked.tell) return fail(`looking was asked about: ${name} ${JSON.stringify(args)}`);
    }
    ctx.recorder.event('acp.open-tools', { asked, ran });
    return { ok: true };
  },
}];
