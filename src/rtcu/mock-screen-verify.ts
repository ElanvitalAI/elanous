import { replayRecipe, type PlaytestDriver, type PlaytestScope, type PlaytestStep, type PlaytestView } from '../browser-shared/browser-playtest.js';
import { frameConditions } from '../design/design-check.js';
import type { DesignStore } from '../design/design-store.js';
import { captureLayoutView, capturedLayoutDifferences, type LayoutCapture } from '../desktop-overview/rendered-layout-contract.js';

export interface MockScreenRecipe {
  readonly id: string;
  readonly boardId: string;
  readonly frameId: string;
  readonly url: string;
  readonly steps: readonly PlaytestStep[];
  readonly contract: Parameters<typeof frameConditions>[1];
}

/** The driver supplies geometry from the same scoped view as the URL. No native input or second page read.
 * Rebind on every replay so a corrected mockup can be checked without changing the navigation recipe. */
export async function verifyMockScreen(recipe: MockScreenRecipe, runId: string, store: DesignStore,
  target: { mode: 'external-design' } | {
    mode: 'canvas-api';
    driver: PlaytestDriver<PlaytestView & { capture: LayoutCapture; screenshot?: string }>;
    scope: PlaytestScope;
  }) {
  if (target.mode === 'external-design') return { mode: 'guide' } as const;
  const board = store.loadBoard(recipe.boardId);
  const frame = board?.frames.find(f => f.id === recipe.frameId);
  if (!board || !frame) throw new Error('Missing mockup frame');
  const conditions = frameConditions(frame, recipe.contract);
  const replay = await replayRecipe(target.driver, recipe.steps, { kind: 'url-is', value: recipe.url }, target.scope);
  if ('refused' in replay || 'capped' in replay) return replay;
  if (!replay.holds) return { refused: 'Unexpected screen' };
  const cards = capturedLayoutDifferences(conditions, replay.view.capture);
  const verification = { runId, recipeId: recipe.id, cards, outside: conditions.outside,
    ...(replay.view.screenshot ? { screenshot: replay.view.screenshot } : {}) };
  // Never overwrite edits made while the browser was navigating.
  const current = store.loadBoard(board.id);
  if (!current || JSON.stringify(current.frames.find(f => f.id === frame.id)) !== JSON.stringify(frame)) {
    return { refused: 'Mockup changed during replay' };
  }
  store.saveBoard({ ...current, frames: current.frames.map(f => f.id === frame.id ? { ...f, verification } : f) });
  return { mode: 'canvas-api', conditions, verification } as const;
}

/** The desktop browser bridge calls the renderer driver uses (src/tool-runtime/desktop-browser-runtimes.ts callDesktopBrowser). */
export type ScreenBridgeTool = 'desktop_browser_open' | 'desktop_browser_click' | 'desktop_browser_type' | 'desktop_browser_evaluate' | 'desktop_browser_screenshot';
export type ScreenBridgeCall = (tool: ScreenBridgeTool, args: Record<string, unknown>) => Promise<Record<string, unknown>>;

/** COEVO-DESIGN-MOCK-SCREEN-VERIFY — the renderer driver over the desktop's in-app browser: steps are the pane's own agent
 *  actions. On the expected page, bracket a PNG capture with matching URL/layout reads before attaching evidence. */
export function bridgeLayoutDriver(call: ScreenBridgeCall, expectedUrl: string): PlaytestDriver<PlaytestView & { capture: LayoutCapture; screenshot?: string }> {
  const must = async (tool: ScreenBridgeTool, args: Record<string, unknown>) => {
    const reply = await call(tool, args);
    if (reply.ok !== true) throw new Error(String(reply.error ?? reply.code ?? `${tool} failed`));
    return reply;
  };
  return {
    // The recipe's first step opens its page; nothing of an earlier replay is read before that.
    async reset() {},
    async step(step) {
      if (step.kind === 'open') await must('desktop_browser_open', { url: step.url });
      else if (step.kind === 'click') await must('desktop_browser_click', { selector: step.selector });
      else await must('desktop_browser_type', { selector: step.selector, text: step.text, clear: true });
    },
    async view() {
      const reply = await must('desktop_browser_evaluate', { expression: `(${captureLayoutView.toString()})(document)` });
      if (reply.truncated === true || typeof reply.value !== 'string') throw new Error('layout capture did not come back whole');
      const view = JSON.parse(reply.value) as PlaytestView & { capture: LayoutCapture };
      if (view.url !== expectedUrl) return view;
      const shot = await must('desktop_browser_screenshot', {});
      if (shot.mediaType !== 'image/png' || typeof shot.dataB64 !== 'string'
        || !/^[A-Za-z0-9+/]+={0,2}$/.test(shot.dataB64)) throw new Error('Screen capture unavailable');
      // Refuse navigation/layout changes between measurement and pixels instead of attaching unrelated evidence.
      const after = await must('desktop_browser_evaluate', { expression: `(${captureLayoutView.toString()})(document)` });
      if (after.truncated === true || after.value !== reply.value) throw new Error('Screen changed during capture; retry');
      return { ...view, screenshot: `data:image/png;base64,${shot.dataB64}` };
    },
  };
}

/** A recipe from the wire (the board names the board; the body names the frame, page, steps and contract). */
export function parseMockScreenRecipe(value: unknown, boardId: string): MockScreenRecipe | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const r = value as Record<string, unknown>;
  const text = (v: unknown): v is string => typeof v === 'string' && v.length > 0;
  const step = (s: unknown) => {
    const o = (s && typeof s === 'object' ? s : {}) as Record<string, unknown>;
    return (o.kind === 'open' && text(o.url)) || (o.kind === 'click' && text(o.selector)) || (o.kind === 'type' && text(o.selector) && typeof o.text === 'string');
  };
  const contract = r.contract as Record<string, unknown> | undefined;
  if (!text(r.id) || !text(r.frameId) || !text(r.url) || !Array.isArray(r.steps) || !r.steps.every(step)) return null;
  if (!contract || contract.kind !== 'layout-contract@1' || !Array.isArray(contract.visible) || !Array.isArray(contract.hidden)
    || !contract.minWidth || typeof contract.minWidth !== 'object') return null;
  return { id: r.id, boardId, frameId: r.frameId, url: r.url, steps: r.steps as PlaytestStep[], contract: contract as unknown as MockScreenRecipe['contract'] };
}
