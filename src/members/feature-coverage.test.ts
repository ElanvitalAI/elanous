import { expect, test } from 'bun:test';
import { readdirSync, readFileSync } from 'node:fs';
import { parse } from 'yaml';
import { program } from '../index.js';
import { SIDEBAR_NAV_ITEMS } from '../../apps/pwa/src/components/shell/sidebar-nav-menu';
import { featureTable, invalidFeatures, missingFeatures } from './feature-access.js';
import { FEATURE_ACCESS_RESTRICTED } from './feature-access-index.js';
import { restrictedFeatureIds } from '../../scripts/generate-feature-access-index.js';

test('the presentation table names every shipped menu, root command and built-in marketplace item', () => {
  const rail = parse(readFileSync('graphs/policies/desktop-menu-tree.yaml', 'utf8')).rail as Array<{ id: string; route: string; action?: string; label: string }>;
  const market = JSON.parse(readFileSync('.agents/plugins/marketplace.json', 'utf8')) as { plugins: Array<{ name: string }> };
  const utilities = parse(readFileSync('graphs/policies/desktop-utilities.yaml', 'utf8')).utilities as Array<{ id: string; title: string }>;
  const items = [
    ...program.commands.map((command) => ({ id: command.name(), name: command.name() })),
    ...SIDEBAR_NAV_ITEMS.map((item) => ({ id: item.href.slice(1), name: item.label })), // 출처: sidebar href starts with '/'.
    ...rail.map((item) => ({ id: item.action ? item.id : item.route.slice(1), name: item.label })), // 출처: desktop routes start with '/'.
    ...readdirSync('plugins', { withFileTypes: true }).filter((entry) => entry.isDirectory()).map((entry) => ({ id: entry.name, name: entry.name })),
    ...market.plugins.map((plugin) => ({ id: plugin.name, name: plugin.name })),
    ...utilities.map((utility) => ({ id: utility.id, name: utility.title })),
  ];
  expect(missingFeatures(items, featureTable)).toEqual([]);
  expect(invalidFeatures(featureTable).map(row => ({ id: row.id, name: row.name }))).toEqual([]);
  expect(FEATURE_ACCESS_RESTRICTED).toEqual(restrictedFeatureIds(featureTable, program.commands));
  const tasks = featureTable.find(row => row.id === 'tasks')!;
  expect(restrictedFeatureIds([{ ...tasks, state: 'hidden' }], program.commands)).toContain('task');
  expect(featureTable.filter(row => row.name.ko.includes(' command') || row.name.en.endsWith(' command'))).toEqual([]);
});
