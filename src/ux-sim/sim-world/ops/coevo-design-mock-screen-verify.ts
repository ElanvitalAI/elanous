import { strict as assert } from 'node:assert';
import { Command } from 'commander';
import { registerDesignCommands } from '../../../cli/design-cli.js';
import { captureLayoutView } from '../../../desktop-overview/rendered-layout-contract.js';
import { createDesignBoard } from '../../../design/design-model.js';
import { createDesignStore } from '../../../design/design-store.js';
import { verifyMockScreen, type MockScreenRecipe, type ScreenBridgeCall } from '../../../rtcu/mock-screen-verify.js';
import { handleDesignBoards } from '../../../nexus/api/design-boards.js';
import { DESIGN_BOARD_PATH_PREFIX } from '../../../nexus/api/rest-route-paths.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'COEVO-DESIGN-MOCK-SCREEN-VERIFY',
  title: 'Replay a mockup against the rendered screen and clear the frame badges after repair',
  async run(ctx) {
    try {
      const store = createDesignStore({ projectRoot: ctx.universeRoot });
      const runId = process.env.ELANOUS_SIMKIT_RUN_ID ?? `screen-${ctx.seed}`;
      store.saveBoard(createDesignBoard({
        id: 'board', projectId: 'demo', title: 'Demo', frames: [{
          id: 'summary', title: 'Summary', device: 'web', stepId: null, width: 800, height: 600,
          layers: [
            { id: 'heading', dataEl: 'app.title', name: 'Title', kind: 'text', tokenRefs: {} },
            { id: 'action', dataEl: 'app.save', name: 'Save', kind: 'button', tokenRefs: {} },
            { id: 'note', name: 'Note', kind: 'text', tokenRefs: {} },
          ],
        }],
      }));
      const recipe: MockScreenRecipe = {
        id: 'review', boardId: 'board', frameId: 'summary', url: 'https://preview.invalid/summary',
        steps: [{ kind: 'open', url: 'https://preview.invalid/' }, { kind: 'click', selector: '#summary' }],
        contract: { kind: 'layout-contract@1', visible: ['heading', 'action', 'note'], hidden: [], minWidth: { action: 120 } },
      };
      let fixed = false;
      let url = '';
      let scale = 1;
      let opens = 0;
      let shots = 0;
      let captureFailure = false;
      let navigateDuringCapture = false;
      // The desktop browser behind the bridge: a page with two measured elements. The driver's evaluate expression is run
      // as sent (the product's captureLayoutView source) against this page's document.
      const element = (id: string, visible: boolean, width: number) => ({
        getAttribute: (name: string) => name === 'data-el' ? id : null,
        getBoundingClientRect: () => ({ width, height: 24 }),
        checkVisibility: () => visible,
      });
      const document = () => ({
        URL: url, defaultView: { devicePixelRatio: scale },
        querySelectorAll: (selector: string) => selector === '[data-el]' && url.endsWith('/summary') ? [
          element('app.title', fixed, 200), element('app.save', true, fixed ? 120 : 96),
        ] : [],
      });
      const bridge: ScreenBridgeCall = async (tool, args) => {
        if (tool === 'desktop_browser_open') { url = String(args.url); opens++; return { ok: true }; }
        if (tool === 'desktop_browser_click') {
          if (args.selector === '#summary' && url === 'https://preview.invalid/') url += 'summary';
          return { ok: true };
        }
        if (tool === 'desktop_browser_screenshot') {
          shots++;
          if (navigateDuringCapture) url += '?changed';
          return captureFailure ? { ok: false, error: 'Capture unavailable' }
            : { ok: true, mediaType: 'image/png', dataB64: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aWZkAAAAASUVORK5CYII=' };
        }
        if (tool === 'desktop_browser_evaluate') {
          const value = new Function('document', `return ${String(args.expression)}`)(document());
          return { ok: true, value: JSON.stringify(value), truncated: false };
        }
        return { ok: false, code: 'not-found', error: tool };
      };
      // The product entry: the design board route's «screen check» (POST /v1/design/boards/<id> { action: 'verify-screen' }).
      const deps = {
        resolveRepository: () => ({ repoRoot: ctx.universeRoot, repoSource: 'project' as const }),
        isDirectory: () => true, store: () => store, screen: bridge,
      };
      const verify = async () => {
        const response = await handleDesignBoards(new Request(`https://nexus.test.invalid${DESIGN_BOARD_PATH_PREFIX}board`, {
          method: 'POST', body: JSON.stringify({ action: 'verify-screen', runId, recipe: { ...recipe, boardId: undefined } }),
        }), `${DESIGN_BOARD_PATH_PREFIX}board`, deps);
        return { status: response.status, body: await response.json() as Record<string, any> };
      };
      assert.deepEqual(await verifyMockScreen(recipe, runId, store, { mode: 'external-design' }), { mode: 'guide' });
      assert.equal(opens, 0);
      const ledger = [];
      // Exercise the same command a person invokes, with only the browser outside the product played.
      const lines: string[] = [], errors: string[] = [];
      const program = new Command().exitOverride();
      registerDesignCommands(program, {
        stdin: () => JSON.stringify(recipe), out: line => lines.push(line), fail: line => errors.push(line),
        call: async (method, path, body) => {
          const response = await handleDesignBoards(new Request(`https://nexus.test.invalid${path}`, {
            method, body: JSON.stringify(body),
          }), path, deps);
          return { status: response.status, body: await response.json() as Record<string, unknown> };
        },
      });
      await program.parseAsync(['node', 'eln', 'design', 'verify-screen', 'board', 'summary', runId]);
      assert.deepEqual(errors, []);
      const commandResult = JSON.parse(lines[0]!);
      assert.deepEqual(commandResult.verification, store.loadBoard('board')!.frames[0]!.verification);
      assert.equal(commandResult.verification.cards.length, 2);
      // The remaining pre-existing checks continue to exercise the route directly.
      opens = 0; shots = 0;
      for (scale of [1, 1.5]) {
        for (fixed of [false, true]) {
          const result = await verify();
          assert.equal(result.status, 200, JSON.stringify(result.body));
          assert.equal(result.body.verification.runId, runId);
          const saved = store.loadBoard('board')!.frames.find(f => f.id === 'summary')!.verification!;
          assert.deepEqual(saved, result.body.verification);
          const boardVerification = result.body.board.frames.find((f: { id: string }) => f.id === 'summary').verification;
          assert.deepEqual(boardVerification, saved);
          assert.deepEqual(saved.cards, fixed ? [] : [
            { dataEl: 'app.title', detail: 'app.title must be visible' },
            { dataEl: 'app.save', detail: 'app.save width 96 is below 120' },
          ]);
          assert.equal(saved.cards.length, fixed ? 0 : 2,
            `verification regression: expected ${fixed ? 0 : 2} cards, observed ${saved.cards.length}`);
          assert.deepEqual(saved.outside, ['note']);
          assert.equal(saved.runId, runId);
          assert.equal(saved.recipeId, 'review');
          assert.equal(saved.screenshot, 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aWZkAAAAASUVORK5CYII=');
          ledger.push(saved.cards.length);
          ctx.recorder.event('design.frame.verification', { frameId: 'summary', scale, ...saved });
        }
      }
      // A step outside the recipe's page origin is refused before the browser is touched.
      const before = opens;
      const foreign = await handleDesignBoards(new Request(`https://nexus.test.invalid${DESIGN_BOARD_PATH_PREFIX}board`, {
        method: 'POST', body: JSON.stringify({ action: 'verify-screen', runId, recipe: { ...recipe, steps: [{ kind: 'open', url: 'https://elsewhere.invalid/' }] } }),
      }), `${DESIGN_BOARD_PATH_PREFIX}board`, deps);
      assert.equal(foreign.status, 409);
      assert.equal(opens, before);
      assert.equal(opens, 4);
      assert.deepEqual(ledger, [2, 0, 2, 0]);
      assert.equal(shots, 4);
      const previous = store.loadBoard('board')!.frames[0]!.verification;
      captureFailure = true;
      assert.equal((await verify()).status, 400);
      assert.deepEqual(store.loadBoard('board')!.frames[0]!.verification, previous);
      captureFailure = false;
      navigateDuringCapture = true;
      assert.equal((await verify()).status, 400);
      assert.deepEqual(store.loadBoard('board')!.frames[0]!.verification, previous);

      return { ok: true };
    } catch (error) { return simWorldFailure(String(error)); }
  },
}];
