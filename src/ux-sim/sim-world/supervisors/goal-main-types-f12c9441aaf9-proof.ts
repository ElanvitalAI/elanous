// The recovery record names six sources. TypeScript checks the real sources with the real compiler options.
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import ts from 'typescript';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const root = resolve(import.meta.dir, '../../../..');
const targets = [
  'src/ux-sim/sim-world/desktop/rtcu-reversible-computer-next.sim.test.ts',
  'src/ux-sim/sim-world/desktop/WIN-NODE-MCP-ENV-SUBTABLE.sim.test.ts',
  'src/ux-sim/sim-world/desktop/win-reversible-sandbox-preflight.sim.test.ts',
  'src/ux-sim/sim-world/fleet/harvest-settled-keyed-by-head.ts',
  'src/ux-sim/sim-world/judge/GOAL-FLOOR-FOLLOWS-THE-CONTRACT.ts',
  'src/ux-sim/sim-world/judge/SCENE-READ-WHERE-IT-STANDS.ts',
] as const;

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-MAIN-TYPES-F12C9441AAF9-PROOF',
  title: 'The reported main type failures remain repaired',
  async run(ctx) {
    const errors: string[] = [];
    const config = ts.parseConfigFileTextToJson(join(root, 'tsconfig.json'), ctx.readProduct('tsconfig.json'));
    if (config.error) return simWorldFailure('tsconfig cannot be parsed', 'invalid-tsconfig');
    const parsed = ts.parseJsonConfigFileContent(config.config, ts.sys, root);
    if (parsed.errors.length !== 0 || parsed.options.strict !== true) errors.push('strict compiler configuration is missing or invalid');
    const files = targets.map(file => resolve(root, file));
    const program = ts.createProgram(files, { ...parsed.options, noEmit: true });
    for (const [index, file] of files.entries()) {
      const source = program.getSourceFile(file);
      if (!source) { errors.push(`${targets[index]}: source missing`); continue; }
      const diagnostics = [...program.getSyntacticDiagnostics(source), ...program.getSemanticDiagnostics(source)];
      if (diagnostics.length !== 0) errors.push(`${targets[index]}: ${diagnostics.map(d => `TS${d.code}: ${ts.flattenDiagnosticMessageText(d.messageText, ' ')}`).join('; ')}`);
      if (/\bas\s+any\b|\bas\s+unknown\s+as\b|@ts-ignore|@ts-expect-error/u.test(source.text)) errors.push(`${targets[index]}: forbidden escape`);
    }
    const types = readFileSync(join(root, 'src/ux-sim/sim-world/types.ts'), 'utf8');
    if (!types.includes('readProduct(path: string): string;')) errors.push('readProduct is no longer required');
    let rejected = false;
    try { ctx.readProduct('missing-main-types-f12c9441aaf9.txt'); } catch { rejected = true; }
    if (rejected !== true) errors.push('a missing product read was hidden');
    ctx.recorder.event('main-types.recovery', { checked: files.length, failures: errors.length });
    return errors.length ? simWorldFailure(errors.join('\n'), 'main-types-recovery-failed') : { ok: true };
  },
}];
