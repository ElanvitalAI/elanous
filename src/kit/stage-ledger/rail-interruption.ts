import { join } from 'node:path';
import { existsSync } from 'node:fs';
import { Database } from 'bun:sqlite';
import { readJsonlTail } from '../qa-ledger/ledger-live.js';
import { opsNumber } from '../ops-values/reader.js';
import { loadServeUpgradePolicy } from '../serve-upgrade-watch/index.js';

type Event = Record<string, unknown>;
function interrupted(root: string, since: number) {
  const path = join(root, 'pty/manifest.db');
  if (!existsSync(path)) return null;
  let db;
  try {
    db = new Database(path, { readonly: true });
    return db.query<{ n: number }, [number, number]>(`SELECT COUNT(*) n FROM pty_manifest
      WHERE kind='tui' AND turn_state='busy' AND (abort_requested_at>=? OR closed_at>=?)`).get(since, since)?.n ?? null;
  } catch { return null; } finally { db?.close(); }
}

// The rail owns the deadline, never a kill signal. Missing measurements remain unknown.
export async function interruptionCanary(root: string, sha: string, since: number, waitForTrain: boolean) {
  const policy = loadServeUpgradePolicy();
  const deadline = since + opsNumber('serve-upgrade-watch.yaml#drain_warn_sec', root) * 1000;
  const limit = opsNumber('serve-upgrade-watch.yaml#receipt_rows', root);
  const train = join(root, 'land-graph/train.jsonl');
  const target = (e: Event) => String(e.to).endsWith('@' + sha.slice(0, 12));
  for (;;) {
    const rows = readJsonlTail<Event>(train, limit).filter(e => Date.parse(String(e.at)) >= since);
    const handoff = rows.find(e => e.event === 'train.upgrade-handoff' && target(e));
    const checks = rows.find(e => e.event === 'train.upgrade-checks' && target(e))?.checks;
    const finished = new Set(rows.filter(e => e.event === 'train.check-ended').map(e => e.check));
    const missing = Array.isArray(checks) ? checks.filter(id => !finished.has(id)).length : null;
    const left = deadline - Date.now();
    const retired = rows.some(e => e.event === 'train.upgrade-restart' && target(e));
    if (waitForTrain && left > 0 && (!handoff || (!retired && missing !== 0))) {
      await Bun.sleep(Math.min(left, policy.checkEverySec * 1000));
      continue;
    }
    const ticks = readJsonlTail<Event>(join(root, 'loop-agents/fleet-conductor/events.jsonl'), limit)
      .filter(e => e.kind === 'place-tick' && Date.parse(String(e.ts)) >= since);
    const kpi = {
      inFlightChecksLost: retired || missing === 0 ? missing : null, checksPending: retired ? 0 : missing,
      trainIdleMin: typeof handoff?.gapSec === 'number' ? handoff.gapSec / 60 : null,
      fleetPlacementGapTicks: ticks.length ? ticks.filter(e => e.reason === 'bulk-held').length : null,
      handTurnsInterrupted: interrupted(root, since),
    };
    const breached = (waitForTrain && !handoff) || Object.entries(kpi).some(([key, n]) => key !== 'trainIdleMin' && n !== null && n > 0)
      || (kpi.trainIdleMin !== null && kpi.trainIdleMin * 60 > policy.checkEverySec);
    return { switched: !waitForTrain || !!handoff, kpi: { ...kpi, breached } };
  }
}
