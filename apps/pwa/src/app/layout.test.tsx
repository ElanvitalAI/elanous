import { expect, test } from 'bun:test';
import ts from 'typescript';
import { routeMaturity } from '../lib/route-maturity';

// The root layout imports browser providers and Next's build-only font loader.
// Inspect the JSX wiring here; the live banner's pathname rendering is tested
// in role-surfaces.test.tsx without replacing those providers.
test('root layout places the route-selected banner before every page', async () => {
  const source = await Bun.file(new URL('./layout.tsx', import.meta.url)).text();
  const file = ts.createSourceFile('layout.tsx', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const imports = file.statements.filter(ts.isImportDeclaration);
  expect(imports.some((entry) => entry.moduleSpecifier.getText(file) === "'@/components/shell/MaturityBanner'"
    && entry.importClause?.namedBindings && ts.isNamedImports(entry.importClause.namedBindings)
    && entry.importClause.namedBindings.elements.some((element) => element.name.text === 'MaturityBanner'))).toBe(true);

  let appShellChildren: ts.JsxChild[] | undefined;
  const visit = (node: ts.Node): void => {
    if (ts.isJsxElement(node) && node.openingElement.tagName.getText(file) === 'AppShell') {
      appShellChildren = [...node.children];
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  expect(appShellChildren).toBeDefined();
  const children = appShellChildren!.filter((node) => !ts.isJsxText(node) || node.getText(file).trim());
  // The relay traffic notice stands on top; WIN-NATIVE-FALLBACK: then the limited-mode banner, the maturity banner, then the page inside the «WSL 필요» gate.
  expect(children).toHaveLength(4);
  expect(ts.isJsxSelfClosingElement(children[0]!) && children[0]!.tagName.getText(file) === 'RelayTrafficNotice').toBe(true);
  expect(ts.isJsxSelfClosingElement(children[1]!) && children[1]!.tagName.getText(file) === 'LimitedModeBanner').toBe(true);
  expect(ts.isJsxSelfClosingElement(children[2]!) && children[2]!.tagName.getText(file) === 'MaturityBanner').toBe(true);
  const gate = children[3]!;
  expect(ts.isJsxElement(gate) && gate.openingElement.tagName.getText(file) === 'WslRequiredGate').toBe(true);
  const inner = ts.isJsxElement(gate) ? gate.children.filter((node) => !ts.isJsxText(node) || node.getText(file).trim()) : [];
  expect(inner.length === 1 && ts.isJsxExpression(inner[0]!) && inner[0]!.expression?.getText(file) === 'children').toBe(true);
  expect(routeMaturity('/settings')).toBe('beta');
  expect(routeMaturity('/morning')).toBeUndefined();
  expect(routeMaturity('/chat')).toBe('stable');
});

test('theme boot paints an explicit Mocha choice and migrates the bare legacy default', async () => {
  const source = await Bun.file(new URL('./layout.tsx', import.meta.url)).text();
  const script = source.match(/const THEME_BOOT_SCRIPT = `([^`]+)`/)?.[1];
  expect(script).toBeDefined();
  const paint = (saved: string | null, dark = false) => {
    const document = { documentElement: { dataset: { theme: '' } } };
    new Function('localStorage', 'document', 'matchMedia', script!)(
      { getItem: (key: string) => key === 'elanous.pwa.theme' ? saved : null },
      document,
      () => ({ matches: dark }),
    );
    return document.documentElement.dataset.theme;
  };

  expect(paint(null)).toBe('elanous-light');
  expect(paint('catppuccin-mocha')).toBe('elanous-light');
  expect(paint('elanous', true)).toBe('elanous-dark');
  expect(paint('nord-light')).toBe('nord-light');
  expect(paint('selected:catppuccin-mocha')).toBe('catppuccin-mocha');
});
