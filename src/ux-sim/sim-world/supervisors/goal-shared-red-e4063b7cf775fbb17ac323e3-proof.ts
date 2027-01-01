import { execFile } from 'node:child_process';
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const exec = promisify(execFile);
const proof = new URL('../land/goal-post-land-core-61902-proof.ts', import.meta.url).href;

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-SHARED-RED-E4063B7CF775FBB17AC323E3-PROOF',
  title: 'Independent proof processes share a universe without scratch leaks',
  async run(ctx) {
    const root = mkdtempSync(join(ctx.universeRoot, 'independent-proof-'));
    const neighbor = join(root, 'unrelated-pr.txt');
    writeFileSync(neighbor, 'unrelated change\n');
    const script = `import { simWorldScenarios } from ${JSON.stringify(proof)}; const result = await simWorldScenarios[0].run({ universeRoot: process.env.PROOF_ROOT, recorder: { event() {} } }); if (result.ok !== true) { console.error(JSON.stringify(result)); process.exit(1); }`;
    const run = () => exec(process.execPath, ['-e', script], { env: { ...process.env, PROOF_ROOT: root }, timeout: 60000 });
    try {
      const runs = await Promise.allSettled([run(), run()]);
      const errors = runs.filter(result => result.status === 'rejected');
      if (errors.length) return simWorldFailure(`Independent proof process failed: ${String(errors[0]!.reason)}`);
      const entries = readdirSync(root).sort();
      if (JSON.stringify(entries) !== JSON.stringify(['unrelated-pr.txt'])) return simWorldFailure(`Scratch files remain: ${JSON.stringify(entries)}`);
      if (readFileSync(neighbor, 'utf8') !== 'unrelated change\n') return simWorldFailure('Unrelated change was modified');
      ctx.recorder.event('independent-proof', { processes: 2, entries, neighbor: 'preserved' });
      return { ok: true };
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  },
}];
