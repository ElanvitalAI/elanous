// DESKTOP-RAIL-EMOJI-MENU (polish goal · Figma xq2JyLt9… Page 1 · 5:55 · 11:75 · 대표 12-08) — sim scene over the REAL menu
// policy (graphs/policies/desktop-menu-tree.yaml) and the REAL rail rules (src/maturity/desktop-menu-tree.ts) the PWA rail
// (apps/pwa/src/components/shell/DesktopRail.tsx) draws from. The rendered rail is proved by DesktopRail.test.tsx.
// Done-when: a normal user's rail is eleven rows in order — 🏠 Home · 💬 Chat · 🖥️ Terminal · 🌐 Browser · 🎨 Design ·
//            🏢 Rooms (disabled) · 🔖 Saved things · 🧩 Apps · 🗂️ Utilities · ⏰ Automations · 🔧 Settings (bottom).
// Done-when: Overview · Work · Copilot (Home) · Project (Chat) · Agents (Apps) · Space (Settings) stay reachable inside
//            their item and light it; Files stays in Utilities (the registry under it).
// Done-when: a synthetic click walk — every enabled row goes to a page that exists, Browser stays the one action on the
//            cells page, Rooms goes nowhere; the Electron menu (⌘0…⌘6) is unchanged.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { desktopRailOwner, desktopRailRows, desktopRailTarget, parseDesktopMenuTree, type DesktopRailEntry } from '../../../maturity/desktop-menu-tree.js';
import { parseDesktopUtilities, shownUtilities, utilityHref } from '../../../maturity/desktop-utilities.js';
import type { SimWorldScenario } from '../types.js';

const REPO_ROOT = join(import.meta.dir, '../../../..');
/** A click on a rail row — through desktopRailTarget, the same function DesktopRail draws its rows from. */
const clickWith = (firstUtilityHref: string | null) => (entry: DesktopRailEntry): string => {
  const target = desktopRailTarget(entry, { project: 'p1', firstUtilityHref, modeQuery: 'mode' });
  return target.kind === 'none' ? 'nothing' : target.kind === 'action' ? `action:${target.action}@${target.route}` : `go:${target.href}`;
};
const pageExists = (route: string): boolean => existsSync(join(REPO_ROOT, 'apps/pwa/src/app', route.slice(1), 'page.tsx'));

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'DESKTOP-RAIL-EMOJI-MENU',
  title: 'The desktop rail is eleven items in the policy order — older destinations kept inside Home · Chat · Apps · Settings',
  async run(ctx) {
    const failures: string[] = [];
    const check = (name: string, actual: unknown, expected: unknown): void => {
      ctx.recorder.event('desktop.check', { name, actual, expected });
      if (JSON.stringify(actual) !== JSON.stringify(expected)) failures.push(`${name}: got ${JSON.stringify(actual)} want ${JSON.stringify(expected)}`);
    };
    const tree = parseDesktopMenuTree(parse(readFileSync(join(REPO_ROOT, 'graphs/policies/desktop-menu-tree.yaml'), 'utf8')));

    // 1 · order, glyphs, Settings at the bottom — a personal user and an enterprise member see the same eleven.
    for (const [who, context] of [['personal', { advanced: false }], ['enterprise', { advanced: false, enterprise: true }]] as const) {
      const rows = desktopRailRows(tree, context);
      check(`${who}: eleven rows in order`, [...rows.top, ...rows.bottom].map((r) => `${r.entry.emoji} ${r.entry.label}${r.entry.disabled ? ' (disabled)' : ''}`),
        ['🏠 Home', '💬 Chat', '🤖 Bots', '🖥️ Terminal', '🌐 Browser', '🎨 Design', '🏢 Rooms', '🔖 Saved things', '🧩 Apps', '🗂️ Utilities', '⏰ Automations', '🔧 Settings']);
      check(`${who}: Settings alone at the bottom`, rows.bottom.map((r) => r.entry.id), ['settings']);
    }

    // 2 · Figma E — the older destinations are inside their item and light it.
    const rows = desktopRailRows(tree, { advanced: false });
    const all = [...rows.top, ...rows.bottom];
    check('older destinations inside their item', Object.fromEntries(all.filter((r) => r.inside.length).map((r) => [r.entry.label, r.inside.map((c) => c.label)])),
      { Home: ['Overview', 'Work', 'Copilot'], Chat: ['Project'], Apps: ['Agents'], Settings: ['Space'] });
    check('an inside route lights its owner', ['/overview', '/work', '/copilot', '/project', '/design-check', '/agents', '/space'].map((r) => desktopRailOwner(tree, r)?.label),
      ['Home', 'Home', 'Home', 'Chat', 'Design', 'Apps', 'Settings']);

    // 3 · synthetic click walk over every row (in project p1) and every inside link — the real utilities registry.
    const utilities = shownUtilities(parseDesktopUtilities(parse(readFileSync(join(REPO_ROOT, 'graphs/policies/desktop-utilities.yaml'), 'utf8'))), { advanced: false });
    const firstUtility = utilities[0] ? utilityHref(utilities[0]) : null;
    const walk = all.map((r) => `${r.entry.label} → ${clickWith(firstUtility)(r.entry)}`);
    check('click walk', walk, ['Home → go:/home', 'Chat → go:/chat/?mode=chat', 'Bots → go:/bots', 'Terminal → go:/term', 'Browser → action:open-browser@/chat', 'Design → go:/design',
      'Rooms → go:/rooms', 'Saved things → go:/saved', 'Apps → go:/apps?project=p1', `Utilities → go:${firstUtility}`, 'Automations → go:/automations', 'Settings → go:/settings']);
    const missing = [...all.filter((r) => !r.entry.disabled && !r.entry.action).map((r) => r.entry.route), ...all.flatMap((r) => r.inside.map((c) => c.route))].filter((route) => !pageExists(route));
    check('every enabled row and inside link lands on a page that exists', missing, []);

    // 4 · the Electron application menu (its own list) is untouched: ⌘0 Overview … ⌘6 Copilot.
    check('Electron menu unchanged', tree.menu.map((m) => `${m.label} ${m.accelerator}`),
      ['Overview CmdOrCtrl+0', 'Chat CmdOrCtrl+1', 'Space CmdOrCtrl+2', 'Terminal CmdOrCtrl+3', 'Agents CmdOrCtrl+4', 'Project CmdOrCtrl+5', 'Copilot CmdOrCtrl+6']);

    if (failures.length) return { ok: false, diff: failures.join('\n'), reason: failures[0] };
    return { ok: true };
  },
}];
