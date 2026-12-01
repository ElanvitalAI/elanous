import { createHash } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { getAppliedGlobalTestRoot } from '../cli/test-flag.js';
import { memoryStoreBaseRoot } from '../seat-memory/memory-store.js';
import { deleteSeatMemory, findSeatMemory, saveSeatMemory, seatMemoryDir } from '../seat-memory/seat-memory.js';
import type { BusEntry } from './bus.js';

const BUS_LINE = /^Bus: (.*)$/mu;

/** The bus coordinates of one post — `bus:<SPACE>#<entry id>` (the space as the bus file names it). */
export function busDecisionSource(space: string, entryId: string): string {
  const s = space.trim().toUpperCase().replace(/[^A-Z0-9_-]/g, '_') || 'OP';
  return `bus:${s}#${entryId}`;
}

/** The bus coordinates a decision card already records (its `Bus:` line), in post order. */
export function busDecisionSources(body: string): string[] {
  const m = BUS_LINE.exec(body);
  return m ? m[1]!.split(',').map(s => s.trim()).filter(Boolean) : [];
}

function cardBody(entry: BusEntry, sources: readonly string[]): string {
  return `${entry.body.trim()}\n\nRefs: ${entry.refs.join(', ')}\nBus: ${sources.join(', ')}`;
}

/**
 * Persist an OP decision posted on any bus space as one durable card (same words ⊕ same refs = one card). Every post's
 * bus coordinates (`bus:<SPACE>#<id>`) are kept on the card's `Bus:` line, so a repeat in another space adds its source
 * instead of a second card. Runs before the bus append, under the bus lock; the returned undo puts the card back as it
 * was (removed when this post created it), so an append that fails leaves no unposted decision in memory.
 * Returns null when nothing was written (not an OP decision).
 */
export function saveBusDecision(stateRoot: string, space: string, entry: BusEntry): (() => void) | null {
  if (entry.from !== 'OP' || entry.type !== 'decision') return null;
  const identity = JSON.stringify([entry.body.trim(), [...entry.refs].sort()]);
  const digest = createHash('sha256').update(identity).digest('hex').slice(0, 20);
  const name = `bus-decision-${digest}`;
  const root = getAppliedGlobalTestRoot() ? memoryStoreBaseRoot() : join(stateRoot, 'elanous', 'memory');
  const dir = seatMemoryDir('OP', root);
  const existing = findSeatMemory(dir, name);
  const source = busDecisionSource(space, entry.id);
  const prior = existing ? busDecisionSources(existing.body) : [];
  if (prior.includes(source)) return null;
  const priorText = existing && existsSync(join(dir, existing.file)) ? readFileSync(join(dir, existing.file), 'utf8') : null;
  const result = saveSeatMemory({
    name,
    description: `Bus decision ${digest}`,
    type: 'project',
    body: cardBody(entry, [...prior, source]),
  }, dir, 'OP');
  if (!result.ok) throw new Error(`Could not persist bus decision: ${result.error}`);
  return () => {
    if (existing && priorText !== null) writeFileSync(join(dir, existing.file), priorText);
    else deleteSeatMemory(name, dir, 'OP');
  };
}
