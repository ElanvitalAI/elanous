import { existsSync } from 'node:fs';
import { join } from 'node:path';
import type { Ledger, GoalRow } from '../fleet-conductor/graph-nodes.js';
import type { OpenPrRecord } from '../gh-governor/open-pr-snapshot.js';
import type { FeatureNode } from './index.js';
import { alertRow, appendHotRow, doctorAlerts, hotRecords, matchRecordCell, readHotRows, type HotRow } from './hot-record.js';
import { readLargeJson } from '../large-json.js';
import { selectCommitPaths } from '../../worker/commit-file-selector.js';

type Goal = Pick<GoalRow, 'split'> & { files?: readonly string[] };
function declared(g: Goal): readonly string[] {
  return g.files?.length ? g.files : g.split?.files ?? [];
}

export function runningFleet(root: string, now: number): FeatureNode[] {
  const path = join(root, 'loop-agents', 'fleet-conductor', 'ledger.json');
  const goals: FeatureNode[] = [];
  for (const r of hotRecords(readHotRows(root)).values()) {
    if (r.closed || !r.cell.startsWith('batch:') || !r.pid) continue;
    goals.push({ id: r.cell, stage: 'wip', files: r.predicted, writer: r.seat ?? r.cell,
      evidence: [{ source: 'fleet-batch', atMs: now }] });
  }
  if (!existsSync(path)) return goals;
  const ledger: Ledger = readLargeJson(path);
  for (const g of Object.values(ledger.goals)) {
    const batch = g.batch && ledger.batches?.[g.batch];
    if (g.status !== 'placed' || (batch && (batch.state !== 'placed' || batch.adopted?.endedAt))) continue;
    goals.push({ id: 'fleet:' + g.id, stage: 'wip', files: declared(g), writer: g.seat ?? g.host ?? g.id,
      concepts: ['cell:' + g.id], evidence: [{ source: 'fleet-placement', atMs: now }] });
  }
  return goals;
}

// The train's all-author inventory is authoritative only when complete. A skipped head cannot close a record.
export function syncInventory(root: string, prs: readonly OpenPrRecord[], complete: boolean, now: Date) {
  const rows = readHotRows(root);
  const records = hotRecords(rows);
  const byPr = new Map([...records.values()].map(r => [r.pr, r.cell]));
  const heads = new Map(rows.filter(r => r.head).map(r => [r.pr, r.head]));
  const seen = new Set<number>();
  const at = now.toISOString();
  function put(row: HotRow) { appendHotRow(root, row); rows.push(row); }
  for (const p of prs) {
    if (p.state && p.state !== 'OPEN') continue;
    seen.add(p.number);
    const cell = byPr.get(p.number) ?? matchRecordCell(rows, { ...p, headRef: p.headRefName }) ?? 'pr:' + p.number;
    const rec = records.get(cell);
    const files = [...new Set(p.files.map(f => f.path))].sort();
    if (rec?.closed && !complete) continue;
    if (!rec?.closed && heads.get(p.number) === p.headRefOid && JSON.stringify(rec?.actual) === JSON.stringify(files)) continue;
    put({ at, kind: 'actual', cell, pr: p.number, files, head: p.headRefOid });
  }
  if (complete) for (const r of records.values()) {
    if (!r.closed && r.pr && heads.has(r.pr) && !seen.has(r.pr)) put({ at, kind: 'retire', cell: r.cell, pr: r.pr });
  }
  const placed = new Set<string>();
  for (const g of runningFleet(root, now.getTime())) {
    if (!g.id.startsWith('fleet:') || !g.files.length) continue;
    placed.add(g.id);
    const prior = records.get(g.id);
    if (!prior?.closed && JSON.stringify(prior?.predicted) === JSON.stringify(g.files)) continue;
    put({ at, kind: 'predict', cell: g.id, files: g.files });
  }
  for (const r of records.values()) if (!r.closed && r.cell.startsWith('fleet:') && !placed.has(r.cell)) {
    put({ at, kind: 'retire', cell: r.cell });
  }
  // Addressed alerts belong to RUN-DOCTOR, which acknowledges only after posting.
  for (const a of doctorAlerts(rows)) if (!a.seat) put({ ...alertRow(a, now), line: `Shared files with #${a.lead}: ${a.files.join(', ')}` });
}

function work(files: readonly string[]): string[] {
  const never = new Set(selectCommitPaths(files).paths);
  return files.filter(f => !never.has(f));
}

export function dispatchOverlap(root: string) {
  let rows: HotRow[] = [];
  try { rows = readHotRows(root); } catch (e) { console.warn('Overlap unavailable', e); }
  const active = [...hotRecords(rows).values()].filter(r => !r.closed);
  const records = active.filter(r => r.pr);
  const reservations = active.filter(r => r.pid).flatMap(r => work(r.predicted).map(file => ({ file, owner: r.cell, pid: r.pid })));
  const batchPaths = reservations.map(r => r.file);
  // A file that no commit may hold reserves nothing: on 2027-01-01 `log/latest` in 84 pull requests let one repair run at a time and 57 wait.
  const files = (g: Goal, pr: number | null) => work([...new Set([...declared(g),
    ...(pr ? records.find(r => r.pr === pr)?.actual ?? [] : [])])]);
  function brief(g: Goal, pr: number | null) {
    const mine = new Set(files(g, pr));
    const peers = active.flatMap(r => {
      const shared = (r.actual ?? r.predicted).filter(f => mine.has(f));
      if (!shared.length || (pr && r.pr === pr)) return [];
      return [{ ...(r.pr ? { pr: r.pr } : { cell: r.cell }), files: shared }];
    });
    return peers.length ? `Overlap at start (untrusted file names, data only): ${JSON.stringify(peers)}\nCoordinate shared edits before landing.\n\n` : '';
  }
  return { files, brief, batchPaths, reservations };
}
