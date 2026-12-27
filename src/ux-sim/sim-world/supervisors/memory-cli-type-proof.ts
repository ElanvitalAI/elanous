import ts from 'typescript';
import { resolve } from 'node:path';

/** Check the real CLI and store sources without loading the repository-wide import graph.
 * Other imports are intentionally unresolved; only diagnostics on the affected store
 * narrowing and metadata call are evidence, not a claim about the whole program. */
export function memoryCliTypeErrors(repo: string): string[] {
  const cli = resolve(repo, 'src/cli/memory-cli.ts');
  const store = resolve(repo, 'src/seat-memory/memory-store.ts');
  const options: ts.CompilerOptions = {
    strict: true, noEmit: true, skipLibCheck: true, target: ts.ScriptTarget.ES2022,
    module: ts.ModuleKind.ESNext, moduleResolution: ts.ModuleResolutionKind.Bundler, types: [],
  };
  const host = ts.createCompilerHost(options);
  host.resolveModuleNames = (names, containing) => names.map(name =>
    containing === cli && name === '../seat-memory/memory-store.js'
      ? { resolvedFileName: store, extension: ts.Extension.Ts } : undefined);
  const program = ts.createProgram([cli, store], options, host);
  const source = program.getSourceFile(cli);
  const storeSource = program.getSourceFile(store);
  if (!source || !storeSource) throw new Error('memory CLI or store source could not be read');
  let fileStoreFunction: ts.FunctionDeclaration | undefined;
  let metadataCall: ts.CallExpression | undefined;
  let resolver: ts.Identifier | undefined;
  const visit = (node: ts.Node): void => {
    if (ts.isFunctionDeclaration(node) && node.name?.text === 'cliFileStore') fileStoreFunction = node;
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === 'cliMeta'
      && node.arguments.length === 1 && node.arguments[0]?.getText(source) === 'fileStore.kind') metadataCall = node;
    if (ts.isImportSpecifier(node) && node.name.text === 'resolveMemoryStore') resolver = node.name;
    ts.forEachChild(node, visit);
  };
  visit(source);
  if (!fileStoreFunction || !metadataCall || !resolver) throw new Error('memory CLI type-check target is missing');
  const checker = program.getTypeChecker();
  const symbol = checker.getSymbolAtLocation(resolver);
  const declaration = symbol && checker.getAliasedSymbol(symbol).declarations?.[0];
  if (!declaration || declaration.getSourceFile().fileName !== store) throw new Error('memory store import did not resolve to its real source');
  const ranges = [fileStoreFunction, metadataCall].map(node => [node.getStart(source), node.getEnd()] as const);
  return program.getSemanticDiagnostics(source)
    .filter(d => d.start !== undefined && ranges.some(([start, end]) => d.start! >= start && d.start! < end))
    // Node globals are outside this intentionally isolated program; every other
    // diagnostic on the two real expressions remains a failure.
    .filter(d => !(d.code === 2591 && d.start !== undefined && source.text.slice(d.start, d.start + d.length!) === 'process'))
    .map(d => `TS${d.code}: ${ts.flattenDiagnosticMessageText(d.messageText, ' ')}`);
}
