import ts from 'typescript';

/** Check only the reported branch against the actual outcome declarations, not the repository-wide program. */
export function wakeRestartTypeDiagnostics(read: (path: string) => string): string[] {
  const file = 'src/ux-sim/sim-world/supervisors/WAKE-RESTART-FROM-THE-REAL-START.ts';
  const source = read(file);
  const typesPath = 'src/ux-sim/sim-world/types.ts';
  const parsed = ts.createSourceFile(typesPath, read(typesPath), ts.ScriptTarget.Latest, true);
  const names = new Set(['SimWorldFailureUseSimWorldFailure', 'SimWorldBrainTurn', 'SimWorldScenarioOutcome']);
  const declarations = parsed.statements.filter((s): s is ts.TypeAliasDeclaration => ts.isTypeAliasDeclaration(s) && names.has(s.name.text));
  if (declarations.length !== 3) throw new Error('Expected three outcome declarations');
  const begin = source.indexOf("    if (core.status === 'rejected'", source.indexOf('Promise.allSettled'));
  const end = source.indexOf('    if (edgeResult.status', begin);
  if (begin < 0 || end <= begin) throw new Error('Could not find the supervisor failure branch');
  const text = `${declarations.map(s => s.getText(parsed)).join('\n')}\nfunction check(core: PromiseSettledResult<SimWorldScenarioOutcome>) { const failures: string[] = [];\n${source.slice(begin, end)}\n}`;
  const path = '/wake-restart-branch.ts';
  const options: ts.CompilerOptions = { strict: true, noEmit: true, skipLibCheck: true, target: ts.ScriptTarget.ES2022 };
  const host = ts.createCompilerHost(options);
  const original = host.getSourceFile.bind(host);
  host.getSourceFile = (name, languageVersion, onError, shouldCreateNewSourceFile) => name === path
    ? ts.createSourceFile(name, text, languageVersion, true)
    : original(name, languageVersion, onError, shouldCreateNewSourceFile);
  return ts.getPreEmitDiagnostics(ts.createProgram([path], options, host))
    .map(d => `TS${d.code}: ${ts.flattenDiagnosticMessageText(d.messageText, ' ')}`);
}
