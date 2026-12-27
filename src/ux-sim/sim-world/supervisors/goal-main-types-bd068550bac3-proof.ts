import assert from 'node:assert/strict';
import { join, resolve } from 'node:path';
import ts from 'typescript';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const root = resolve(import.meta.dir, '../../../..');
const files = [
  'src/ux-sim/sim-world/desktop/win-pty-elangram-live.sim.test.ts',
  'src/ux-sim/sim-world/desktop/win-pty-scenes.sim.test.ts',
  'src/ux-sim/sim-world/desktop/desktop-update-push-hint.sim.test.ts',
  'src/ux-sim/sim-world/supervisors/rtcu-demo-scene-6-real-3x.test.ts',
  'src/ux-sim/sim-world/desktop/win-native-caps.sim.test.ts',
];

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-MAIN-TYPES-BD068550BAC3-PROOF',
  title: 'Read product in five sim fixtures',
  async run(ctx) {
    try {
      const config = ts.readConfigFile(join(root, 'tsconfig.json'), ts.sys.readFile);
      assert.equal(config.error, undefined, 'TypeScript configuration must be readable');
      const parsed = ts.parseJsonConfigFileContent(config.config, ts.sys, root);
      assert.equal(parsed.errors.length, 0, 'TypeScript configuration must parse');
      const paths = files.map(file => join(root, file));
      const program = ts.createProgram(paths, { ...parsed.options, noEmit: true, incremental: false, composite: false });
      for (const path of paths) {
        const source = program.getSourceFile(path);
        assert.ok(source, `source must load: ${path}`);
        const missing = program.getSemanticDiagnostics(source).filter(d => ts.flattenDiagnosticMessageText(d.messageText, ' ').includes("Property 'readProduct' is missing"));
        assert.equal(missing.length, 0, `readProduct must be present: ${path}`);
      }
      assert.throws(() => ctx.readProduct('src/does-not-exist-bd068550bac3.ts'), /product file expected an existing file/);
      ctx.recorder.event('main-types.checked', { files: 5, missing: 0, failedRead: 'reported' });
      return { ok: true };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return simWorldFailure(`Type check proof failed: ${message}`, message);
    }
  },
}];
