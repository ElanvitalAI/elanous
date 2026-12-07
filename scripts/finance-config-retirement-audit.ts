import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import ts from 'typescript';

export interface RetirementSource {
  path: string;
  source: string;
}

export interface FinanceRetirementAudit {
  status: 'complete' | 'pending' | 'scope-stop';
  inScopeRequiredFiles: string[];
  outOfScopeRequiredFiles: string[];
}

// The retirement can change the config contract, defaults, loader and writer.
// A consumer elsewhere needs a separate scope decision.
const configScope = new Set([
  'src/user-config.ts',
  'src/user-config/schema.ts',
  'src/user-config/types.ts',
  'src/user-config/write.ts',
]);

const financeSettings = new Set([
  'enabled', 'autoLoop', 'dig', 'kg', 'replay', 'conatusNativePort',
  'secContactEmail', 'liveOrders', 'relaxedGates', 'dispatch',
]);

function nameOf(node: ts.Node | undefined): string | undefined {
  if (node && (ts.isIdentifier(node) || ts.isStringLiteral(node))) return node.text;
}

function accessedProperty(node: ts.Node): string | undefined {
  if (ts.isPropertyAccessExpression(node)) return node.name.text;
  if (ts.isElementAccessExpression(node) && ts.isStringLiteral(node.argumentExpression)) {
    return node.argumentExpression.text;
  }
}

function referencesFinanceConfig({ path, source }: RetirementSource): boolean {
  if (!/finance|FinanceConfig|FINANCE_DEFAULTS/.test(source)) return false;
  const file = ts.createSourceFile(path, source, ts.ScriptTarget.Latest, true);

  function visit(node: ts.Node): true | undefined {
    if (ts.isIdentifier(node) && (node.text === 'FinanceConfig' || node.text === 'FINANCE_DEFAULTS')) {
      return true;
    }
    if (accessedProperty(node) === 'finance') return true;
    if (ts.isBindingElement(node) && ts.isObjectBindingPattern(node.parent)
      && nameOf(node.propertyName ?? node.name) === 'finance') {
      return true;
    }
    if (ts.isPropertyAssignment(node) && nameOf(node.name) === 'finance'
      && ts.isObjectLiteralExpression(node.initializer)
      && node.initializer.properties.some(property => financeSettings.has(nameOf(property.name) ?? ''))) {
      return true;
    }
    return ts.forEachChild(node, visit);
  }

  return visit(file) === true;
}

export function auditFinanceConfigRetirement(
  sources: Iterable<RetirementSource>,
): FinanceRetirementAudit {
  const inScope = new Set<string>();
  const outOfScope = new Set<string>();
  for (const source of sources) {
    if (!referencesFinanceConfig(source)) continue;
    const required = configScope.has(source.path) ? inScope : outOfScope;
    required.add(source.path);
  }

  let status: FinanceRetirementAudit['status'] = 'complete';
  if (outOfScope.size > 0) status = 'scope-stop';
  else if (inScope.size > 0) status = 'pending';

  return {
    status,
    inScopeRequiredFiles: [...inScope].sort(),
    outOfScopeRequiredFiles: [...outOfScope].sort(),
  };
}

// Inspect the working tree, including new files that have not been staged.
function* readSources(root: string): Iterable<RetirementSource> {
  const glob = new Bun.Glob('**/*.{ts,tsx,mts,cts,js,jsx,mjs,cjs}');
  for (const directory of ['src', 'scripts']) {
    const cwd = join(root, directory);
    // A missing or unreadable scan root must fail the command.
    readdirSync(cwd);
    for (const relative of glob.scanSync({ cwd })) {
      yield { path: `${directory}/${relative}`, source: readFileSync(join(cwd, relative), 'utf8') };
    }
  }
}

if (import.meta.main) {
  const root = resolve(process.argv[2] ?? join(import.meta.dir, '..'));
  const result = auditFinanceConfigRetirement(readSources(root));
  console.log(JSON.stringify(result, null, 2));
  process.exitCode = result.status === 'complete' ? 0 : 1;
}
