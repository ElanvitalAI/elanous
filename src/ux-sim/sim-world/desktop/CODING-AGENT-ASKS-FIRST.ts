// CODING-AGENT-ASKS-FIRST — in the person's own chat (web, phone, desktop) a coding AI starts only after one question, with
// nothing that switches its own questions off; members, rooms, scheduled and started turns never start one. The roads the
// headquarters' seats, the harness and the loops use are not asked and not stopped. The real gate and approval policy; the
// tools themselves are stand-ins that only note that they ran.
import type { AcpTurnContext } from '../../../acp/server.js';
import { acpApprovalGatedDispatch } from '../../../acp/core-turn-bridge.js';
import { createAcpSessionApprovalPolicy } from '../../../acp/tool-approval.js';
import { INPUT_SOURCE_META_KEY } from '../../../acp/input-source-meta.js';
import { holdRoomTurn } from '../../../rooms/room-turn-material.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const id = 'CODING-AGENT-ASKS-FIRST';
const STARTS: readonly [string, Record<string, unknown>][] = [
  ['SpawnCodingAgentHeadless', { brand: 'codex' }], ['DriveCodingAgentHeadless', { brand: 'claude-code', prompt: 'fix the test' }],
  ['SelfImplement', { task: 'add a button' }], ['ElanousHold', {}], ['AcpSessionCreate', { brand: 'codex' }], ['AcpSessionResume', { sessionId: 'old' }],
  ['AcpSessionSpawnSub', { parentSessionId: 'p', brand: 'codex', initialMessage: 'look' }],
  ['AcpSessionStartBackground', { brand: 'codex', initialMessage: 'look' }], ['AcpPlanThenExecute', { parentSessionId: 'p', brand: 'codex', planPrompt: 'a', executePrompt: 'b' }],
];

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id, title: 'A coding AI starts from the chat only after one question; the headquarters\' other roads are not touched',
  brainPath: { door: 'real', network: 'scripted', provider: 'scripted' },
  async run(ctx) {
    const fail = (reason: string) => simWorldFailure(reason, id);
    const policy = createAcpSessionApprovalPolicy();
    const asked: string[] = [], ran: string[] = [];
    let screen = '$ ';
    const tools = async (name: string, args: Record<string, unknown>) => {
      if (name === 'PtyControl' && args.action === 'snapshot') return { output: screen };
      ran.push(name);
      if (name === 'SpawnCodingAgentHeadless') return { output: 'spawned process_id=77' };
      return name === 'AcpSessionCreate' ? { sessionId: 'agreed-session' } : { output: 'ok' };
    };
    const turn = (session: string, over: Partial<Record<string, unknown>> = {}, yes = true) => {
      const refused = new Set<string>();
      const turnCtx = { sessionId: session, audience: 'operator', webClient: true, userText: '테스트 고쳐 줘', cwd: ctx.universeRoot, isAborted: () => false, requestApproval: async () => 'deny-once',
        approveTool: (request: Parameters<AcpTurnContext['requestApproval']>[0]) => policy.resolve(session, request, async (question) => {
          asked.push(question.plain?.ko ?? question.toolName);
          return yes ? 'allow-always' : 'deny-once';
        }, refused), ...over } as unknown as AcpTurnContext;
      return acpApprovalGatedDispatch(turnCtx, tools, new AbortController().signal);
    };
    const count = async (run: () => Promise<unknown>) => { const q = asked.length, r = ran.length; const result = await run(); return { asked: asked.length - q, ran: ran.length - r, said: JSON.stringify(result) }; };
    let n = 0;
    for (const [name, args] of STARTS) {
      const no = await count(() => turn(`no-${++n}`, {}, false)(name, args));
      if (no.asked !== 1 || no.ran !== 0) return fail(`after a no: ${name} ${no.asked} ${no.ran}`);
      const yes = await count(() => turn(`yes-${++n}`)(name, args));
      if (yes.asked !== 1 || yes.ran !== 1 || !asked.at(-1)!.startsWith('코딩 AI')) return fail(`one question, then it runs: ${name} ${yes.asked} ${yes.ran} ${asked.at(-1)}`);
      // «always» was answered above and holds nothing: a new start is asked about again.
      const again = await count(() => turn(`yes-${n}`)(name, name === 'AcpSessionResume' ? { sessionId: 'another' } : args));
      if (again.asked !== 1) return fail(`a new start was not asked about: ${name} ${again.asked}`);
    }
    for (const [name, args] of [
      ['SpawnCodingAgentHeadless', { brand: 'claude-code', extra_args: ['--dangerously-skip-permissions'] }],
      ['SpawnCodingAgentHeadless', { brand: 'codex', extra_args: ['--yolo'] }],
      ['DriveCodingAgentHeadless', { brand: 'codex', prompt: 'x', extra_args: ['-c', 'approval_policy=never'] }],
      ['DriveCodingAgentHeadless', { brand: 'claude-code', prompt: 'x', extra_args: ['-p', 'do it'] }],
      ['DriveCodingAgentHeadless', { brand: 'claude-code', prompt: 'x', env: { A: '1' } }],
      ['AcpSessionCreate', { brand: 'codex', sandboxMode: 'danger-full-access' }], ['AcpSessionCreate', { brand: 'codex', approvalPolicy: 'never' }],
    ] as const) {
      const flag = await count(() => turn(`flag-${++n}`)(name, args));
      if (flag.asked || flag.ran || !flag.said.includes('Nothing was started')) return fail(`a switched-off question was let through: ${name} ${JSON.stringify(args)}`);
    }
    const model = await count(() => turn('model')('SpawnCodingAgentHeadless', { brand: 'codex', extra_args: ['-m', 'some-model'] }));
    if (model.asked !== 1 || model.ran !== 1) return fail('a model name was refused');
    // Never two questions for the same work.
    const work = turn('work');
    await work('SpawnCodingAgentHeadless', { brand: 'codex' });
    await work('AcpSessionCreate', { brand: 'codex' });
    const same = await count(async () => { await work('PtyShellSend', { process_id: '77', data: 'go\n' }); await turn('work')('AcpSessionSend', { sessionId: 'agreed-session', message: 'go' }); });
    if (same.asked || same.ran !== 2) return fail(`asked twice for the same work: ${same.asked}`);
    const other = await count(() => turn('work')('AcpSessionSend', { sessionId: 'someone-elses', message: 'go' }));
    if (other.asked !== 1) return fail(`a session of somebody else was not asked about: ${other.asked}`);
    // Typing into a terminal: one question per terminal; a delete, a key or a password prompt asks anew; looking does not.
    const typing = turn('typing');
    const type = (text: string) => count(() => typing('PtyControl', { ptyId: 't1', action: 'input-text', text }));
    const first = await type('ls'), second = await type('pwd');
    if (first.asked !== 1 || second.asked !== 0 || second.ran !== 1) return fail(`one question per terminal: ${first.asked} ${second.asked}`);
    if ((await type('rm -rf build')).asked !== 1) return fail('a delete was typed without asking');
    if ((await type('cat ~/.ssh/id_rsa')).asked !== 1) return fail('a key was typed for without asking');
    screen = 'Password: ';
    if ((await type('hello')).asked !== 1) return fail('typing at a password prompt was not asked about');
    if ((await count(() => typing('PtyControl', { ptyId: 't1', action: 'inspect' }))).asked) return fail('looking at a terminal was asked about');
    screen = '$ ';
    if ((await count(() => turn('typing')('PtyControl', { ptyId: 't1', action: 'input-text', text: 'ls' }))).asked !== 1) return fail('a new piece of work was not asked about');
    // Members, rooms, scheduled and started turns: never.
    const letGo = holdRoomTurn('a-room', { instructions: '', talk: '', person: true, line: 'x', drawings: [], onDrawing: () => {} });
    try {
      for (const [who, over] of [['member', { audience: 'member' }], ['a-room', {}], ['scheduled', { promptMeta: { [INPUT_SOURCE_META_KEY]: { kind: 'scheduled' } } }], ['started', { promptMeta: { [INPUT_SOURCE_META_KEY]: { kind: 'llm-tool' } } }], ['no-key', { audience: 'unknown' }]] as const) {
        for (const [name, args] of STARTS) {
          const never = await count(() => turn(who, over)(name, args));
          if (never.asked || never.ran) return fail(`${who} could start ${name}: ${never.asked} ${never.ran}`);
        }
      }
    } finally { letGo(); }
    // The other roads are as before: a terminal attached to the headquarters, and a run nobody can be asked in.
    for (const [road, over] of [['terminal', { webClient: false }], ['unattended', { approveTool: undefined, approvePaidTool: undefined, requestApproval: undefined }]] as const) {
      for (const [name, args] of [...STARTS, ['AcpSessionSend', { sessionId: 's', message: 'go' }], ['PtyControl', { ptyId: 't1', action: 'input-text', text: 'ls' }]] as const) {
        const as = await count(() => turn(`${road}-${++n}`, over)(name, args));
        if (as.asked || as.ran !== 1) return fail(`the ${road} road was stopped or asked: ${name} ${as.asked} ${as.ran}`);
      }
    }
    ctx.recorder.event('acp.coding-agent', { asked: asked.length, ran: ran.length });
    return { ok: true };
  },
}];
