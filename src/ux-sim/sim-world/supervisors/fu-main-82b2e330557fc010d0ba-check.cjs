const ts = require('typescript');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const file = 'src/ux-sim/sim-world/supervisors/GOAL-LAND-REPAIR-56762-PROOF.ts';
const target = path.resolve(file);
const current = fs.readFileSync(target, 'utf8');
const main = execFileSync('git', ['show', `origin/main:${file}`], { encoding: 'utf8' });
const fixed = 'seed: ctx.seed,';
const original = 'seed: `${ctx.seed}-ops`,';
if (current.split(fixed).length !== 2) throw new Error('Expected exactly one repaired seed in the source');
const config = ts.readConfigFile('tsconfig.json', ts.sys.readFile);
if (config.error) throw new Error(ts.flattenDiagnosticMessageText(config.error.messageText, '\n'));
const parsed = ts.parseJsonConfigFileContent(config.config, ts.sys, process.cwd());
if (parsed.errors.length) throw new Error('Invalid TypeScript configuration');
const options = { ...parsed.options, noEmit: true, incremental: false, composite: false };
function check(text) {
  const host = ts.createCompilerHost(options);
  const read = host.readFile.bind(host);
  host.readFile = name => path.resolve(name) === target ? text : read(name);
  const program = ts.createProgram([target], options, host);
  const source = program.getSourceFile(target);
  if (!source) throw new Error('Target source not found');
  return [...program.getSyntacticDiagnostics(source), ...program.getSemanticDiagnostics(source)]
    .map(d => ({ code: d.code, line: d.start === undefined ? 0 : source.getLineAndCharacterOfPosition(d.start).line + 1 }));
}
const repaired = check(current);
if (repaired.length !== 0) throw new Error(`Repaired source has diagnostics: ${JSON.stringify(repaired)}`);
const reverted = check(current.replace(fixed, original));
if (!reverted.some(d => d.code === 2322 && d.line === 71)) throw new Error(`Reverted seed did not reproduce TS2322 at line 71: ${JSON.stringify(reverted)}`);
const onMain = check(main);
if (onMain.length !== 0) throw new Error(`Main source has diagnostics: ${JSON.stringify(onMain)}`);
process.stdout.write('repaired: 0 diagnostics\nreverted: TS2322 at line 71\nmain: 0 diagnostics\n');
