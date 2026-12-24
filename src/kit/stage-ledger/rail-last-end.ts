import { readFileSync } from 'node:fs';
import { stageLedgerPath } from './index.js';
import { hqInstalled, projectRail, readRailRows } from './rail.js';

/** A damaged or unfinished ledger cannot safely establish a spacing deadline. */
export function lastRailEnd(root: string): number | null {
  try {
    for (const line of readFileSync(stageLedgerPath(root, 'rail'), 'utf8').split('\n')) if (line.trim()) JSON.parse(line);
    const installs = projectRail(readRailRows(root)).entries.filter(e => e.kind === 'rail' && hqInstalled(e));
    if (!installs.length || installs.some(e => !e.endedAt || !Number.isFinite(Date.parse(e.endedAt)))) return null;
    return installs.reduce((last, e) => Math.max(last, Date.parse(e.endedAt!)), -Infinity);
  } catch { return null; }
}
