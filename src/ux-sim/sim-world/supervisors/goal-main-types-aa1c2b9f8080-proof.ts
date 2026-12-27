// GOAL-MAIN-TYPES-AA1C2B9F8080-PROOF — Desktop sim test SimWorldScenarioContext fixtures provide readProduct
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import ts from 'typescript';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const root = resolve(import.meta.dir, '../../../..');
const files = [
  'src/ux-sim/sim-world/desktop/office-helpdesk-driver-reinstall.sim.test.ts',
  'src/ux-sim/sim-world/desktop/onboard-elevate-wsl.sim.test.ts',
  'src/ux-sim/sim-world/desktop/practice-pc-fallback.sim.test.ts',
  'src/ux-sim/sim-world/desktop/release-sign-notarize-receipt.sim.test.ts',
  'src/ux-sim/sim-world/desktop/rtcu-chat-voice-screen-repair-entry.sim.test.ts',
] as const;

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'GOAL-MAIN-TYPES-AA1C2B9F8080-PROOF',
    title: 'Desktop sim test SimWorldScenarioContext fixtures provide readProduct',
    async run(ctx) {
      if (!ctx.readProduct('apps/desktop/src/browser-world-drawer-agent-receipts.ts').includes('recordDrawerAgentAction')) {
        return simWorldFailure('Expected recordDrawerAgentAction in desktop product source', 'product-source');
      }
      const config = ts.readConfigFile(join(root, 'tsconfig.json'), ts.sys.readFile);
      if (config.error) return simWorldFailure('Cannot read TypeScript configuration', 'config');
      const parsed = ts.parseJsonConfigFileContent(config.config, ts.sys, root);
      if (parsed.errors.length) return simWorldFailure('Cannot parse TypeScript configuration', 'config');
      const program = ts.createProgram(files.map(file => join(root, file)), {
        ...parsed.options, noEmit: true, incremental: false, composite: false,
      });
      for (const file of files) {
        const text = readFileSync(join(root, file), 'utf8');
        const readProductLines = text.split('\n').filter(line => line.includes('readProduct'));
        if (readProductLines.length === 0) {
          return simWorldFailure(`${file}: missing readProduct in SimWorldScenarioContext fixture`, 'missing-read-product');
        }
        if (readProductLines.some(line => /\bas\s+any\b|:\s*any\b|\bas\s+unknown\s+as\b|\bas\s+never\b|@ts-ignore/.test(line))) {
          return simWorldFailure(`${file}: forbidden type suppression on readProduct`, 'type-suppression');
        }
        const source = program.getSourceFile(join(root, file));
        if (!source) return simWorldFailure(`Cannot read source: ${file}`, 'source');
        const diagnostics = [...program.getSyntacticDiagnostics(source), ...program.getSemanticDiagnostics(source)];
        if (diagnostics.length !== 0) {
          return simWorldFailure(
            `${file}: ${diagnostics.map(d => `TS${d.code}: ${ts.flattenDiagnosticMessageText(d.messageText, ' ')}`).join('; ')}`,
            'type-error',
          );
        }
        ctx.recorder.event('fixture.typecheck', { file, diagnostics: diagnostics.length });
      }
      return { ok: true };
    },
  },
];
