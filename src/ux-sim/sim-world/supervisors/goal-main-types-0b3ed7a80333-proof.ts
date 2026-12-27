import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import ts from 'typescript';
import type { SimWorldScenario } from '../types.js';

const root = resolve(import.meta.dir, '../../../..');
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-MAIN-TYPES-0B3ED7A80333-PROOF',
  title: 'Self-review log fields typecheck',
  async run(ctx) {
    const cli = readFileSync(join(root, 'src/agent-substrate/self-review-cli.ts'), 'utf8');
    const test = readFileSync(join(root, 'src/agent-substrate/self-review-cli.test.ts'), 'utf8');
    const signature = cli.split('\n').find(line => line.includes('log(event: string, data: object'));
    const callback = test.split('\n').find(line => line.includes('decisions.push(fields.decision)'));
    if (!signature || !callback) return { ok: false, diff: 'Original log signature or callback not found' };
    const probe = `declare const h: { deps: { ${signature} } };\nconst decisions: unknown[] = [];\n${callback}`;
    const file = join(ctx.universeRoot, 'probe.ts');
    const options: ts.CompilerOptions = { strict: true, noEmit: true, skipLibCheck: true, types: [] };
    const host = ts.createCompilerHost(options);
    const original = host.getSourceFile.bind(host);
    host.getSourceFile = (name, version, onError, create) => name === file
      ? ts.createSourceFile(name, probe, version) : original(name, version, onError, create);
    const diagnostics = ts.getPreEmitDiagnostics(ts.createProgram([file], options, host));
    if (diagnostics.length) return { ok: false, diff: diagnostics.map(d => `TS${d.code}: ${ts.flattenDiagnosticMessageText(d.messageText, ' ')}`).join('; ') };
    const run = spawnSync(process.execPath, ['test', 'src/agent-substrate/self-review-cli.test.ts', '--test-name-pattern', 'open r1 core does not use the land rereview release at the round cap'], {
      cwd: root, encoding: 'utf8', timeout: 60000, env: { ...process.env, ELANOUS_STATE_DIR: ctx.universeRoot, ELANOUS_STATE_DIR_SOURCE: 'explicit' },
    });
    if (run.status !== 0 || !run.stderr.includes('1 pass')) return { ok: false, diff: `Actual test did not pass: status=${run.status} ${run.stderr} ${run.error?.message ?? ''}` };
    ctx.recorder.event('self-review-typecheck', { diagnostics: 0, passed: 1 });
    return { ok: true };
  },
}];
