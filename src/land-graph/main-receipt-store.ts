import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, readdirSync, rmSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { gzipSync, gunzipSync } from 'node:zlib';
import { writeTickRecord } from '../kit/tick-clock/progress.js';
import { mainReceiptReadsKeepMs, type MainReceiptBudget } from './main-receipt-budget.js';
import type { GitOut } from '../git-fs/smart-run.js';
import type { MainReceiptProof, MainReplacement } from './receipt-rules.js';

/** One answer of git, compressed by itself: hundreds of long answers for one PR were 1.1 GB of text, unpacked at once in every pass (12-29). */
interface Packed { gz: string }
const PACK_FROM = 4096; // not-policy: characters · a shorter answer gains nothing
const pack = (r: GitOut): GitOut | Packed => r.stdout.length < PACK_FROM ? r : { gz: gzipSync(JSON.stringify(r)).toString('base64') };
const unpack = (r: GitOut | Packed | undefined): GitOut | undefined => r && 'gz' in r ? JSON.parse(gunzipSync(Buffer.from(r.gz, 'base64')).toString()) as GitOut : r;
interface Store { identity: readonly [number, string, string, string]; reads: Record<string, GitOut | Packed>; proof?: MainReceiptProof; laterCommits?: string[] }

const swept = new WeakSet<MainReceiptBudget>();
/** Drop reads and proofs that nobody touched for the kept days, once per collect pass (a pass shares one budget). */
export function sweepMainReceiptReads(dir: string | undefined, pass: MainReceiptBudget): void {
  if (!dir || swept.has(pass)) return;
  swept.add(pass);
  try {
    const folder = join(dir, 'main-receipt-reads'), keepMs = mainReceiptReadsKeepMs();
    for (const name of readdirSync(folder)) if (/^[0-9a-f]{64}\.json$/u.test(name)) {
      const path = join(folder, name);
      if (Date.now() - statSync(path).mtimeMs > keepMs) rmSync(path, { force: true });
    }
  } catch { /* No folder yet, or a file another pass removed. */ }
}

export function mainReceiptStore(dir: string | undefined, identity: readonly [number, string, string, string]) {
  let row: Store = { identity, reads: {} };
  let lastRead: string | undefined;
  const folder = dir && join(dir, 'main-receipt-reads');
  const file = folder && join(folder, `${createHash('sha256').update(JSON.stringify(identity)).digest('hex')}.json`);
  if (folder && file) try {
    mkdirSync(folder, { recursive: true });
    const data = JSON.parse(readFileSync(file, 'utf8')) as string;
    const saved = JSON.parse(gunzipSync(Buffer.from(data, 'base64')).toString()) as Store;
    if (saved && JSON.stringify(saved.identity) === JSON.stringify(identity) && typeof saved.reads === 'object' && saved.reads &&
        (!saved.proof || (Array.isArray(saved.laterCommits) && Array.isArray(saved.proof.files) && saved.proof.pr === identity[0] && saved.proof.head === identity[1] && saved.proof.landing === identity[2] && saved.proof.measuredOn === identity[3]))) row = saved;
    for (const key of Object.keys(row.reads)) if (key.includes('"--line-porcelain"')) delete row.reads[key]; // asked in a shorter form since 12-29: never looked up again
  } catch { /* Missing or unreadable cache is a miss. */ }
  const flush = () => { if (file) try { writeTickRecord(file, gzipSync(JSON.stringify(row)).toString('base64')); } catch { /* Cache is optional. */ } };
  return {
    get proof() { return row.proof; },
    get laterCommits() { return row.laterCommits ?? []; },
    cachedRead(args: readonly string[]) { lastRead = JSON.stringify(args); return unpack(row.reads[lastRead]); },
    saveRead(args: readonly string[], result: GitOut, timeoutAllowed: boolean) {
      const missing = args[0] === 'cat-file' && args[1] === '-e' && result.status === 128 && /fatal: path '[^\n]*' does not exist in '[^\n]*'/u.test(result.stderr);
      const ancestry = args[0] === 'merge-base' && args[1] === '--is-ancestor' && result.status === 1;
      if (!result.timedOut && (result.status === 0 || missing || ancestry)) row.reads[JSON.stringify(args)] = pack(result);
      else if (result.timedOut && timeoutAllowed) row.reads[JSON.stringify(args)] = { status: null, stdout: '', stderr: '', timedOut: true };
    },
    finish(proof: MainReceiptProof | null, invalid = false, laterCommits: string[] = []) { if (proof) row = { identity, reads: {}, proof, laterCommits }; else if (invalid && lastRead) delete row.reads[lastRead]; flush(); },
  };
}

/** Replacement text is mutable, so resolve it each time a proof is used. */
export function resolveMainReceiptProof(proof: MainReceiptProof, later: (commit: string) => { title?: string; body?: string | null } | undefined): MainReceiptProof {
  const replacement = (r: MainReplacement | undefined): MainReplacement | undefined => {
    if (!r) return undefined;
    const meta = later(r.commit);
    return meta ? { commit: r.commit, title: meta.title ?? '', body: meta.body ?? '' } : undefined;
  };
  return { ...proof, files: proof.files.map(f => ({ ...f,
    lostAssertions: f.lostAssertions.map(({ replacement: r, ...a }) => { const found = replacement(r); return { ...a, ...(found ? { replacement: found } : {}) }; }),
    ...(f.lostLines ? { lostLines: f.lostLines.map(({ replacement: r, ...a }) => { const found = replacement(r); return { ...a, ...(found ? { replacement: found } : {}) }; }) } : {}),
    replacements: f.replacements.map(replacement).filter((r): r is MainReplacement => !!r),
  })) };
}
