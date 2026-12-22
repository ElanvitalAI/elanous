// PREDECESSOR-FILES: a cell that follows a landed PR gets that PR's files in its goal — as targets only when the cell names them itself.
// The real write node and the real local-git reader over a real repository; stand-ins: the clock and the brief brain.
import { expect, test } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { nodeWrite, readLedger, type ConductorPorts } from '../../../kit/fleet-conductor/graph-nodes.js';
import { gitAt, mergedFiles } from '../../../land-graph/landed-local.js';
import { rig } from '../fleet/spot-edge-conductor.js';

const now = new Date('2026-12-22T03:00:00.000Z');
const PR_FILES = ['src/browser-shared/browser-run-scene.ts', 'apps/desktop/src/pane.ts', 'src/browser-shared/browser-run-scene.test.ts', 'src/ux-sim/worlds/packs/x.yaml'];

async function write(title: string, extra: Partial<ConductorPorts> = {}) {
  const root = mkdtempSync(join(tmpdir(), 'predecessor-'));
  try {
    const repo = join(root, 'repo');
    mkdirSync(repo);
    const git = (...args: string[]) => execFileSync('git', ['-C', repo, '-c', 'user.name=sim', '-c', 'user.email=sim@sim.invalid', ...args], { encoding: 'utf8' });
    git('init', '-q');
    for (const f of PR_FILES) { mkdirSync(dirname(join(repo, f)), { recursive: true }); writeFileSync(join(repo, f), 'x\n'); }
    git('add', '-A'); git('commit', '-q', '-m', 'feat: scenes from runs (BROWSER-RUN-TO-SIMKIT) (#49349)');
    git('update-ref', 'refs/remotes/origin/main', 'HEAD');
    const c = rig(join(root, 'loop-agents', 'fleet-conductor'), 'NEXT-CELL', () => false, {
      brain: async () => 'Re-run the scenes when a recipe changes.', mergedFiles: mergedFiles(root, gitAt(repo)), ...extra });
    const l = readLedger(c.d(now));
    Object.assign(l.goals['NEXT-CELL']!, { status: 'routed', title });
    writeFileSync(join(c.dir, 'ledger.json'), JSON.stringify(l));
    await nodeWrite(c.d(now));
    const goal = readLedger(c.d(now)).goals['NEXT-CELL']!.goal!;
    let events = '';
    try { events = readFileSync(join(c.dir, 'events.jsonl'), 'utf8'); } catch { /* none written */ }
    return { goal, brief: goal.split('\n1. ')[0]!, steps: goal.split('\n1. ').slice(1).join('\n1. '), event: events.split('\n').find(x => x.includes('predecessor-files')) ?? null };
  } finally { rmSync(root, { recursive: true, force: true }); }
}

test('the earlier PR alone is a hint below the steps, never a target', async () => {
  const w = await write('BROWSER-RUN-TO-SIMKIT(#49349) next — scenes run when a recipe changes');
  expect(w.brief).not.toContain('src/browser-shared');
  expect(w.brief).not.toContain('Files to change');
  expect(w.steps).toContain('Earlier work #49349 also changed: apps/desktop/src/pane.ts, src/browser-shared/browser-run-scene.ts.');
  expect(w.goal).not.toContain('browser-run-scene.test.ts');
  expect(JSON.parse(w.event!)).toMatchObject({ cell: 'NEXT-CELL', prs: [{ pr: 49349, named: [], others: 2 }] });
});

test('a file the cell names itself becomes the target, with its evidence', async () => {
  const w = await write('After #49349: browser-run-scene must run when a recipe changes');
  expect(w.brief).toContain('Files to change: src/browser-shared/browser-run-scene.ts (changed by #49349 and named in this cell).');
  expect(w.brief).not.toContain('apps/desktop/src/pane.ts');
  expect(w.steps).toContain('apps/desktop/src/pane.ts');
});

test('no landed PR, a similar name, or an unreadable history leaves the goal without a path', async () => {
  for (const w of [await write('After #40001: browser-run-scene must run'), await write('browser-run-scene must run'),
    await write('After #49349: browser-run-scene must run', { mergedFiles: () => { throw new Error('git unreadable'); } })]) {
    expect(w.goal).not.toContain('src/browser-shared');
    expect(w.event).toBeNull();
  }
  expect((await write('After #49349: my-browser-run-scene-v2 must run')).brief).not.toContain('Files to change');
});
