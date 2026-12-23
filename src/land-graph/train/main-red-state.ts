import { parse as parseYaml } from 'yaml';
import { LAND_TRAIN_GRAPH } from './body.js';
import { appendJsonl, readJson, writeJsonAtomic } from '../../kit/homeostasis/ledger.js';
import { opsNumber } from '../../kit/ops-values/reader.js';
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
  recordInstallable(root, row);
}

/** RAIL-RED-NEVER-STOPS-INSTALLS: the newest measured commit an install may use. A new RED keeps the last GREEN commit here, so installs go on
 *  with the version before it. A RED whose every name is older than `main_red_to_green_min` is known: it no longer holds newer commits
 *  back. A later new name then falls back to that commit, the version right before the new RED (DIRECTOR 2026-12-23), not to the older GREEN. */
export const installableMainPath = (root: string) => join(root, 'land-rail', 'installable-main.json');
function recordInstallable(root: string, row: Incident) {
  const at = row.checkedAt ?? '';
  if (!/^[a-f0-9]{40}$/.test(row.head ?? '') || !Number.isFinite(Date.parse(at))) return; // not a measurement
  const prior = readJson<{ head?: string; at?: string; since?: Record<string, string>; passed?: string[] }>(installableMainPath(root)) ?? {};
  const names = row.status === 'red' ? row.ratchetNames ?? [] : [];
  if (row.status !== 'green' && row.status !== 'red') return;
  const since = Object.fromEntries(names.map(name => [name, prior.since?.[name] ?? at]));
  const known = opsNumber('main-red.yaml#main_red_to_green_min', root) * 60_000;
  // A RED without names cannot be compared: it holds, and the names before it start again.
  const passes = (row.status === 'green' || names.length > 0) && Object.values(since).every(first => Date.parse(at) - Date.parse(first) >= known);
  // Every commit measured well, newest last: an install may also stop at an earlier one of these (loops/rail-landing.ts safePrefix).
  const passed = [...(prior.passed ?? []).filter(sha => sha !== row.head), ...(passes ? [row.head!] : [])].slice(-200);
  writeJsonAtomic(installableMainPath(root), { ...(passes ? { head: row.head, at } : { head: prior.head, at: prior.at }), since, passed });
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
