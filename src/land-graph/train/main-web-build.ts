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
  build(head: string): Promise<{ rc: number; out: string } | undefined>;
  clock(): Date;
}
/** `broken`: the last time main could not build its screen: after `after` (the last one that built) or from `from` (the first seen red), up to `until`. */
export interface WebBuildRow { commit: string; at: string; ok: boolean; /** when it first failed */ since?: string; broken?: { after?: string; from?: string; until?: string } }
export const webBuildPath = (root: string) => join(root, 'land-rail', 'web-build.json');

/** A row written before `broken` existed names only its red commit. */
const brokenRange = (row: WebBuildRow) => row.broken ?? (row.ok ? undefined : { from: row.commit });

/** RAIL-SKIPS-BROKEN-SCREEN: the screen of `sha` is known not to build. On 12-24 the rail could have installed such a commit: the installer
 *  then ships the older screen and says it went well. Only the choice of the commit changes; nothing waits. A range that cannot be read is
 *  not «broken». */
export function webScreenBroken(root: string, sha: string, isAncestor: (older: string, newer: string) => boolean): boolean {
  const row = readJson<WebBuildRow>(webBuildPath(root));
  const broken = row && brokenRange(row);
  if (!broken) return false;
  const holds = (older: string) => sha === older || isAncestor(older, sha);
  if (broken.until && holds(broken.until)) return false;
  return broken.after ? sha !== broken.after && isAncestor(broken.after, sha) : !!broken.from && holds(broken.from);
}

/** A web or desktop change builds at once. Shared source is compiled into the web screen too, so it builds after `web_build_min`. */
export function webBuildDue(root: string, head: string, io: Pick<WebBuildIo, 'changed' | 'clock'>): boolean {
  const last = readJson<WebBuildRow>(webBuildPath(root));
  if (!last?.commit) return true;
  if (last.commit === head) return false;
  const files = io.changed(last.commit, head);
  if (!files || files.some(f => /^apps\/(?:pwa|desktop)\//u.test(f))) return true;
  const waited = +io.clock() - Date.parse(last.at) >= opsNumber('main-red.yaml#web_build_min', root) * 60_000;
  return files.some(f => /^(?:src|scripts|graphs)\/|^package\.json$|^bun\.lock$/u.test(f)) && (!last.ok || waited);
}

const WEB_BUILD_DONE = 'Make the web screen of main build again: `bun install --frozen-lockfile --cwd apps/pwa && cd apps/pwa && bun run build` ends with 0. '
  + 'Repair what the web screen imports, and do not take the screen out of the build. Add the case to a *.test.ts beside the file you repair. If it already builds on main, say so with the commit.';
let running = false, retryAt = 0;
/** One build at a time, beside the main check and never in its lock: a red web screen must not hold landings back. */
export async function checkMainWebBuild(root: string, head: string, io: WebBuildIo): Promise<'skipped' | 'unmeasured' | 'green' | 'red'> {
  if (running || +io.clock() < retryAt || !webBuildDue(root, head, io)) return 'skipped';
  running = true;
  try {
    const run = await io.build(head);
    retryAt = run ? 0 : +io.clock() + 10 * 60_000;
    if (!run) return 'unmeasured';
    const ok = run.rc === 0;
    mkdirSync(join(root, 'land-rail'), { recursive: true });
    const last = readJson<WebBuildRow>(webBuildPath(root)), at = io.clock().toISOString();
    const prior = last ? brokenRange(last) : undefined;
    const broken = ok ? prior && { until: head, ...prior } : last && !last.ok ? prior : last ? { after: last.commit } : { from: head };
    writeJsonAtomic(webBuildPath(root), { commit: head, at, ok, ...(ok ? {} : { since: last && !last.ok ? last.since ?? last.at : at }), ...(broken ? { broken } : {}) } satisfies WebBuildRow);
    const { reportBrokenMain, brokenMainFixed } = await import('./broken-main.js');
    if (ok) await brokenMainFixed(root, 'web-build', 'web screen builds at ' + head, +io.clock());
    else await reportBrokenMain(root, { what: 'web-build', line: 'Main cannot build the web screen', head, evidence: run.out.slice(-1500), done: WEB_BUILD_DONE }, +io.clock());
    return ok ? 'green' : 'red';
  } finally { running = false; }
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

export function webBuildVerdict(out: string): { rc: number; out: string } | undefined {
  const rc = /^WEB_BUILD rc=(\d+)$/mu.exec(out)?.[1];
  return rc === undefined ? undefined : { rc: Number(rc), out };
}
