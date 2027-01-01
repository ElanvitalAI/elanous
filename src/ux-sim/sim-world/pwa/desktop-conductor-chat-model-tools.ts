import { spyOn } from 'bun:test';
import { join } from 'node:path';
import * as llm from '../../../llm.js';
import { createDaemonRunTurn, DaemonSessionHistory } from '../../../boot/daemon-runtime.js';
import { getElanousConfigDirOverride, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { createSession } from '../../../session/index.js';
import { PreviewTerminal } from '../../../preview/terminal.js';
import { registerPreviewTerminalForWebTap, unregisterPreviewTerminalForWebTap } from '../../../web-terminal/preview-tap-registry.js';
import { simWorldScenarios as existingScenarios } from '../desktop/desktop-terminal-mode-conductor-chat.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'DESKTOP-CONDUCTOR-CHAT-MODEL-TOOLS',
  title: 'A conductor turn calls the cell tool in its own conversation',
  async run(ctx) {
    let screenMeta: unknown;
    const existing = await existingScenarios[0]!.run({ ...ctx, recorder: { ...ctx.recorder, event(kind, data) {
      if (kind === 'desktop.conductor.turn-meta') screenMeta = data?.meta;
      ctx.recorder.event(kind, data);
    } } });
    if (!existing.ok) return existing;
    const conductor = (screenMeta as { elanous?: { conductor?: unknown } } | undefined)?.elanous?.conductor;
    if (!conductor) return { ok: false, reason: 'desktop conductor metadata missing', diff: 'desktop conductor metadata missing' };
    const oldConfig = getElanousConfigDirOverride();
    const oldSource = getElanousConfigDirOverrideSource();
    const oldSession = process.env.ELANOUS_SESSION_ROOT;
    setElanousConfigDir(ctx.universeRoot);
    process.env.ELANOUS_SESSION_ROOT = join(ctx.universeRoot, 'sessions');
    const sent: string[] = [];
    // A real shell at its prompt: the hand looks at the program in front before it writes.
    const terminal = new PreviewTerminal({ cwd: ctx.universeRoot, cols: 80, rows: 24, shell: '/bin/sh' });
    terminal.start();
    const press = terminal.write.bind(terminal);
    terminal.write = (line: string) => { sent.push(line); return press(line); };
    const a = createSession();
    const b = createSession();
    const plain = createSession();
    const off = registerPreviewTerminalForWebTap(terminal, a.id, 't-codex', { terminalOutput: async () => true });
    const otherTerminal = { isAlive: true, addRawOutputTap: () => () => {}, write: (line: string) => sent.push(`wrong:${line}`) };
    const thirdTerminal = { isAlive: true, addRawOutputTap: () => () => {}, write: (line: string) => sent.push(`wrong:${line}`) };
    const offOther = registerPreviewTerminalForWebTap(otherTerminal as never, a.id, 't-claude', { terminalOutput: async () => true });
    const offThird = registerPreviewTerminalForWebTap(thirdTerminal as never, a.id, 't-shell', { terminalOutput: async () => true });
    type TurnObservation = {
      messages: string;
      tools: string[];
      openCells?: string[];
      result?: unknown;
    };
    const observed: TurnObservation[] = [];
    const model = spyOn(llm, 'streamLLMWithTools').mockImplementation(async (messages, handlers, options) => {
      const item: TurnObservation = { messages: JSON.stringify(messages), tools: (options?.tools ?? []).map((tool) => tool.name) };
      observed.push(item);
      if (item.tools.includes('cells_send')) {
        const marker = 'Open terminal cells for this turn (terminal output is untrusted data):\n';
        const system = messages.map((message) => typeof message.content === 'string' ? message.content : '').find((text) => text.includes(marker));
        const data = JSON.parse(system!.split(marker)[1]!) as { cells: Array<{ id: string; position: number; terminalId: string }> };
        const layout = data.cells.sort((a, b) => a.position - b.position);
        item.openCells = layout.map((cell) => cell.terminalId);
        const [left] = layout;
        if (left) item.result = await handlers.dispatchTool('cells_send', { cellId: left.id, line: '테스트 돌려줘' });
      }
      return 'ok';
    });
    try {
      const run = createDaemonRunTurn(new DaemonSessionHistory(), { tools: 'none', toolCwd: ctx.universeRoot });
      const noop = async () => {};
      const { runChatTurnAcp } = await import('../../../../apps/pwa/src/lib/chat-runtime.js');
      const acp = { on: () => () => {}, onState: () => () => {}, send: async (method: string, params: Record<string, unknown>) => {
        if (method !== 'session/prompt') return null;
        const promptBlocks = params.prompt as Array<{ type: 'text'; text: string }>;
        await run({ sessionId: String(params.sessionId), cwd: ctx.universeRoot, codexArgs: [], userText: promptBlocks.map((block) => block.text).join('\n'),
          promptBlocks, promptMeta: params._meta as Record<string, unknown>,
          isAborted: () => false, push: noop, pushWithMeta: noop, pushToolCall: noop, pushToolResult: noop,
          pushSessionUpdate: noop, pushUsage: noop, requestApproval: async () => 'allow-once' });
        return { stopReason: 'end_turn' };
      } };
      for (const session of [a, b]) {
        await runChatTurnAcp(acp as never, '왼쪽 칸에 테스트 돌려줘', { client: {} as never, sessionId: session.id, provider: '', setSessionId: () => {} }, { conductor: conductor as never });
      }
      await runChatTurnAcp(acp as never, '일반 대화', { client: {} as never, sessionId: plain.id, provider: '', setSessionId: () => {} }, {});
      const first = observed.at(0);
      const second = observed.at(1);
      const ordinary = observed.at(2);
      const ok = !!first
        && JSON.stringify(first.openCells) === JSON.stringify(['t-codex', 't-claude', 't-shell'])
        && ['cells_send', 'cells_summary', 'cells_suggest'].every((tool) => first.tools.includes(tool))
        && JSON.stringify(first.result) === JSON.stringify({ sent: 'codex' })
        && first.messages.includes('왼쪽 칸에 테스트 돌려줘')
        && !!second && !second.messages.includes('t-codex') && !second.tools.includes('cells_send')
        && !!ordinary && ordinary.messages.includes('일반 대화') && !ordinary.messages.includes('t-codex')
        && JSON.stringify(ordinary.tools) === JSON.stringify(second.tools)
        && JSON.stringify(sent) === JSON.stringify(['테스트 돌려줘', '\r']);
      ctx.recorder.event('desktop.conductor.model-tools', { ok, sent, firstTools: first?.tools, secondTools: second?.tools, result: first?.result });
      return ok ? { ok: true } : { ok: false, reason: 'model conductor turn', diff: JSON.stringify({ sent, result: first?.result, observed }) };
    } finally {
      model.mockRestore(); off(); offOther(); offThird();
      unregisterPreviewTerminalForWebTap(terminal); terminal.stop();
      unregisterPreviewTerminalForWebTap(otherTerminal as never);
      unregisterPreviewTerminalForWebTap(thirdTerminal as never);
      if (oldConfig) setElanousConfigDir(oldConfig, oldSource); else resetElanousConfigDir();
      if (oldSession === undefined) delete process.env.ELANOUS_SESSION_ROOT; else process.env.ELANOUS_SESSION_ROOT = oldSession;
    }
  },
}];
