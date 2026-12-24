// BASE-ONLY-WHEN-RED — the type check of a small change. Real: `runGate`, its plan and its verdict. Synthetic: the two compilers.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { runGate } from '../../../../scripts/ci-typecheck-changed.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const FAR = "src/other/far.ts(1,14): error TS2322: Type 'number' is not assignable to type 'string'.\n";
const OWN = FAR.replace('src/other/far.ts', 'src/model.ts');

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'BASE-ONLY-WHEN-RED', title: 'A small change is judged by its own files, and the whole base is checked only for an error that is left',
  async run(ctx) {
    const check = (name: string, fast: string, slow: string) => {
      const cwd = join(ctx.universeRoot, name), calls: string[] = [], exits: number[] = [];
      for (const dir of ['node_modules/bun-types', 'apps/pwa/node_modules', 'src/other']) mkdirSync(join(cwd, dir), { recursive: true });
      writeFileSync(join(cwd, 'src/model.ts'), 'export const a = 1;\n'); writeFileSync(join(cwd, 'src/other/far.ts'), 'export const far = 1;\n');
      writeFileSync(join(cwd, 'tsconfig.gate.json'), JSON.stringify({ include: ['src/**/*.ts'] }));
      const which = (command: string) => (command.includes('/fake/fast') ? 'fast' : 'slow');
      runGate({ cwd, env: {}, changedTsFiles: () => new Set(['src/model.ts']), requiredExportFields: () => [], literalUnionMembers: () => [],
        resolveTscScript: () => '/fake/slow/tsc', tsgoScript: '/fake/fast/tsgo',
        readBaselineDiagnostics: (_base, command) => { calls.push(`base-${which(command)}`); return { diagnostics: [] }; },
        runTscCmd: command => { calls.push(which(command)); return { ran: true, out: which(command) === 'fast' ? fast : slow }; },
        log: () => {}, warn: () => {}, error: () => {}, exit: ((code: number) => { exits.push(code); return undefined as never; }) as never });
      return { calls, red: exits.length > 0 };
    };
    const far = check('far', FAR, FAR), only = check('only-fast', OWN, ''), own = check('own', OWN, OWN);
    ctx.recorder.event('gate.types', { far, only, own });
    if (far.red || far.calls.some(c => c !== 'fast')) return simWorldFailure(`an error in a file the change does not touch started more than the fast check: ${JSON.stringify(far)}`);
    if (only.red || only.calls.includes('base-slow')) return simWorldFailure(`the whole base was checked although the change has no error: ${JSON.stringify(only)}`);
    if (!own.red || !own.calls.includes('base-slow')) return simWorldFailure(`an error of the change was let through, or was not compared with the base: ${JSON.stringify(own)}`);
    return { ok: true };
  },
}];
