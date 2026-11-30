#!/usr/bin/env bun
/**
 * SIM-AT-LAND-NOT-RAIL — daily main full-sweep red attribution CLI.
 * Finds red scenes in main full-sweep sim-world summaries and attributes each to the last PR author
 * who touched the scene module or pack YAML. Never holds the rail (`railHold: false`).
 *
 * Usage: bun scripts/sim-daily-attribution.ts [--receipts <dir>] [--date YYYY-MM-DD] [--json]
 */
import { spawnSync } from 'node:child_process';
import { loadSimEvidencePolicy } from '../src/kit/requirement-judge/sim-evidence.js';
import {
  attributeMainRedScenes,
  collectSimSummariesFromDirs,
  loadSimAtLandPolicy,
  type SceneCommitInfo,
} from '../src/kit/sim-at-land/index.js';
import { loadSimWorldPack, SIM_WORLD_PACK_ROOT } from '../src/ux-sim/sim-world/kernel.js';
import { SIM_WORLD_IDS, type SimWorldPack } from '../src/ux-sim/sim-world/types.js';

function resolveLastCommit(cwd: string, paths: readonly string[]): SceneCommitInfo | null {
  if (paths.length === 0) return null;
  const run = spawnSync('git', ['log', '-n', '1', '--format=%H%x1f%an%x1f%s', '--', ...paths], { cwd, encoding: 'utf8' });
  if (run.error || run.status !== 0) return null;
  const line = run.stdout.trim();
  if (!line) return null;
  const [sha, author, subject] = line.split('\x1f');
  if (!sha || !author || !subject) return null;
  return { sha, author, subject };
}

function loadHeadPacks(): SimWorldPack[] {
  const packs: SimWorldPack[] = [];
  for (const world of SIM_WORLD_IDS) {
    try { packs.push(loadSimWorldPack(world, SIM_WORLD_PACK_ROOT)); }
    catch { packs.push({ schema: 1, world, scenarios: [] }); }
  }
  return packs;
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  let json = false;
  let receiptsDir: string | undefined;
  let date = new Date().toISOString().slice(0, 10);
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--json') json = true;
    else if (args[i] === '--receipts' && i + 1 < args.length) receiptsDir = args[++i];
    else if (args[i] === '--date' && i + 1 < args.length) date = args[++i]!;
  }
  const policy = loadSimAtLandPolicy();
  if (policy.error) {
    console.error(`[sim-daily-attribution] policy error: ${policy.error}`);
    process.exitCode = 2;
  } else {
    const dirs = receiptsDir ? [receiptsDir] : [...loadSimEvidencePolicy().roots];
    const summaries = collectSimSummariesFromDirs(dirs);
    const report = attributeMainRedScenes({
      summaries,
      packs: loadHeadPacks(),
      resolveLastChange: (paths) => resolveLastCommit(process.cwd(), paths),
      date,
      policy,
    });
    if (json) {
      console.log(JSON.stringify(report, null, 2));
    } else if (report.incidents.length === 0) {
      console.log(`[sim-daily-attribution] date=${report.date} railHold=false incidents=0`);
    } else {
      for (const row of report.incidents) {
        console.log(`[sim-daily-attribution] date=${row.date} railHold=false scene=${row.world}/${row.scenario} verdict=${row.verdict} pr=${row.pr ?? 'unknown'} author=${row.author ?? 'unknown'} sha=${row.commitSha?.slice(0, 12) ?? 'unknown'} reason="${row.reason}"`);
      }
    }
  }
}
