import { expect, test } from 'bun:test';
import { readdirSync, readFileSync } from 'node:fs';
import { parse } from 'yaml';
import { program } from '../index.js';
import { SIDEBAR_NAV_ITEMS } from '../../apps/pwa/src/components/shell/sidebar-nav-menu';
import { featureTable, invalidFeatures, missingFeatures } from './feature-access.js';
import { FEATURE_ACCESS_RESTRICTED } from './feature-access-index.js';
import { restrictedFeatureIds } from '../../scripts/generate-feature-access-index.js';

// A plugin folder whose files stay out of the public copy (release/public-export.yaml keepNamed `names`), or a studio plugin whose
// plugin.json has no line under keepNamed `public`, is a studio not announced yet.
const exportRules = parse(readFileSync('release/public-export.yaml', 'utf8')) as { keepNamed?: { names?: string; public?: string[] } };
const keptNames = new RegExp(exportRules.keepNamed?.names ?? '(?!)');
function privateStudio(dir: string): boolean {
  if ((exportRules.keepNamed?.public ?? []).includes(`plugins/${dir}/plugin.json`)) return false;
  if (keptNames.test(`plugins/${dir}/`)) return true;
  let manifest: { studio?: unknown } = {};
  try { manifest = JSON.parse(readFileSync(`plugins/${dir}/plugin.json`, 'utf8')) as { studio?: unknown }; } catch { return false; }
  return manifest.studio !== undefined;
}

test('the presentation table names every shipped menu, root command and built-in marketplace item', () => {
  const rail = parse(readFileSync('graphs/policies/desktop-menu-tree.yaml', 'utf8')).rail as Array<{ id: string; route: string; action?: string; label: string }>;
  const market = JSON.parse(readFileSync('.agents/plugins/marketplace.json', 'utf8')) as { plugins: Array<{ name: string }> };
  const utilities = parse(readFileSync('graphs/policies/desktop-utilities.yaml', 'utf8')).utilities as Array<{ id: string; title: string }>;
  const items = [
    ...program.commands.map((command) => ({ id: command.name(), name: command.name() })),
    ...SIDEBAR_NAV_ITEMS.map((item) => ({ id: item.href.slice(1), name: item.label })), // 출처: sidebar href starts with '/'.
    ...rail.map((item) => ({ id: item.action ? item.id : item.route.slice(1), name: item.label })), // 출처: desktop routes start with '/'.
    ...readdirSync('plugins', { withFileTypes: true }).filter((entry) => entry.isDirectory() && !privateStudio(entry.name)).map((entry) => ({ id: entry.name, name: entry.name })),
    ...market.plugins.map((plugin) => ({ id: plugin.name, name: plugin.name })),
    ...utilities.map((utility) => ({ id: utility.id, name: utility.title })),
  ];
  const missing = missingFeatures(items, featureTable);
  if (missing.length) throw new Error(`graphs/policies/feature-access.yaml has no row for ${[...new Set(missing.map(m => m.id))].join(', ')}: add each as «open» (현재 공개 / Currently available; audience hq when only headquarters uses it) or «hidden» (아직 제공하지 않음 / Not offered yet), as the code really is`);
  // A studio that is not announced stays out of this table: the table is published, and the name must not be.
  const named = readdirSync('plugins', { withFileTypes: true }).filter((entry) => entry.isDirectory() && privateStudio(entry.name)).map((entry) => entry.name);
  // (an id that a shipped menu or command also uses, as «finance» for the finance page, keeps the row that menu needs)
  const elsewhere = new Set(items.map((item) => item.id));
  expect(named.filter((id) => !elsewhere.has(id) && featureTable.some((row) => row.id === id))).toEqual([]);
  expect(invalidFeatures(featureTable).map(row => ({ id: row.id, name: row.name }))).toEqual([]);
  expect(FEATURE_ACCESS_RESTRICTED).toEqual(restrictedFeatureIds(featureTable, program.commands));
  const tasks = featureTable.find(row => row.id === 'tasks')!;
  expect(restrictedFeatureIds([{ ...tasks, state: 'hidden' }], program.commands)).toContain('task');
  expect(featureTable.filter(row => row.name.ko.includes(' command') || row.name.en.endsWith(' command'))).toEqual([]);
});
