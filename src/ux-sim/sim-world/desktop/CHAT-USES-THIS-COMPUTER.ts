// CHAT-USES-THIS-COMPUTER — a new Mac on 12-29: «find the contract in Downloads and open it», «write this in the notepad», «make the screen
// dark» were all answered with «I cannot reach your computer», with a shell at hand. Both roads of a chat, the real turn, only the provider's
// network scripted: the owner's line goes out with the guide on the first and on a later line; a visitor's and a clock's never do.
import type { AcpTurnContext } from '../../../acp/server.js';
import { chatOnThisComputerPrompt } from '../../../acp/chat-shows.js';
import { runDaemonPromptTurn } from '../../../boot/daemon-prompt-turn.js';
import { createDaemonRunTurn, DaemonSessionHistory } from '../../../boot/daemon-runtime.js';
import { writeInputSourceMeta } from '../../../acp/input-source-meta.js';
import { _resetKeyCacheForTests } from '../../../config.js';
import { setUserConfigOverlay } from '../../../user-config/reader.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const id = 'CHAT-USES-THIS-COMPUTER';
const LINE = '다운로드 폴더에서 계약서 파일을 찾아서 열어 줘';
const bash = { name: 'Bash', description: 'Runs a command', parameters: { type: 'object', properties: { command: { type: 'string' } } } };

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id, title: 'A chat asked to open a file of this computer knows that it can, and only for the person who owns it',
  brainPath: { door: 'real', network: 'scripted', provider: 'scripted' },
  async run(ctx) {
    const fail = (reason: string) => simWorldFailure(reason, id);
    const before = { fetch: globalThis.fetch, key: process.env.GEMINI_API_KEY, mode: process.env.ELANOUS_LLM_MODE };
    const overlay = setUserConfigOverlay((config) => ({ ...config, llm: { ...config.llm, provider: 'gemini', model: 'gemini-2.5-flash', fallbackChain: [] } }));
    const wires: string[] = [], history = new DaemonSessionHistory(), noop = async () => {};
    const guide = JSON.stringify(chatOnThisComputerPrompt()).slice(1, -1);
    try {
      process.env.ELANOUS_LLM_MODE = 'real'; process.env.GEMINI_API_KEY = 'AIza-synthetic'; _resetKeyCacheForTests();
      globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
        wires.push(String(init?.body ?? ''));
        return new Response(`data: ${JSON.stringify({ candidates: [{ content: { role: 'model', parts: [{ text: '열었습니다.' }] }, finishReason: 'STOP' }] })}\n\n`, { headers: { 'content-type': 'text/event-stream' } });
      }) as typeof fetch;
      const surface = (tools: 'chat' | 'none') => createDaemonRunTurn(history, { tools, toolCwd: ctx.universeRoot, killNonDetachedPty: () => {} });
      const app = surface('chat'), without = surface('none');
      type How = { member?: true; clock?: true; plain?: true; noShell?: true };
      const say = async (road: 'app' | 'page', sessionId: string, how: How = {}): Promise<boolean> => {
        wires.length = 0;
        const source = how.clock ? { kind: 'scheduled' as const, jobId: 'nightly' } : null;
        if (road === 'page') await runDaemonPromptTurn({ nobodyToAsk: false, history, request: { sessionId, userText: LINE, userContent: null, source, effectiveSystemPrompt: undefined, tools: null, ...(how.plain ? {} : { chatWidgets: true }) },
          ...(how.member ? { appDeploymentSession: 'member' as const } : {}), toolSurface: { specs: how.noShell ? [] : [bash], dispatch: async () => ({ content: '' }) } as never, toolCwd: ctx.universeRoot, dispatchToolErrorMessage: 'no tools', fastPathEnabled: false });
        else await (how.noShell ? without : app)({ sessionId, cwd: ctx.universeRoot, codexArgs: [], userText: LINE, promptBlocks: [{ type: 'text', text: LINE }],
          promptMeta: { ...(source ? writeInputSourceMeta(source) : {}), ...(how.plain ? {} : { elanous: { chatWidgets: true } }) }, ...(how.member ? { audience: 'member' } : {}), isAborted: () => false,
          push: noop, pushWithMeta: noop, pushToolCall: noop, pushToolResult: noop, pushSessionUpdate: noop, pushUsage: noop, requestApproval: async () => 'reject-once' } as unknown as AcpTurnContext);
        if (!wires.some((wire) => wire.includes(LINE))) throw new Error(`${road}: the line did not reach the AI`);
        return wires.some((wire) => wire.includes(guide));
      };
      for (const road of ['app', 'page'] as const) {
        const chat = `own-${road}-${ctx.seed}`;
        if (!await say(road, chat)) return fail(`${road}: the owner's first line went out without the guide`);
        if (!await say(road, chat)) return fail(`${road}: a later line of the same chat went out without the guide`);
        for (const [who, how] of [['a visitor', { member: true }], ['a scheduled turn', { clock: true }], ['a page that draws nothing', { plain: true }], ['a chat without a shell', { noShell: true }]] as [string, How][])
          if (await say(road, `${road}-${who.replaceAll(' ', '-')}-${ctx.seed}`, how)) return fail(`${road}: ${who} was told to use this computer`);
      }
      for (const [platform, word] of [['darwin', '`open`'], ['win32', 'Start-Process'], ['linux', 'xdg-open']] as const)
        if (!chatOnThisComputerPrompt(platform).includes(word)) return fail(`${platform}: not told how a file is opened there`);
      return { ok: true };
    } finally {
      setUserConfigOverlay(overlay); globalThis.fetch = before.fetch;
      if (before.mode === undefined) delete process.env.ELANOUS_LLM_MODE; else process.env.ELANOUS_LLM_MODE = before.mode;
      if (before.key === undefined) delete process.env.GEMINI_API_KEY; else process.env.GEMINI_API_KEY = before.key;
      _resetKeyCacheForTests();
    }
  },
}];
