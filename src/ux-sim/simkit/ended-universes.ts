// ENDED-UNIVERSES-GO: `eln sim run` never took its universe away. S: 12-31 one rented server had 99 GB of them, two others 20 and 13 GB, in a
// folder no clean-up looks at. A: each run first removes some that ended before it.
// 세 얼굴: 관측 = the `ended-universes` line in the run's receipt · 판단 근거 = the four conditions below · 수복과 인계 = the receipt stays, and
//   what was killed before it wrote one is left to `eln hand workspace gc --test-folders`.
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, lstatSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const NAME = /^simkit-\d{14}-(\d+)$/u, RECEIPT = 'simkit-receipt.json', DONE = 'logs-only', GOING = '.going';
const KEEP_MS = 2 * 3_600_000; // not-policy: who reads a run's files does so right after it
const AT_MOST = 10; // not-policy: a bound on what one run does for those before it
const GOING_MS = 3_600_000; // not-policy: a removal that did not end in an hour was cut off and is started again
const LOG_BYTES = 1_048_576; // not-policy: a log above this is a data file

const alive = (pid: number): boolean => { try { process.kill(pid, 0); return true; } catch (e) { return (e as NodeJS.ErrnoException).code !== 'ESRCH'; } };

/** What goes from `dir`. Links are named themselves, never followed. */
function rest(dir: string, logs: boolean, depth = 0): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap(e => {
    const path = join(dir, e.name);
    if (depth === 0 && (e.name === RECEIPT || e.name === GOING)) return [];
    if (logs && e.isFile() && /\.jsonl?$/u.test(e.name) && lstatSync(path).size <= LOG_BYTES) return [];
    // <run>/sim-world/<scene run>/<scenario>: the logs of a run lie no deeper; `.universe` holds what the scene made
    return logs && depth < 3 && e.isDirectory() && (depth ? !e.name.startsWith('.') : e.name === 'sim-world') ? rest(path, logs, depth + 1) : [path];
  });
}
/** One universe was 92 GB, so the run does not wait for it: a slow program of its own removes the names it is given. Packages come read-only. */
const REMOVE = 'end=$1; going=$2; shift 2; for p; do [ -L "$p" ] || chmod -R u+w -- "$p"; rm -rf -- "$p" || exit 1; done; [ -z "$end" ] || : > "$end"; rm -f -- "$going"';

/** The folder a page scene unpacks its browser into (scene-browser-road.ts). Nothing else has this name. */
export const SCENE_BROWSER = '.scene-browser';
const DEEP = 7; // not-policy: <run>/sim-world/<scene run>/.universe/<side>/<folder of the scene>/.scene-browser
function browsersIn(dir: string, depth = 0): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap(e => !e.isDirectory() || e.name === 'node_modules' || e.name === '.git' ? []
    : e.name === SCENE_BROWSER ? [join(dir, e.name)] : depth < DEEP ? browsersIn(join(dir, e.name), depth + 1) : []);
}
/** NO-BROWSER-LEFT-BEHIND: a run that was ended from outside never came to take its browser away, and nobody reads one, so it does not wait the two
 *  hours. 2027-01-01: one scene left 26 GB of them on one server. A run without a receipt may live where its number says nothing: its copy has to be an hour old. */
export function removeLeftBrowsers(parent: string, o: { now?: number; platform?: NodeJS.Platform; alive?: (pid: number) => boolean; wait?: boolean } = {}): { removed: string[]; failed: string[] } {
  const out = { removed: [] as string[], failed: [] as string[] }, now = o.now ?? Date.now();
  if ((o.platform ?? process.platform) !== 'linux' || !existsSync(parent)) return out;
  for (const name of readdirSync(parent).filter(n => NAME.test(n)).sort()) {
    const dir = join(parent, name), world = join(dir, 'sim-world');
    try {
      const s = lstatSync(dir);
      if (!s.isDirectory() || s.uid !== process.getuid?.() || !existsSync(world) || !lstatSync(world).isDirectory() || (o.alive ?? alive)(Number(NAME.exec(name)![1]))) continue;
      const ended = existsSync(join(dir, RECEIPT));
      out.removed.push(...browsersIn(world).filter(b => ended || now - lstatSync(b).mtimeMs >= GOING_MS));
    } catch (e) { out.failed.push(`${name}: ${e instanceof Error ? e.message : String(e)}`); }
  }
  if (!out.removed.length) return out;
  const args = ['-n', '19', 'rm', '-rf', '--', ...out.removed];
  if (o.wait) { const r = spawnSync('nice', args, { encoding: 'utf8' }); if (r.status !== 0) out.failed.push(r.stderr || `exit ${r.status}`); }
  else { const child = spawn('nice', args, { detached: true, stdio: 'ignore' }); child.on('error', () => { /* a later run finds them again */ }); child.unref(); }
  return out;
}

/** Only a universe that ended (receipt written, its process gone), more than two hours ago, of this user. A green one keeps its receipt, any other
 *  one its logs too. Rented servers and check servers run Linux; on a Mac nothing is removed. */
export function removeEndedUniverses(parent: string, o: { now?: number; platform?: NodeJS.Platform; alive?: (pid: number) => boolean; /** a scene waits for the removal */ wait?: boolean } = {}): { removed: string[]; failed: string[] } {
  const out = { removed: [] as string[], failed: [] as string[] }, now = o.now ?? Date.now();
  if ((o.platform ?? process.platform) !== 'linux' || !existsSync(parent)) return out;
  for (const name of readdirSync(parent).filter(n => NAME.test(n)).sort()) {
    if (out.removed.length >= AT_MOST) break;
    const dir = join(parent, name), receipt = join(dir, RECEIPT);
    try {
      const s = lstatSync(dir);
      if (!s.isDirectory() || s.uid !== process.getuid?.() || !existsSync(receipt) || now - lstatSync(receipt).mtimeMs < KEEP_MS) continue;
      if ((o.alive ?? alive)(Number(NAME.exec(name)![1]))) continue;
      const green = (JSON.parse(readFileSync(receipt, 'utf8')) as { verdict?: string }).verdict === 'green';
      if (existsSync(join(dir, DONE)) || green && readdirSync(dir).length === 1) continue;
      const going = join(dir, GOING);
      if (existsSync(going) && now - lstatSync(going).mtimeMs >= GOING_MS) rmSync(going);
      try { writeFileSync(going, '', { flag: 'wx' }); } catch (e) { if ((e as NodeJS.ErrnoException).code === 'EEXIST') continue; throw e; } // another run is at it
      const args = ['-n', '19', 'sh', '-c', REMOVE, 'sh', green ? '' : join(dir, DONE), going, ...rest(dir, !green)];
      if (o.wait) { const r = spawnSync('nice', args, { encoding: 'utf8' }); if (r.status !== 0) throw Error(r.stderr || `exit ${r.status}`); }
      else { const child = spawn('nice', args, { detached: true, stdio: 'ignore' }); child.on('error', () => { /* the claim runs out and a later run tries again */ }); child.unref(); }
      out.removed.push(name);
    } catch (e) { out.failed.push(`${name}: ${e instanceof Error ? e.message : String(e)}`); }
  }
  return out;
}
