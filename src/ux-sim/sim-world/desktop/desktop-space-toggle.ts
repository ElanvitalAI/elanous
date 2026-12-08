import {
  adoptOpenedTerminal, cellLayoutPolicy, defaultCellState, openCell,
} from '../../../../apps/pwa/src/lib/cell-layout.js';
import {
  desktopModeTransition, desktopModeView, desktopSpaceCells, desktopSpaceFocus,
  initialDesktopMode, requestedTerminalCount, saveDesktopSpace, REQUEST_TERMINALS_EVENT,
} from '../../../../apps/pwa/src/lib/desktop-space.js';
import { parseDesktopMenuTree } from '../../../maturity/desktop-menu-tree.js';
import menuPolicy from '../../../../graphs/policies/desktop-menu-tree.yaml';
import { renderPwa } from './overview-render.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'DESKTOP-SPACE-TOGGLE',
  title: 'Chat and Terminal share a conversation across mode selection',
  async run(ctx) {
    const policy = cellLayoutPolicy();
    const menu = parseDesktopMenuTree(menuPolicy);
    const project = 'demo';
    const conversation = 'demo-conversation';
    const mint = (kind: string) => `${kind}-main`;
    const entries = new Map<string, string>();
    const storage = {
      getItem: (key: string) => entries.get(key) ?? null,
      setItem: (key: string, value: string) => { entries.set(key, value); },
    };
    const initial = initialDesktopMode(storage, project, null);
    const agentPty = openCell(defaultCellState(policy, mint), {
      id: 'codex-cell', kind: 'terminal', terminalId: 'split-codex', launcher: 'codex',
    }, policy);
    const passive = desktopModeTransition(initial, { kind: 'pty-opened' });
    const count = requestedTerminalCount({ count: 2 });
    if (count === null) return { ok: false, diff: JSON.stringify({ count }), reason: 'Structured intent was rejected' };
    const terminal = desktopModeTransition(passive, { kind: 'request-terminals', count });
    saveDesktopSpace(storage, project, terminal);
    const bridge = desktopSpaceFocus({ sessionId: 'split-codex' });
    const focused = bridge && adoptOpenedTerminal(agentPty, bridge.sessionId, policy, mint);
    const back = desktopModeTransition(terminal, { kind: 'back' });
    const scene = (mode: typeof initial) => ({ ...desktopModeView(mode), project, conversation });
    const actual = {
      startupRoute: menu.defaultRoute,
      // DESKTOP-BROWSER-RAIL (#43071) added a rail ACTION whose route is /chat — a main-area
      // cell opener, not a screen. The scene snapshots rail screens (Chat · Terminal), so
      // action entries are excluded from `entries` while startupRoute still compares /chat.
      entries: menu.rail.filter((entry) => ['/chat', '/term'].includes(entry.route) && !('action' in entry)).map((entry) => entry.label),
      initial: scene(initial),
      passive: scene(passive),
      passiveTiles: desktopSpaceCells(passive, agentPty.cells).map((cell) => cell.kind),
      split: desktopModeTransition(initial, { kind: 'split' }),
      terminal: scene(terminal),
      terminalTiles: desktopSpaceCells(terminal, agentPty.cells).map((cell) => cell.terminalId),
      focus: focused?.focus,
      back: scene(back),
      remembered: initialDesktopMode(storage, project, null),
      otherProject: initialDesktopMode(storage, 'other', null),
      newChat: initialDesktopMode(storage, project, null, true),
      terminalEntry: initialDesktopMode(storage, 'other', 'terminal'),
    };
    const chatScene = { activeEntry: '/chat', leftList: 'conversations', chatPlacement: 'center', project, conversation };
    const expected = {
      startupRoute: '/chat',
      entries: ['Chat', 'Terminal'],
      initial: chatScene,
      passive: chatScene,
      passiveTiles: ['chat'],
      split: 'terminal',
      terminal: { activeEntry: '/term', leftList: 'session-tree', chatPlacement: 'right-top', project, conversation },
      terminalTiles: ['split-codex'],
      focus: 'codex-cell',
      back: chatScene,
      remembered: 'terminal',
      otherProject: 'chat',
      newChat: 'chat',
      terminalEntry: 'terminal',
    };
    ctx.recorder.event('desktop.mode.check', { actual, expected });
    if (JSON.stringify(actual) !== JSON.stringify(expected)) {
      return { ok: false, diff: JSON.stringify({ actual, expected }), reason: 'Desktop mode, navigation, or conversation continuity regressed' };
    }
    const page = await renderPwa('../../../../apps/pwa/src/components/cells/CellShell.tsx', 'CellShell', () => ({}), {
      desktopSpaces: true,
      children: 'Conversation content',
      navigation: (mode: typeof initial) => desktopModeView(mode).leftList,
    }, { sessionId: conversation, url: `http://device/app/chat/?project=${project}` });
    try {
      const node = page.doc.querySelector('[data-chat-placement="center"]');
      const read = () => ({
        placement: node?.getAttribute('data-chat-placement'),
        conversation: node?.getAttribute('data-conversation-id'),
        list: page.doc.querySelector('[data-desktop-list]')?.getAttribute('data-desktop-list'),
        tiles: page.doc.querySelectorAll('[data-cell-kind="terminal"]').length,
      });
      await page.act(() => {
        page.window.dispatchEvent(new page.window.CustomEvent(REQUEST_TERMINALS_EVENT, { detail: { count } }));
      });
      const opened = read();
      await page.act(() => {
        const back = [...page.doc.querySelectorAll('button')].find((button) => button.textContent === 'Back to chat');
        back?.click();
      });
      const returned = read();
      ctx.recorder.event('desktop.mode.render', { opened, returned });
      if (opened.conversation !== conversation || opened.placement !== 'right-top' || opened.list !== 'session-tree'
        || opened.tiles !== count || returned.conversation !== conversation || returned.placement !== 'center'
        || returned.list !== 'conversations') {
        return { ok: false, reason: 'The mounted chat did not follow the mode', diff: JSON.stringify({ opened, returned }) };
      }
    } finally {
      await page.close();
    }
    return { ok: true };
  },
}];
