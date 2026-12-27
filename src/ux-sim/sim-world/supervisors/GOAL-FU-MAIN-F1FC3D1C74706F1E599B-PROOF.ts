import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { simWorldScenarios as current } from '../desktop/chat-work-behind.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const repo = resolve(import.meta.dir, '../../../..');
const file = 'src/ux-sim/sim-world/desktop/chat-work-behind.ts';
const id = 'CHAT-WORK-BEHIND';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-MAIN-F1FC3D1C74706F1E599B-PROOF',
  title: 'The original chat work scene fails before its landed assertion repair and passes now',
  async run(ctx) {
    const old = spawnSync('git', ['show', `6dc236a04e1cf48274e5158d847589cd31b93872^:${file}`], { cwd: repo, encoding: 'utf8', timeout: 30_000 });
    if (old.status !== 0 || !old.stdout) return simWorldFailure(old.stderr || String(old.error), 'Cannot read the original scene');
    const dir = mkdtempSync(join(tmpdir(), 'chat-work-behind-proof-'));
    try {
      const source = old.stdout.replace(/(from\s+['"])(\.{1,2}\/[^'"]+)(['"])/g,
        (_all, prefix: string, path: string, suffix: string) => prefix + resolve(dirname(join(repo, file)), path) + suffix);
      const copy = join(dir, 'original.ts');
      writeFileSync(copy, source);
      const original = await import(pathToFileURL(copy).href) as { simWorldScenarios: readonly SimWorldScenario[] };
      if (original.simWorldScenarios.length !== 1 || original.simWorldScenarios[0]?.id !== id || current.length !== 1 || current[0]?.id !== id)
        return simWorldFailure('The named scene is missing or ambiguous');
      let red: unknown;
      try { await original.simWorldScenarios[0]!.run(ctx); } catch (error) { red = error; }
      if (!(red instanceof Error) || !red.message.includes('/Agent.*running/') || !red.message.includes('Running'))
        return simWorldFailure(String(red), 'Original scene did not fail at its running-label assertion');
      ctx.recorder.event('original-scene-red', { id, assertion: '/Agent.*running/' });
      const result = await current[0]!.run(ctx);
      if (!result || result.ok !== true) return simWorldFailure(JSON.stringify(result), 'Current scene did not pass');
      ctx.recorder.event('current-scene-green', { id });
      return { ok: true };
    } finally { rmSync(dir, { recursive: true, force: true }); }
  },
}];
