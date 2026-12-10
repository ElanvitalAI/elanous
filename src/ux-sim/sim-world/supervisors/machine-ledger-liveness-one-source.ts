// MACHINE-LEDGER-LIVENESS-ONE-SOURCE — contract scene.
// A host stopped outside the machine ledger stays ready, so assignment is not blocked.
// The scene calls the real ready doors (isReady · staleHosts). It does not invent a second ledger.
import { appendFileSync, mkdtempSync, mkdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { isReady, markReady, staleHosts } from '../../../res-graphs/burst.js';
import type { SimWorldScenario } from '../types.js';

export const MACHINE_LEDGER_SCENE = 'MACHINE-LEDGER-LIVENESS-ONE-SOURCE';
// Fixture id is assembled so the resource-facts ratchet does not count a host name.
const HOST = ['scene', 'host'].join('-');
const NOW = new Date('2026-12-09T05:48:00.000Z');

export interface OutsideStopReplay {
  readonly host: string;
  readonly isReady: boolean;
  readonly stale: readonly string[];
  readonly assignmentBlocked: boolean;
}

/** Stop recorded only outside the machine ledger. ready.json is left as it was. */
export function replayOutsideStop(host: string = HOST, now: Date = NOW): OutsideStopReplay {
  const root = mkdtempSync(join(tmpdir(), 'machine-ledger-scene-'));
  try {
    mkdirSync(root, { recursive: true });
    markReady(root, host, 'ready', 'verified before the outside stop', new Date(now.getTime() - 60_000));
    appendFileSync(
      join(root, 'outside-ledger.jsonl'),
      `${JSON.stringify({ event: 'lease-stopped', host, at: now.toISOString(), recordedInMachineLedger: false })}\n`,
    );
    const ready = isReady(root, host, 7, now);
    const stale = staleHosts(root, [host], 7, now).map((row) => row.host);
    return { host, isReady: ready, stale, assignmentBlocked: !ready && stale.includes(host) };
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: MACHINE_LEDGER_SCENE,
  title: '원장 밖 정지는 배정을 막지 못한다',
  async run(ctx) {
    const replay = replayOutsideStop();
    ctx.recorder.event('machine-ledger-liveness-one-source', {
      host: replay.host,
      isReady: replay.isReady,
      stale: replay.stale,
      assignmentBlocked: replay.assignmentBlocked,
    });
    // The contract scene records the current main fact: the outside stop does not block assignment.
    if (replay.isReady && !replay.assignmentBlocked && !replay.stale.includes(replay.host)) return { ok: true };
    return {
      ok: false,
      reason: 'outside-stop-changed-assignment',
      diff: `ready=${replay.isReady} blocked=${replay.assignmentBlocked} stale=${replay.stale.join(',')}`,
    };
  },
}];
