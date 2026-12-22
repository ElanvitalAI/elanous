import { parse as parseYaml } from 'yaml';
import { LAND_TRAIN_GRAPH } from './body.js';
import { appendJsonl, readJson } from '../../kit/homeostasis/ledger.js';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { mainRedStatePath, type MainRedState } from '../../kit/silence-sources/index.js';

export type Incident = MainRedState & { ratchetComplete?: boolean; ratchetScope?: string; checkedAt?: string; ratchetNames?: string[]; incidentHead?: string; mergedAt?: string; /** the same test name was RED on two measured commits in a row */ repeated?: boolean; files?: string[]; repairAt?: string; waiver?: boolean; slowdown?: number; goalId?: string; suspect?: string };

export function ratchetIncident(root: string): Incident | undefined {
  const file = mainRedStatePath(root);
  if (!existsSync(file)) return;
  const row = readJson<Incident>(file);
  if (!row || !Array.isArray(row.failingChecks)) return;
  if (row.status === 'red' && /^[a-f0-9]{7,40}$/i.test(row.head) && row.failingChecks?.some(check => /ratchet/i.test(check))) return row;
}

export function saveIncident(root: string, row: Incident) {
  const file = mainRedStatePath(root);
  mkdirSync(dirname(file), { recursive: true });
  const tmp = file + '.' + randomUUID();
  writeFileSync(tmp, JSON.stringify(row));
  renameSync(tmp, file);
}

// Called only after a confirmed main merge. A body marker alone cannot clear an unrelated incident.
export function closeRatchetIncident(root: string, pr: number, sha: string, now = new Date()): boolean {
  const red = ratchetIncident(root);
  if (!/^[a-f0-9]{40}$/i.test(sha) || red?.fixPr !== pr) return false;
  // MAIN-GREEN-MEASURED: a merge closes the repair but measures nothing. `verify` reads stale, so the 30 s poll checks main next.
  closeInterval(root, red, now);
  saveIncident(root, { status: 'verify', head: sha, mergedAt: now.toISOString(), failingChecks: red.failingChecks, fixPr: pr });
  return true;
}

// The RED interval ends when its repair lands. The KPI counts repair time, not the wait for the next measurement.
function closeInterval(root: string, red: Incident | undefined, now: Date) {
  if (red?.redSince) appendJsonl(historyPath(root, now), { ...red, greenAt: now.toISOString() });
}

export function recordGreen(root: string, sha: string, now: Date, red = ratchetIncident(root)) {
  closeInterval(root, red, now);
  saveIncident(root, { status: 'green', head: sha, checkedAt: now.toISOString(), failingChecks: [], fixPr: red?.fixPr });
}

export const historyPath = (root: string, now: Date) =>
  join(root, 'land-graph', 'main-red', now.toISOString().slice(0, 10) + '.jsonl');

export const retryableRepair = (status: string) => ['failed', 'carded', 'done'].includes(status);

export function mainRepairPolicy() {
  const graph = parseYaml(readFileSync(LAND_TRAIN_GRAPH, 'utf8')) as {
    supervisors: { role: string; params: { main_ratchet_repair: { kind: string; world: string } } }[];
  };
  return graph.supervisors.find(s => s.role === 'primary')!.params.main_ratchet_repair;
}
