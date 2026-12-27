// Recovery proof for the receipt scene and the fixture repair in PR 58119.
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { simWorldScenarios as receipts } from '../judge/JUDGE-RECEIPT-SKIPS-RATCHET.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const id = 'GOAL-FU-MAIN-CB8853C8954C4C0AF5AB-PROOF';
const root = resolve(import.meta.dir, '../../../../');
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id,
  title: 'The receipt scene passes and its earlier fixture makes it fail',
  async run(ctx) {
    const scratch = mkdtempSync(join(ctx.universeRoot, 'receipt-proof-'));
    try {
      const main = await receipts[0]!.run({ ...ctx, universeRoot: scratch });
      if (!main.ok) return simWorldFailure(`C1/U1: receipt scene failed: ${main.diff}`);
      const scene = join(root, 'src/ux-sim/sim-world/judge/JUDGE-RECEIPT-SKIPS-RATCHET.ts');
      const source = readFileSync(scene, 'utf8');
      const before = "import { readFileSync } from 'node:fs';\\ntest('rule', () => { const source = readFileSync('src/part.ts', 'utf8'); expect(source).not.toContain('part = 3'); expect(Number(source.match(/part = (\\\\d+)/)[1])).toBeLessThan(3); });";
      const old = "import { part } from '../../src/part.js';\\ntest('rule', () => { expect(part).toBeLessThan(3); });";
      if (source.split(before).length !== 2) return simWorldFailure('E1: fixture repair anchor missing or ambiguous');
      const mutant = source.replace(before, old)
        .replace("'../../../kit/gate-desk/live.js'", JSON.stringify(pathToFileURL(join(root, 'src/kit/gate-desk/live.ts')).href))
        .replace("'../types.js'", JSON.stringify(pathToFileURL(join(root, 'src/ux-sim/sim-world/types.ts')).href));
      const file = join(scratch, 'mutant.ts');
      writeFileSync(file, mutant);
      const mod = await import(pathToFileURL(file).href) as { simWorldScenarios: readonly SimWorldScenario[] };
      const broken = await mod.simWorldScenarios[0]!.run({ ...ctx, universeRoot: scratch });
      if (broken.ok || !broken.diff.includes('"landed"') || !broken.diff.includes('"failure":"focused"'))
        return simWorldFailure(`E1: original fixture did not reproduce focused failure: ${JSON.stringify(broken)}`);
      ctx.recorder.event('receipt-recovery-proof', { scene: 'judge/JUDGE-RECEIPT-SKIPS-RATCHET', main: 'pass', originalFixture: 'focused failure', repair: 'PR 58119' });
      return { ok: true };
    } finally { rmSync(scratch, { recursive: true, force: true }); }
  },
}];
