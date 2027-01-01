import { expect, test } from 'bun:test';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { refusalEvidence, type SceneScanPort } from './rights-turn-refusal.js';
import { rmSync } from 'node:fs';
import { simWorldScenarios } from '../../ux-sim/sim-world/ops/BRD-REFUSED-TWICE-MAKES-THE-SCENE.js';
import type { SimWorldScenarioContext } from '../../ux-sim/sim-world/types.js';

test('handed-over contracts do not block actionable current-board work', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'refusal-board-'));
  try {
    expect(await simWorldScenarios[0]!.run({ universeRoot } as SimWorldScenarioContext)).toEqual({ ok: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 30000);

test('one scene walk per product file and turn; only candidate texts are parsed', () => {
  const root = mkdtempSync(join(tmpdir(), 'refusal-evidence-'));
  const scenes = join(root, 'src/ux-sim/sim-world/ops');
  mkdirSync(scenes, { recursive: true });
  writeFileSync(join(root, 'src/target.ts'), 'export const x = 1');
  writeFileSync(join(scenes, 'other.ts'), 'export const other = 1');
  writeFileSync(join(scenes, 'candidate.ts'), "import '../../../target.js';");
  let reads = 0, parses = 0;
  const port: SceneScanPort = { read(path) { reads++; return readFileSync(path, 'utf8'); }, imports(text) { parses++; return new Bun.Transpiler({ loader: 'tsx' }).scanImports(text); } };
  const cache = new Map<string, boolean>();
  const reason = 'No sim scene imports src/target.ts';
  for (let i = 0; i < 20; i++) refusalEvidence(root, root, `C${i}`, '0.4.18', reason, cache, port);
  expect(reads).toBeLessThanOrEqual(2);
  expect(parses).toBe(1);
  expect(cache.get(join(root, 'src/target.ts'))).toBe(true);
});
