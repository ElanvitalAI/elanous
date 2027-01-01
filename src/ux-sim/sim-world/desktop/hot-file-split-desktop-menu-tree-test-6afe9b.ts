import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import policy from '../../../../graphs/policies/desktop-menu-tree.yaml';
import {
  desktopRailRows,
  desktopRailShown,
  groupChatsByProject,
  isOperationalSession,
  parseDesktopMenuTree,
} from '../../../maturity/desktop-menu-tree.js';
import { OLD_ENTRY_HELP } from '../old-entries.js';
import type { SimWorldScenario } from '../types.js';

// HOT-FILE-SPLIT-DESKTOP-MENU-TREE-TEST-6AFE9B — the menu-tree tests are split by feature, and the parser is unchanged.
// Expectations are written out here, not read back from the policy.
const MATURITY = join(import.meta.dir, '../../../maturity');
const OWNERS: Record<string, readonly string[]> = {
  'desktop-menu-tree.test.ts': ['a malformed policy throws at load'],
  'desktop-menu-tree-chats.test.ts': ['are operational', 'Chat groups by project'],
  'desktop-menu-tree-rail-emoji.test.ts': ['the rail is emoji items in order', 'a malformed emoji rail throws at load', 'the Browser rail item'],
};
const FOREIGN: Record<string, readonly string[]> = {
  'desktop-menu-tree.test.ts': ['are operational', 'Chat groups by project', 'the rail is emoji items in order', 'a malformed emoji rail'],
  'desktop-menu-tree-chats.test.ts': ['emoji', 'a malformed policy'],
  'desktop-menu-tree-rail-emoji.test.ts': ['are operational', 'Chat groups by project'],
};

/** The rail of 2026-12-31 in its order. A new item may stand anywhere between them. */
const RAIL = ['home', 'chats', 'bots', 'terminal', 'browser', 'design', 'rooms', 'saved', 'apps', 'utilities', 'automations', 'settings'];
const oldRail = (event: unknown): string => {
  const { top, bottom } = desktopRailRows(parseDesktopMenuTree(event), { advanced: false });
  return [...top, ...bottom].map((row) => row.entry.id).filter((id) => RAIL.includes(id)).join();
};

function splitProblems(): string[] {
  const problems: string[] = [];
  for (const [file, owned] of Object.entries(OWNERS)) {
    const path = join(MATURITY, file);
    if (!existsSync(path)) { problems.push(`${file} missing`); continue; }
    const text = readFileSync(path, 'utf8');
    for (const name of owned) if (!text.includes(name)) problems.push(`${file} lacks «${name}»`);
    for (const name of FOREIGN[file] ?? []) if (text.includes(name)) problems.push(`${file} still holds «${name}»`);
  }
  return problems;
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'HOT-FILE-SPLIT-DESKTOP-MENU-TREE-TEST-6AFE9B',
  title: 'desktop-menu-tree tests split by feature; the parser gives the same tree',
  async run(ctx) {
    const problems = splitProblems();
    // Synthetic event: the policy is written into the test universe and read back into the real parser.
    const root = ctx.universeRoot || join(process.env.TMPDIR ?? '/tmp', `menu-tree-split-${ctx.seed}`);
    mkdirSync(root, { recursive: true });
    const path = join(root, 'desktop-menu-tree-event.json');
    writeFileSync(path, JSON.stringify(policy));
    const event = JSON.parse(readFileSync(path, 'utf8')) as Record<string, any>;
    const tree = parseDesktopMenuTree(event);
    const routes = ['/overview', '/home', '/search', '/chat', '/copilot', '/term', '/apps', '/settings', '/ops/release'];
    const shown = routes.filter((route) => desktopRailShown(tree, route, { advanced: false }));
    if (JSON.stringify(shown) !== JSON.stringify(['/overview', '/home', '/chat', '/copilot', '/term', '/apps', '/settings'])) problems.push(`rail changed: ${shown.join(',')}`);
    if (tree.defaultRoute !== '/chat') problems.push(`default route ${tree.defaultRoute}`);
    if (oldRail(event) !== RAIL.join()) problems.push(`the old rail items or their order changed: ${oldRail(event)}. ${OLD_ENTRY_HELP}`);
    // The comparison itself, through the real parser: one item more is no change, an old one gone or in another place is.
    const rail = event.rail as Record<string, any>[], apps = rail.findIndex((row) => row.id === 'apps'), rooms = rail.findIndex((row) => row.id === 'rooms');
    const swapped = rail.map((row, index) => index === apps ? rail[rooms]! : index === rooms ? rail[apps]! : row);
    const seen = [[...rail.slice(0, apps), { ...rail[apps], id: 'tomorrow', label: 'Tomorrow', route: '/tomorrow' }, ...rail.slice(apps)], swapped]
      .map((next) => oldRail({ ...event, rail: next }) === RAIL.join());
    if (seen.join() !== 'true,false') problems.push(`the comparison does not tell an added item from a moved one: ${seen.join()}`);
    if (!isOperationalSession(tree, { id: 'elanous-burst-128/OP-7f3a' }) || isOperationalSession(tree, { id: 'a', title: 'Plan the Busan trip' })) problems.push('operational sessions changed');
    const groups = groupChatsByProject(tree, [{ id: 's1', lastTurnAt: '2026-12-03T10:00:00Z' }], [], { advanced: false });
    if (groups.map((g) => g.label).join() !== 'No project') problems.push('chat grouping changed');
    // E1: a malformed event is still refused the same way.
    event.version = 2;
    let refused = false;
    try { parseDesktopMenuTree(event); } catch (err) { refused = /version must be 1/.test(String(err)); }
    if (!refused) problems.push('malformed policy accepted');
    ctx.recorder.event('desktop-menu-tree.split', { problems: problems.length });
    return problems.length === 0 ? { ok: true } : { ok: false, diff: problems.join(' · ') };
  },
}];
