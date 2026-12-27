import { deepStrictEqual, equal } from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { handleDesignBoards, type DesignBoardsRouteDeps } from '../../../nexus/api/design-boards.js';
import { DESIGN_BOARDS_PATH } from '../../../nexus/api/rest-route-paths.js';
import { SIMKIT_METRIC_EVENT } from '../../simkit/receipt.js';
import type { SimWorldScenario } from '../types.js';

const requirePwa = createRequire(new URL('../../../../apps/pwa/package.json', import.meta.url));

type RenderedNode = {
  props: Record<string, unknown>;
  findByProps(props: Record<string, unknown>): RenderedNode;
  findAllByProps(props: Record<string, unknown>): RenderedNode[];
};

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SIMKIT-DESIGN-PERSONA',
  title: 'Design personas reach checkout, report blockers on the board and finish after repair',
  async run(ctx) {
    const repoRoot = join(ctx.universeRoot, 'design-project');
    mkdirSync(repoRoot, { recursive: true });
    const deps: Partial<DesignBoardsRouteDeps> = { resolveRepository: () => ({ repoRoot, repoSource: 'config' }) };
    const id = `checkout-${ctx.seed}`;
    const path = `${DESIGN_BOARDS_PATH}/${id}`;
    const call = async (method: string, route: string, body?: unknown, overrides = deps) => {
      // Request URL is used for parsing only. The public board handler runs in-process.
      const request = new Request(new URL(route, 'file:///'), {
        method, ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
      const response = await handleDesignBoards(request, route, overrides);
      return { status: response.status, body: await response.json() };
    };
    const simulate = { action: 'simulate-personas' };
    const stepIds = ['signup', 'checkout', 'done'];
    const steps = stepIds.map((stepId, index) => ({
      id: stepId, title: stepId, kind: 'screen', frameId: `frame-${stepId}`,
      nextStepIds: stepIds.slice(index + 1, index + 2),
      ...(stepId === 'checkout' ? { stickies: ['Keep receipt link', 'SimKit · User note'] } : {}),
    }));
    const cancel = { id: 'cancel', dataEl: 'checkout.cancel', kind: 'button', name: 'Cancel', tokenRefs: {} };
    const control = {
      id: 'advance', dataEl: 'checkout.advance', kind: 'button', name: 'Continue', tokenRefs: { foreground: '--ink', fill: '--paper' },
      bounds: { x: 0, y: 0, width: 80, height: 48 }, flowTarget: 'done', keyboardAccessible: true,
    };
    const frames = stepIds.map((stepId) => ({
      id: `frame-${stepId}`, title: stepId, stepId, device: 'desktop', width: 320, height: 240,
      layers: stepId === 'done' ? [] : [stepId === 'checkout'
        ? { ...control, name: '…', style: { fill: '#888888' }, bounds: { ...control.bounds, width: 24 } }
        : { ...control, dataEl: 'signup.advance', flowTarget: 'checkout' }, { ...cancel, dataEl: `${stepId}.cancel` }],
    }));
    const created = await call('POST', DESIGN_BOARDS_PATH, {
      id, title: 'Signup and checkout', activeDevice: 'desktop', steps, frames,
      themeTokens: { '--ink': '#777777', '--paper': '#000000' },
    });
    equal(created.status, 201, JSON.stringify(created.body));
    const { createElement } = requirePwa('react') as { createElement(type: unknown, props: unknown): unknown };
    const { act, create } = requirePwa('react-test-renderer') as {
      act(fn: () => Promise<void>): Promise<void>;
      create(node: unknown): { root: RenderedNode; unmount(): void };
    };
    const { DesignBoardScreen } = await import(new URL(
      '../../../../apps/pwa/src/components/design/DesignBoardScreen.tsx', import.meta.url,
    ).href);
    let connected = true;
    let first: Awaited<ReturnType<typeof call>> | undefined;
    const client = {
      async fetchResponse(route: string, init?: RequestInit) {
        if (!connected) throw new Error('network unavailable');
        const request = new Request(new URL(route, 'file:///'), init);
        const response = await handleDesignBoards(request, route, deps);
        if (init?.method === 'POST') first = { status: response.status, body: await response.clone().json() };
        return response;
      },
    };
    let view!: ReturnType<typeof create>;
    const previousDocument = (globalThis as { document?: unknown }).document;
    (globalThis as { document?: unknown }).document = { documentElement: { lang: 'en' } };
    try {
      await act(async () => { view = create(createElement(DesignBoardScreen, { id, client, onOpenFrame: () => {} })); });
      equal(view.root.findByProps({ 'data-el': 'design.check.tab' }).props.children, 'Check', 'board checks use the browser document language');
      const click = async () => {
        const run = view.root.findByProps({ 'data-el': 'design.board.simulate-personas' }).props.onClick as () => Promise<void>;
        await act(run);
      };
      const finish = view.root.findAllByProps({ 'data-el': 'design.board.completion' })[0]!;
      const markCompletion = finish.props.onChange as (event: { target: { checked: boolean } }) => void;
      await act(async () => { markCompletion({ target: { checked: true } }); });
      equal((await call('GET', path)).body.board.steps[2].completesFlow, true);
      await click();
      const notes = view.root.findAllByProps({ 'data-el': 'design.board.sticky' });
      equal(notes.filter((node) => String(node.props.className).includes('text-destructive')).length, 3);
      const disconnectedRevision = (await call('GET', path)).body.board.revision;
      connected = false;
      await click();
      equal(view.root.findAllByProps({ role: 'alert' }).filter(node => node.props.children === 'Could not load persona simulation results.').length, 1);
      equal((await call('GET', path)).body.board.revision, disconnectedRevision);
    } finally {
      try { if (view) await act(async () => { view.unmount(); }); }
      finally {
        if (previousDocument === undefined) delete (globalThis as { document?: unknown }).document;
        else (globalThis as { document?: unknown }).document = previousDocument;
      }
    }
    equal(first?.status, 200, 'The board action must call the real route');
    if (!first) throw new Error('missing Design simulation response');
    deepStrictEqual(first.body.outcomes.map((outcome: { personaId: string; visited: string[]; blocked?: { stepId: string } }) =>
      [outcome.personaId, outcome.visited, outcome.blocked?.stepId]), [
      ['first-user', ['signup', 'checkout'], 'checkout'],
      ['older-adult', ['signup', 'checkout'], 'checkout'],
      ['keyboard-only', ['signup', 'checkout', 'done'], undefined],
      ['low-vision', ['signup', 'checkout'], 'checkout'],
    ]);
    deepStrictEqual(first.body.outcomes[2].actions.map((action: { input: string }) => action.input), ['keyboard', 'keyboard']);
    const stored = (await call('GET', path)).body.board;
    const checkoutBlockers = [
      { personaId: 'first-user', text: 'SimKit · First user · Next button has no recognizable label' },
      { personaId: 'older-adult', text: 'SimKit · Older adult · Next button target is too small' },
      { personaId: 'low-vision', text: 'SimKit · Low vision · Next button text contrast is too low' },
    ];
    deepStrictEqual(stored.steps[1].stickies, ['Keep receipt link', 'SimKit · User note']);
    deepStrictEqual(stored.steps[1].personaBlockers, checkoutBlockers);
    equal((await call('POST', path, simulate)).body.board.revision, stored.revision);

    const disconnectedFlow = { ...stored, steps: [{ ...stored.steps[0], nextStepIds: [] }, ...stored.steps.slice(1)] };
    equal((await call('PUT', path, disconnectedFlow)).status, 200);
    const blocked = await call('POST', path, simulate);
    equal(blocked.status, 200);
    deepStrictEqual(blocked.body.outcomes.map((outcome: { blocked: unknown }) => outcome.blocked), [
      { stepId: 'signup', reason: 'No path to a completion step' },
      { stepId: 'signup', reason: 'No path to a completion step' },
      { stepId: 'signup', reason: 'No path to a completion step' },
      { stepId: 'signup', reason: 'No path to a completion step' },
    ]);
    equal((await call('POST', path, simulate)).body.board.revision, blocked.body.board.revision);
    const stillBlocked = (await call('GET', path)).body.board;
    deepStrictEqual(stillBlocked.steps[1].personaBlockers, checkoutBlockers);
    deepStrictEqual(stillBlocked.steps[1].stickies, ['Keep receipt link', 'SimKit · User note']);

    const emptyId = 'empty';
    const emptyPath = `${DESIGN_BOARDS_PATH}/${emptyId}`;
    const empty = await call('POST', DESIGN_BOARDS_PATH, { id: emptyId, title: 'Empty' });
    equal(empty.status, 201);
    for (const [route, overrides, status, reason] of [
      [emptyPath, deps, 422, 'empty-project'],
      [`${DESIGN_BOARDS_PATH}/missing`, deps, 404, 'not-found'],
      [path, { resolveRepository: () => ({ repoRoot: null, repoSource: null }) }, 409, 'no-repository'],
    ] as const) {
      const rejected = await call('POST', route, simulate, overrides);
      equal(rejected.status, status);
      deepStrictEqual(rejected.body, { ok: false, reason });
    }
    equal((await call('GET', path)).body.board.revision, stillBlocked.revision);
    equal((await call('GET', emptyPath)).body.board.revision, empty.body.board.revision);
    equal((await call('GET', `${DESIGN_BOARDS_PATH}/missing`)).status, 404);

    const repaired = { ...stillBlocked,
      steps: [{ ...stillBlocked.steps[0], nextStepIds: ['checkout'] }, ...stillBlocked.steps.slice(1)],
      frames: frames.map((frame) => frame.stepId === 'checkout' ? { ...frame, layers: [control, cancel] } : frame) };
    equal((await call('PUT', path, repaired)).status, 200);
    const complete = await call('POST', path, simulate);
    equal(complete.status, 200);
    deepStrictEqual(complete.body.outcomes.map((outcome: { visited: string[]; blocked?: unknown }) =>
      [outcome.visited, outcome.blocked]), [
        [['signup', 'checkout', 'done'], undefined],
        [['signup', 'checkout', 'done'], undefined],
        [['signup', 'checkout', 'done'], undefined],
        [['signup', 'checkout', 'done'], undefined],
      ]);
    deepStrictEqual((await call('GET', path)).body.board.steps[1].stickies, ['Keep receipt link', 'SimKit · User note']);
    deepStrictEqual((await call('GET', path)).body.board.steps.map(
      (step: { personaBlockers?: unknown }) => step.personaBlockers), [undefined, undefined, undefined]);
    const modifyCheckoutControls = async (layers: unknown[]) => {
      const current = (await call('GET', path)).body.board;
      const frames = current.frames.map((frame: { stepId: string }) =>
        frame.stepId === 'checkout' ? { ...frame, layers } : frame);
      equal((await call('PUT', path, { ...current, frames })).status, 200);
      const result = await call('POST', path, simulate);
      equal(result.status, 200);
      return result.body;
    };
    const cancelOnly = await modifyCheckoutControls([cancel]);
    deepStrictEqual(cancelOnly.outcomes.map((outcome: { blocked: unknown }) => outcome.blocked), [
      { stepId: 'checkout', reason: 'No button links to the next step' },
      { stepId: 'checkout', reason: 'No button links to the next step' },
      { stepId: 'checkout', reason: 'No button links to the next step' },
      { stepId: 'checkout', reason: 'No button links to the next step' },
    ]);
    const unverified = await modifyCheckoutControls([{ ...control, keyboardAccessible: undefined }, cancel]);
    deepStrictEqual(unverified.outcomes.map((outcome: { blocked?: unknown }) => outcome.blocked), [
      undefined, undefined, { stepId: 'checkout', reason: 'Next button keyboard access is unverified' }, undefined,
    ]);
    const inaccessible = await modifyCheckoutControls([{ ...control, keyboardAccessible: false }, cancel]);
    deepStrictEqual(inaccessible.outcomes.map((outcome: { blocked?: unknown }) => outcome.blocked), [
      undefined, undefined, { stepId: 'checkout', reason: 'Next button is inaccessible by keyboard' }, undefined,
    ]);
    deepStrictEqual((await call('GET', path)).body.board.steps[1].personaBlockers, [
      { personaId: 'keyboard-only', text: 'SimKit · Keyboard only · Next button is inaccessible by keyboard' },
    ]);
    ctx.recorder.event('design.personas', { before: first.body.outcomes, after: complete.body.outcomes });
    ctx.recorder.event(SIMKIT_METRIC_EVENT, { tasks: complete.body.outcomes.length, completed: complete.body.outcomes.length, hints: 0 });
    return { ok: true, reason: 'Design board action persisted exact blockers and all personas completed after repair' };
  },
}];
