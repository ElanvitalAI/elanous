// Compile only the reported files using the repository's unchanged TypeScript options.
const ts = require('typescript');
const fs = require('node:fs');
const path = require('node:path');
const root = process.cwd();
const files = [
  'src/ux-sim/sim-world/design/design-chat-edit.ts',
  'src/ux-sim/sim-world/fleet/motion-runs-by-schedule.ts',
  'src/ux-sim/sim-world/fleet/unnamed-cause-needs-no-answer.ts',
  'src/ux-sim/sim-world/guardian/lane-host-share-row-checks.ts',
  'src/ux-sim/sim-world/judge/judge-collect-real-files.ts',
  'src/ux-sim/sim-world/ops/spot-different-still-works.ts',
];
const copies = new Map(files.map(file => {
  const name = path.join(process.argv[2], file);
  try { return [path.resolve(file), fs.readFileSync(name, 'utf8')]; }
  catch (error) { throw new Error(`Could not read ${name}: ${error.message}`); }
}));
const config = ts.readConfigFile('tsconfig.json', ts.sys.readFile);
if (config.error) throw new Error(ts.flattenDiagnosticMessageText(config.error.messageText, '\n'));
const parsed = ts.parseJsonConfigFileContent(config.config, ts.sys, root);
if (parsed.errors.length) throw new Error('Could not read TypeScript configuration');
const options = { ...parsed.options, noEmit: true, incremental: false, composite: false };
const host = ts.createCompilerHost(options);
const read = host.readFile.bind(host);
host.readFile = name => copies.get(path.resolve(name)) ?? read(name);
const program = ts.createProgram([...copies.keys()], options, host);
let errors = 0;
for (const file of copies.keys()) {
  const source = program.getSourceFile(file);
  if (!source) throw new Error(`Could not read ${file}`);
  const diagnostics = [...program.getSyntacticDiagnostics(source), ...program.getSemanticDiagnostics(source)];
  errors += diagnostics.length;
  if (diagnostics.length) process.stderr.write(ts.formatDiagnostics(diagnostics, { getCurrentDirectory: () => root, getCanonicalFileName: n => n, getNewLine: () => '\n' }));
  console.log(`${path.relative(root, file)}: ${diagnostics.length}`);
}
process.exitCode = errors ? 1 : 0;
