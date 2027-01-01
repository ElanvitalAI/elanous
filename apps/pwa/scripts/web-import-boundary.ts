import ts from 'typescript';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

/** Follow the page's actual TypeScript imports, including type-only imports. Server implementations must not enter its program. */
export function inspectWebImportBoundary(root: string): string[] {
  const entries = ['apps/pwa/src/nexus/client.ts', 'apps/pwa/src/lib/answer-failure.ts', 'apps/pwa/src/lib/saved-client.ts', 'apps/pwa/src/lib/saved-ideas.ts'];
  const program = ts.createProgram(entries.map(file => resolve(root, file)), { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext, moduleResolution: ts.ModuleResolutionKind.Bundler, skipLibCheck: true, jsx: ts.JsxEmit.Preserve, noEmit: true });
  const files = new Set(program.getSourceFiles().map(file => file.fileName.replaceAll('\\', '/')));
  const problems: string[] = [];
  for (const file of ['src/kit/quality/index.ts', 'src/acp/turn-failure.ts', 'src/saved/store.ts']) {
    if (files.has(resolve(root, file).replaceAll('\\', '/'))) problems.push(`server implementation in web program: ${file}`);
  }
  const pkg = JSON.parse(readFileSync(resolve(root, 'apps/pwa/package.json'), 'utf8')) as { devDependencies?: Record<string, string> };
  for (const name of ['linkedom', 'jsdom', '@types/jsdom']) {
    if (!pkg.devDependencies?.[name]) problems.push(`missing PWA build dependency: ${name}`);
  }
  return problems;
}
