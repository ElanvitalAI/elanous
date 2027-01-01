// A server without the pages' packages measured nothing: the run says so instead of leaving every desktop scene red.
import { afterAll, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { onlyToolsMissing, PAGES_PACKAGES, pagesPackagesMissing, TOOL_MISSING } from './scene-tools.js';

const root = mkdtempSync(join(tmpdir(), 'pages-packages-'));
afterAll(() => rmSync(root, { recursive: true, force: true }));
mkdirSync(join(root, 'apps/pwa'), { recursive: true });
writeFileSync(join(root, 'apps/pwa/package.json'), JSON.stringify({ dependencies: { react: '1', '@scope/ui': '1' }, devDependencies: { 'react-test-renderer': '1' } }));

const lacking = `${TOOL_MISSING}${PAGES_PACKAGES}`;
const said = [
  "Cannot find package 'react' imported from /x/apps/pwa/src/components/cells/CellShell.tsx",
  "module load failed: Cannot find package 'react' imported from /x/DesktopHome.tsx",
  "Cannot find module 'react-test-renderer'", "ResolveMessage: Cannot find module 'react/jsx-dev-runtime' from '/x.tsx'", "Cannot find module '@scope/ui'",
];

test('the pages packages are not installed: the run names them, and nothing was measured', () => {
  for (const text of said) expect(pagesPackagesMissing(text, root)).toBe(lacking);
  expect(onlyToolsMissing([{ status: 'fail', verdicts: { graph: 'infra-error', legacy: 'infra-error' }, firstDiff: lacking }])).toBe(PAGES_PACKAGES);
});

test('a real fault stays red: another package, a file, a quoted error, or an installed package', () => {
  for (const text of ["Cannot find package 'left-pad' imported from /x.ts", "Cannot find module './cells.js' from '/x.ts'", "expected [] got [\"Cannot find package 'react'\"]", null])
    expect(pagesPackagesMissing(text, root)).toBeNull();
  for (const name of ['react', 'react-test-renderer', '@scope/ui']) mkdirSync(join(root, 'apps/pwa/node_modules', name), { recursive: true });
  for (const text of said) expect(pagesPackagesMissing(text, root)).toBeNull();
});
