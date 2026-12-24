// DESIGN-BOARD-FROM-PROMPT — the home client talks to the real route and project store, with a fake brain.
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { createRequire } from 'node:module';
const requirePwa = createRequire(new URL('../../../../apps/pwa/package.json', import.meta.url));
const { createElement } = requirePwa('react') as { createElement: (component: unknown, props?: unknown, ...children: unknown[]) => unknown };
const { renderToStaticMarkup } = requirePwa('react-dom/server') as { renderToStaticMarkup: (element: unknown) => string };
type TestNode = { type: unknown; props: Record<string, unknown>; findAll(pred: (n: TestNode) => boolean): TestNode[] };
const renderer = requirePwa('react-test-renderer') as { act(fn: () => Promise<void>): Promise<void>; create(el: unknown): { root: TestNode; unmount(): void } };
import { DesignHome, DesignHomeView } from '../../../../apps/pwa/src/components/design/DesignHome.js';
import { DaemonContext } from '../../../../apps/pwa/src/components/providers/DaemonProvider.js';
import { createDesignBoardFromPrompt, listDesignBoards } from '../../../../apps/pwa/src/lib/design/design-boards-client.js';
import { validateDesignBoard } from '../../../design/design-model.js';
import { handleDesignBoards } from '../../../nexus/api/design-boards.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'DESIGN-BOARD-FROM-PROMPT',
  title: 'booking app: sign up → payment',
  async run(ctx) {
    const root = join(ctx.universeRoot, `prompt-${ctx.seed}`);
    const questionRoot = join(ctx.universeRoot, `question-${ctx.seed}`);
    const noLlmRoot = join(ctx.universeRoot, `no-llm-${ctx.seed}`);
    mkdirSync(root, { recursive: true });
    mkdirSync(questionRoot, { recursive: true });
    mkdirSync(noLlmRoot, { recursive: true });
    let calls = 0;
    const plan = JSON.stringify({ steps: [
      { title: 'Sign up', elements: [{ kind: 'input', text: 'Email' }] },
      { title: 'Choose', elements: [{ kind: 'button', text: 'Select a service' }] },
      { title: 'Payment', elements: [{ kind: 'input', text: 'Card' }] },
      { title: 'Confirmation', elements: [{ kind: 'text', text: 'Booked' }] },
    ] });
    const clientFor = (repoRoot: string, answer: string | (() => Promise<string>)) => ({
      fetchResponse: async (path: string, init?: RequestInit) => {
        const url = new URL(path, 'file:///');
        return handleDesignBoards(new Request(url, init), url.pathname, {
          resolveRepository: () => ({ repoRoot, repoSource: 'config' }),
          newId: () => 'booking', now: () => '2026-12-23T00:00:00.000Z',
          ask: typeof answer === 'function' ? answer : async () => { calls++; return answer; },
        });
      },
    });
    const client = clientFor(root, plan);
    const made = await createDesignBoardFromPrompt(client, 'booking app: sign up → payment', 'mobile');
    const qclient = clientFor(questionRoot, '{"question":"Which service?"}');
    const question = await createDesignBoardFromPrompt(qclient, 'booking');
    const listed = await listDesignBoards(qclient, null);
    const markup = question.ok && 'question' in question
      ? renderToStaticMarkup(createElement(DesignHomeView, { lang: 'en', boards: [], reason: null, create: { state: 'question', message: question.question } })) : '';

    const noLlmClient = clientFor(noLlmRoot, async () => { throw new Error('Brain unavailable'); });
    const daemonValue = { client: noLlmClient, config: { baseUrl: '', token: '', provider: '' }, setConfig: () => {}, sessionId: '', setSessionId: () => {} };
    let view!: { root: TestNode; unmount(): void };
    await renderer.act(async () => {
      view = renderer.create(createElement(DaemonContext.Provider, { value: daemonValue }, createElement(DesignHome, { lang: 'en' })));
    });
    for (let i = 0; i < 3; i += 1) await renderer.act(async () => { await new Promise((r) => setTimeout(r, 0)); });
    const input = view.root.findAll((n) => typeof n.type === 'string' && n.props['data-el'] === 'design.home.prompt.input')[0];
    const form = view.root.findAll((n) => typeof n.type === 'string' && n.props['data-el'] === 'design.home.prompt')[0];
    await renderer.act(async () => { (input?.props.onChange as ((e: { target: { value: string } }) => void) | undefined)?.({ target: { value: '  Simple landing page  ' } }); });
    await renderer.act(async () => { (form?.props.onSubmit as ((e: { preventDefault: () => void }) => void) | undefined)?.({ preventDefault: () => {} }); });
    for (let i = 0; i < 5; i += 1) await renderer.act(async () => { await new Promise((r) => setTimeout(r, 0)); });
    const noLlmCreated = view.root.findAll((n) => typeof n.type === 'string' && n.props['data-el'] === 'design.home.created').length === 1
      && view.root.findAll((n) => typeof n.type === 'string' && n.props['data-el'] === 'design.home.created-empty').length === 1; // and it says that the AI could not draw it
    const noLlmQuestion = view.root.findAll((n) => typeof n.type === 'string' && n.props['data-el'] === 'design.home.question').length === 0;
    await renderer.act(async () => { view.unmount(); });
    const noLlmListed = await listDesignBoards(noLlmClient, null);

    const board = made.ok && 'board' in made ? made.board : null;
    const checks = {
      board: !!board && board.steps.length === 4 && board.frames.length === 4 && validateDesignBoard(board).ok,
      links: !!board && board.steps.every(step => board.frames.some(frame => frame.id === step.frameId && frame.stepId === step.id)),
      saved: (await listDesignBoards(client, null)).boards.length === 1,
      question: question.ok && 'question' in question && question.question === 'Which service?',
      card: (markup.match(/data-el="design.home.question"/g) ?? []).length === 1 && markup.includes('Which service?'),
      noBoard: listed.reason === null && listed.boards.length === 0,
      calls: calls === 2,
      noLlmCreated,
      noLlmQuestion,
      noLlmBoard: noLlmListed.boards.length === 1 && noLlmListed.boards[0]?.title === 'Simple landing page',
    };
    ctx.recorder.event('prompt-board', checks);
    const failed = Object.entries(checks).filter(([, ok]) => !ok).map(([name]) => name);
    return failed.length ? { ok: false, reason: `failed: ${failed.join(', ')}`, diff: JSON.stringify({ made, question, listed, checks }) } : { ok: true };
  },
}];
