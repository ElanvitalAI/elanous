// RECEIPT-LEDGER-ONE — `eln receipt put`: the one door that writes a receipt row (pregate · review · …) into the receipt ledger
// (<state>/land-graph/receipts.jsonl · graphs/policies/receipt-ledger.yaml). Prints the row id, so a GREEN report names its row.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { gitAt } from '../git-fs/smart-run.js';
import { listPregateReceiptDirs, readPregateReceipt } from '../kit/receipt/index.js';
import { greenPregateSteps, loadReceiptDeltaPolicy, planPregateDelta, type PregateDeltaLink } from './receipt-delta.js';
import type { Command } from 'commander';
import { CliUserError } from './cli-user-error.js';
import { writeStdoutJson } from './stdout-json.js';
import type { PregateHqWriteOptions } from '../self-implement/run-checkpoint.js';

export interface ReceiptPutOptions { kind: string; pr: string; odi: string; head: string; goal: string; status?: string; ref?: string; ledger?: string; json?: boolean; hqForwarded?: boolean }

export async function runReceiptPut(opts: ReceiptPutOptions, deps: { stateRoot?: () => string; print?: (line: string) => void; hqWrite?: PregateHqWriteOptions } = {}): Promise<number> {
  const { putReceiptRow } = await import('../kit/receipt/index.js');
  const { loadReceiptLedgerShape, receiptLedgerPath } = await import('../kit/receipt/ledger-policy.js');
  const shape = loadReceiptLedgerShape();
  const pr = Number(opts.pr);
  if (!Number.isSafeInteger(pr) || pr <= 0) throw new CliUserError('--pr must be a positive PR number');
  if (!opts.goal?.trim()) throw new CliUserError('--goal is required: the contract goal id, or «none» when the PR has no contract');
  const stateRoot = deps.stateRoot ?? (() => (require('../instance/resolve.js') as typeof import('../instance/resolve.js')).effectiveInstanceRoot());
  const root = stateRoot();
  const ledger = opts.ledger ?? receiptLedgerPath(root, shape);
  let out;
  try {
    const row = {
      kind: opts.kind, goal: opts.goal.trim() === 'none' ? null : opts.goal.trim(), pr, odi: opts.odi.trim().toLowerCase(), head: opts.head.trim().toLowerCase(),
      ...(opts.status ? { status: opts.status } : {}), ...(opts.ref ? { ref: opts.ref } : {}),
    };
    if (opts.hqForwarded && (row.kind !== 'pregate' || opts.ledger)) throw new Error('Forwarded pregate receipts require the default ledger');
    // An explicit --ledger names the file to write, as on main: only the default ledger follows the HQ lease.
    if (row.kind === 'pregate' && !opts.ledger) {
      const { writePregateReceiptAtHq } = await import('../self-implement/run-checkpoint.js');
      out = writePregateReceiptAtHq(root, row, shape, { ...deps.hqWrite, forwarded: opts.hqForwarded }, ledger);
    } else {
      out = putReceiptRow(ledger, row, shape);
    }
  } catch (error) { throw new CliUserError(error instanceof Error ? error.message : String(error)); }
  if (opts.json) await writeStdoutJson(`${JSON.stringify({ ledger, ...out })}\n`);
  else (deps.print ?? console.log)(`${out.id}${out.twin ? ' (twin · already held)' : ''}${out.duplicateOf.length ? ` · same own diff as #${out.duplicateOf.join(' #')}` : ''}`);
  return 0;
}

/** RECEIPT-WRITE-IDENTITY — `eln receipt put-pregate --lane <dir>`: the pregate lane's one ledger row (pregate.py calls this after it
 *  keeps a lane · the gate desk and the HQ receipt sync call the same kit function in-process). Switch: receipt-ledger.yaml
 *  pregate_identity.ledger_row (off = prints «off», exit 0). Never fails the caller: a refusal prints «skipped: <why>», exit 0. */
export async function runReceiptPutPregate(opts: { lane: string; json?: boolean }, deps: { stateRoot?: () => string; print?: (line: string) => void } = {}): Promise<number> {
  const { resolve } = await import('node:path');
  const { pregateIdentityWriter } = await import('../kit/gate-desk/live.js');
  const { gitAt } = await import('../git-fs/smart-run.js');
  const { HQ_REPO_DIR } = await import('../release-loop/green-triage.js');
  const stateRoot = deps.stateRoot ?? (() => (require('../instance/resolve.js') as typeof import('../instance/resolve.js')).effectiveInstanceRoot());
  const w = pregateIdentityWriter(stateRoot(), gitAt(HQ_REPO_DIR, { timeoutMs: 60_000 }));
  const note = w.ledgerRow ? w.ledgerRow(resolve(opts.lane)) ?? 'ledger skipped' : 'off (receipt-ledger.yaml pregate_identity.ledger_row)';
  if (opts.json) await writeStdoutJson(`${JSON.stringify({ lane: opts.lane, note })}\n`);
  else (deps.print ?? console.log)(note);
  return 0;
}

// Select a retained GREEN of this PR. A saturated chain needs a fresh full
// receipt so future heads can inherit again.
export function selectPregateDelta(repo: string, seatState: string, pr: number, head: string): PregateDeltaLink | null {
  const git = gitAt(repo);
  const main = git(['rev-parse', '--verify', 'refs/remotes/origin/main^{commit}']);
  const measuredMain = main.stdout.trim();
  if (main.status !== 0 || git(['merge-base', '--is-ancestor', measuredMain, head]).status !== 0) return null;
  const limits = loadReceiptDeltaPolicy();
  const candidates: PregateDeltaLink[] = [];
  for (const dir of listPregateReceiptDirs(pr, 'PREGATE-GREEN', seatState)) {
    try {
      const bytes = readFileSync(join(dir, 'receipt.json'));
      const parent = JSON.parse(bytes.toString());
      const summary = JSON.parse(readFileSync(join(dir, 'SUMMARY.json'), 'utf8'));
      const parentDigest = createHash('sha256').update(bytes).digest('hex');
      if (summary.receiptSha256 !== parentDigest || parent.pr !== pr || parent.failure ||
          parent.status !== 'LIGHT_PASS_NOT_FULL_GATE' || parent.measuredMain !== measuredMain) continue;
      const verified = readPregateReceipt(dir, { expectedPr: pr }, bytes.toString());
      if (!verified || (verified.deltaDepth ?? 0) >= limits.max_depth ||
          !greenPregateSteps(parent.steps, parent.delta === undefined)) continue;
      const plan = planPregateDelta(repo, parent.head, head, limits);
      if (plan) candidates.push({ ...plan, parentLane: basename(dir), parentDigest, measuredMain });
    } catch { /* An unreadable parent is ineligible. */ }
  }
  return candidates.sort((a, b) => a.files.length - b.files.length)[0] ?? null;
}

export function registerReceiptCommands(program: Command): void {
  const receipt = program.command('receipt').description('Receipt ledger (land-graph/receipts.jsonl) — one write door per receipt row');
  receipt.command('put')
    .description('Write one receipt row (kinds: graphs/policies/receipt-ledger.yaml) · prints its row id · twins fold · same own diff on another PR is marked')
    .requiredOption('--kind <kind>', 'a receipt kind declared in graphs/policies/receipt-ledger.yaml')
    .requiredOption('--pr <n>', 'PR number')
    .requiredOption('--odi <sha>', 'own-diff identity (40-hex patch id)')
    .requiredOption('--head <sha>', 'head the receipt measured')
    .requiredOption('--goal <id>', 'goal id from the PR contract · «none» = the caller knows the PR has no contract')
    .option('--status <s>', 'receipt status (e.g. GREEN · RED · pass)')
    .option('--ref <path>', 'raw receipt/review file this row points at (the file stays where it is)')
    .option('--ledger <path>', 'ledger file (default: <state>/land-graph/receipts.jsonl)')
    .option('--hq-forwarded', 'Require the receiving host to hold the HQ lease')
    .option('--json', 'JSON outcome {ledger, id, written, twin, duplicateOf}')
    .action(async (opts: ReceiptPutOptions) => { process.exitCode = await runReceiptPut(opts); });
  receipt.command('put-pregate')
    .description('RECEIPT-WRITE-IDENTITY: one `pregate` row for a kept pregate lane (identity = recorded patch-id, else measured by the identity door)')
    .requiredOption('--lane <dir>', 'the lane directory holding receipt.json (PREGATE-GREEN|RED/<pr>-<head12>-<host>)')
    .option('--json', 'JSON {lane, note}')
    .action(async (opts: { lane: string; json?: boolean }) => { process.exitCode = await runReceiptPutPregate(opts); });
}
