import { parse as parseYaml } from 'yaml';
import { LAND_TRAIN_GRAPH } from './body.js';
import { appendJsonl, readJson } from '../../kit/homeostasis/ledger.js';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { mainRedStatePath, type MainRedState } from '../../kit/silence-sources/index.js';

export type Incident = MainRedState & { checkedAt?: string; ratchetNames?: string[]; incidentHead?: string; files?: string[]; repairAt?: string; waiver?: boolean; slowdown?: number; goalId?: string; suspect?: string };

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
  // A merge closes the linked repair, but cannot certify the new head. Leave checkedAt absent until verified.
  recordGreen(root, sha, now, red, false);
  return true;
}

export function recordGreen(root: string, sha: string, now: Date, red = ratchetIncident(root), verified = true) {
  if (red?.redSince) appendJsonl(historyPath(root, now), { ...red, greenAt: now.toISOString() });
  saveIncident(root, { status: 'green', head: sha, checkedAt: verified ? now.toISOString() : undefined, failingChecks: [], fixPr: red?.fixPr });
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
