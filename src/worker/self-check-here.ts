// The check of a fleet body, for any checkout: an agent asks it before its pull request opens, on a server that may run tests.
// It leaves a head-receipt@1, written by the runner and never by the one who made the change, for the reviewer to read.
import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { hostname, tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadWrapPolicy } from './body-wrap.js';
import { callersOf, folderCommit, liveCheckRun, SELF_CHECK, selfCheck } from './self-check.js';

export interface HeadReceipt { readonly schema: 'head-receipt@1'; readonly pr: number; readonly head: string; readonly host: string; readonly at: string; readonly by: 'self-check'; readonly run: string;
  readonly pass: number; readonly fail: number; readonly exit: number; readonly cuts: readonly { readonly proves: string; readonly file: string; readonly was: string; readonly now: string; readonly exit: number }[] }
const gitIn = (cwd: string) => (args: readonly string[]): string => execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 256 * 1024 * 1024 });

/** The places the evidence has to answer for, for whoever writes it. */
export const callersHere = (cwd: string, base?: string) => { const git = gitIn(cwd); return callersOf(git, base ?? git(['merge-base', 'refs/remotes/origin/main', 'HEAD']).trim(), folderCommit(git), loadWrapPolicy().callersMax); };

/** `out` = the folder of the receipts. None is written when the check refuses, or when the files are not the head that a pull request would show. */
export async function selfCheckHere(o: { readonly cwd: string; readonly file: string; readonly base?: string; readonly pr?: number; readonly out: string; readonly signal?: AbortSignal }): Promise<{ readonly no: string | null; readonly report: string; readonly receipt: HeadReceipt | null; readonly why: string | null }> {
  const git = gitIn(o.cwd), base = o.base ?? git(['merge-base', 'refs/remotes/origin/main', 'HEAD']).trim(), work = mkdtempSync(join(tmpdir(), 'self-check-')), dir = join(work, 'artifacts');
  try {
    mkdirSync(dir); copyFileSync(o.file, join(dir, SELF_CHECK));
    // The switch of a test universe puts a brain that only says «OK» in the place of a scene's own.
    const { ELANOUS_TEST_FAKE_LLM: _fake, ...env } = process.env;
    const r = await selfCheck({ git, checkout: o.cwd, base, dir, runMs: loadWrapPolicy().checkRunMs, run: liveCheckRun(env), signal: o.signal ?? new AbortController().signal });
    if (r.no !== null || !r.ran) return { no: r.no, report: r.report, receipt: null, why: r.no === null ? 'no product code to prove' : null };
    const head = git(['rev-parse', 'HEAD']).trim();
    if (r.ran.commit !== head) return { no: null, report: r.report, receipt: null, why: 'files of this folder are not committed: commit them and check again' };
    if (folderCommit(git) !== head) return { no: null, report: r.report, receipt: null, why: 'files of this folder changed while the check ran: check again' };
    const receipt: HeadReceipt = { schema: 'head-receipt@1', pr: o.pr ?? 0, head, host: hostname(), at: new Date().toISOString(), by: 'self-check', run: r.ran.run, pass: 1, fail: 0, exit: 0, cuts: r.ran.cuts };
    mkdirSync(join(o.out, head), { recursive: true }); writeFileSync(join(o.out, head, `${receipt.pr}-self-check.json`), `${JSON.stringify(receipt)}\n`);
    return { no: null, report: r.report, receipt, why: null };
  } finally { rmSync(work, { recursive: true, force: true }); }
}
