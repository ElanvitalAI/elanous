import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { JSDOM } from 'jsdom';
import type { AcpConnection, AcpFrameHandler } from '../../../../apps/pwa/src/lib/daemon-client';
import type { ChatBlock } from '../../../../apps/pwa/src/lib/chat-runtime';
import type { SimWorldScenario } from '../types.js';

const requirePwa = createRequire(new URL('../../../../apps/pwa/package.json', import.meta.url));

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'DESKTOP-CHAT-TERMINAL-WIDGET',
  title: 'Approve a terminal in chat and focus Workbench only on click',
  async run(ctx) {
    const { window: win } = new JSDOM('<main></main>', { url: 'http://device/app/chat/', pretendToBeVisual: true });
    win.localStorage.setItem('elanous.pwa.debug.forward', 'off');
    const globals = globalThis as Record<string, unknown>;
    const keys = ['window', 'document', 'IS_REACT_ACT_ENVIRONMENT'] as const;
    const saved = keys.map(key => Object.getOwnPropertyDescriptor(globals, key));
    Object.assign(globals, { window: win, document: win.document, IS_REACT_ACT_ENVIRONMENT: true });
    const { createElement, act } = requirePwa('react') as { createElement(component: unknown, props: object, ...children: unknown[]): unknown; act(run: () => void | Promise<void>): Promise<void> };
    const { createRoot } = requirePwa('react-dom/client') as { createRoot(host: Element): { render(element: unknown): void; unmount(): void } };
    const root = createRoot(win.document.querySelector('main')!);
    let dispose: (() => void) | undefined;
    let resetDebug: (() => void) | undefined;
    try {
      const debugModule = '../../../../apps/pwa/src/lib/debug.ts';
      resetDebug = (await import(debugModule))._resetDebugForwarderForTest;
      resetDebug?.();
      const runtimeModule = '../../../../apps/pwa/src/lib/chat-runtime.ts';
      const viewModule = '../../../../apps/pwa/src/components/chat/ChatMessage.tsx';
      const providerModule = '../../../../apps/pwa/src/components/providers/DaemonProvider.tsx';
      const { runAcpForeignTurnObserver } = await import(runtimeModule) as typeof import('../../../../apps/pwa/src/lib/chat-runtime');
      const { ChatMessageView } = await import(viewModule);
      const { DaemonContext } = await import(providerModule);
      let onFrame: AcpFrameHandler | undefined;
      const acp = {
        on: (kind, handler) => {
          if (kind === 'sessionUpdate') onFrame = handler;
          return () => { onFrame = undefined; };
        },
        onState: () => () => {},
      } satisfies Pick<AcpConnection, 'on' | 'onState'>;
      const events: unknown[] = [];
      win.addEventListener('elanous:focus-cell', event => events.push((event as CustomEvent).detail));
      let blocks: ChatBlock[] = [];
      dispose = runAcpForeignTurnObserver(acp as unknown as AcpConnection, 'chat-1', {
        onPlaceholder: () => 'turn-1',
        onPartialBlocks: (_id, updated) => { blocks = updated; },
        onFinalize: () => {},
      });
      const emit = (update: object) => onFrame?.({
        kind: 'sessionUpdate', method: 'session/update', params: { sessionId: 'chat-1', update },
      });
      const update = (rawOutput: object) => emit({ sessionUpdate: 'tool_call_update', toolCallId: 'terminal', status: 'in_progress', rawOutput });
      const approvals: Array<{ path: string; body: string | undefined }> = [];
      const client = { fetchResponse: async (path: string, init: RequestInit) => {
        approvals.push({ path, body: typeof init.body === 'string' ? init.body : undefined });
        if (path !== '/v1/decisions/decision-1/decide' || init.body !== '{"choice":"approve"}') return new Response('{}', { status: 400 });
        writeFileSync(join(ctx.universeRoot, 'run.cast'), 'pty-234: build complete\n');
        writeFileSync(join(ctx.universeRoot, 'report.txt'), 'build passed\n');
        update({ kind: 'terminal_run', ptyId: 'pty-234', runId: 'run-56', state: 'done',
          tail: ['build complete'], recording: 'run.cast', artifacts: ['report.txt'] });
        return new Response('{}', { status: 200 });
      } };
      const daemon = { client, config: { baseUrl: '', token: '', provider: '' }, sessionId: 'chat-1', setConfig: () => {}, setSessionId: () => {} };
      const render = async () => act(async () => root.render(createElement(DaemonContext.Provider, { value: daemon },
        createElement(ChatMessageView, { minimal: true, message: { id: 'turn-1', role: 'assistant', timestamp: 0, text: '', blocks } }))));
      const card = () => win.document.querySelector('[data-elanous-terminal-widget]');
      const checks: Array<{ name: string; ok: boolean; observed: unknown }> = [];
      const check = (name: string, ok: boolean, observed: unknown) => checks.push({ name, ok, observed });
      const observe = (state: string, label: string) => {
        const element = card();
        const observed = { state: element?.getAttribute('data-state'), session: element?.getAttribute('data-session'),
          label: element?.querySelector('[role=status]')?.textContent, focus: events.length };
        check(label, observed.state === state && observed.session === 'pty-234' && !!observed.label?.startsWith(label) && observed.focus === 0, observed);
      };
      emit({ sessionUpdate: 'tool_call', toolCallId: 'terminal', title: 'agent-mission' });
      update({ kind: 'terminal_run', ptyId: 'pty-234', runId: 'run-56', state: 'running',
        tail: ['building project'], commands: [{ cmd: 'bun test widget.test.ts', exit: 0, ms: 2300 }] });
      await render();
      observe('running', 'Running');
      check('live tail and command', card()?.querySelector('[aria-label="Terminal output"]')?.textContent === 'building project'
        && !!card()?.querySelector('[aria-label="Commands"]')?.textContent?.includes('bun test widget.test.ts')
        && !!card()?.querySelector('[aria-label="Commands"]')?.textContent?.includes('Exit 0'), card()?.textContent);
      update({ kind: 'terminal_run', ptyId: 'pty-234', runId: 'run-56', state: 'needs-approval',
        tail: ['waiting for review'], approval: { id: 'decision-1', prompt: 'Continue?' } });
      await render();
      observe('needs-approval', 'Waiting for approval');
      check('updated live tail', card()?.querySelector('[aria-label="Terminal output"]')?.textContent === 'waiting for review', card()?.textContent);
      const approve = [...win.document.querySelectorAll('button')].find(button => button.textContent === 'Approve');
      check('approval enabled', !!approve && !approve.disabled, approve?.outerHTML);
      await act(async () => { approve?.click(); });
      check('approval request', approvals.length === 1 && approvals[0]?.path === '/v1/decisions/decision-1/decide'
        && approvals[0]?.body === '{"choice":"approve"}', approvals);
      await render();
      observe('done', 'Done');
      check('completed command summary', card()?.querySelector('summary')?.textContent?.trim() === 'Ran 1 command'
        && !!card()?.querySelector('[aria-label="Commands"]')?.textContent?.includes('bun test widget.test.ts')
        && !!card()?.querySelector('[aria-label="Commands"]')?.textContent?.includes('Exit 0'), card()?.textContent);
      check('recording and artifact', !!card()?.textContent?.includes('Recording · run.cast') && !!card()?.textContent?.includes('report.txt')
        && existsSync(join(ctx.universeRoot, 'run.cast')) && readFileSync(join(ctx.universeRoot, 'run.cast'), 'utf8') === 'pty-234: build complete\n'
        && existsSync(join(ctx.universeRoot, 'report.txt')) && readFileSync(join(ctx.universeRoot, 'report.txt'), 'utf8') === 'build passed\n', card()?.textContent);
      const button = [...win.document.querySelectorAll('button')].find(item => item.textContent === 'Open in Workbench ↗');
      await act(async () => { button?.click(); });
      check('focus only on click', events.length === 1 && (events[0] as { sessionId?: string })?.sessionId === 'pty-234', events);
      for (const entry of checks) ctx.recorder.event('desktop.terminal-widget.check', entry);
      const failed = checks.find(entry => !entry.ok);
      return failed ? { ok: false, reason: failed.name, diff: `${failed.name}: ${JSON.stringify(failed.observed)}` } : { ok: true };
    } finally {
      dispose?.();
      await act(async () => root.unmount());
      keys.forEach((key, index) => {
        const descriptor = saved[index];
        if (descriptor) Object.defineProperty(globals, key, descriptor);
        else delete globals[key];
      });
      resetDebug?.();
      win.close();
    }
  },
}];