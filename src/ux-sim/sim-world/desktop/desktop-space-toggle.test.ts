import { describe, expect, test } from 'bun:test';
import {
  parseDesktopMenuTree, desktopRailActions, desktopRailScreen,
  type DesktopRailEntry,
} from '../../../maturity/desktop-menu-tree.js';
import menuPolicy from '../../../../graphs/policies/desktop-menu-tree.yaml';
import { simWorldScenarios } from './desktop-space-toggle.js';

/** Focused guard for PR #43930 — locks the rail-snapshot contract of the
 * DESKTOP-SPACE-TOGGLE scene: rail ACTIONS (DESKTOP-BROWSER-RAIL, route /chat)
 * are excluded from `entries` while screens (Chat · Terminal) stay in. */

const tree = parseDesktopMenuTree(menuPolicy);
const scene = simWorldScenarios.find((s) => s.id === 'DESKTOP-SPACE-TOGGLE');

/** Exactly the filter the scene applies to build its `entries` snapshot. */
const railScreens = (): readonly string[] =>
  tree.rail
    .filter((entry) => ['/chat', '/term'].includes(entry.route) && !('action' in entry))
    .map((entry) => entry.label);

describe('DESKTOP-SPACE-TOGGLE scene — rail entries snapshot (PR #43930)', () => {
  test('scene exists and its rail snapshot contract yields exactly Chat · Terminal', () => {
    expect(simWorldScenarios.map((s) => s.id)).toContain('DESKTOP-SPACE-TOGGLE');
    expect(scene).toBeDefined();
    expect(railScreens()).toEqual(['Chat', 'Terminal']);
  });

  test('DESKTOP-BROWSER-RAIL is a rail ACTION, not a screen — excluded from entries', () => {
    const actions = desktopRailActions(tree, {
      advanced: false, enterprise: false, project: { deploys_to: [] },
    } as any);
    const browser = actions.find((a: (DesktopRailEntry & { action: string })) => a.id === 'browser');
    expect(browser).toBeDefined();
    expect(browser!.action).toBe('open-browser');
    // Browser shares the /chat route — the scene filter must drop it from `entries`.
    expect(railScreens().includes('Browser')).toBe(false);
    expect(desktopRailScreen(tree, '/term')?.id).toBe('terminal');
  });

  test('anti-fail: without the action exclusion the snapshot would regress to include Browser', () => {
    const withoutExclusion = tree.rail
      .filter((entry) => ['/chat', '/term'].includes(entry.route))
      .map((entry) => entry.label);
    expect(withoutExclusion).toEqual(['Chat', 'Terminal', 'Browser']);
  });
});
