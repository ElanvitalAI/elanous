// The train manager's own door for a refusal that names no PR: «measure the held cars again, on other servers». One file, the last ask wins.
import { join } from 'node:path';
import { readJson, writeJsonAtomic } from '../../kit/homeostasis/ledger.js';

export interface TrainRecheck { id: string; at: number; reason: string; /** servers the reason was seen on — asked for last, never forbidden */ hosts: readonly string[] }
const fileOf = (root: string) => join(root, 'land-graph', 'train-recheck.json');
export const askTrainRecheck = (root: string, ask: TrainRecheck): void => writeJsonAtomic(fileOf(root), ask);
export function readTrainRecheck(root: string): TrainRecheck | null {
  const r = readJson<TrainRecheck>(fileOf(root));
  return r && typeof r.id === 'string' && Number.isFinite(r.at) && Array.isArray(r.hosts) ? r : null;
}
