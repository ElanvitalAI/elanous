// FLEET-CANDIDATES-TRUTH (12-22: 122 scene cells of two days went out as implementation missions). A cell that asks only for its proof
// scene leaves the refill as a scene goal, so a light body takes it. The real refill tick over a board; stand-ins: git and the board list.
import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ChecklistItem } from '../../../release-loop/checklist.js';
import { loadPipelineCheckPolicy } from '../../../kit/pipeline-check/index.js';
import { countFeatureQueue } from '../../../kit/pipeline-check/feature-queue.js';
import { loadRefillPolicy } from '../../../kit/supply-refill/index.js';
import { runSupplyRefill, supplyLine } from '../../../kit/supply-refill/live.js';

const NOW = new Date('2026-12-22T00:00:00Z');
const SCENE = 'SCENE-AUTHOR-75708B12FEA1075435DEAE77';
const FILES = ['src/kit/alpha/a1.ts', 'src/kit/beta/b1.ts', 'src/kit/gamma/c1.ts'];
const cell = (id: string, i: number): ChecklistItem => ({ id, title: `${id} title`, status: 'yellow', priority: 'P0', owner: 'OP', dispatchKind: 'code',
  body: `대상 경로: ${FILES[i]}\nsmall repair`, doneCriterion: `${id} is observed`, updatedAt: '', updatedBy: 'BRD' });

test('C1 · a scene cell leaves the refill as a scene goal and is no feature supply · E1 other cells, repairs included, stay implementation', async () => {
  const root = mkdtempSync(join(tmpdir(), 'refill-scene-kind-')), dir = join(root, 'loop-agents', 'fleet-conductor');
  try {
    const run = join(root, loadPipelineCheckPolicy().run.stateDir);
    mkdirSync(dir, { recursive: true }); mkdirSync(run, { recursive: true });
    writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals: {} }));
    writeFileSync(join(run, 'last.json'), JSON.stringify({ facts: { at: NOW.toISOString(), measures: { conductor_queue: 0 }, idleHosts: ['pad-1', 'pad-2', 'pad-3'] } }));
    const ids = [SCENE, 'PLAIN-CELL', 'MAIN-RED-0123456789'];
    const { result } = await runSupplyRefill(root, { now: () => NOW, openPrs: () => [], hotFiles: () => [], setCellBody: () => {},
      boards: () => [{ version: 'sim-board', items: ids.map(cell) }],
      git: args => args[0] === 'ls-tree' ? FILES.join('\n') : args[0] === 'log' || args[0] === 'grep' ? '' : null });
    expect([...result.injected].sort()).toEqual([...ids].sort());
    const goals = (JSON.parse(readFileSync(join(dir, 'ledger.json'), 'utf8')) as { goals: Record<string, { kind: string; status: string }> }).goals;
    expect(ids.map(id => goals[id]!.kind)).toEqual(['sim-scene', 'implement', 'implement']);
    expect(countFeatureQueue(goals, ['verified'])).toBe(2);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('C2 · one place is left and the scene comes first: the implementation goal behind it still goes in · E2 no second one past the line', async () => {
  const root = mkdtempSync(join(tmpdir(), 'refill-scene-edge-')), dir = join(root, 'loop-agents', 'fleet-conductor');
  try {
    const run = join(root, loadPipelineCheckPolicy().run.stateDir), need = supplyLine(loadPipelineCheckPolicy())!;
    mkdirSync(dir, { recursive: true }); mkdirSync(run, { recursive: true });
    const waiting = Object.fromEntries(Array.from({ length: need - 1 }, (_, i) => [`WAITING-${i}`, { id: `WAITING-${i}`, kind: 'implement', status: 'verified' }]));
    writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals: waiting }));
    writeFileSync(join(run, 'last.json'), JSON.stringify({ facts: { at: NOW.toISOString(), measures: { conductor_queue: need - 1 }, idleHosts: ['pad-1'] } }));
    const { result } = await runSupplyRefill(root, { now: () => NOW, openPrs: () => [], hotFiles: () => [], setCellBody: () => {},
      boards: () => [{ version: 'sim-board', items: [SCENE, 'PLAIN-CELL', 'SECOND-CELL'].map(cell) }],
      git: args => args[0] === 'ls-tree' ? FILES.join('\n') : args[0] === 'log' || args[0] === 'grep' ? '' : null });
    expect([...result.injected]).toEqual([SCENE, 'PLAIN-CELL']);
    const goals = (JSON.parse(readFileSync(join(dir, 'ledger.json'), 'utf8')) as { goals: Record<string, { kind: string; status: string }> }).goals;
    expect(countFeatureQueue(goals, ['verified'])).toBe(need);
    expect(result.status).toBe('filled');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('C3 · a tick that asks the brain runs twice and both runs share one scene cap', async () => {
  const root = mkdtempSync(join(tmpdir(), 'refill-scene-twice-')), dir = join(root, 'loop-agents', 'fleet-conductor');
  try {
    const run = join(root, loadPipelineCheckPolicy().run.stateDir), cap = loadRefillPolicy().max_goals_per_tick;
    mkdirSync(dir, { recursive: true }); mkdirSync(run, { recursive: true });
    writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals: {} }));
    writeFileSync(join(run, 'last.json'), JSON.stringify({ facts: { at: NOW.toISOString(), measures: { conductor_queue: 0 }, idleHosts: ['pad-1'] } }));
    const sceneFiles = Array.from({ length: cap + 3 }, (_, i) => `src/kit/scene${i}/s${i}.ts`), low = 'src/kit/qpool/k1.ts';
    const scenes = sceneFiles.map((file, i) => ({ ...cell(`SCENE-AUTHOR-${(i + 1).toString(16).padStart(24, 'A').toUpperCase()}`, 0), body: `대상 경로: ${file}\nsmall repair` }));
    const vague = { ...cell('LQCELL-K1', 0), body: 'qpoolThrottleK1 misses its window' };
    let asked = 0;
    const { result } = await runSupplyRefill(root, { now: () => NOW, openPrs: () => [], hotFiles: () => [], setCellBody: () => {},
      boards: () => [{ version: 'sim-board', items: [...scenes, vague] }],
      brain: async () => { asked++; return `{"files": ["${low}"], "world": "dsp"}`; },
      git: args => args[0] === 'ls-tree' ? [...sceneFiles, low].join('\n') : args[0] === 'grep' && args.includes('qpoolThrottleK1') ? `origin/main:${low}:qpoolThrottleK1` : args[0] === 'log' || args[0] === 'grep' ? '' : null });
    expect(asked).toBe(1);
    expect(result.injected).toContain('LQCELL-K1');
    expect(result.injected.filter(id => id.startsWith('SCENE-AUTHOR-'))).toHaveLength(cap);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
