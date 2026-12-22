import { expect, test } from 'bun:test';
import registryDoc from '../../graphs/policies/desktop-utilities.yaml';
import {
  parseDesktopUtilities,
  shownUtilities,
  utilityCommandItems,
  utilityHref,
  utilityMenuRoutes,
  utilityState,
} from './desktop-utilities';

// DESKTOP-UTILITIES-MENU — expectations are literal here, not read back from the registry (rule 11).
const registry = parseDesktopUtilities(registryDoc);

test('the shipped registry offers Absorb and Notes to a normal user, under «Utilities» · Fleet comes with Advanced', () => {
  expect(registry.sectionLabel).toBe('Utilities');
  expect(registry.notes).toEqual({ listMax: 5000, resultsMax: 300, searchFileBytesMax: 1000000, searchTotalBytesMax: 20000000, noteBytesMax: 5000000,
    assetBytesMax: 15000000, assetExtensions: ['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'bmp', 'avif'] });
  expect(shownUtilities(registry, { advanced: false }).map((u) => u.id)).toEqual(['absorb', 'notes']);
  expect(shownUtilities(registry, { advanced: true }).map((u) => u.id)).toContain('fleet');
  expect(utilityCommandItems(registry, { advanced: false })).toEqual([
    { label: 'Absorb', href: '/utility/?id=absorb', kind: 'utility' },
    { label: 'Notes', href: '/utility/?id=notes', kind: 'utility' },
  ]);
  expect(utilityMenuRoutes(registry, { advanced: false })).toEqual([
    { label: 'Absorb', path: '/app/utility/?id=absorb' },
    { label: 'Notes', path: '/app/utility/?id=notes' },
  ]);
});

test('a manifest added to the registry appears everywhere; an unverified one stays hidden until advanced', () => {
  const doc = structuredClone(registryDoc) as { utilities: unknown[] };
  doc.utilities.push(
    { id: 'clipper', title: 'Clipper', summary: 'Saved web pages.', icon: 'globe', entry: { route: '/scraps' }, needs: ['daemon'], visible: true, requires: [] },
    { id: 'voice', title: 'Voice memo', summary: 'Record a memo.', icon: 'mic', entry: { view: 'notes' }, visible: false, requires: ['advanced'] },
  );
  const next = parseDesktopUtilities(doc);
  expect(utilityCommandItems(next, { advanced: false }).map((i) => i.label)).toEqual(['Absorb', 'Notes', 'Clipper']);
  expect(utilityHref(next.utilities.find((u) => u.id === 'clipper')!)).toBe('/scraps');
  expect(utilityMenuRoutes(next, { advanced: true }).map((i) => i.label)).toEqual(['Absorb', 'Notes', 'Stock indicators', 'Fleet', 'Clipper', 'Voice memo']);
});

test('an unmet need is a setup step, never an error', () => {
  const notes = registry.utilities.find((u) => u.id === 'notes')!;
  expect(utilityState(notes, { daemonUp: false, checkOk: false, folders: {} })).toMatchObject({ kind: 'setup', title: 'Start Elanous', action: 'Check again' });
  expect(utilityState(notes, { daemonUp: true, checkOk: true, folders: {} })).toMatchObject({ kind: 'setup', title: 'Choose your vault folder', action: 'Choose vault folder' });
  expect(utilityState(notes, { daemonUp: true, checkOk: true, folders: { vault: '/Users/a/Vault' } })).toEqual({ kind: 'ready' });
  const absorb = registry.utilities.find((u) => u.id === 'absorb')!;
  expect(absorb.check).toBe('/v1/intake-ledger/items');
  expect(utilityState(absorb, { daemonUp: true, checkOk: false, folders: {} })).toMatchObject({ kind: 'setup', title: 'Absorb is not available yet' });
  expect(utilityState(absorb, { daemonUp: true, checkOk: true, folders: {} })).toEqual({ kind: 'ready' });
});

test('a malformed manifest throws at load with the field named', () => {
  const bad = (patch: Record<string, unknown>) => {
    const doc = structuredClone(registryDoc) as { utilities: Record<string, unknown>[] };
    Object.assign(doc.utilities[0]!, patch);
    return () => parseDesktopUtilities(doc);
  };
  expect(bad({ icon: 'rocket' })).toThrow(/utilities\[0\]\.icon/);
  expect(bad({ entry: { view: 'paint' } })).toThrow(/not a built-in view/);
  expect(bad({ entry: { view: 'notes', route: '/x' } })).toThrow(/exactly one of view or route/);
  expect(bad({ visible: false, requires: [] })).toThrow(/nothing could reveal it/);
  expect(bad({ id: 'Bad Id' })).toThrow(/lower-case/);
  expect(bad({ needs: [{ folder: 'vault' }] })).toThrow(/label/);
  const dup = structuredClone(registryDoc) as { utilities: Record<string, unknown>[] };
  dup.utilities.push({ ...dup.utilities[0]! });
  expect(() => parseDesktopUtilities(dup)).toThrow(/repeats the id «absorb»/);
});

// DESKTOP-DEFAULT-HOME-GENERIC: the stock indicators view is an opt-in utility — absent for a new person, back with Advanced.
test('stock indicators is a hidden utility: not offered to a new person, offered with Settings → Advanced', () => {
  expect(shownUtilities(registry, { advanced: false }).map((u) => u.id)).not.toContain('stock-indicators');
  const stock = shownUtilities(registry, { advanced: true }).find((u) => u.id === 'stock-indicators');
  expect(stock?.entry).toEqual({ view: 'stock' });
  expect(stock?.needs).toEqual([]);
});
