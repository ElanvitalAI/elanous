import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { replayMemoryB } from './elan-memory-b.js';

const PACK_ROOT = join(resolve(import.meta.dir, '../../../..'), 'src/ux-sim/worlds');

describe('ELAN-MEMORY-B replay', () => {
  test('matures a mutated antigen through two staged steps and hands off at maturity_max', () => {
    const r = replayMemoryB();
    expect(r.variantOf).toBe('queue:car-left-queue:unloaded');
    expect(r.maturationGoal).toContain('antibody failed 10');
    expect(r.stagesAfterTwo).toEqual([1, 2]);
    expect(r.hitl.hitl?.history.map(s => s.stage)).toEqual([1, 2, 3]);
    expect(r.hitl.hitl?.nextAction).toContain('lesson-to-check');
    expect(r.unrelated).toEqual({ goals: [], events: [], hitlCandidate: false });
  });
  test('ELAN-MEMORY-B is registered green in its memory shard', () => {
    expect(readFileSync(join(PACK_ROOT, 'packs/memory/elan-memory-b.yaml'), 'utf8')).toContain('ELAN-MEMORY-B');
    const exp = JSON.parse(readFileSync(join(PACK_ROOT, 'expect/memory/elan-memory-b.json'), 'utf8')) as { entries: Record<string, { expect: string }> };
    expect(exp.entries['memory/ELAN-MEMORY-B']?.expect).toBe('green');
  });
});
