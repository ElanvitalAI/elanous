import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { opsNumber } from '../../kit/ops-values/reader.js';
import { readJson, writeJsonAtomic } from '../../kit/homeostasis/ledger.js';

/** MAIN-WEB-BUILD-CHECK: the web screen is built from a clean copy of main, because no landing check builds it on the gate hosts.
 *  On 12-22 main could not build it from 07:23 KST and a new host's install was the first to say so, six hours later. */
export interface WebBuildIo {
  /** Files between two commits; null = the range cannot be read. */
  changed(from: string, to: string): string[] | null;
  /** Build `head` from a clean copy on a gate host. Undefined = it did not run (no host, no connection, timeout). */
  build(head: string): Promise<{ rc: number; out: string; startFailures?: { host: string; error: string; command?: string }[] } | undefined>;
  /** First-parent landings, oldest first, excluding the good commit. */
  commits?(from: string, to: string): { commit: string; title: string }[] | null;
  /** Whether the landings between the two let the screen reach files it did not reach before; null when it cannot be read. */
  reaches?(from: string, to: string): boolean | null;
  clock(): Date;
}
/** `broken`: the last time main could not build its screen: after `after` (the last one that built) or from `from` (the first seen red), up to `until`. */
export interface WebBuildRow { startFailures?: { host: string; error: string; command?: string }[]; commit: string; at: string; ok: boolean; /** when it first failed */ since?: string; broken?: { after?: string; from?: string; until?: string }; first?: { commit: string; pr: number | null }; between?: { good: string; bad: string } }
/** MAIN-DESKTOP-BUILD-CHECK: the desktop program is built beside the web screen, into a row of its own. On 12-24 main could not build it and
 *  nothing said so. Servers do not install it, so its row never changes what the rail installs; the release cut reads it. */
export type MainBuild = 'web' | 'desktop' | 'start';
export const webBuildPath = (root: string, what: MainBuild = 'web') => join(root, 'land-rail', what + '-build.json');

/** A row written before `broken` existed names only its red commit. */
const brokenRange = (row: WebBuildRow) => row.broken ?? (row.ok ? undefined : { from: row.commit });

/** RAIL-SKIPS-BROKEN-SCREEN: the screen of `sha` is known not to build. On 12-24 the rail could have installed such a commit: the installer
 *  then ships the older screen and says it went well. Only the choice of the commit changes; nothing waits. A range that cannot be read is
 *  not «broken». */
export function webScreenBroken(root: string, sha: string, isAncestor: (older: string, newer: string) => boolean, what: MainBuild = 'web'): boolean {
  const row = readJson<WebBuildRow>(webBuildPath(root, what));
  const broken = row && brokenRange(row);
  if (!broken) return false;
  const holds = (older: string) => sha === older || isAncestor(older, sha);
  if (broken.until && holds(broken.until)) return false;
  return broken.after ? sha !== broken.after && isAncestor(broken.after, sha) : !!broken.from && holds(broken.from);
}

/** The desktop program of `sha` is known to build: it is part of the newest one that did, and not of the broken range. A commit that nobody
 *  has built yet is not known to. */
export function desktopBuilt(root: string, sha: string, isAncestor: (older: string, newer: string) => boolean): boolean {
  const row = readJson<WebBuildRow>(webBuildPath(root, 'desktop')), good = row?.ok ? row.commit : row?.broken?.after;
  return !!good && (sha === good || isAncestor(sha, good)) && !webScreenBroken(root, sha, isAncestor, 'desktop');
}

/** A web or desktop change builds at once. Shared source is compiled into the web screen too, so it builds after `web_build_min`, and at
 *  once when the screen reaches new files by it (a landing by hand is not built before it lands).
 *  The desktop program takes about 25 seconds, so every change it is made from builds at once. */
export function webBuildDue(root: string, head: string, io: Pick<WebBuildIo, 'changed' | 'clock' | 'reaches'>, what: MainBuild = 'web'): boolean {
  const last = readJson<WebBuildRow>(webBuildPath(root, what));
  if (!last?.commit) return true;
  if (last.commit === head) return false;
  const files = io.changed(last.commit, head);
  if (what === 'start') return !files || files.some(f => /^(?:src|bin|scripts|graphs|apps)\/|^package\.json$|^bun\.lock$/u.test(f));
  if (!files || files.some(f => (what === 'desktop' ? /^apps\/desktop\//u : /^apps\/(?:pwa|desktop)\//u).test(f))) return true;
  const shared = files.some(f => /^(?:src|scripts|graphs)\/|^package\.json$|^bun\.lock$/u.test(f));
  if (what === 'desktop') return shared;
  const waited = +io.clock() - Date.parse(last.at) >= opsNumber('main-red.yaml#web_build_min', root) * 60_000;
  return shared && (!last.ok || waited || io.reaches?.(last.commit, head) === true);
}

const WEB_BUILD_DONE = 'Make the web screen of main build again: `bun install --frozen-lockfile --cwd apps/pwa && cd apps/pwa && bun run build` ends with 0. '
  + 'Repair what the web screen imports, and do not take the screen out of the build. Add the case to a *.test.ts beside the file you repair. If it already builds on main, say so with the commit.';
const DESKTOP_BUILD_DONE = 'Make the desktop program of main build again: `bun install --frozen-lockfile && bun install --frozen-lockfile --cwd apps/desktop && cd apps/desktop && bun run build:main` ends with 0 in a clean copy. '
  + 'Repair what the desktop program imports or its list of dependencies, and do not take the feature out of the program. Add the case to a *.test.ts beside the file you repair. If it already builds on main, say so with the commit.';
const BUILDS = {
  web: { what: 'web-build', line: 'Main cannot build the web screen', built: 'web screen builds at ', done: WEB_BUILD_DONE },
  desktop: { what: 'desktop-build', line: 'Main cannot build the desktop program', built: 'desktop program builds at ', done: DESKTOP_BUILD_DONE },
  start: { what: 'start-build', line: 'Main cannot start with root packages', built: 'commands start at ', done: 'Do not import files of apps/* that need web packages from src/. Make the build that bundles them, or load them where the web packages are.' },
} as const;
const BISECT_BUILDS = 3; // not-policy: the measured tip and three midpoints make at most four builds
const KILLED = 128; // not-policy: shell exits from signals are unmeasured
let search: Promise<void> | undefined;
/** The search for the first bad landing that runs now, for a caller that needs its end. */
export const firstBadSearch = (): Promise<void> => search ?? Promise.resolve();
const running = { web: false, desktop: false, start: false }, retryAt = { web: 0, desktop: 0, start: 0 };
/** One build of each at a time, beside the main check and never in its lock: a red build must not hold landings back. */
export async function checkMainWebBuild(root: string, head: string, io: WebBuildIo, what: MainBuild = 'web'): Promise<'skipped' | 'unmeasured' | 'green' | 'red'> {
  if (running[what] || +io.clock() < retryAt[what]) return 'skipped';
  if (!webBuildDue(root, head, io, what)) {
    // Nothing the desktop program is made from changed, so this commit builds as the last one did: the release cut may take it.
    const last = readJson<WebBuildRow>(webBuildPath(root, what));
    if (what === 'desktop' && last?.ok && last.commit !== head) writeJsonAtomic(webBuildPath(root, what), { ...last, commit: head } satisfies WebBuildRow);
    return 'skipped';
  }
  running[what] = true;
  try {
    const run = await io.build(head);
    retryAt[what] = run || what === 'start' ? 0 : +io.clock() + 10 * 60_000;
    if (!run || (what === 'start' && run.rc >= KILLED)) return 'unmeasured';
    const ok = run.rc === 0;
    mkdirSync(join(root, 'land-rail'), { recursive: true });
    const last = readJson<WebBuildRow>(webBuildPath(root, what)), at = io.clock().toISOString();
    const prior = last ? brokenRange(last) : undefined;
    const broken = ok ? prior && { until: head, ...prior } : last && !last.ok ? prior : last ? { after: last.commit } : { from: head };
    const row: WebBuildRow = { commit: head, at, ok, ...(what === 'start' && run.startFailures ? { startFailures: run.startFailures } : {}), ...(ok ? {} : { since: last && !last.ok ? last.since ?? last.at : at }), ...(broken ? { broken } : {}),
      ...(!ok && last && !last.ok && last.first ? { first: last.first } : {}),
      ...(!ok && last && !last.ok && last.between ? { between: last.between } : {}) };
    writeJsonAtomic(webBuildPath(root, what), row);
    const { reportBrokenMain, brokenMainFixed } = await import('./broken-main.js');
    if (ok) await brokenMainFixed(root, BUILDS[what].what, BUILDS[what].built + head, +io.clock());
    else {
      const good = broken?.after;
      const commits = what === 'web' && good && !row.first && !row.between ? io.commits?.(good, head) : undefined;
      if (commits?.length === 1 && commits[0]?.commit === head) {
        const pr = /\(#(\d+)\)\s*$/.exec(commits[0].title)?.[1];
        row.first = { commit: head, pr: pr ? Number(pr) : null };
        writeJsonAtomic(webBuildPath(root, what), row);
      }
      const evidence = () => `Last good: ${good ?? 'unknown'}; ${row.first ? `first bad: ${row.first.commit} PR ${row.first.pr ?? 'unknown'}` : `between ${row.between?.good ?? good ?? 'unknown'} and ${row.between?.bad ?? head}`}. ${what === 'start' && run.startFailures ? JSON.stringify(run.startFailures) + ' ' : ''}${run.out.slice(-1500)}`;
      const report = () => reportBrokenMain(root, { what: BUILDS[what].what, line: BUILDS[what].line, head, evidence: evidence(), done: BUILDS[what].done + ' Read the failure record for the latest first-bad search.' }, +io.clock());
      await report();
      // The search runs beside the check: the build of a repair must not wait for it.
      if (what === 'web' && good && !row.first && commits?.length && commits.at(-1)?.commit === head && !search) {
        search = findFirstBad(root, good, commits, io, async found => { Object.assign(row, found); await report(); }).catch(console.error).finally(() => { search = undefined; });
      }
    }
    return ok ? 'green' : 'red';
  } finally { running[what] = false; }
}

/** The first landing whose screen does not build, by halves. Written only while main is still broken since the same good commit. */
async function findFirstBad(root: string, good: string, commits: readonly { commit: string; title: string }[], io: WebBuildIo, told: (found: Pick<WebBuildRow, 'first' | 'between'>) => Promise<void>) {
  let low = -1, high = commits.length - 1;
  for (let built = 0; high - low > 1 && built < BISECT_BUILDS; built++) {
    const middle = Math.floor((low + high) / 2), result = await io.build(commits[middle]!.commit);
    if (!result || result.rc >= KILLED) break;
    if (result.rc === 0) low = middle; else high = middle;
  }
  const bad = commits[high]!, pr = /\(#(\d+)\)\s*$/u.exec(bad.title)?.[1];
  const found = high - low === 1 ? { first: { commit: bad.commit, pr: pr ? Number(pr) : null } } : { between: { good: low < 0 ? good : commits[low]!.commit, bad: bad.commit } };
  const now = readJson<WebBuildRow>(webBuildPath(root));
  if (now?.ok !== false || now.broken?.after !== good) return;
  writeJsonAtomic(webBuildPath(root), { ...now, ...found });
  await told(found);
}

/** Run a script on a server with the commit's files on its standard input. MAIN-COPY-SENDS-THE-CHANGE: the whole tree is about 470 MB, and
 *  HQ reaches every spot over one relay connection, so each full copy froze all of them for ten seconds (12-23, 13 of 14 times). The
 *  server unpacks the files from its own mirror. HQ names the commit, and sends the new commits only when the mirror does not have them;
 *  a mirror whose main is unknown here is never filled this way. Arguments: repo, commit, server, script. */
export const RUN_ON_MAIN_COPY = [
  'g=mirror/elanous-agent.git; on() { ssh -o BatchMode=yes -o ConnectTimeout=10 "$@" </dev/null; }; no() { echo "MAIN_TYPES unmeasured $*"; exit 0; }',
  'has=$(on "$3" "git --git-dir=$g cat-file -e $2 2>/dev/null && echo yes || git --git-dir=$g rev-parse -q --verify refs/heads/main")',
  'if [ "$has" != yes ]; then git -C "$1" merge-base --is-ancestor "${has:-none}" "$2" 2>/dev/null || no no-mirror',
  '  ELANOUS_HQ_GATE_TARGET="$3:$g" GIT_SSH_COMMAND="ssh -o BatchMode=yes -o ConnectTimeout=10" git -C "$1" push -q "$3:$g" "$2:refs/elanous/gate/$2" </dev/null || no not-sent; fi',
  'on "$3" "git --git-dir=$g archive --format=tar $2 | {\n$4\n}"',
].join('\n');

/** The clean copy: the commit's own files, its own dependencies, nothing left from an earlier build. The last line is the verdict. */
export const WEB_BUILD_SCRIPT = [
  'export PATH="$HOME/.bun/bin:$PATH"; d=$(mktemp -d /tmp/web-build.XXXXXX) || exit 0; trap \'rm -rf "$d"\' EXIT; cd "$d" || exit 0',
  'tar xf - && git init -q . && bun install --frozen-lockfile >i.log 2>&1 && bun install --frozen-lockfile --cwd apps/pwa >>i.log 2>&1 || { tail -5 i.log; exit 0; }',
  'cd apps/pwa && bun run build >../../b.log 2>&1; rc=$?; [ $rc = 0 ] && [ ! -s out/index.html ] && rc=1; tail -40 ../../b.log; echo "WEB_BUILD rc=$rc"',
].join('\n');

/** A list of dependencies that does not match its lock file is main's own fault and a red build; any other failed download is no verdict. */
export const DESKTOP_BUILD_SCRIPT = [
  'export PATH="$HOME/.bun/bin:$PATH" ELECTRON_SKIP_BINARY_DOWNLOAD=1; d=$(mktemp -d /tmp/desktop-build.XXXXXX) || exit 0; trap \'rm -rf "$d"\' EXIT; cd "$d" || exit 0',
  'tar xf - && git init -q . && bun install --frozen-lockfile >i.log 2>&1 && bun install --frozen-lockfile --cwd apps/desktop >>i.log 2>&1 || { tail -5 i.log; grep -q "lockfile had changes" i.log && echo "DESKTOP_BUILD rc=1"; exit 0; }',
  'cd apps/desktop && bun run build:main >../../b.log 2>&1; rc=$?; [ $rc = 0 ] && [ ! -s dist/main.js ] && rc=1; tail -40 ../../b.log; echo "DESKTOP_BUILD rc=$rc"',
].join('\n');

/** A fresh root-only install and three real entry points. A missing host answer has no verdict. */
export const START_BUILD_SCRIPT = [
  `export PATH="$HOME/.bun/bin:$PATH"; d=$(mktemp -d "\${TMPDIR:-/tmp}/start-build.XXXXXX") || exit 0; pid=; trap '[ -z "$pid" ] || kill -KILL "$pid" 2>/dev/null; [ -z "$pid" ] || wait "$pid" 2>/dev/null; rm -rf "$d"' EXIT`,
  'p=$(cd "$d/.." && pwd -P) || exit 0; while :; do [ ! -e "$p/node_modules" ] || exit 0; [ "$p" = / ] && break; p=$(dirname "$p"); done; cd "$d" || exit 0',
  'export HOME="$d/home" XDG_CONFIG_HOME="$d/config" XDG_CACHE_HOME="$d/cache" ELANOUS_STATE_DIR="$d/state" ELANOUS_STATE_DIR_SOURCE=test; mkdir -p "$HOME"',
  'timeout "$START_INSTALL_SEC" tar xf - || { echo "START_NOTE archive: could not unpack"; exit 0; }; git init -q . || { echo "START_NOTE git: could not initialize"; exit 0; }',
  'timeout "$START_INSTALL_SEC" env -i PATH="$PATH" HOME="$HOME" TMPDIR="$d" XDG_CACHE_HOME="$XDG_CACHE_HOME" bun install --frozen-lockfile >i.log 2>&1; rc=$?; if [ "$rc" != 0 ]; then if grep -q "lockfile had changes" i.log; then grep -m1 "lockfile had changes" i.log; echo "START_FAILED bun install --frozen-lockfile"; echo "START_BUILD rc=1"; exit 0; fi; echo "START_NOTE install: $(grep -m1 -iE "error|fail|timeout" i.log || tail -1 i.log)"; timeout "$START_INSTALL_SEC" env -i PATH="$PATH" HOME="$HOME" TMPDIR="$d" XDG_CACHE_HOME="$XDG_CACHE_HOME" bun install --frozen-lockfile --ignore-scripts >retry.log 2>&1 || { echo "START_NOTE install retry: $(grep -m1 -iE "error|fail|timeout" retry.log || tail -1 retry.log)"; exit 0; }; fi',
  '[ -z "$(find apps -name node_modules -print -quit 2>/dev/null)" ] || exit 0',
  'step() { timeout "$START_STEP_SEC" env -i PATH="$PATH" HOME="$HOME" TMPDIR="$d" XDG_CONFIG_HOME="$XDG_CONFIG_HOME" XDG_CACHE_HOME="$XDG_CACHE_HOME" ELANOUS_STATE_DIR="$ELANOUS_STATE_DIR" ELANOUS_STATE_DIR_SOURCE=test bun "${START_ENTRY:-bin/elanous.mjs}" "$@" >step.log 2>&1; rc=$?; [ "$rc" = 0 ] && return 0; [ "$rc" -ge 124 ] && exit 0; grep -m1 -E "[Ee]rror|Cannot find" step.log || head -1 step.log; echo "START_FAILED ${START_ENTRY:-bin/elanous.mjs} $*"; echo "START_BUILD rc=1"; exit 0; }',
  'step --version; step sim --help; step land train --help',
  'load() { timeout "$START_STEP_SEC" env -i PATH="$PATH" HOME="$HOME" TMPDIR="$d" XDG_CONFIG_HOME="$XDG_CONFIG_HOME" XDG_CACHE_HOME="$XDG_CACHE_HOME" ELANOUS_STATE_DIR="$ELANOUS_STATE_DIR" ELANOUS_STATE_DIR_SOURCE=test bun "$@" >load.log 2>&1; rc=$?; case "$rc" in 137|139) echo "Error: ended by a signal, rc=$rc"; echo "START_FAILED $*"; echo "START_BUILD rc=1"; exit 0;; esac; [ "$rc" -ge 124 ] && { echo "START_NOTE load timed out: $*"; exit 0; }; if grep -qE "before initialization|Cannot find (module|package)|SyntaxError|is not a function|ReferenceError|TypeError" load.log; then grep -m1 -E "before initialization|Cannot find|SyntaxError|is not a function|ReferenceError|TypeError" load.log; echo "START_FAILED $*"; echo "START_BUILD rc=1"; exit 0; fi; if [ "$rc" != 0 ] && [ "${ALLOW_REFUSAL:-}" != yes ]; then head -1 load.log; echo "START_FAILED $*"; echo "START_BUILD rc=1"; exit 0; fi; }',
  'load "${START_ENTRY:-bin/elanous.mjs}" world facts get workers; load "${START_ENTRY:-bin/elanous.mjs}" fed kpi; load -e \'await import("./src/loops/rail-landing-node.ts")\'',
  'ALLOW_REFUSAL=yes load "${START_ENTRY:-bin/elanous.mjs}" mission status missing-mission',
  'env -i PATH="$PATH" HOME="$HOME" TMPDIR="$d" XDG_CONFIG_HOME="$XDG_CONFIG_HOME" XDG_CACHE_HOME="$XDG_CACHE_HOME" ELANOUS_STATE_DIR="$ELANOUS_STATE_DIR" ELANOUS_STATE_DIR_SOURCE=test bun "${START_ENTRY:-bin/elanous.mjs}" side serve </dev/null >els.log 2>&1 & pid=$!',
  // wait-reason: side serve must load its files and bind its private socket.
  'end=$((SECONDS + START_STEP_SEC)); while [ "$SECONDS" -lt "$end" ]; do if ! kill -0 "$pid" 2>/dev/null; then wait "$pid"; pid=; grep -m1 -E "[Ee]rror|Cannot find" els.log || head -1 els.log; echo "START_FAILED els server (side serve)"; echo "START_BUILD rc=1"; exit 0; fi; if [ -S "$ELANOUS_STATE_DIR/els/els.sock" ]; then kill -KILL "$pid" 2>/dev/null; wait "$pid" 2>/dev/null; pid=; rm -rf "$ELANOUS_STATE_DIR/els"; break; fi; sleep 1; done; [ -z "$pid" ] || { echo "START_NOTE els server timed out"; exit 0; }',
  `port=$(timeout "$START_STEP_SEC" bun -e 'const s = Bun.serve({port: 0, hostname: "127.0.0.1", fetch: () => new Response()}); console.log(s.port); s.stop()') || exit 0`,
  'env -i PATH="$PATH" HOME="$HOME" TMPDIR="$d" XDG_CONFIG_HOME="$XDG_CONFIG_HOME" XDG_CACHE_HOME="$XDG_CACHE_HOME" ELANOUS_STATE_DIR="$ELANOUS_STATE_DIR" ELANOUS_STATE_DIR_SOURCE=test bun "${START_ENTRY:-bin/elanous.mjs}" nexus run --http-host 127.0.0.1 --tool-cwd "$d" --port "$port" --no-auto-build --no-auto-install --no-auto-restart --no-watch --no-mcp --no-auth </dev/null >server.log 2>&1 & pid=$!',
  // wait-reason: the server needs time to bind its health endpoint.
  'end=$((SECONDS + START_STEP_SEC)); while [ "$SECONDS" -lt "$end" ]; do if ! kill -0 "$pid" 2>/dev/null; then wait "$pid"; rc=$?; pid=; [ "$rc" -ge 128 ] && exit 0; grep -m1 -E "[Ee]rror|Cannot find" server.log || head -1 server.log; echo "START_FAILED ${START_ENTRY:-bin/elanous.mjs} nexus run"; echo "START_BUILD rc=1"; exit 0; fi; if curl -fsS --max-time 1 "http://127.0.0.1:$port/v1/health" >/dev/null 2>&1; then echo "START_BUILD rc=0"; exit 0; fi; sleep 1; done',
  // A server that still runs may only be slow here: no verdict. Only a program that ended is a failure.
  'exit 0',
].join('\n');

export function webBuildVerdict(out: string): { rc: number; out: string } | undefined {
  const rc = /^(?:WEB|DESKTOP|START)_BUILD rc=(\d+)$/mu.exec(out)?.[1];
  return rc === undefined ? undefined : { rc: Number(rc), out };
}
