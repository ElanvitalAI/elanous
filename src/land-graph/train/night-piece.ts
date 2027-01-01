// One piece of the nightly run of main (MAIN-SUITE-ONCE-A-NIGHT): bun src/land-graph/train/night-piece.ts <piece> <of> <minutes> <minutes of one file> [these files only].
// Its files run in small groups. On 12-30 one file that never ends took the whole hour of its piece, and with it the answers of 220 others.
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SUITE_PROCESS_KILLED, compareFailures, type TestRun } from '../../kit/gate-desk/failure-compare.js';
import { isScenePack, suiteShare } from '../../kit/gate-desk/main-suite.js';
import { uncalledIn } from '../../kit/gate-desk/product-reach.js';
import { measureScenes, packChecksTypes, packScenes, runPack } from './night-scenes.js';
import { lastSuiteFile, PIECE_REPORT, type NightReport, type PieceReport } from './piece-report.js';

export interface GroupRun extends PieceReport { late?: boolean; last?: string }
interface Limits { minutes: number; fileMinutes: number; group: number; now(): number }

/** Every file is measured, or named in `left`. A test counts as failing when it fails twice; a file when it does not end, or takes its process down, also alone. */
export async function measureFiles(files: readonly string[], run: (list: readonly string[], limitMs: number) => Promise<GroupRun>, limits: Limits): Promise<NightReport & { left: string[] }> {
  const until = limits.now() + limits.minutes * 60_000;
  const pass = async (list: readonly string[]) => {
    const said = { ran: 0, failing: [] as string[], alone: [] as string[], left: [] as string[] };
    const todo = Array.from({ length: Math.ceil(list.length / limits.group) }, (_, i) => list.slice(i * limits.group, (i + 1) * limits.group));
    for (let group = todo.shift(); group; group = todo.shift()) {
      const time = until - limits.now(), own = limits.fileMinutes * 60_000;
      if (time <= 0) { said.left.push(...group); continue; }
      const r = await run(group, Math.min(time, own));
      if (!r.cut && !r.late) { said.ran += r.ran; said.failing.push(...r.failing); continue; }
      if (limits.now() >= until) { said.left.push(...group); continue; } // the piece's own time is over: that says nothing about these files
      if (group.length === 1) { said.ran += 1; said.alone.push(`${group[0]} > ${r.late ? `does not end in ${limits.fileMinutes} minutes` : 'takes its test process down'}`); continue; }
      const slow = r.late ? group.find(f => f === r.last) : undefined, half = Math.ceil(group.length / 2);
      if (slow) { todo.unshift(group.filter(f => f !== slow)); todo.push([slow]); } // the others first; it gets its time alone
      else todo.unshift(group.slice(0, half), group.slice(half));
    }
    return said;
  };
  const first = await pass(files);
  const again = [...new Set(first.failing.map(t => t.split(' > ')[0]!))].filter(f => files.includes(f));
  const second = await pass(again);
  return { ran: first.ran, failing: [...new Set([...first.failing.filter(t => second.failing.includes(t)), ...first.alone, ...second.alone])], left: [...first.left, ...second.left] };
}

/** Stream Bun's file headings to stderr, so the detached supervisor retains them if it kills this process. */
export async function runSuiteCommand(cmd: string[], cwd = process.cwd(), limitMs?: number): Promise<{ log: string; status: number | null; late?: boolean }> {
  return await new Promise((resolve, reject) => {
    const child = spawn(cmd[0]!, cmd.slice(1), { cwd, stdio: ['ignore', 'pipe', 'pipe'] });
    let log = '', late = false;
    // The runner ends its own tests on SIGTERM; one that does not is ended for good.
    const timers = limitMs ? [setTimeout(() => { late = true; child.kill('SIGTERM'); }, limitMs), setTimeout(() => child.kill('SIGKILL'), limitMs + 15_000)] : []; // not-policy: time to end its tests
    for (const stream of [child.stdout, child.stderr]) stream.on('data', (chunk: Buffer) => {
      log += chunk.toString();
      process.stderr.write(chunk);
    });
    child.on('error', reject);
    child.on('close', status => { timers.forEach(clearTimeout); resolve({ log, status, ...(late ? { late } : {}) }); });
  });
}

/** `path > test name` for every failure of a test:deterministic run, and whether that run reached its end. */
export function readSuiteRun(run: TestRun): PieceReport {
  const log = run.log;
  const ran = [...log.matchAll(/^Ran (\d+) tests? across/gmu)].reduce((n, m) => n + Number(m[1]), 0);
  // One killed process among several: the others still wrote a summary, but this run did not measure all its files.
  const killed = log.split('\n').find(line => line.startsWith(SUITE_PROCESS_KILLED));
  return { ran, failing: run.junit ? compareFailures(run).all : [], ...(killed ? { cut: killed } : ran && run.junit ? {} : { cut: `the suite ended before it wrote its result: ${log.trim().slice(-200)}` }) };
}

async function runGroup(list: readonly string[], limitMs: number): Promise<GroupRun> {
  const dir = mkdtempSync(join(tmpdir(), 'night-piece-')), out = join(dir, 'junit.xml');
  try {
    // Without --dots: Bun otherwise hides the names of the files, and the one that does not end could not be named.
    const r = await runSuiteCommand(['bun', 'run', 'scripts/test-deterministic.ts', '--timeout=60000', '--reporter=junit', `--reporter-outfile=${out}`, ...list], process.cwd(), limitMs);
    return { ...readSuiteRun({ log: r.log, junit: existsSync(out) ? readFileSync(out, 'utf8') : null, files: [...list] }), ...(r.late ? { late: true, last: lastSuiteFile(r.log) } : {}) };
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

if (import.meta.main) {
  const [piece, of, minutes, fileMinutes] = process.argv.slice(2, 6).map(Number) as [number, number, number, number], named = process.argv.slice(6);
  const files = named.length ? named : spawnSync('git', ['ls-files', '--', '*.test.ts', '*.test.tsx', 'src/ux-sim/worlds/*.yaml'], { encoding: 'utf8', maxBuffer: Infinity }).stdout.split('\n');
  const mine = suiteShare(files, piece, of), until = Date.now() + minutes * 60_000;
  const tests = await measureFiles(mine.filter(f => !isScenePack(f)), runGroup, { minutes, fileMinutes, group: 20, now: Date.now }); // not-policy: few enough that one bad file costs little
  const scenes = await measureScenes(mine.filter(isScenePack), { scenes: packScenes, run: runPack, now: Date.now, alone: packChecksTypes }, { minutes: (until - Date.now()) / 60_000, atOnce: 3 }); // not-policy: about half of an 8-core server
  let uncalled: string[] | undefined; // without it the judge asks nothing, and the piece keeps its other answers
  if (piece === 0) try { uncalled = uncalledIn(process.cwd(), spawnSync('git', ['ls-files'], { encoding: 'utf8', maxBuffer: Infinity }).stdout.split('\n').filter(Boolean)); } catch (e) { console.error(`the uncalled files were not listed: ${e}`); }
  const said: NightReport = { ran: tests.ran + scenes.ran, failing: [...tests.failing, ...scenes.failing], left: [...tests.left, ...scenes.left], unable: scenes.unable, ...(uncalled ? { uncalled } : {}) };
  console.log(`\n${PIECE_REPORT}${JSON.stringify(said)}`);
  process.exit(0);
}
