// Historical characterization of the defect, not the repaired implementation.
// The isolated process loads the actual origin/main module at the base commit.
import { expect, test, mock } from 'bun:test';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';

const base = '0c6d12359d43bd2e36579563c668fbf47bf06a70';

test('main drops an omitted held PR and carriedHere returns null for its carrier', async () => {
  const root = mkdtempSync(join(tmpdir(), 'held-main-'));
  try {
    const source = Bun.spawnSync(['git', 'show', `${base}:src/land-graph/carried-hold.ts`]);
    expect(source.exitCode).toBe(0);
    const oldFile = join(root, 'carried-hold.ts');
    const sourceDir = resolve(import.meta.dir, '../src/land-graph');
    const oldSource = source.stdout.toString()
      .replace("'../kit/gh-governor/open-pr-snapshot.js'", JSON.stringify(resolve(sourceDir, '../kit/gh-governor/open-pr-snapshot.ts')))
      .replace("'./land-graph.js'", JSON.stringify(resolve(sourceDir, 'land-graph.ts')));
    writeFileSync(oldFile, oldSource);
    const old = await import(oldFile);
    const current = await import('../src/land-graph/carried-hold.js');
    mock.module(resolve(sourceDir, 'carried-hold.ts'), () => ({ ...current, ...old }));
    const { fixture } = await import('../src/ux-sim/sim-world/land/BUNDLE-live-fixture.js');
    const { snapshotPath } = await import('../src/kit/gh-governor/open-pr-snapshot.js');
    const { carriedHere } = await import('../src/land-graph/train/live.js');
    const f = fixture(join(root, 'world'));
    f.git('checkout', '-q', '--detach', f.cars[2]!.head);
    writeFileSync(join(f.repo, 'carrier.txt'), 'carrier\n');
    f.git('add', 'carrier.txt'); f.git('commit', '-qm', 'carrier');
    const carrier = f.git('rev-parse', 'HEAD');
    f.git('checkout', '-q', 'worker');
    const snapshot = snapshotPath(f.stateRoot, { slug: 'world/repo', cwd: f.repo });
    mkdirSync(dirname(snapshot), { recursive: true });
    mkdirSync(join(f.stateRoot, 'land-graph'), { recursive: true });
    writeFileSync(snapshot, JSON.stringify({ v: 1, slug: null, fetchedAt: Date.now(), prs: [] }));
    writeFileSync(join(f.stateRoot, 'land-graph/holds.json'), JSON.stringify({ 3: { by: 'DIRECTOR', reason: 'read first', at: '2026-12-25T00:00:00Z' } }));
    expect({ candidates: old.heldOpenPrs(f.stateRoot, { slug: 'world/repo', cwd: f.repo }), answer: carriedHere(f, 5, carrier, ['plain-3.txt', 'carrier.txt']) }).toEqual({ candidates: [], answer: null });
  } finally {
    mock.restore();
    rmSync(root, { recursive: true, force: true });
  }
});
