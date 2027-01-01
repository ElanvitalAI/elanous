// Live patrol scene adapter: world fixtures stand in for the filesystem, not the detector.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { emptySweepState } from '../sweep/findings.js';
import { loadSweepPolicy } from '../sweep/policy.js';
import { sweepLive } from '../sweep/sweep.js';
import type { ElanSimScene } from '../scene.js';
import { isObj, onlyKeys, WorldSpecError, type WorldContext, type WorldResult } from './index.js';

export async function runLivePatrolWorld(scene: ElanSimScene, ctx: WorldContext): Promise<WorldResult> {
  const w = scene.world;
  if (!isObj(w)) throw new WorldSpecError('world must be a mapping');
  onlyKeys(w, ['id', 'last_tick'], 'world');
  if (typeof w.id !== 'string' || !/^[a-z][a-z0-9-]*$/u.test(w.id)) throw new WorldSpecError('world.id must be a loop id');
  if (typeof w.last_tick !== 'string' || !Number.isFinite(Date.parse(w.last_tick))) throw new WorldSpecError('world.last_tick must be a date');
  const root = mkdtempSync(join(ctx.universeRoot ?? tmpdir(), 'patrol-scene-'));
  try {
    const stateRoot = join(root, 'state');
    const repoRoot = join(root, 'repo');
    const home = join(stateRoot, 'loop-agents', w.id);
    mkdirSync(home, { recursive: true });
    writeFileSync(join(home, 'cases.jsonl'), JSON.stringify({ at: w.last_tick, kind: 'tick' }) + '\n');
    const live = sweepLive(loadSweepPolicy(), { stateRoot, repoRoot, map: null, prev: emptySweepState(), now: new Date(scene.start) });
    return { kind: 'live-patrol', ticks: [], warnings: live.status === 'ok' ? [] : [live.why ?? live.status],
      events: live.findings.map(f => ({ tick: 1, kind: 'incident' as const, row: f.shape, to: f.elan, detail: f.evidence })) };
  } finally { rmSync(root, { recursive: true, force: true }); }
}
