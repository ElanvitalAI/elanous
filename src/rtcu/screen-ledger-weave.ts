// Shared, input-free ledger proposal for the desktop and result-card door.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { stringify } from 'yaml';
import type { playLedgerEdges } from '../graph-v2/play/edges.js';
import type { ScreenRecording } from '../graph-v2/play/screen-recording.js';
import { screenLedgerPolicy, type ScreenLedgerPolicy } from './screen-ledger-policy.js';

interface LedgerWeaveRow { seq: number; kind: string; runId?: string; result?: string; app?: string; line?: string; masked?: readonly unknown[]; sourceSeq?: number; badge?: string }
const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

/** Read an existing run only: opening a draft never modifies its ledger. */
export function readLedgerWeave(dir: string, runId: string): string | undefined {
  const rows = readFileSync(join(dir, 'ledger.jsonl'), 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line) as LedgerWeaveRow);
  return ledgerRunRow(runId, rows.filter(row => (row.runId ?? basename(dir)) === runId), () => {}, screenLedgerPolicy, { includeActionNodes: true }).makeWeave.click()?.yaml;
}

/** Build a proposal from completed actions only. Typed values and coordinates are never instructions. */
export function ledgerRunRow(runId: string, run: LedgerWeaveRow[], record: (row: { kind: 'robustness'; sourceSeq?: number; badge: string; playIds: string[] }) => unknown, policy: ScreenLedgerPolicy, opts?: { includeActionNodes?: boolean }) {
  const recipe = run.filter(row => row.kind === 'action' && row.result === 'done').map(row => ({
    id: `step-${row.seq}`, seq: row.seq, app: row.app,
    personTypes: Boolean(row.masked?.length) || policy.typeVerbs.some(verb => same(verb, row.line?.trim().split(/\s+/, 1)[0] ?? '')),
    observeApp: !row.masked?.length && row.line?.trim() === 'observe' ? row.app : undefined,
  }));
  const sourceSeq = recipe.at(-1)?.seq;
  const badge = run.reverse().find(row => row.kind === 'robustness' && row.sourceSeq === sourceSeq)?.badge;
  const includeActionNodes = opts?.includeActionNodes ?? false;
  function click() {
    if (!recipe.length) return null;
    const nodes = includeActionNodes
      ? recipe.map(({ id, seq, app }) =>
          ({ id, type: 'computer-use', requires: 'computer-use.run@1', with: { goal: `Review screen step ${seq}`, target_app: app } }))
      : recipe.map(({ id, seq, observeApp, personTypes }) => observeApp
          ? { id, type: 'computer-use', requires: 'computer-use.run@1', with: { goal: 'Observe the screen', target_app: observeApp } }
          : { id, type: 'hitl', with: { approval: personTypes ? 'The person types this. Continue?' : `Review screen ledger action ${seq}. Continue?` }, hitl: { options: [
            { key: 'y', exit: 'approved' }, { key: 'N', exit: 'rejected', default: true },
          ] } });
    const edges = includeActionNodes
      ? recipe.map(({ id }, i) => {
          const next = recipe[i + 1]?.id ?? 'done';
          return { from: id, on: 'outcome', map: { done: next, failed: 'failed', 'needs-human': 'needs-human', rejected: 'failed' } };
        })
      : recipe.map(({ id, observeApp }, i) => {
          const next = recipe[i + 1]?.id ?? 'done';
          return { from: id, on: 'outcome', map: observeApp
            ? { done: next, failed: 'failed', 'needs-human': 'needs-human', rejected: 'failed' }
            : { approved: next, rejected: 'failed' } };
        });
    const key = createHash('sha256').update(runId).digest('hex').slice(0, 16);
    const yaml = stringify({ apiVersion: 'elanous.dev/graph/v2',
      graph: { id: `screen-${key}`, version: '1.0.0', layer: 'flow', purpose: 'Review recorded screen steps' },
      entry: recipe[0]!.id, terminal: ['done', 'failed', 'needs-human'], nodes, edges });
    return { runId, yaml, nodes, async play(root: string, recordings: readonly ScreenRecording[], runEdges: typeof playLedgerEdges) {
      const report = await runEdges(yaml, root, recordings);
      const robust = report.rows.filter(row => row.pass && (row.status === 'done' || row.status === 'needs-human'));
      record({ kind: 'robustness', sourceSeq, badge: `Robustness ${robust.length}/${report.count}`,
        playIds: report.rows.map(row => row.playId) });
      return report;
    } };
  }
  return { runId, badge, makeWeave: { label: 'Make Weave', enabled: !!recipe.length,
    reason: recipe.length ? undefined : 'No completed screen actions for this run', click } };
}
