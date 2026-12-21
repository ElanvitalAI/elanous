import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';

// Public addresses change independently of the installed card, trigger and memory directory.
function loadAliases() {
  const { actors } = parse(readFileSync(join(import.meta.dir, '../../graphs/policies/liaison-map.yaml'), 'utf8'));
  const aliases = new Map<string, string>();
  const coordinators = new Set<string>();
  for (const [id, actor] of Object.entries(actors as Record<string, { aliases?: string[]; space_coordinator?: boolean }>)) {
    if (actor.space_coordinator === true) coordinators.add(id);
    for (const alias of actor.aliases ?? []) {
      if (!/^[A-Z][A-Z0-9_-]*$/.test(alias) || Object.hasOwn(actors, alias) || aliases.has(alias))
        throw new Error(`Invalid or ambiguous organ alias ${alias}`);
      aliases.set(alias, id);
    }
  }
  const labels = new Map<string, string>();
  for (const [alias, id] of aliases) if (!coordinators.has(id) && !labels.has(id)) labels.set(id, alias);
  // LEAD-NAMES-CANONICAL: display name = the first «…-LEAD» name (an alias, or the main address itself) without «-LEAD».
  const leads = new Map<string, string>();
  // 대표 12-21 09:2x: `display` is the one display-name field · the «…-LEAD» derivation stays only as a fallback for a row without it
  for (const [id, actor] of Object.entries(actors as Record<string, { aliases?: string[]; display?: unknown }>)) {
    if (actor.display !== undefined) {
      if (typeof actor.display !== 'string' || !/^[A-Z][A-Z0-9-]*$/.test(actor.display) || actor.display.endsWith('-LEAD') || [...leads.values()].includes(actor.display))
        throw new Error(`Invalid or duplicate display name ${String(actor.display)} for ${id}`);
      leads.set(id, actor.display);
      continue;
    }
    const lead = [id, ...(actor.aliases ?? [])].find(n => n.endsWith('-LEAD'));
    if (lead) leads.set(id, lead.slice(0, -'-LEAD'.length));
  }
  const oldNames = new Map<string, string[]>();
  for (const [alias, id] of aliases) oldNames.set(id, [...(oldNames.get(id) ?? []), alias]);
  return { aliases, labels, leads, coordinators, oldNames };
}
let aliases: ReturnType<typeof loadAliases> | undefined;
const index = () => aliases ??= loadAliases();

// Ledger fields can also carry case-sensitive, non-seat identifiers.
export function resolveOrganAlias(value: string): string {
  return index().aliases.get(value.trim().toUpperCase()) ?? value;
}

export function organId(value: string): string {
  const id = value.trim().toUpperCase();
  return resolveOrganAlias(id);
}

export function organLabel(value: string): string {
  return index().labels.get(value.toUpperCase()) ?? value;
}

export function loopDirectoryId(value: string): string {
  // Installed workers retain their own memory even when their mail is handled by a merged lead.
  if (/^[a-z][a-z0-9-]*$/.test(value) && existsSync(join(import.meta.dir, '../../graphs/loop-agents', value, 'agent.yaml'))) return value;
  const id = organId(value);
  return index().labels.has(id) ? id.toLowerCase() : value;
}

/** The stage lead's display name (`TRAIN-MANAGER`, `LAND-LEAD`, `train-manager` → `LAND`) · undefined = not a stage lead. */
export function leadName(value: string): string | undefined {
  return index().leads.get(organId(value));
}

/** True when liaison-map marks the actor `space_coordinator: true` (the one coordinator of its els space). */
export function isSpaceCoordinator(value: string): boolean {
  return index().coordinators.has(organId(value));
}

/** The els tab title of a loop agent view: the lead name (else the address) · a space coordinator gets «⭐ ». */
export function elsLoopTabTitle(address: string): string {
  const name = leadName(address) ?? address;
  return isSpaceCoordinator(address) ? `⭐ ${name}` : name;
}

/** Names that used to title this actor's views (its main address and its aliases) — a tab still showing one is renamed in place. */
export function formerTitles(address: string): string[] {
  const id = organId(address);
  return [id, ...(index().oldNames.get(id) ?? [])];
}
