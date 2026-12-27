// CHAT-OPENS-EVERY-SCREEN — what a person can open, close and bring forward by asking in the chat, and the words both halves of
// the desktop app use for it. The screens come from graphs/policies/desktop-menu-tree.yaml, so a new menu row is reachable with no
// code. Pure: the desktop main (apps/desktop/src/shell/feature-control.ts) and the page (apps/pwa/src/lib/feature-control.ts) read it.
import type { DesktopMenuTree } from './desktop-menu-tree';

export type FeatureVerb = 'open' | 'close' | 'focus' | 'state' | 'act' | 'stop';

export interface FeatureRequest {
  readonly feature?: string;
  readonly verb: FeatureVerb | 'list';
  readonly args?: Readonly<Record<string, unknown>>;
}

/** One thing that is open now. */
export interface OpenFeature {
  readonly feature: string;
  readonly label: string;
  /** Which one, when a feature can be open several times (terminals: 1, 2, 3 …). */
  readonly which?: number;
  readonly focused?: boolean;
  /** A command or agent is working in it. */
  readonly running?: boolean;
  readonly where?: 'beside-chat' | 'side-panel' | 'own-window';
}

export type FeatureResult =
  | { readonly ok: true; readonly feature?: string; readonly label?: string; readonly open?: readonly OpenFeature[]; readonly [fact: string]: unknown }
  | {
    readonly ok: false;
    /** `needs-confirm` = something would be lost: ask the person, then send the same request with `confirm: true`. */
    readonly code: 'needs-confirm' | 'no-room' | 'unknown-feature' | 'unknown-verb' | 'which' | 'not-open' | 'not-installed' | 'not-ready' | 'failed' | 'bad-request';
    readonly message: string;
    readonly [fact: string]: unknown;
  };

/** What a close would lose, as a word the page can say in the person's language (`needs-confirm` answers carry it as `loss`). */
export type FeatureLoss = 'running' | 'unknown' | 'unsaved';
export const LOSS_WORDS: Readonly<Record<FeatureLoss, string>> = { running: 'A command is still running in it', unknown: 'A command may still be running in it', unsaved: 'An edit in it is not saved' };

export interface FeatureRow {
  readonly id: string;
  readonly label: string;
  readonly verbs: readonly FeatureVerb[];
  /** What the brain has to know to use it (arguments). */
  readonly note?: string;
  readonly acts?: Readonly<Record<string, string>>;
}

/** «Close everything» in one step (one question to the person, not one per kind). */
export const EVERYTHING: FeatureRow = {
  id: 'all', label: 'Everything that is open', verbs: ['close'],
  note: 'close = every open terminal, screen, panel and studio at once; the chat stays. Use it when the person says to close everything and names no kind ("다 닫아 줘", "close it all"), not `which: all` of one feature',
};

export interface DesktopScreen { readonly id: string; readonly label: string; readonly route: `/${string}`; readonly edits?: 'text' | 'own' }

/** The screens of the menu tree that open as a cell beside the chat (Chat and Terminal are the window itself). */
export function desktopScreens(tree: DesktopMenuTree): readonly DesktopScreen[] {
  return tree.rail
    .filter((item) => !item.action && !item.disabled && (item.visible || item.byWords) && item.route !== '/chat' && item.route !== '/term')
    .map(({ id, label, route, edits }) => ({ id, label, route, ...(edits ? { edits } : {}) }));
}

const SCREEN_VERBS: readonly FeatureVerb[] = ['open', 'close', 'focus', 'state'];

/** The features the page itself opens. */
export function pageFeatureRows(tree: DesktopMenuTree): readonly FeatureRow[] {
  return [
    { id: 'chat', label: 'Chat', verbs: SCREEN_VERBS, note: 'open or focus = the chat alone fills the window · close = return to the workspace beside it' },
    {
      id: 'terminal', label: 'Terminal', verbs: SCREEN_VERBS,
      note: 'open args: count (how many), agent (shell | claude | codex | agy | eln; default shell) · close and focus args: which (1, 2 … or "all" for close)',
    },
    { id: 'weave', label: 'Weave canvas', verbs: SCREEN_VERBS },
    ...desktopScreens(tree).map(({ id, label }) => ({ id, label, verbs: SCREEN_VERBS })),
  ];
}

export function isFeatureVerb(value: unknown): value is FeatureVerb {
  return value === 'open' || value === 'close' || value === 'focus' || value === 'state' || value === 'act' || value === 'stop';
}

/** The page's handler on `window` that the desktop main calls. */
export const PAGE_FEATURES_GLOBAL = 'elanousFeatures';

/** The page's line to the desktop main: close one of its own windows or panes (`elanous-feature-close <id> <n>[ confirm]` · the
 *  card's button; confirm = the person pressed «Close anyway»). The main answers with FEATURE_CLOSED_EVENT and the same number. */
export const FEATURE_CLOSE_LINE = 'elanous-feature-close';
export const FEATURE_CLOSED_EVENT = 'elanous-feature-closed';
export interface FeatureClosedDetail { readonly n: number; readonly result: FeatureResult }
export function parseFeatureCloseLine(line: string): { feature: string; n: number; confirm: boolean } | null {
  const found = new RegExp(`^${FEATURE_CLOSE_LINE} ([a-z][a-z0-9-]{0,62}) ([1-9][0-9]{0,8})( confirm)?$`).exec(line);
  return found ? { feature: found[1]!, n: Number(found[2]), confirm: found[3] !== undefined } : null;
}

/** The page's line to open one of the main's windows, or bring it to the front (`elanous-feature-open <id> <n>`). Answered as a close is. */
export const FEATURE_OPEN_LINE = 'elanous-feature-open';
export function parseFeatureOpenLine(line: string): { feature: string; n: number } | null {
  const found = new RegExp(`^${FEATURE_OPEN_LINE} ([a-z][a-z0-9-]{0,62}) ([1-9][0-9]{0,8})$`).exec(line);
  return found ? { feature: found[1]!, n: Number(found[2]) } : null;
}
