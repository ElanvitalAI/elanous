// GUARDIAN-HOST-LEDGER-TAGS-NEXUS-2 — the tag-to-effect table: which effect a host tag allows.
// S: a host's tags said «gate» · «test-shard» · «hq» but which effect each tag permits lived as implied meaning in
//    consumers' heads — every consumer re-decided «does role:gate mean pregate?» and the answers drifted.
// C: one table, one source: a closed effect vocabulary (pregate · tsc · rail · burst · ssh) and, per tag, the effects
//    it allows. A tag absent from the table allows nothing, and a consumer that needs an effect must say so —
//    no code fallback, no second file.
// Q: how does a consumer ask «may this host run X» once, so a table edit moves every consumer at the same time?
// A: `loadHostTagEffects()` reads graphs/release/host-tag-effects.json — one file — validates it strictly
//    (an unknown effect or a malformed tag names itself in the error), caches per path, and returns the table.
// 세 얼굴: 관측 = `loadHostTagEffects()` returns the table (tags → allowed effects · effects → permitting tags) ·
//          판단 근거 = the JSON file ⊕ this loader's strict parse · 수복과 인계 = a bad table refuses to load
//          (the caller says so), adding an effect means editing the vocabulary once, and no consumer keeps a private list.
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

/** The closed effect vocabulary the table may name (extend the list in the table file when a new effect exists). */
export const HOST_TAG_EFFECTS = ['pregate', 'tsc', 'rail', 'burst', 'ssh'] as const;
export type HostTagEffect = typeof HOST_TAG_EFFECTS[number];

/** One parsed table row: the allowed effects per tag (sorted · unique) and the reverse index. */
export interface HostTagEffects {
  /** tag `<axis>:<value>` → the effects it allows (sorted · unique · non-empty). */
  readonly tags: Readonly<Record<string, readonly HostTagEffect[]>>;
  /** effect → the tags that permit it (sorted · unique). */
  readonly byEffect: Readonly<Record<HostTagEffect, readonly string[]>>;
}

export const hostTagEffectsPath = (repo = resolve(import.meta.dir, '../..')): string => join(repo, 'graphs', 'release', 'host-tag-effects.json');

const EFFECT_SET: ReadonlySet<string> = new Set(HOST_TAG_EFFECTS);
const TAG_RE = /^[a-z][a-z0-9-]*:[^\s]+$/u;

/**
 * Strict parse (throws naming the bad key): the file must declare a matching `effects` vocabulary, and every
 * tag row must be a well-formed `<axis>:<value>` with at least one known effect. Duplicates collapse silently.
 */
export function parseHostTagEffects(text: string): HostTagEffects {
  let doc: unknown;
  try { doc = JSON.parse(text); } catch (e) { throw new Error(`host-tag-effects: not valid JSON (${(e as Error).message})`); }
  if (!doc || typeof doc !== 'object' || Array.isArray(doc)) throw new Error('host-tag-effects: document must be a JSON object');
  const d = doc as Record<string, unknown>;

  const declared = d.effects;
  if (!Array.isArray(declared) || declared.length === 0 || !declared.every(x => typeof x === 'string')) {
    throw new Error(`host-tag-effects: "effects" must be a non-empty string list (${HOST_TAG_EFFECTS.join(' · ')})`);
  }
  const declaredSet = new Set(declared as string[]);
  if (declared.length !== declaredSet.size) throw new Error('host-tag-effects: "effects" contains duplicates');
  for (const e of HOST_TAG_EFFECTS) if (!declaredSet.has(e)) {
    throw new Error(`host-tag-effects: "effects" is missing «${e}» — the vocabulary must keep all known effects (${HOST_TAG_EFFECTS.join(' · ')})`);
  }
  for (const e of declaredSet) if (!EFFECT_SET.has(e)) {
    throw new Error(`host-tag-effects: "effects" names «${e}» which is not a known effect (${HOST_TAG_EFFECTS.join(' · ')}) — extend HOST_TAG_EFFECTS first`);
  }

  const rows = d.tags;
  if (!rows || typeof rows !== 'object' || Array.isArray(rows)) throw new Error('host-tag-effects: "tags" must be an object of tag → effect list');
  const tags: Record<string, HostTagEffect[]> = {};
  for (const [tag, value] of Object.entries(rows as Record<string, unknown>)) {
    if (!TAG_RE.test(tag)) throw new Error(`host-tag-effects: tag «${tag}» is not <axis>:<value>`);
    if (!Array.isArray(value) || value.length === 0 || !value.every(x => typeof x === 'string')) {
      throw new Error(`host-tag-effects: tags["${tag}"] must be a non-empty string list of effects`);
    }
    const allowed = [...new Set(value as string[])].sort() as HostTagEffect[];
    for (const e of allowed) if (!EFFECT_SET.has(e)) {
      throw new Error(`host-tag-effects: tags["${tag}"] names «${e}» which is not a known effect (${HOST_TAG_EFFECTS.join(' · ')})`);
    }
    tags[tag] = allowed;
  }

  const byEffect: Record<string, string[]> = {};
  for (const e of HOST_TAG_EFFECTS) byEffect[e] = [];
  for (const [tag, allowed] of Object.entries(tags)) for (const e of allowed) byEffect[e]!.push(tag);
  for (const e of HOST_TAG_EFFECTS) byEffect[e] = [...new Set(byEffect[e]!)].sort();
  return { tags, byEffect: byEffect as Record<HostTagEffect, readonly string[]> };
}

let cached: { path: string; table: HostTagEffects } | null = null;

/** The table (cached per path). Throws when the file is unreadable/invalid — the caller decides how to fail. */
export function loadHostTagEffects(path = hostTagEffectsPath()): HostTagEffects {
  if (cached && cached.path === path) return cached.table;
  const table = parseHostTagEffects(readFileSync(path, 'utf8'));
  cached = { path, table };
  return table;
}

/** Never throws: the table or null (a consumer that only warns falls back to refusing the effect, not to a code list). */
export function tryHostTagEffects(): HostTagEffects | null { try { return loadHostTagEffects(); } catch { return null; } }

export function resetHostTagEffectsCache(): void { cached = null; }

/** Pure: the effects one tag allows (the table's row, or nothing for an unknown tag — never a fallback). */
export function effectsOfTag(tag: string, table: HostTagEffects): readonly HostTagEffect[] {
  return table.tags[tag] ?? [];
}

/** Pure: may this host's tag set be used for one effect? (any of the host's tags permitting it is enough). */
export function allowsEffect(tags: readonly string[], effect: HostTagEffect, table: HostTagEffects): boolean {
  return tags.some(t => (table.tags[t] ?? []).includes(effect));
}
