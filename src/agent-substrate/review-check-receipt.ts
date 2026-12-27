// REVIEW-SEES-CHECK-RECEIPT (DIRECTOR 12-23 10:38 KST): a reviewer reads code and cannot run it, so on a new head it answered «fixed, but no
// evidence that the scene ran on this head», and the PR went round once more or waited for a hand-written row. The landing gate had often run
// those very tests on that very head already. Its receipt is told to the reviewer as it was recorded: which files, where, when, what failed.
// It says that a test ran. Whether the test proves the finding stays the reviewer's question. No receipt = nothing is said.
import { readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { seatStateRoot } from '../loop-agent/bodies/run-lifecycle-shared.js';
import { listPregateReceiptDirs, readPregateReceipt, type PregateReceipt } from '../kit/receipt/index.js';

/** The newest receipt of exactly this PR and head, passed or failed, as lines for the reviewer · undefined = none could be read. */
export function checkReceiptNote(pr: number, head: string, seatState = seatStateRoot()): string | undefined {
  const found: { r?: PregateReceipt; red: boolean; at: number; dir: string }[] = [];
  for (const lane of ['PREGATE-GREEN', 'PREGATE-RED'] as const) {
    let dirs: string[] = [];
    try { dirs = listPregateReceiptDirs(pr, lane, seatState); } catch { /* no evidence folder on this host */ }
    for (const dir of dirs) {
      if (!dir.split('/').pop()!.startsWith(`${pr}-${head.slice(0, 12)}-`)) continue;
      const red = lane === 'PREGATE-RED'; let at: number;
      try { at = statSync(join(dir, 'receipt.json')).mtimeMs; } catch { continue; } // no receipt was written there
      let r: PregateReceipt | undefined;
      try { r = readPregateReceipt(dir, { red, expectedPr: pr }) ?? undefined; } catch { /* kept without its text: see below */ }
      if (!r || r.head === head) found.push({ ...(r ? { r } : {}), red, at, dir });
    }
  }
  const last = found.sort((a, b) => b.at - a.at)[0];
  if (!last?.r) return undefined; // the newest one cannot be read: an older pass would be told in its place
  const { r, red } = last;
  const files = r.focused ?? [];
  // A gate that stopped still names the files it meant to run. Only the recorded end of its «focused» step says that they ran.
  const ran = typeof r.focusedExit === 'number';
  // A file that ran is not a file that passed: every failure the receipt names is said, with the ones main has too marked.
  const names = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);
  let base: { newFailures?: unknown; newRed?: unknown; preexisting?: unknown } = {};
  try { base = (JSON.parse(readFileSync(join(last.dir, 'receipt.json'), 'utf8')) as { focusedBaseline?: typeof base }).focusedBaseline ?? {}; } catch { /* the names stay unsaid; the verdict above was read */ }
  const old = names(base.preexisting);
  const failing = [...new Set([...names(base.newFailures), ...names(base.newRed), ...old])];
  return [
    `The landing gate ran on this exact head (${head.slice(0, 12)}) on ${r.host} at ${new Date(last.at).toISOString()}: ${red ? 'FAILED' : old.length ? 'passed, with no failure that main does not have' : 'passed'}.`,
    ...files.map(f => `- ${ran ? 'ran' : 'the receipt does not say whether it ran'}: ${f}`),
    ...(files.length ? [] : ['- no test file was named']),
    ...(red ? (r.red?.failed ?? []).map(f => `- failed step: ${f.name}`) : []),
    ...failing.map(t => `- not passing${old.includes(t) ? ' (main fails it too)' : ''}: ${t}`),
    ...(red || !ran ? [] : ['Do not report that a test listed here was not run on this head. Whether it proves the changed behaviour is still yours to judge from its code.']),
  ].join('\n');
}
