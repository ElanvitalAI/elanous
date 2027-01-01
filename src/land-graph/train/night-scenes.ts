// The scenes in a piece of the nightly run of main (night-piece.ts). Until 12-30 nothing ran every scene of main again: a landing runs the ones it
// changed, the green line the ones a waiting cell names. Of 78 scenes read that day on a server, 9 failed on main and nobody had been told.
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, posix } from 'node:path';
import { parse as parseYaml } from 'yaml';
import type { NightReport } from './piece-report.js';

/** One run of some scenes of a pack. `unable` = this server could not measure it, as «scene: why». */
export interface PackRun { failing: string[]; unable: string[] }
export interface ScenePorts { scenes(pack: string): string[]; run(pack: string, scenes: readonly string[]): Promise<PackRun>; now(): number;
  /** true = a scene of this pack starts a type check of the repository: it runs with no other pack beside it. */ alone?(pack: string): boolean }
export interface SceneReport extends NightReport { left: string[]; unable: string[] }

/** Each pack is measured or named in `left` (no time), each scene that this server cannot measure in `unable`, as «pack > scene: why». A scene counts as failing when it fails twice, the second time with nothing beside it. */
export async function measureScenes(packs: readonly string[], ports: ScenePorts, limits: { minutes: number; atOnce: number }): Promise<SceneReport> {
  const until = ports.now() + limits.minutes * 60_000;
  const said: SceneReport = { ran: 0, failing: [], left: [], unable: [] };
  /** What it said, or null when the time of the piece ended first. */
  const inTime = async (pack: string, scenes: readonly string[]): Promise<PackRun | null> => {
    const left = until - ports.now();
    if (left <= 0) return null;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const over = new Promise<null>(done => {
      timer = setTimeout(() => done(null), left); // reason: a pack that still runs when the time of the piece ends must not cost the piece its answer
    });
    // One pack that cannot be started must not take the answers of the whole piece with it (12-30: 14 of 80 pieces).
    const run = ports.run(pack, scenes).catch((error): PackRun => ({ failing: [], unable: scenes.map(s => `${s}: ${String(error instanceof Error ? error.message : error).replace(/\s+/gu, ' ').slice(0, 300)}`) })); // not-policy: as in runPack
    try { return await Promise.race([run, over]); } finally { clearTimeout(timer); }
  };
  const note = (pack: string, why: readonly string[]) => said.unable.push(...why.map(w => `${pack} > ${w}`));
  const again: [string, string[]][] = [];
  const first = async (pack: string): Promise<void> => {
    const scenes = ports.scenes(pack);
    if (!scenes.length) return;
    const r = await inTime(pack, scenes);
    if (!r) { said.left.push(pack); return; }
    said.ran += scenes.length - r.unable.length; note(pack, r.unable);
    if (r.failing.length) again.push([pack, r.failing]);
  };
  // NIGHT-TYPE-CHECK-SCENES-RUN-ALONE (12-31, piece 54 in a 24 GB box: the test files stayed under 8 GB; then three packs ran at one
  // time, two of them each checking the types of the whole repository, 7 and 4.5 GB, and the box ended the piece 72 seconds later,
  // with the answers of 349 files). Such a pack runs after the others, with nothing beside it. Every pack still runs.
  const heavy = packs.filter(pack => ports.alone?.(pack) === true), light = heavy.length ? packs.filter(pack => !heavy.includes(pack)) : packs;
  let next = 0;
  await Promise.all(Array.from({ length: limits.atOnce }, async () => { while (next < light.length) await first(light[next++]!); }));
  for (const pack of heavy) await first(pack);
  for (const [pack, scenes] of again.sort(([a], [b]) => a < b ? -1 : 1)) {
    const r = await inTime(pack, scenes);
    if (!r) { said.left.push(pack); continue; }
    said.failing.push(...r.failing.map(s => `${pack} > ${s}`)); note(pack, r.unable);
  }
  return said;
}

export const packScenes = (pack: string): string[] => ((parseYaml(readFileSync(pack, 'utf8')) as { scenarios?: { id: string }[] | null } | null)?.scenarios ?? []).map(s => s.id);

/** How a scene file starts a type check: the compiler's program, by its path or by its name as a word of a command, or the compiler
 *  taken in as a library (12-31: of three such scenes side by side, one ran tsc, one tsgo, and one built the program in its own process). */
const STARTS_TYPE_CHECK = /typescript\/bin\/tsc|\.bin\/tsc\b|\.bin\/tsgo\b|native-preview|['"`]tsgo['"`]|['"`]tsc['"`]|from ['"]typescript['"]|\bcreateProgram\(/u;
/** The other scene files a scene file brings in: a relative import, or a helper it starts beside itself. */
const BRINGS_IN = /(?:from\s+|import\(\s*|import\.meta\.dir,\s*)['"](\.{1,2}\/[^'"]+|[A-Za-z0-9_.-]+\.ts)['"]/gu;
const SCENE_FILES = 'src/ux-sim/sim-world/';
/** Does a scene of this pack start a type check of the repository? By what it does: its row says `typeCheck: true` (the mark that
 *  also books a type-check place), or the scene's file, or a scene file it brings in (three steps deep at most), starts the compiler.
 *  A file that cannot be read says nothing. It may say yes too often (a check of three files looks the same): that pack then runs
 *  alone, which costs time and no answer. */
export function packChecksTypes(pack: string, read: (file: string) => string = file => readFileSync(file, 'utf8')): boolean {
  let rows: { module?: unknown; typeCheck?: unknown }[];
  try { rows = (parseYaml(read(pack)) as { scenarios?: { module?: unknown; typeCheck?: unknown }[] | null } | null)?.scenarios ?? []; } catch { return false; }
  const seen = new Set<string>();
  const starts = (file: string, deeper: number): boolean => {
    if (seen.has(file) || seen.size >= 40) return false; // not-policy: a scene brings in a handful of files; this only ends a ring
    seen.add(file);
    let text: string;
    try { text = read(file); } catch { return false; }
    if (STARTS_TYPE_CHECK.test(text)) return true;
    if (!deeper) return false;
    return [...text.matchAll(BRINGS_IN)].some(m => {
      const next = posix.normalize(posix.join(posix.dirname(file), m[1]!)).replace(/\.js$/u, '.ts');
      return next.startsWith(SCENE_FILES) && !next.endsWith('/types.ts') && starts(next, deeper - 1);
    });
  };
  return rows.some(row => row?.typeCheck === true || (typeof row?.module === 'string' && starts(row.module, 3))); // not-policy: scene → the proof it repeats → its helper
}

/** Runs scenes with one seed in a sandbox each, as `eln sim run` does. */
export async function runPack(pack: string, scenes: readonly string[]): Promise<PackRun> {
  const { runSimKit } = await import('../../ux-sim/simkit/run.js');
  const parent = mkdtempSync(join(tmpdir(), 'night-scenes-'));
  try {
    const { runs, events } = (await runSimKit({ ref: pack, onlyScenes: scenes, seeds: [1], parent, parallel: 2, isolate: 'sandbox' })).receipt; // not-policy: beside the packs that run at the same time
    const out: PackRun = { failing: [], unable: [] };
    for (const id of scenes) {
      const row = runs.find(r => r.scene === id);
      if (!row) out.unable.push(`${id}: no answer: ${events?.[0] ?? 'its run ended'}`.slice(0, 300));
      else if (Object.values(row.verdicts).includes('infra-error') && !row.firstDiff?.includes('killed at wall cap')) out.unable.push(`${id}: ${row.firstDiff ?? 'not measured'}`.slice(0, 300));
      else if (row.status === 'fail') out.failing.push(id);
    }
    return out;
  } finally { rmSync(parent, { recursive: true, force: true }); }
}
