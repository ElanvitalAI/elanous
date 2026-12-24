// Check the actual design-order test with the repository TypeScript options and real runtime entry.
import { resolve } from 'node:path';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const repo = resolve(import.meta.dir, '../../../..');
const compiler = `
  import ts from 'typescript';
  const config = ts.readConfigFile('tsconfig.json', ts.sys.readFile);
  if (config.error) throw new Error(ts.flattenDiagnosticMessageText(config.error.messageText, '\\n'));
  const parsed = ts.parseJsonConfigFileContent(config.config, ts.sys, process.cwd());
  if (parsed.errors.length) throw new Error(ts.formatDiagnostics(parsed.errors, {getCanonicalFileName: x => x, getCurrentDirectory: () => process.cwd(), getNewLine: () => '\\n'}));
  const name = 'src/nexus/api/design-orders.test.ts';
  const program = ts.createProgram([name], {...parsed.options, noEmit: true});
  const source = program.getSourceFile(name);
  if (!source) throw new Error('Target test could not be read');
  const diagnostics = [...program.getSyntacticDiagnostics(source), ...program.getSemanticDiagnostics(source)];
  for (const d of diagnostics) console.error('TS' + d.code + ': ' + ts.flattenDiagnosticMessageText(d.messageText, ' '));
  console.log('target diagnostics: ' + diagnostics.length);
  if (diagnostics.length) process.exit(1);
`;

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-MAIN-TYPES-CCF0222A29C6-PROOF',
  title: 'Design order test satisfies its real type contracts',
  async run(ctx) {
    try {
      async function run(args: string[]) {
        const child = Bun.spawn(args, { cwd: repo, env: { ...process.env, TMPDIR: ctx.universeRoot }, stdout: 'pipe', stderr: 'pipe' });
        const [code, stdout, stderr] = await Promise.all([child.exited, new Response(child.stdout).text(), new Response(child.stderr).text()]);
        return { code, output: stderr + stdout };
      }
      const typecheck = await run([process.execPath, '-e', compiler]);
      if (typecheck.code !== 0 || !typecheck.output.includes('target diagnostics: 0')) throw new Error(`target typecheck failed: ${typecheck.output}`);
      const test = await run([process.execPath, 'test', 'src/nexus/api/design-orders.test.ts']);
      if (test.code !== 0 || !test.output.includes('1 pass') || !test.output.includes('0 fail')) throw new Error(`design order test failed: ${test.output}`);
      ctx.recorder.event('design-order-types', { diagnostics: 0, tests: 1 });
      return { ok: true };
    } catch (error) { return simWorldFailure(error instanceof Error ? error.message : String(error)); }
  },
}];
