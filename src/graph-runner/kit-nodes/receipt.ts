// HOT-FILE-SPLIT-KIT-NODE-KINDS-CB01F1: `kit:receipt` graph node handler (in-process · zero shell).
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { appendReceiptRow, readPregateReceipt, readReceiptRows, writePregateReceipt, type PregateLane } from '../../kit/receipt/index.js';
import type { InProcessHandlerResult } from '../in-process-registry.js';
import { asString, type KitNodeRequest } from './shared.js';

export async function runReceiptKitNode(req: KitNodeRequest): Promise<InProcessHandlerResult> {
  const { inputs, root, artifactsDir, normalizedAction: action } = req;
  const mode = action || 'gate.run';
  if (mode === 'rollup') {
    const { rollupReceiptLedger } = await import('../../kit/receipt/rollup.js');
    const stateRoot = req.stateRoot ?? root;
    const ledgerPath = asString(inputs.ledgerPath, join(stateRoot, 'land-graph', 'receipts.jsonl'));
    const result = rollupReceiptLedger(ledgerPath, { afterArchive: req.receiptRollupAfterArchive });
    const statusDir = join(stateRoot, 'land-graph');
    mkdirSync(statusDir, { recursive: true });
    writeFileSync(join(statusDir, 'receipt-rollup-status.json'), JSON.stringify({ at: new Date().toISOString(), ...result }) + '\n');
    return { ok: true, outcome: 'ok', result: { mode, ledgerPath, ...result }, evidence: { executor: 'kit', kit: 'receipt', mode } };
  }
  if (mode === 'read') {
    const dir = asString(inputs.dir);
    const pr = typeof inputs.pr === 'number' ? inputs.pr : undefined;
    const ledgerPath = asString(inputs.ledgerPath);
    if (ledgerPath) {
      const rows = readReceiptRows(ledgerPath);
      return { ok: true, outcome: 'ok', result: { mode, ledgerPath, count: rows.length, rows }, evidence: { executor: 'kit', kit: 'receipt', mode } };
    }
    if (!dir) return { ok: false, outcome: 'fail', error: 'kit:receipt read requires dir or ledgerPath', evidence: { executor: 'kit', kit: 'receipt', mode } };
    const receipt = readPregateReceipt(dir, pr !== undefined ? { expectedPr: pr } : undefined);
    return {
      ok: receipt !== null,
      outcome: receipt !== null ? 'ok' : 'fail',
      result: { mode, receipt },
      ...(receipt === null ? { error: `unreadable receipt at ${dir}` } : {}),
      evidence: { executor: 'kit', kit: 'receipt', mode },
    };
  }
  if (mode === 'write') {
    const seatState = asString(inputs.seatState, join(artifactsDir, 'seat-state'));
    const lane: PregateLane = asString(inputs.lane) === 'PREGATE-RED' ? 'PREGATE-RED' : 'PREGATE-GREEN';
    const pr = Number(inputs.pr ?? 0);
    const head = asString(inputs.head);
    const host = asString(inputs.host, 'sim-host');
    if (!Number.isSafeInteger(pr) || pr <= 0 || !head) {
      return { ok: false, outcome: 'fail', error: 'kit:receipt write requires positive integer pr and head', evidence: { executor: 'kit', kit: 'receipt', mode } };
    }
    const status = asString(inputs.status, lane === 'PREGATE-GREEN' ? 'LIGHT_PASS_NOT_FULL_GATE' : 'RED');
    const dir = asString(inputs.dir, join(seatState, 'RES', 'evidence', lane, `${pr}-${head.slice(0, 12)}-${host}`));
    const receiptPath = writePregateReceipt(dir, {
      pr,
      head,
      host,
      status,
      ...(Array.isArray(inputs.focused) ? { focused: inputs.focused.map(String) } : {}),
    });
    return { ok: true, outcome: 'ok', result: { mode, dir, receiptPath, lane, pr, head, host, status }, evidence: { executor: 'kit', kit: 'receipt', mode } };
  }
  // Default (`gate.run` / `append`): append a durable receipt row to ledgerPath (or artifactsDir/receipts.jsonl).
  const ledgerPath = asString(inputs.ledgerPath, join(artifactsDir, 'kit-receipts.jsonl'));
  const row: Record<string, unknown> = {
    at: new Date().toISOString(),
    kind: mode,
    ...(inputs.pr !== undefined ? { pr: inputs.pr } : {}),
    ...(inputs.head !== undefined ? { head: inputs.head } : {}),
    ...(inputs.host !== undefined ? { host: inputs.host } : {}),
    status: asString(inputs.status, 'PASS'),
    ...(inputs.details !== undefined ? { details: inputs.details } : {}),
  };
  appendReceiptRow(ledgerPath, row);
  return {
    ok: true,
    outcome: 'ok',
    result: { mode, ledgerPath, row },
    evidence: { executor: 'kit', kit: 'receipt', mode },
  };
}
