import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { spaceTabKey, type SpaceTabRow } from './space-tabs-view.js';

export const SIDETAB_ORDER_POLICY_FILE = join(import.meta.dir, '../../graphs/policies/els-sidetab-order.yaml');

/** Parse active_idle_grace_ms from the YAML policy pack; a malformed pack throws (no silent default). */
export function activeIdleGraceMsFrom(doc: unknown): number {
  if (!doc || typeof doc !== 'object' || Array.isArray(doc)) throw new Error('els-sidetab-order: the pack is not a map');
  const ms = (doc as Record<string, unknown>).active_idle_grace_ms;
  if (typeof ms !== 'number' || !Number.isFinite(ms) || ms < 0) throw new Error('els-sidetab-order: active_idle_grace_ms must be a non-negative finite number');
  return ms;
}

export function readActiveIdleGraceMs(): number {
  return activeIdleGraceMsFrom(parseYaml(readFileSync(SIDETAB_ORDER_POLICY_FILE, 'utf8')));
}

/** Keep a pane in Active only briefly after its observed working -> idle transition (from graphs/policies/els-sidetab-order.yaml). */
export const ACTIVE_IDLE_GRACE_MS = readActiveIdleGraceMs();

export function createActiveIdleGrace(now: () => number = Date.now, graceMs: number = readActiveIdleGraceMs()) {
  const previous = new Map<string, string>();
  const graceUntil = new Map<string, number>();

  return {
    observe(rows: readonly SpaceTabRow[]): void {
      const present = new Set<string>();
      for (const row of rows) {
        const key = spaceTabKey(row);
        present.add(key);
        const prior = previous.get(key);
        if (prior === 'working' && row.state === 'idle' && !row.stale && !row.exit) {
          graceUntil.set(key, now() + graceMs);
        } else if (row.state !== 'idle') {
          graceUntil.delete(key);
        }
        previous.set(key, row.state);
      }
      for (const key of previous.keys()) if (!present.has(key)) previous.delete(key);
      const at = now();
      for (const [key, until] of graceUntil) if (until <= at || !present.has(key)) graceUntil.delete(key);
    },
    has(row: SpaceTabRow): boolean {
      const key = spaceTabKey(row);
      const until = graceUntil.get(key);
      if (until === undefined) return false;
      if (until <= now() || row.state !== 'idle' || row.stale || row.exit) {
        graceUntil.delete(key);
        return false;
      }
      return true;
    },
  };
}
