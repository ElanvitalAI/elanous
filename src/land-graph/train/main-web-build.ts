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
interface Row { commit: string; at: string; ok: boolean }
export const webBuildPath = (root: string) => join(root, 'land-rail', 'web-build.json');

/** A web or desktop change builds at once. Shared source is compiled into the web screen too, so it builds after `web_build_min`. */
export function webBuildDue(root: string, head: string, io: Pick<WebBuildIo, 'changed' | 'clock'>): boolean {
  const last = readJson<Row>(webBuildPath(root));
  if (!last?.commit) return true;
  if (last.commit === head) return false;
  const files = io.changed(last.commit, head);
  if (!files || files.some(f => /^apps\/(?:pwa|desktop)\//u.test(f))) return true;
  const waited = +io.clock() - Date.parse(last.at) >= opsNumber('main-red.yaml#web_build_min', root) * 60_000;
  return files.some(f => /^(?:src|scripts|graphs)\/|^package\.json$|^bun\.lock$/u.test(f)) && (!last.ok || waited);
}

let running = false, retryAt = 0;
/** One build at a time, beside the main check and never in its lock: a red web screen must not hold landings back. */
export async function checkMainWebBuild(root: string, head: string, io: WebBuildIo): Promise<'skipped' | 'unmeasured' | 'green' | 'red'> {
  if (running || +io.clock() < retryAt || !webBuildDue(root, head, io)) return 'skipped';
  running = true;
  try {
    const run = await io.build(head);
    retryAt = run ? 0 : +io.clock() + 10 * 60_000;
    if (!run) return 'unmeasured';
    const ok = run.rc === 0, line = 'Main cannot build the web screen';
    mkdirSync(join(root, 'land-rail'), { recursive: true });
    writeJsonAtomic(webBuildPath(root), { commit: head, at: io.clock().toISOString(), ok } satisfies Row);
    const { submitFailure, failures, closeFailure } = await import('../../kit/failure-inbox/index.js');
    if (!ok) await submitFailure(line, { kind: 'loop', ref: 'main-web-build', by: 'TRAIN-MANAGER', head, evidence: run.out.slice(-1500) }, root, +io.clock());
    else {
      const open = failures(root).find(r => !r.closed && r.line === line && r.ref === 'main-web-build');
      if (open) await closeFailure(open.id, 'test green web screen builds at ' + head, root, +io.clock());
    }
    return ok ? 'green' : 'red';
  } finally { running = false; }
}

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
