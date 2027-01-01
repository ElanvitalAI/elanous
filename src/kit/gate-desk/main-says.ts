// MAIN-SAYS — what the last nightly run of main says about one test file or scene. A machine that wants to send somebody after a fault asks here first
// (CAUSE-ELSEWHERE, 12-31: of 123 goals for a cause in another file, 47 named a test or a scene that main runs green).
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { gitAt } from '../../git-fs/smart-run.js';

const HOUR = 3_600_000, SCENE_FILE = /^src\/ux-sim\/(?:sim-world|worlds\/(?:packs|expect))\/([^/]+)\/([^/]+)\.(?:ts|ya?ml|json)$/u, TEST_FILE = /\.(?:test|spec)\.[cm]?[jt]sx?$/u;
export interface MainNight { readonly night: string; readonly main: string; readonly failing: readonly string[]; readonly unmeasured: ReadonlySet<string>;
  /** when that run began */ readonly at?: string;
  /** the scene files of main at that commit, null = not read */ readonly packs: readonly string[] | null }
export type MainSays = { readonly red: string } | 'green' | 'unknown';

/** `red` = the first failing name in that file. `unknown` = that night did not measure it, or the file is neither a test nor a scene. */
export function mainSays(night: MainNight | null, file: string): MainSays {
  if (!night) return 'unknown';
  const scene = TEST_FILE.test(file) ? null : SCENE_FILE.exec(file);
  const pack = scene ? night.packs?.find(p => p.toLowerCase() === `src/ux-sim/worlds/packs/${scene[1]}/${scene[2]}.yaml`.toLowerCase()) : undefined;
  const measuredAs = scene ? pack : TEST_FILE.test(file) ? file : undefined;
  if (!measuredAs) return 'unknown';
  const red = night.failing.find(name => name.startsWith(`${measuredAs} > `));
  // A scene that its server could not run stands as «pack > scene».
  return red ? { red } : night.unmeasured.has(measuredAs) || [...night.unmeasured].some(name => name.startsWith(`${measuredAs} > `)) ? 'unknown' : 'green';
}

/** null = no night on record, or none that ended in the last `hours`. */
export function readMainNight(stateRoot: string, repo: string, now: number, hours: number): MainNight | null {
  const at = (name: string): string => readFileSync(join(stateRoot, 'gate-desk', name), 'utf8');
  try {
    const row = JSON.parse(at('main-suite.jsonl').split('\n').filter(Boolean).at(-1)!) as { night: string; main: string; at?: string; endedAt: string };
    if (!(now - Date.parse(row.endedAt) <= hours * HOUR)) return null;
    const known = JSON.parse(at('main-suite-known.json')) as { failing: Record<string, number>; unmeasured: string[] };
    const tree = gitAt(repo)(['ls-tree', '-r', '--name-only', row.main, 'src/ux-sim/worlds/packs']);
    return { night: row.night, main: row.main, at: row.at, unmeasured: new Set(known.unmeasured), packs: tree.status === 0 ? tree.stdout.split('\n') : null,
      failing: Object.entries(known.failing).filter(([, nightsAway]) => nightsAway === 0).map(([name]) => name) };
  } catch { return null; } // not on record: the asker goes on as before
}
