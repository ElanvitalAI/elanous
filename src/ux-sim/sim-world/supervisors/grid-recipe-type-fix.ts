// An unfinished type-fix envelope identifies every file it was given, even when its title does not.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { captainHere, seePiece } from '../../../kit/grid/captain-live.js';
import { envelopeId } from '../../../kit/grid/envelope.js';
import { plainWork } from '../fleet/grid-work-envelope.js';
import type { SimWorldScenario } from '../types.js';

const NOW = 1_800_000_000_000;
const tscErrors = (cwd: string): string[] => {
  const tsc = join(process.cwd(), 'node_modules/.bin/tsc');
  const r = spawnSync(tsc, ['-p', join(cwd, 'tsconfig.json')], { cwd, encoding: 'utf8' });
  return `${r.stdout}\n${r.stderr}`.split('\n').map(l => l.trim()).filter(l => /\(\d+,\d+\): error TS\d+:/u.test(l));
};

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GRID-RECIPE-TYPE-FIX', title: 'A mixed type-fix chunk delivers few pull requests that lower errors without changing behavior and lists unrepaired files with reasons',
  async run(ctx) {
    const repo = join(ctx.universeRoot, 'repo'), dir = join(ctx.universeRoot, 'chunk');
    mkdirSync(repo, { recursive: true }); mkdirSync(dir, { recursive: true });
    const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', ...args], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
    git(repo, 'init', '-q'); writeFileSync(join(repo, 'base'), 'base\n'); git(repo, 'add', 'base'); git(repo, 'commit', '-qm', 'base');
    const piece = plainWork({ do: 'Repair the assigned files.', write: ['src/a.ts', 'src/b.ts'], inputs: [], done: [{ id: 'D1', text: 'Repair the assigned files.' }] });
    writeFileSync(join(dir, 'chunk.json'), JSON.stringify({ batch: 'types', captain: 'captain', base: git(repo, 'rev-parse', 'HEAD'), places: 1, tries: 1, envelopes: [piece] }));
    writeFileSync(join(dir, 'lease.json'), JSON.stringify({ batch: 'types', captain: 'captain', until: 100 }));
    const end = await captainHere(dir, repo, { now: () => 1, see: async () => new Map(), batch: async goal => [{ id: goal.id, state: 'failed', summary: 'cannot repair safely' }] });
    assert.equal(end.left.length, 1);
    assert.deepEqual(end.left[0]!.files, ['src/a.ts', 'src/b.ts']);
    assert.ok(end.left[0]!.why.length > 0);

    // Mixed type-error chunk through captainHere: few PRs, fewer errors, no new errors, no behavior change, unrepaired files named with reasons.
    const mixedRepo = join(ctx.universeRoot, 'mixed-repo'), mixedDir = join(ctx.universeRoot, 'mixed-chunk');
    mkdirSync(join(mixedRepo, 'src'), { recursive: true }); mkdirSync(mixedDir, { recursive: true });
    git(mixedRepo, 'init', '-q', '-b', 'main');
    writeFileSync(join(mixedRepo, 'tsconfig.json'), JSON.stringify({
      compilerOptions: { strict: true, noEmit: true, target: 'ES2022', module: 'NodeNext', moduleResolution: 'NodeNext', types: [] },
      include: ['src/a.ts', 'src/b.ts', 'src/c.ts', 'src/d.ts'],
    }));
    writeFileSync(join(mixedRepo, 'src/a.ts'), 'export function add(x: number, y: number): string { return x + y; }\n');
    writeFileSync(join(mixedRepo, 'src/b.ts'), "export function greet(name: string): number { return 'hi ' + name; }\n");
    writeFileSync(join(mixedRepo, 'src/c.ts'), "export const brokenC: number = 'unfixable';\n");
    writeFileSync(join(mixedRepo, 'src/d.ts'), 'export const brokenD: boolean = 42;\n');
    writeFileSync(join(mixedRepo, 'src/behavior.test.ts'), "import { expect, test } from 'bun:test';\nimport { add } from './a.js';\nimport { greet } from './b.js';\ntest('behavior unchanged', () => { expect(add(2, 3)).toBe(5); expect(greet('grid')).toBe('hi grid'); });\n");
    git(mixedRepo, 'add', '.'); git(mixedRepo, 'commit', '-qm', 'base');
    const base = git(mixedRepo, 'rev-parse', 'HEAD');
    const baseErrors = tscErrors(mixedRepo);
    assert.equal(baseErrors.length, 4, `expected 4 base type errors, got ${baseErrors.join('; ')}`);

    const pieceA = plainWork({ do: 'Repair type errors in src/a.ts without changing behavior.', write: ['src/a.ts'], inputs: [], done: [{ id: 'D1', text: 'src/a.ts has no type error and behavior stays unchanged', show: ['src/behavior.test.ts', 'kept'] }] });
    const pieceB = plainWork({ do: 'Repair type errors in src/b.ts without changing behavior.', write: ['src/b.ts'], inputs: [], done: [{ id: 'D1', text: 'src/b.ts has no type error and behavior stays unchanged', show: ['src/behavior.test.ts', 'kept'] }] });
    const pieceUnrepaired = plainWork({ do: 'Repair type errors in src/c.ts and src/d.ts.', write: ['src/c.ts', 'src/d.ts'], inputs: [], done: [{ id: 'D1', text: 'Repair src/c.ts and src/d.ts.' }] });
    const mixedEnvelopes = [pieceA, pieceB, pieceUnrepaired];
    writeFileSync(join(mixedDir, 'chunk.json'), JSON.stringify({ batch: 'types-mixed', captain: 'captain', base, places: 1, tries: 1, envelopes: mixedEnvelopes }));
    writeFileSync(join(mixedDir, 'lease.json'), JSON.stringify({ batch: 'types-mixed', captain: 'captain', until: NOW + 3_600_000 }));

    let workIndex = 0;
    const mixedEnd = await captainHere(mixedDir, mixedRepo, {
      now: () => NOW,
      see: (c, e, h, j, cuts) => seePiece(mixedDir, mixedRepo, c, e, h, j, cuts),
      batch: async goal => {
        const matched = mixedEnvelopes.find(e => goal.goal.includes(envelopeId(e)))!;
        const id = envelopeId(matched);
        if (matched === pieceUnrepaired) {
          return [{ id: goal.id, state: 'failed', summary: 'cannot repair safely without changing behavior' }];
        }
        const n = ++workIndex;
        const at = join(ctx.universeRoot, `mixed-wt-${n}`), branch = `mixed-wt-${n}`;
        git(mixedRepo, 'worktree', 'add', '-q', '-b', branch, at, goal.base);
        if (matched === pieceA) writeFileSync(join(at, 'src/a.ts'), 'export function add(x: number, y: number): number { return x + y; }\n');
        else writeFileSync(join(at, 'src/b.ts'), "export function greet(name: string): string { return 'hi ' + name; }\n");
        const reply = `GRID_RECEIPT ${id}\nD1 proven repaired ${matched.write.join(', ')}\nGRID_END`;
        git(at, 'add', '.'); git(at, 'commit', '-qm', reply);
        return [{ id: goal.id, state: 'done', summary: `CODE ${branch} ${goal.base}..${git(at, 'rev-parse', 'HEAD')}` }];
      },
    });

    // At most a few pull requests: both repaired pieces are gathered onto one branch.
    assert.ok(mixedEnd.branch && mixedEnd.head, 'repaired pieces are gathered onto a single branch');
    assert.equal((mixedEnd.branch && mixedEnd.head ? 1 : 0) + mixedEnd.own.length, 1, 'delivers at most a few pull requests');
    assert.equal(mixedEnd.done, 2);

    // Check out the delivered branch head and verify fewer type errors, no new error, and unchanged behavior.
    const checkTree = join(ctx.universeRoot, 'mixed-check');
    git(mixedRepo, 'worktree', 'add', '-q', '--detach', checkTree, mixedEnd.head);
    try {
      const afterErrors = tscErrors(checkTree);
      assert.ok(afterErrors.length < baseErrors.length, `expected fewer errors (${afterErrors.length} < ${baseErrors.length})`);
      assert.equal(afterErrors.length, 2);
      for (const err of afterErrors) assert.ok(baseErrors.includes(err), `unexpected new type error: ${err}`);
      const testRun = spawnSync('bun', ['test', './src/behavior.test.ts'], { cwd: checkTree, encoding: 'utf8' });
      assert.equal(testRun.status, 0, `behavior test failed: ${testRun.stdout}\n${testRun.stderr}`);
    } finally {
      git(mixedRepo, 'worktree', 'remove', '--force', checkTree);
      rmSync(checkTree, { recursive: true, force: true });
    }

    // Unrepaired files are named with their reason.
    assert.equal(mixedEnd.left.length, 1);
    assert.deepEqual(mixedEnd.left[0]!.files, ['src/c.ts', 'src/d.ts']);
    assert.ok(mixedEnd.left[0]!.why.includes('cannot repair safely without changing behavior'));
    return { ok: true as const };
  },
}];
