// TEST-RUN-ORPHANS — one test process may not take its host down with it.
//
// 12-23: a scene whose fake wait never yielded looped in microtasks. It held 100 GB on a 64 GB host, and 61 GB on HQ while HQ had 0.2 GB
// left. A timer inside such a process never fires, so a small shell outside it does the measuring. test/preload-isolation.ts starts one
// for every `bun test`. macOS compresses idle pages and leaves them out of the resident size (61 GB read as 11), so the footprint counts.
import { appendFileSync, fstatSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parse } from 'yaml';

export interface TestMemoryLine { readonly maxGb: number; readonly checkSec: number }
export function testMemoryLine(file = join(import.meta.dir, '../../graphs/policies/job-overrun-reaper.yaml')): TestMemoryLine {
  const row = (parse(readFileSync(file, 'utf8')) as { test_run?: { memory_gb_max?: unknown; check_sec?: unknown } }).test_run;
  const maxGb = Number(row?.memory_gb_max), checkSec = Number(row?.check_sec);
  if (!(maxGb > 0) || !(checkSec > 0)) throw new Error('job-overrun-reaper.yaml test_run: memory_gb_max and check_sec must be positive');
  const own = Number(process.env.ELANOUS_TEST_MEMORY_GB_MAX); // a run may ask for a lower line, never for a higher one
  return { maxGb: own > 0 ? Math.min(own, maxGb) : maxGb, checkSec };
}

/** `<epoch sec> run <id> pid <n>: test ended: …` · `… not watched: …` */
export const testMemoryLog = (): string => join(tmpdir(), 'elanous-test-memory-ended.log');
/** The runner names each group that it starts. The log outlives the processes and a pid comes back, even within one second; the pair does not. */
export const TEST_MEMORY_RUN_ENV = 'ELANOUS_TEST_MEMORY_RUN';
export function memoryWatchSaid(pid: number, run: string, log = testMemoryLog()): string[] {
  let text: string;
  try { text = readFileSync(log, 'utf8'); } catch { return []; }
  return text.split('\n').filter(l => l.includes(` run ${run} pid ${pid}: `)).map(l => l.slice(l.indexOf(`pid ${pid}: `)));
}
export const endedForMemory = (pid: number, run: string, log = testMemoryLog()): string | undefined =>
  memoryWatchSaid(pid, run, log).find(l => l.includes(': test ended: '));

// $1 pid · $2 limit in KB · $3 seconds between looks · $4 log · $5 limit in GB · $6 where the first answer goes · $7 run.
// macOS: proc_pid_rusage (system call 336, call 9), whose 10th field is the physical footprint. `ps` and `footprint` are refused inside a
// sandbox such as the one Codex hands run in; this is not, and it is the number `footprint` prints.
// A process that has ended and waits for its parent (a zombie, ESRCH) is «gone». Only a size that was read and is over the line ends a test.
// Without a size or a clock the watch says so once and the test goes on: one broken tool must not turn every test of a host red.
const WATCH = `size() {
  if [ -r /proc/self/status ]; then awk '/^State:/ { z = $2 } /^(VmRSS|VmSwap):/ { s += $2 } END { if (z == "Z") printf "gone"; else if (s) printf "%d", s }' "/proc/$1/status"
  else PATH="$PATH:/usr/bin" perl -e '$b = "\\0" x 512; if (syscall(336, 9, $ARGV[0] + 0, 0, 0, $b, 0) < 0) { print "gone" if $! == 3; exit 1 } printf "%d", unpack("Q", substr($b, 72, 8)) / 1024' "$1"
  fi
}
say() { kill -0 "$1" 2>/dev/null || exit 0; echo "$(date +%s) run $4 pid $1: $2" >> "$3"; echo "pid $1: $2" >&2; }
missed=0
kb=$(size "$1" 2>&1)
if ! sleep 0; then echo "no clock" > "$6"; exit 0; fi
if [ "$kb" -gt 0 ] 2>/dev/null; then echo ok > "$6"; else echo "no size of the process: $kb" > "$6"; missed=2; fi
while sleep "$3"; do
  kill -0 "$1" 2>/dev/null || exit 0
  kb=$(size "$1" 2>/dev/null); [ "$kb" != gone ] || exit 0
  if ! [ "$kb" -gt 0 ] 2>/dev/null; then
    missed=$((missed + 1))
    [ "$missed" != 2 ] || say "$1" "not watched: its memory could no longer be measured (scripts/lib/test-memory.ts)" "$4" "$7"
    continue
  fi
  missed=0
  if [ "$kb" -gt "$2" ]; then
    say "$1" "test ended: it held $((kb / 1048576)) GB of memory, the limit is $5 GB (graphs/policies/job-overrun-reaper.yaml test_run)" "$4" "$7"
    kill -KILL "$1"; exit 0
  fi
done
say "$1" "not watched: the clock of its memory watch stopped (scripts/lib/test-memory.ts)" "$4" "$7"`;

const FIRST_LOOK_MS = 5_000; // not-policy: one process start and one system call; past it the test starts and the watch goes on by itself
/** Watches one test process from outside and ends it over the line. Returns after the first measurement, and throws when there was none (the
 *  caller says so and goes on). A piped stderr is not shared: the reader would wait for this shell. */
export function watchTestMemory(pid: number, line: TestMemoryLine = testMemoryLine(), log = testMemoryLog(), run = process.env[TEST_MEMORY_RUN_ENV] || '-'): void {
  if (process.platform === 'win32') return;
  let shared = false;
  try { const err = fstatSync(2); shared = err.isFile() || err.isCharacterDevice(); } catch { /* closed */ }
  appendFileSync(log, '');
  const first = `${log}.${pid}`;
  rmSync(first, { force: true });
  Bun.spawn({
    cmd: ['/bin/sh', '-c', WATCH, 'sh', String(pid), String(Math.round(line.maxGb * 1024 ** 2)), String(line.checkSec), log, String(line.maxGb), first, run],
    stdin: 'ignore', stdout: 'ignore', stderr: shared ? 'inherit' : 'ignore', detached: true,
  }).unref();
  const end = Date.now() + FIRST_LOOK_MS;
  let answer = '';
  while (!answer.endsWith('\n') && Date.now() < end) {
    Bun.sleepSync(2); // the first answer of the watch comes within a few ms; this only keeps the look from spinning
    try { answer = readFileSync(first, 'utf8'); } catch { /* not yet */ }
  }
  rmSync(first, { force: true });
  if (answer !== 'ok\n') throw new Error(answer.trim() || 'no first measurement');
}
