import { planShards } from './shard-plan';
import { isGateSpawnLaneFile } from '../../src/self-dev/spawn-lane-files.js';
export { GATE_SPAWN_LANE_FILES, isGateSpawnLaneFile } from '../../src/self-dev/spawn-lane-files.js';

/**
 * Gate tests that exercise a real process or PTY. Keep them in their own Pod
 * shards so an external CLI/terminal stall cannot consume an ordinary shard's
 * deadline. These are file paths at the cut commit, not test title patterns.
 *
 * 0.2.29 (2026-10-15): these files from the failed gate attempts launch a
 * real child. Add a file only after checking its test body, not merely because
 * its name mentions a process.
 */
export const GATE_SPAWN_LANE_SHARDS = 3;

/** Every assigned test file is returned exactly once, including a partial gate. */
export function partitionGateSpawnLane(files: readonly string[]): { regular: string[]; spawn: string[] } {
  const regular: string[] = [];
  const spawn: string[] = [];
  const seen = new Set<string>();
  for (const file of files) {
    if (seen.has(file)) throw new Error(`duplicate gate test file: ${file}`);
    seen.add(file);
    (isGateSpawnLaneFile(file) ? spawn : regular).push(file);
  }
  return { regular, spawn };
}

/** Reserve at most three of the configured shards for real process tests.
 * Keeping those files out of ordinary shards preserves coverage and leaves
 * the total shard count unchanged when enough regular files exist. */
export function planGateSpawnSeparatedShards(files: readonly string[], durations: Map<string, number>, shardCount: number): {
  shards: Array<{ files: string[]; plannedSeconds: number }>;
  spawnFiles: string[];
  spawnShardCount: number;
} {
  const { regular, spawn } = partitionGateSpawnLane(files);
  if (regular.length && spawn.length && shardCount < 2) {
    throw new Error('gate spawn lane needs at least two shards when regular and spawn tests coexist');
  }
  const maxSpawn = Math.min(GATE_SPAWN_LANE_SHARDS, spawn.length, shardCount - (regular.length ? 1 : 0));
  if (!spawn.length) return { shards: regular.length ? planShards(regular, durations, shardCount) : [], spawnFiles: spawn, spawnShardCount: 0 };
  if (!regular.length) return { shards: planShards(spawn, durations, maxSpawn), spawnFiles: spawn, spawnShardCount: maxSpawn };
  // The median belongs to the whole suite, not to whichever lane a new file enters.
  const known = files.map(file => durations.get(file)).filter((value): value is number => value !== undefined && Number.isFinite(value) && value >= 0).sort((a, b) => a - b);
  const median = known.length ? (known[Math.floor((known.length - 1) / 2)]! + known[Math.floor(known.length / 2)]!) / 2 : 1;
  const weights = new Map(durations);
  for (const file of files) {
    const value = weights.get(file);
    if (value === undefined || !Number.isFinite(value) || value < 0) weights.set(file, median);
  }
  let best: { shards: Array<{ files: string[]; plannedSeconds: number }>; spawnShardCount: number; max: number } | undefined;
  for (let count = maxSpawn; count >= 1; count--) {
    const shards = [...planShards(regular, weights, shardCount - count), ...planShards(spawn, weights, count)];
    const max = Math.max(...shards.map(shard => shard.plannedSeconds));
    if (!best || max < best.max) best = { shards, spawnShardCount: count, max };
  }
  if (!best) throw new Error('invalid shard count');
  return { shards: best.shards, spawnFiles: spawn, spawnShardCount: best.spawnShardCount };
}
