import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { readJson, writeJsonAtomic } from '../kit/homeostasis/ledger.js';
import { closeRatchetIncident } from '../land-graph/train/main-red-state.js';
import { isValidCommitSha, normalizeCommitSha } from '../kit/stage-ledger/rail-desired.js';

interface PendingRail { pr: number; sha: string; acknowledged: boolean }
const directory = (root: string) => join(root, 'land-graph', 'pending-rail');
const pathFor = (root: string, pr: number, sha: string) => join(directory(root), `${pr}-${sha}.json`);

/** Persist the confirmed merge before incident state can change. Replays retain acknowledgement. */
export function rememberRailRequest(root: string, pr: number, sha: string): void {
  if (!Number.isSafeInteger(pr) || pr <= 0 || !isValidCommitSha(sha)) throw new Error('invalid rail request');
  sha = normalizeCommitSha(sha);
  const path = pathFor(root, pr, sha);
  if (existsSync(path)) {
    const previous = readJson<PendingRail>(path);
    if (!previous || previous.pr !== pr || previous.sha !== sha || typeof previous.acknowledged !== 'boolean') throw new Error('invalid pending rail request');
    return;
  }
  writeJsonAtomic(path, { pr, sha, acknowledged: false });
}

/** Retry persisted requests on a train pick; keep failed requests for the next pick. */
export async function deliverRailRequests(root: string, deliver: (pr: number, sha: string) => Promise<void>): Promise<void> {
  const dir = directory(root);
  if (!existsSync(dir)) return;
  for (const file of readdirSync(dir).filter(name => /^\d+-[a-f0-9]{40}\.json$/.test(name)).sort()) {
    const path = join(dir, file);
    const row = readJson<PendingRail>(path);
    if (!row || path !== pathFor(root, row.pr, row.sha) || typeof row.acknowledged !== 'boolean') throw new Error(`invalid pending rail request: ${file}`);
    if (!row.acknowledged) {
      await deliver(row.pr, row.sha);
      writeJsonAtomic(path, { ...row, acknowledged: true });
    }
    closeRatchetIncident(root, row.pr, row.sha);
  }
}
