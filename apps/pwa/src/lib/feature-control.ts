// CHAT-OPENS-EVERY-SCREEN — the page's half: one request (open · close · focus · state of terminals, screens, the Weave canvas, the
// chat) becomes the next cell state and an answer. Pure: CellShell applies it. A screen opens as a cell beside the chat, so the
// conversation and its running answer stay where they are.
import { EVERYTHING, PAGE_FEATURES_GLOBAL, type DesktopScreen, type FeatureRequest, type FeatureResult, type OpenFeature } from '../../../../src/maturity/desktop-features';
import type { DesktopSpace } from './desktop-space';
import {
  CANVAS_CELL_ID, closeCell, focusCell, openCell,
  type CellKind, type CellPaneStatus, type CellSpec, type CellState, type DesktopCellLayoutPolicy,
} from './cell-layout';
import { pickedLauncherToStart, type DesktopTerminalLauncherStatus } from './terminal-pane-tree';

export interface PageFeatureContext {
  readonly policy: DesktopCellLayoutPolicy;
  readonly space: DesktopSpace;
  readonly screens: readonly DesktopScreen[];
  readonly launchers: readonly DesktopTerminalLauncherStatus[];
  readonly statuses: ReadonlyMap<string, CellPaneStatus>;
  readonly mint: (kind: CellKind) => string;
  readonly mintTerminalId: () => string;
  readonly label: (cell: CellSpec) => string;
  /** The screen in this cell has an edit that is not saved. */
  readonly unsaved: (cellId: string) => boolean;
}

export interface PageFeatureStep {
  readonly result: FeatureResult;
  readonly next?: CellState;
  readonly space?: DesktopSpace;
  /** PTYs to end (closed terminal cells). */
  readonly end?: readonly string[];
}

const refuse = (code: Extract<FeatureResult, { ok: false }>['code'], message: string, facts: Record<string, unknown> = {}): PageFeatureStep =>
  ({ result: { ok: false, code, message, ...facts } });

const cellFeature = (cell: CellSpec): string | null =>
  cell.kind === 'terminal' ? 'terminal' : cell.kind === 'canvas' ? 'weave' : cell.kind === 'screen' ? cell.screen?.id ?? null : null;

/** An idle or finished pane loses nothing; a pane the daemon did not describe yet counts as working. In a plain shell a silent
 *  command (a build, a copy) looks idle on the screen, so there the terminal's own word counts. */
function working(cell: CellSpec, ctx: PageFeatureContext): boolean {
  if (cell.kind !== 'terminal' || !cell.launcher || !cell.terminalId) return false;
  const status = ctx.statuses.get(cell.terminalId);
  if (cell.launcher === 'shell' && status?.commandRunning) return true;
  const state = status?.state;
  return state !== 'idle' && state !== 'done';
}

/** Nobody told whether a silent command holds this plain shell (Windows has no such answer): not known to be safe. */
const mayRun = (cell: CellSpec, ctx: PageFeatureContext): boolean =>
  cell.kind === 'terminal' && cell.launcher === 'shell' && !!cell.terminalId && !working(cell, ctx) && ctx.statuses.get(cell.terminalId)?.commandRunning === undefined;

/** A screen nobody described is not known to be safe: ask. */
const mayLose = (cell: CellSpec, ctx: PageFeatureContext): boolean =>
  ctx.unsaved(cell.id) || (cell.kind === 'screen' && !ctx.screens.find((item) => item.id === cell.screen?.id)?.edits);

export function openPageFeatures(state: CellState, ctx: PageFeatureContext): readonly OpenFeature[] {
  let terminals = 0;
  return state.cells.flatMap((cell): OpenFeature[] => {
    const feature = cellFeature(cell);
    if (!feature) return [];
    return [{
      feature, label: ctx.label(cell),
      ...(feature === 'terminal' ? { which: ++terminals, running: working(cell, ctx) } : {}),
      focused: ctx.space === 'terminal' && state.focus === cell.id, where: 'beside-chat',
    }];
  });
}

export function pageFeatureStep(state: CellState, request: FeatureRequest, ctx: PageFeatureContext): PageFeatureStep {
  const feature = request.feature ?? '';
  const args = request.args ?? {};
  const everything = feature === EVERYTHING.id;
  const mine = state.cells.filter((cell) => { const name = cellFeature(cell); return everything ? name !== null : name === feature; });
  const screen = ctx.screens.find((item) => item.id === feature);
  const label = everything ? EVERYTHING.label : feature === 'terminal' ? 'Terminal' : feature === 'weave' ? 'Weave canvas' : feature === 'chat' ? 'Chat' : screen?.label;
  const answer = (next: CellState, facts: Record<string, unknown> = {}, space: DesktopSpace = ctx.space): FeatureResult =>
    ({ ok: true, feature, label: label!, ...facts, open: openPageFeatures(next, { ...ctx, space }) });

  if (request.verb === 'state') {
    if (feature === 'chat') {
      const open: OpenFeature[] = ctx.space === 'chat' ? [{ feature: 'chat', label: 'Chat', focused: true }] : [];
      return { result: { ok: true, feature, open } };
    }
    // Asked for certain terminals: only their tiles.
    const ids = args.ids, among = Array.isArray(ids) ? { ...state, cells: state.cells.filter((cell) => cell.kind === 'terminal' && !!cell.terminalId && ids.includes(cell.terminalId)) } : state;
    return { result: { ok: true, ...(feature ? { feature } : {}), open: openPageFeatures(among, ctx).filter((row) => !feature || row.feature === feature) } };
  }
  if (!label) return refuse('unknown-feature', `There is no «${feature}» in this app.`);
  if (feature === 'chat') {
    if (request.verb === 'close') {
      if (ctx.space !== 'chat') return refuse('not-open', 'Chat is not open.', { open: openPageFeatures(state, ctx) });
      return { space: 'terminal', result: answer(state, { closed: 1 }, 'terminal') };
    }
    if (request.verb === 'open' || request.verb === 'focus') {
      const open: OpenFeature[] = [{ feature: 'chat', label: 'Chat', focused: true }, ...openPageFeatures(state, { ...ctx, space: 'chat' })];
      return { space: 'chat', result: { ...answer(state, {}, 'chat'), open } };
    }
    return refuse('unknown-verb', `«${label}» can be opened, closed, brought forward and asked for its state.`);
  }

  if (everything) {
    if (request.verb !== 'close') return refuse('unknown-verb', 'Everything can only be closed.');
    if (mine.length === 0) return { result: answer(state, { closed: 0 }) };
  }

  const room = ctx.policy.cells.maxCells - state.cells.length;
  const full = () => refuse('no-room', `The window already holds ${ctx.policy.cells.maxCells} views. Close one first.`, { open: openPageFeatures(state, ctx) });
  if (request.verb === 'open') {
    if (feature === 'terminal') {
      const count = args.count === undefined ? 1 : Number(args.count);
      if (!Number.isSafeInteger(count) || count < 1) return refuse('bad-request', 'count is a whole number from 1.');
      if (room < 1) return full();
      const agent = typeof args.agent === 'string' && args.agent ? args.agent : 'shell';
      const launcher = pickedLauncherToStart(agent, ctx.launchers);
      if (!launcher && agent !== 'shell') {
        return refuse('not-installed', `«${agent}» is not installed here.`, { installed: ctx.launchers.filter((row) => row.installed).map((row) => row.id) });
      }
      // TERMINAL-TEAM — a shell the service has started already gets its tile: the page joins it by its id and types nothing into it.
      const started = (Array.isArray(args.terminalIds) ? args.terminalIds : []).filter((id): id is string => typeof id === 'string' && /^split-[a-z0-9]+$/.test(id));
      if (started.length > room) return full();
      const opened = started.length || Math.min(count, room);
      let next = state;
      const ids: string[] = [];
      for (let i = 0; i < opened; i++) next = openCell(next, { id: (ids[ids.length] = ctx.mint('terminal')), kind: 'terminal', terminalId: started[i] ?? ctx.mintTerminalId(), launcher: launcher ?? 'shell', ...(started[i] ? { joined: true } : {}) }, ctx.policy);
      return { next, space: 'terminal', result: answer(next, { opened, ids, ...(opened < count ? { notOpened: count - opened, reason: 'no room for more' } : {}) }, 'terminal') };
    }
    if (mine[0]) {
      const next = focusCell(state, mine[0].id);
      return { next, space: 'terminal', result: answer(next, { already: true }, 'terminal') };
    }
    if (room < 1) return full();
    const next = openCell(state, screen ? { id: `screen-${screen.id}`, kind: 'screen', screen } : { id: CANVAS_CELL_ID, kind: 'canvas' }, ctx.policy);
    return { next, space: 'terminal', result: answer(next, {}, 'terminal') };
  }

  if (request.verb !== 'close' && request.verb !== 'focus') return refuse('unknown-verb', `«${label}» can be opened, closed, brought forward and asked for its state.`);
  if (mine.length === 0) return refuse('not-open', `${label} is not open.`, { open: openPageFeatures(state, ctx) });
  let chosen = mine;
  const ids = args.ids;
  if (Array.isArray(ids)) {
    chosen = mine.filter((cell) => ids.includes(cell.id) || (cell.kind === 'terminal' && !!cell.terminalId && ids.includes(cell.terminalId)));
    if (chosen.length === 0) return refuse('not-open', `${label} is not open.`, { open: openPageFeatures(state, ctx) });
  } else if (everything || (args.which === 'all' && request.verb === 'close')) chosen = mine;
  else if (args.which !== undefined) {
    const one = mine[Number(args.which) - 1];
    if (!one) return refuse('which', `Say which one: 1 to ${mine.length}.`, { open: openPageFeatures(state, ctx) });
    chosen = [one];
  } else if (mine.length > 1) {
    if (request.verb === 'close') return refuse('which', `${mine.length} are open. Ask the person which one to close, or all.`, { open: openPageFeatures(state, ctx) });
    chosen = mine.slice(-1);
  }
  if (request.verb === 'focus') {
    const next = focusCell(state, chosen[0]!.id);
    return { next, space: 'terminal', result: answer(next, {}, 'terminal') };
  }
  if (args.confirm !== true) {
    const lost = chosen.filter((cell) => working(cell, ctx) || mayRun(cell, ctx) || ((cell.kind === 'screen' || cell.kind === 'canvas') && mayLose(cell, ctx)));
    if (lost.length) {
      const what = lost.map((cell) => `${ctx.label(cell)}${cell.kind === 'terminal' ? ` ${mine.filter((row) => row.kind === 'terminal').indexOf(cell) + 1}: ${working(cell, ctx) ? 'a command is running' : 'a command may be running'}` : ': an edit is not saved'}`).join(' · ');
      return refuse('needs-confirm', what, { label, loss: lost.some((cell) => working(cell, ctx)) ? 'running' : lost.some((cell) => cell.kind !== 'terminal') ? 'unsaved' : 'unknown' });
    }
  }
  let next = state;
  for (const cell of chosen) next = closeCell(next, cell.id);
  const empty = !next.cells.some((cell) => cell.kind !== 'chat');
  const space = empty ? 'chat' : ctx.space;
  return {
    next, ...(empty ? { space: 'chat' as const } : {}),
    end: chosen.flatMap((cell) => (cell.kind === 'terminal' && cell.launcher && cell.terminalId ? [cell.terminalId] : [])),
    result: answer(next, { closed: chosen.length }, space),
  };
}

/** Let the desktop main call this page (one handler; it goes away with the shell). */
export function registerPageFeatures(target: object, handle: (request: FeatureRequest) => FeatureResult | Promise<FeatureResult>): () => void {
  const slot = target as Record<string, unknown>;
  slot[PAGE_FEATURES_GLOBAL] = handle;
  return () => { if (slot[PAGE_FEATURES_GLOBAL] === handle) delete slot[PAGE_FEATURES_GLOBAL]; };
}
