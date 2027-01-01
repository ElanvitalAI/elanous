import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { captainHere } from '../../../kit/grid/captain-live.js';
import type { WorkEnvelope } from '../../../kit/grid/envelope.js';
import { preflightBatchGoal } from '../../../worker/fleet-batch-preflight.js';
import type { SimWorldScenario } from '../types.js';
import { plainWork } from './grid-work-envelope.js';

const T0 = Date.parse('2026-12-29T01:48:00Z');
const git = (cwd: string, ...a: string[]): string => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t.invalid', ...a], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
/** 12-29 01:48, a real job: a piece had to write the first test of a file. The captain's contract named that test as a proof that stands, and the launch check refused the piece on two servers before a body began. */
async function firstTest(root: string): Promise<unknown> {
  const repo = join(root, 'repo'), dir = join(root, 'chunk'); mkdirSync(dir, { recursive: true });
  const put = (at: string, text: string): void => { mkdirSync(dirname(join(repo, at)), { recursive: true }); writeFileSync(join(repo, at), text); };
  put('src/a.ts', 'export const a = 0;\n'); put('src/b.ts', 'export const b = 0;\n'); put('src/b.test.ts', '// b\n');
  put('src/ux-sim/worlds/packs/fleet/e.yaml', 'schema: 1\nworld: fleet\nscenarios:\n  - id: GRID-ENVELOPE-KEEPS-EVERY-LINE\n    module: src/ux-sim/sim-world/fleet/e.ts\n'); put('src/ux-sim/sim-world/fleet/e.ts', 'export {};\n');
  git(repo, 'init', '-q', '-b', 'main'); git(repo, 'add', '-A'); git(repo, 'commit', '-qm', 'start');
  const base = git(repo, 'rev-parse', 'HEAD'), work: WorkEnvelope[] = ['a', 'b'].map(f => plainWork({ do: `Repair src/${f}.ts.`, write: [`src/${f}.ts`, `src/${f}.test.ts`], inputs: [], done: [{ id: 'D1', text: `src/${f}.ts holds what was asked` }, { id: 'D2', text: 'No test was made easier' }] })), scened = ['GRID-ENVELOPE-KEEPS-EVERY-LINE', 'GRID-NOT-WRITTEN-YET'].map(n => plainWork({ do: `Show it in ${n}.`, write: [], inputs: [], done: [{ id: 'D1', text: 'it can be seen', scene: `fleet/${n}` }] }));
  writeFileSync(join(dir, 'chunk.json'), JSON.stringify({ batch: 'fc-1', captain: 'captain-a', base, places: 1, tries: 1, envelopes: [...work, ...scened] })); writeFileSync(join(dir, 'lease.json'), JSON.stringify({ batch: 'fc-1', captain: 'captain-a', until: T0 + 3_600_000 }));
  const seen: Record<string, { no: string; proofs: string[] }> = {};
  await captainHere(dir, repo, { now: () => T0, see: async () => new Map(), batch: async goal => {
    const { error, contract } = preflightBatchGoal(goal, repo, new Date(T0), undefined, goal.base); assert.ok('value' in contract, JSON.stringify(contract));
    seen[/src\/([ab])\.ts|in (GRID-[A-Z-]+)\./u.exec(goal.goal)!.slice(1).find(Boolean)!] = { no: error ?? '', proofs: [...new Set(contract.value.core.map(c => c.proof.ref))] };
    return [{ id: goal.id, state: 'failed', summary: 'not the matter here' }];
  } });
  assert.deepEqual(seen, { a: { no: '', proofs: ['fleet/GRID-ENVELOPE-KEEPS-EVERY-LINE'] }, b: { no: '', proofs: ['src/b.test.ts'] },
    'GRID-ENVELOPE-KEEPS-EVERY-LINE': { no: '', proofs: ['fleet/GRID-ENVELOPE-KEEPS-EVERY-LINE'] }, 'GRID-NOT-WRITTEN-YET': { no: '', proofs: ['fleet/GRID-ENVELOPE-KEEPS-EVERY-LINE'] } }, 'a test or scene that stands is named as the proof; one that is still to be written stops nothing');
  return seen;
}
export const simWorldScenarios: readonly SimWorldScenario[] = [{ id: 'GRID-PIECE-WRITES-THE-FIRST-TEST', title: 'A piece that has to write the first test of a file starts', async run(ctx) {
  try { ctx.recorder.event('grid', { seen: await firstTest(ctx.universeRoot) }); return { ok: true as const }; }
  catch (error) { return { ok: false as const, reason: 'a piece was refused for the test it has to write', diff: String(error instanceof Error ? error.message : error).replace(/\s+/gu, ' ').slice(0, 1800) }; }
} }];
