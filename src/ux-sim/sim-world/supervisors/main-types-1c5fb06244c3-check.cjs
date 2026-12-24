// Type-check only the two recovery files, with the repository's actual compiler options.
const ts = require('typescript');
const path = require('node:path');
const config = ts.readConfigFile('tsconfig.json', ts.sys.readFile);
if (config.error) throw new Error(ts.flattenDiagnosticMessageText(config.error.messageText, '\n'));
const parsed = ts.parseJsonConfigFileContent(config.config, ts.sys, process.cwd());
if (parsed.errors.length) throw new Error('Cannot read TypeScript configuration');
const roots = ['src/kit/grid/green-chunk.ts', 'src/kit/grid/green-recheck.ts'].map(file => path.resolve(file));
const program = ts.createProgram(roots, { ...parsed.options, noEmit: true, incremental: false, composite: false });
const diagnostics = roots.flatMap(file => {
  const source = program.getSourceFile(file);
  if (!source) throw new Error(`Cannot read ${file}`);
  return [...program.getSyntacticDiagnostics(source), ...program.getSemanticDiagnostics(source)];
});
const host = { getCurrentDirectory: () => process.cwd(), getCanonicalFileName: name => name, getNewLine: () => '\n' };
if (diagnostics.length) process.stderr.write(ts.formatDiagnostics(diagnostics, host));
console.log(`Focused recovery diagnostics: ${diagnostics.length}`);
process.exitCode = diagnostics.length ? 1 : 0;
