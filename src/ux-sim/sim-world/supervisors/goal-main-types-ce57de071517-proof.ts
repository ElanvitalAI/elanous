import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import ts from 'typescript';
import { productReader } from '../product-files.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const root = resolve(import.meta.dir, '../../../..');
const files = [
  ['src/ux-sim/sim-world/ops/atelier-installer-studio-mcp.test.ts', 2741],
  ['src/ux-sim/sim-world/ops/m5-captain-fanout-smart-router.test.ts', 2741],
  ['src/ux-sim/sim-world/product-files.test.ts', 2352],
  ['src/ux-sim/sim-world/desktop/atelier-mcp-export-psd.ts', 2353],
  ['src/ux-sim/sim-world/desktop/atelier-mcp-export-psd.ts', 2741],
  ['src/ux-sim/sim-world/desktop/atelier-panel-bg-subscription.ts', 2322],
  ['src/ux-sim/sim-world/desktop/goal-office-rollout-manual-proof.sim.test.ts', 2741],
] as const;

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-MAIN-TYPES-CE57DE071517-PROOF',
  title: 'Seven reported main type errors stay repaired',
  async run(ctx) {
    try {
      const config = ts.readConfigFile(join(root, 'tsconfig.json'), ts.sys.readFile);
      assert.equal(config.error, undefined, 'TypeScript configuration must be readable');
      const parsed = ts.parseJsonConfigFileContent(config.config, ts.sys, root);
      assert.equal(parsed.errors.length, 0, 'TypeScript configuration must parse');
      const program = ts.createProgram([...new Set(files.map(([file]) => join(root, file)))], {
        ...parsed.options, noEmit: true, incremental: false, composite: false,
      });
      for (const [file, code] of files) {
        const source = program.getSourceFile(join(root, file));
        assert.ok(source, `cannot read ${file}`);
        const diagnostics = [...program.getSyntacticDiagnostics(source), ...program.getSemanticDiagnostics(source)];
        const reported = diagnostics.filter(d => d.code === code);
        assert.equal(reported.length, 0, `${file} TS${code}: ${reported.map(d => ts.flattenDiagnosticMessageText(d.messageText, ' ')).join('; ')}`);
        ctx.recorder.event('typecheck', { file, code, errors: reported.length });
      }
      writeFileSync(join(ctx.universeRoot, 'fixture.ts'), 'literal fixture');
      const read = productReader(ctx.universeRoot, ctx.recorder, new Set());
      assert.equal(read('fixture.ts'), 'literal fixture');
      assert.throws(() => read('missing.ts'), /product file expected an existing file/);
      return { ok: true };
    } catch (error) {
      return simWorldFailure(`Type repair proof failed: ${String(error)}`, 'type-repair');
    }
  },
}];
