// Keep the compiler in a short-lived process rather than loading it into the
// simulation runner alongside the scenario's transitive dependencies.
import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import ts from 'typescript';

const root = resolve(import.meta.dir, '../../../..');
const files = [
  'src/ux-sim/sim-world/desktop/win-git-bundle.sim.test.ts',
  'src/ux-sim/sim-world/desktop/win-git-worktree-scene.sim.test.ts',
  'src/ux-sim/sim-world/desktop/WIN-INSTALL-OFFLINE-DOCUMENTS.sim.test.ts',
  'src/ux-sim/sim-world/desktop/win-mission-native.sim.test.ts',
  'src/ux-sim/sim-world/desktop/win-native-banner-badges.sim.test.ts',
] as const;
const config = ts.readConfigFile(resolve(root, 'tsconfig.json'), ts.sys.readFile);
assert.equal(config.error, undefined, 'compiler configuration must be readable');
const options = ts.convertCompilerOptionsFromJson(config.config.compilerOptions, root);
assert.deepEqual(options.errors, [], 'compiler configuration must be valid');
const program = ts.createProgram(files.map(file => resolve(root, file)), { ...options.options, noEmit: true });
const result = files.map(file => {
  const source = program.getSourceFile(resolve(root, file));
  assert.ok(source, `source missing: ${file}`);
  return { file, diagnostics: program.getSemanticDiagnostics(source).map(d => ts.flattenDiagnosticMessageText(d.messageText, ' ')) };
});
process.stdout.write(JSON.stringify(result));
