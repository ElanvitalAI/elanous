// Leaf module — the self-dev run file write and participant merge, plus addSelfDevRunParticipant, moved verbatim from
// run-store.ts (which re-exports addSelfDevRunParticipant and imports the helpers). pty-shell/registry.ts imports it from here:
// the PTY registry no longer loads run-store → run-ledger → logs-cli (CHAIN-CUT-PTY-REGISTRY).
import { existsSync, mkdirSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { withFileLockSync } from '../storage/file-lock.js';
import { loadSelfDevRunFromPath, runPath, selfDevRunsDir } from './run-store-checkpoint.js';
import type { SelfDevRunParticipant, SelfDevRunState } from './run-store-contract.js';

export function writeSelfDevRun(state: SelfDevRunState, dir: string): void {
  const path = runPath(state.runId, dir);
  const tempPath = `${path}.${process.pid}.${randomUUID()}.tmp`;
  try {
    writeFileSync(tempPath, JSON.stringify(state, null, 2), 'utf-8');
    renameSync(tempPath, path);
  } catch (error) {
    try { unlinkSync(tempPath); } catch { /* write may have failed before creating it */ }
    throw error;
  }
}

export function mergeParticipants(
  existing: readonly SelfDevRunParticipant[] | undefined,
  incoming: readonly SelfDevRunParticipant[] | undefined,
): SelfDevRunParticipant[] | undefined {
  if (existing === undefined && incoming === undefined) return undefined;
  const byId = new Map<string, SelfDevRunParticipant>();
  for (const participant of [...(existing ?? []), ...(incoming ?? [])]) byId.set(participant.id, participant);
  return [...byId.values()];
}

/** Add one participant without losing registrations made by another caller for this run. */
export function addSelfDevRunParticipant(
  runId: string,
  participant: SelfDevRunParticipant,
  dir = selfDevRunsDir(),
): void {
  try {
    if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
    withFileLockSync(join(dir, `${runId}.lock`), () => {
      const state = loadSelfDevRunFromPath(runPath(runId, dir));
      if (!state) return;
      writeSelfDevRun({
        ...state,
        updatedAt: Date.now(),
        participants: mergeParticipants(state.participants, [participant])!,
      }, dir);
    });
  } catch { /* fail-soft — participant observation must not crash a run */ }
}
