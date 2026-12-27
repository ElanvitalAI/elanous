import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { simWorldScenarios as judgeScenes } from '../judge/judge-read-cell-once-per-tick.js';
import type { SimWorldScenario } from '../types.js';

const target = resolve(import.meta.dir, '../judge/judge-read-cell-once-per-tick.ts');
const contractStart = "      const testProof = { kind: 'test'";
const contractEnd = '        doneCriterion: i === 0';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-MAIN-5155979F7F68B3441FD6-PROOF',
  title: 'The recorded judge scene passes and the no-rows fixture makes it red',
  async run(ctx) {
    const scene = judgeScenes.find(s => s.id === 'JUDGE-READ-CELL-ONCE-PER-TICK');
    if (!scene) return { ok: false, diff: 'recorded judge scene missing' };
    const fixedRoot = join(ctx.universeRoot, 'fixed');
    mkdirSync(fixedRoot, { recursive: true });
    const fixed = await scene.run({ ...ctx, universeRoot: fixedRoot });
    if (!fixed.ok) return { ok: false, diff: `recorded judge scene failed: ${fixed.diff}` };

    const source = readFileSync(target, 'utf8');
    const start = source.indexOf(contractStart), end = source.indexOf(contractEnd, start);
    if (start < 0 || end < 0 || source.indexOf(contractStart, start + 1) !== -1)
      return { ok: false, diff: 'fixture repair marker missing or ambiguous' };
    const oldFixture = "      board.items.push({ id, title: id, owner: 'SIM-H-01', status: 'yellow', evidence: `#${pr} merged`,\n";
    const reverted = (source.slice(0, start) + oldFixture + source.slice(end))
      .replace(/(from\s+['"])(\.{1,2}\/[^'"]+)(['"])/gu, (_match, prefix: string, path: string, suffix: string) =>
        prefix + pathToFileURL(resolve(dirname(target), path)).href + suffix);
    const scratch = mkdtempSync(join(tmpdir(), 'judge-read-revert-'));
    try {
      const modulePath = join(scratch, 'reverted.ts');
      writeFileSync(modulePath, reverted);
      const loaded = await import(pathToFileURL(modulePath).href);
      const oldScene = loaded.simWorldScenarios.find((s: SimWorldScenario) => s.id === 'JUDGE-READ-CELL-ONCE-PER-TICK');
      if (!oldScene) return { ok: false, diff: 'reverted scene missing' };
      const oldRoot = join(ctx.universeRoot, 'without-repair');
      mkdirSync(oldRoot, { recursive: true });
      const old = await oldScene.run({ ...ctx, universeRoot: oldRoot });
      ctx.recorder.event('judge.recovery-proof', { fixed, withoutRepair: old });
      if (old.ok || typeof old.diff !== 'string' || !old.diff.includes('no completion rows: write C1, E1 and U1'))
        return { ok: false, diff: `removing fixture repair did not reproduce the recorded refusal: ${JSON.stringify(old)}` };
      return { ok: true };
    } finally { rmSync(scratch, { recursive: true, force: true }); }
  },
}];
