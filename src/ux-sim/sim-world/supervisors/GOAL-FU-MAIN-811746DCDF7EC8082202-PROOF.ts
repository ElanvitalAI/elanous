import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import ts from 'typescript';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const root = resolve(import.meta.dir, '../../../..');
const canonical = resolve(root, 'src/ux-sim/sim-world/supervisors/TEST-BACK-SHIPPED-PLAN-REVIEW-PICK.ts');
const alias = resolve(root, 'src/ux-sim/sim-world/supervisors/test-back-shipped-plan-review-pick.ts');

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-MAIN-811746DCDF7EC8082202-PROOF',
  title: 'The pwa-env root files have no case-only review-pick conflict',
  async run(ctx) {
    const config = ts.readConfigFile(join(root, 'tsconfig.pwa-env.json'), ts.sys.readFile);
    if (config.error) return simWorldFailure('config-unreadable', ts.flattenDiagnosticMessageText(config.error.messageText, '\n'));
    const parsed = ts.parseJsonConfigFileContent(config.config, ts.sys, root, undefined, join(root, 'tsconfig.pwa-env.json'));
    if (parsed.errors.length) return simWorldFailure('config-invalid', parsed.errors.map(e => ts.flattenDiagnosticMessageText(e.messageText, '\n')).join('\n'));
    const matches = parsed.fileNames.filter(file => resolve(file).toLowerCase() === canonical.toLowerCase());
    if (matches.length !== 1 || resolve(matches[0]!) !== canonical)
      return simWorldFailure('case-conflict', `Expected only ${canonical}; got ${JSON.stringify(matches)}`);

    // Use the compiler's real casing diagnostic on a small isolated copy, not a whole-repository typecheck.
    const dir = mkdtempSync(join(tmpdir(), 'review-pick-case-'));
    try {
      const upper = join(dir, basename(canonical));
      const lower = join(dir, basename(alias));
      const source = readFileSync(canonical, 'utf8');
      writeFileSync(upper, source);
      const diagnostics = (files: string[]) => ts.createProgram(files, { ...parsed.options, noResolve: true, noLib: true }).getOptionsDiagnostics();
      const before = diagnostics([upper]);
      if (before.some(d => d.code === 1149 || d.code === 1261)) return simWorldFailure('unexpected-casing-error', 'The single module has a casing diagnostic');
      writeFileSync(lower, source);
      const after = diagnostics([upper, lower]);
      if (!after.some(d => d.code === 1149 && ts.flattenDiagnosticMessageText(d.messageText, ' ').includes(basename(alias))))
        return simWorldFailure('mutation-not-detected', 'Restoring the case-only alias did not produce TS1149');
      ctx.recorder.event('pwa-env-casing', { canonical: true, alias: false, singleDiagnostic: false, restoredAliasDiagnostic: 1149 });
      return { ok: true };
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  },
}];
