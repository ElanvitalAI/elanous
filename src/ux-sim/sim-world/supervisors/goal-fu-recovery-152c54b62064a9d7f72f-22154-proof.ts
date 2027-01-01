import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { captainHere } from '../../../kit/grid/captain-live.js';
import { plainWork } from '../fleet/grid-work-envelope.js';
import type { SimWorldScenario } from '../types.js';

const id = 'GOAL-FU-RECOVERY-152C54B62064A9D7F72F-22154-PROOF';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id,
  title: 'Captain reports every unfinished type-fix file with its reason',
  async run(ctx) {
    const repo = join(ctx.universeRoot, 'repo'), dir = join(ctx.universeRoot, 'chunk');
    mkdirSync(repo, { recursive: true }); mkdirSync(dir, { recursive: true });
    const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', ...args], { cwd: repo, encoding: 'utf8' }).trim();
    git('init', '-q'); writeFileSync(join(repo, 'base'), 'base\n'); git('add', 'base'); git('commit', '-qm', 'base');
    const piece = plainWork({ do: 'Repair the assigned files.', write: ['src/a.ts', 'src/b.ts'], inputs: [], done: [{ id: 'D1', text: 'Repair the assigned files.' }] });
    writeFileSync(join(dir, 'chunk.json'), JSON.stringify({ batch: 'types', captain: 'captain', base: git('rev-parse', 'HEAD'), places: 1, tries: 1, envelopes: [piece] }));
    writeFileSync(join(dir, 'lease.json'), JSON.stringify({ batch: 'types', captain: 'captain', until: 100 }));
    const end = await captainHere(dir, repo, { now: () => 1, see: async () => new Map(), batch: async goal => [{ id: goal.id, state: 'failed', summary: 'cannot repair safely' }] });

    // C1: an unfinished type-fix keeps every assigned file and its failure reason.
    assert.equal(end.left.length, 1);
    assert.deepEqual(end.left[0]!.files, ['src/a.ts', 'src/b.ts']);
    assert.equal(end.left[0]!.why, 'D1 not-done — the body ended «failed»: cannot repair safely');
    return { ok: true as const };
  },
}];
