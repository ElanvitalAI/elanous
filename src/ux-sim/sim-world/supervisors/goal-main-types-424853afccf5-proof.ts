// GOAL-MAIN-TYPES-424853AFCCF5-PROOF — Main type repairs remain type-safe and failed product reads stay visible.
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import ts from 'typescript';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const REPO_ROOT = resolve(import.meta.dir, '../../../..');
const TARGET_FILES = [
  'src/ux-sim/sim-world/desktop/rtcu-reversible-computer-next.sim.test.ts',
  'src/ux-sim/sim-world/desktop/WIN-NODE-MCP-ENV-SUBTABLE.sim.test.ts',
  'src/ux-sim/sim-world/desktop/win-reversible-sandbox-preflight.sim.test.ts',
  'src/ux-sim/sim-world/fleet/harvest-settled-keyed-by-head.ts',
  'src/ux-sim/sim-world/judge/GOAL-FLOOR-FOLLOWS-THE-CONTRACT.ts',
  'src/ux-sim/sim-world/judge/SCENE-READ-WHERE-IT-STANDS.ts',
] as const;
const FORBIDDEN = [/\bas\s+any\b/u, /\bas\s+unknown\s+as\b/u, /@ts-ignore/u, /@ts-expect-error/u];

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-MAIN-TYPES-424853AFCCF5-PROOF',
  title: 'Main type repairs remain type-safe and failed product reads stay visible',
  async run(ctx) {
    const failures: string[] = [];
    const check = (label: string, expected: unknown, observed: unknown) => {
      if (JSON.stringify(expected) !== JSON.stringify(observed)) failures.push(`${label}: expected ${JSON.stringify(expected)}, observed ${JSON.stringify(observed)}`);
    };

    const tsconfigText = ctx.readProduct('tsconfig.json');
    const config = ts.parseConfigFileTextToJson(join(REPO_ROOT, 'tsconfig.json'), tsconfigText);
    check('tsconfig parses', false, Boolean(config.error));
    const parsed = ts.parseJsonConfigFileContent(config.config, ts.sys, REPO_ROOT);
    check('strict compiler setting', true, parsed.options.strict === true);

    const files = TARGET_FILES.map(file => resolve(REPO_ROOT, file));
    const program = ts.createProgram(files, { ...parsed.options, noEmit: true });
    const diagnostics = files.flatMap((file, index) => {
      const source = program.getSourceFile(file);
      if (!source) return [`${TARGET_FILES[index]}: source missing from TypeScript program`];
      return [...program.getSyntacticDiagnostics(source), ...program.getSemanticDiagnostics(source)].map(diagnostic =>
        `${TARGET_FILES[index]}: TS${diagnostic.code}: ${ts.flattenDiagnosticMessageText(diagnostic.messageText, ' ')}`);
    });
    check('Main has no listed type errors', [], diagnostics);

    const contextTypes = readFileSync(join(REPO_ROOT, 'src/ux-sim/sim-world/types.ts'), 'utf8');
    check('readProduct stays required and returns product text', true, contextTypes.includes('readProduct(path: string): string;'));
    const forbidden = TARGET_FILES.flatMap(file => FORBIDDEN.filter(pattern => pattern.test(readFileSync(join(REPO_ROOT, file), 'utf8'))).map(pattern => `${file}: ${pattern.source}`));
    check('no forbidden type escape in repaired files', [], forbidden);

    let failedRead: string | undefined;
    try { ctx.readProduct('missing-main-types-424853afccf5.txt'); }
    catch (error) { failedRead = String(error); }
    check('failed product read remains visible', true, Boolean(failedRead && failedRead.includes('existing file')));
    check('failed product read is not reported as success', false, Boolean(failedRead && /(?:0|passed|done|yes)/iu.test(failedRead)));

    ctx.recorder.event('main-types.typecheck', { files: TARGET_FILES.length, diagnostics: diagnostics.length });
    ctx.recorder.event('main-types.failed-read-visible', { observed: Boolean(failedRead) });
    return failures.length ? simWorldFailure(failures.join('\n'), 'main-types-proof-failed') : { ok: true };
  },
}];
