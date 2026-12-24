// KIT mail-route · system senders — the machine addresses of the federation's loop units and graph doors, DERIVED from
// their declarations (BLOCK-AUTO-ANSWER ① · 대표 11-29 20:3x «그것을 왜 eln OP 스스로 못 하나»).
//
// S: in 2 h OP got 225 BLOCK-CLOCK notices and 12–13 each from JUDGE-BUTLER · HAND-STEWARD · ORCHESTRATOR · LAND-GRAPH —
//    every one framed «unknown-sender · trusted:false» (src/msg/seat-mail-trust.ts): the trust rule knew seats only.
// C: a loop agent or a graph door is a declared unit of the federation, not an outsider; a hardcoded name list rots the
//    moment a new loop is added (fed-analyst.yaml agent_senders already lags).
// A: the set is read from where the units declare themselves — no names in this file or in the policy:
//      cards = every YAML under the card dirs (graphs/loop-agents · graphs/triggers · graphs/steward): `identity.address`
//              ⊕ `identity.voices` ⊕ a top-level `address` ⊕ a graph's `loop.voice` (the machine address its mail speaks as
//              — land-graph.yaml LAND-GRAPH · steward/space.yaml ORCHESTRATOR) ⊕ a demoted graph body's `body.address` ⊕
//              `body.aliases` (AUD-SUP-REPRESENTATIVE · 대표 11-30 10:3x: the question retro found SUPERVISOR-AUDITOR → COS decision
//              requests 11/11 unanswered — its body.address was never read here, so machine requests read as a person's question;
//              the same gap held FED-ANALYST · AUTOPSY · MACROPHAGE · RUN-SUPERVISOR · SILENCE-WATCH · WATCHERS-CHECK)
//      doors = every YAML under the door dirs (graphs/policies · src/fed-state): each scalar `sender:` key at any depth
//              (work-pull.yaml block.clock.sender = BLOCK-CLOCK · waiting-missing.yaml sender = FED-SNAPSHOT)
//    The dirs and the cache window come from steward-mail.yaml `systemSenders`. An unreadable file declares nothing (fail closed).
// 세 얼굴: 관측 = `eln msg steward-shadow` report `systemSenders` count ⊕ the `seat-mail.frame {reason: system-sender}` log ·
// 판단 근거 = the declarations above · 수복과 인계 = a missing address → that sender stays untrusted (the old frame), nothing breaks.
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { graphDocument } from '../../graph-v2/graph-document.js';
import { oldAddressesOf, readMailAddressBook, type MailAddressBook } from '../mail-door/addresses.js';

const ADDRESS = /^[A-Z][A-Z0-9_-]{1,63}$/u;
export const PACKAGE_ROOT = resolve(import.meta.dir, '../../..');

export interface SystemSenderSources { readonly cards: readonly string[]; readonly doors: readonly string[] }

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const addr = (v: unknown): string | null => {
  if (typeof v !== 'string') return null;
  const s = v.trim().toUpperCase();
  return ADDRESS.test(s) ? s : null;
};

function yamlFiles(dir: string, depth = 2): string[] {
  if (!existsSync(dir)) return [];
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    let st; try { st = statSync(p); } catch { continue; }
    if (st.isDirectory()) { if (depth > 0) out.push(...yamlFiles(p, depth - 1)); }
    else if (/\.ya?ml$/u.test(name)) out.push(p);
  }
  return out;
}

function readYaml(path: string): unknown { try { return parseYaml(readFileSync(path, 'utf8')) as unknown; } catch { return null; } }

/** Addresses a loop card declares: identity.address ⊕ identity.voices[] ⊕ a top-level address ⊕ loop.voice ⊕ a graph body's
 *  body.address ⊕ body.aliases[] (the demoted bodies' machine voice and its old address). Pure. */
export function cardAddresses(doc: unknown): string[] {
  if (!isObj(doc)) return [];
  const out: string[] = [];
  const push = (v: unknown) => { const a = addr(v); if (a) out.push(a); };
  if (isObj(doc.identity)) {
    push(doc.identity.address);
    if (Array.isArray(doc.identity.voices)) for (const v of doc.identity.voices) push(v);
  }
  push(doc.address);
  if (isObj(doc.loop)) push(doc.loop.voice);
  if (isObj(doc.body)) {
    push(doc.body.address);
    if (Array.isArray(doc.body.aliases)) for (const v of doc.body.aliases) push(v);
  }
  return out;
}

/** Every scalar `sender:` a door policy declares (any depth). Pure. */
export function doorSenders(doc: unknown, depth = 6): string[] {
  if (depth < 0) return [];
  if (Array.isArray(doc)) return doc.flatMap((v) => doorSenders(v, depth - 1));
  if (!isObj(doc)) return [];
  const out: string[] = [];
  for (const [k, v] of Object.entries(doc)) {
    if (k === 'sender') { const a = addr(v); if (a) out.push(a); }
    else if (v && typeof v === 'object') out.push(...doorSenders(v, depth - 1));
  }
  return out;
}

/** The derived set over `sources` (dirs relative to `root`). */
export function deriveSystemSenders(sources: SystemSenderSources, root: string = PACKAGE_ROOT): ReadonlySet<string> {
  const out = new Set<string>();
  for (const d of sources.cards) for (const f of yamlFiles(join(root, d))) for (const a of cardAddresses(readYaml(f))) out.add(a);
  for (const d of sources.doors) for (const f of yamlFiles(join(root, d))) for (const a of doorSenders(readYaml(f))) out.add(a);
  // DSP-RENAME: a declared unit's OLD addresses (kit/mail-door addresses.yaml forward rows — the one alias table) stay system
  // senders, so its old ledger rows keep reading as machine mail (no agent.yaml carries the old name)
  const book = readMailAddressBook();
  for (const a of [...out]) for (const old of oldAddressesOf(a, book)) out.add(old);
  return out;
}

// The coordinator lane needs immediate card changes without enumerating the card tree for every mail.
// Track directories as well as files: directory metadata catches additions, removals and renames.
let loopCardCache: { root: string; stamps: Map<string, string>; cardSet: ReadonlySet<string>; book: MailAddressBook; set: ReadonlySet<string> } | null = null;
const stamp = (path: string): string => {
  const s = statSync(path, { bigint: true });
  return `${s.dev}:${s.ino}:${s.mode}:${s.size}:${s.mtimeNs}:${s.ctimeNs}`;
};
const withAliases = (cardSet: ReadonlySet<string>, book: MailAddressBook): ReadonlySet<string> => {
  const set = new Set(cardSet);
  for (const a of cardSet) for (const old of oldAddressesOf(a, book)) set.add(old);
  return set;
};

export function liveLoopCardSenders(root: string = PACKAGE_ROOT): ReadonlySet<string> {
  const dir = join(root, 'graphs/loop-agents');
  try {
    if (loopCardCache?.root === root && [...loopCardCache.stamps].every(([path, previous]) => stamp(path) === previous)) {
      const book = readMailAddressBook();
      if (book === loopCardCache.book) return loopCardCache.set;
      const set = withAliases(loopCardCache.cardSet, book);
      loopCardCache = { ...loopCardCache, book, set };
      return set;
    }
  } catch { /* an entry disappeared or became unreadable; rebuild rather than use stale senders */ }
  const stamps = new Map<string, string>();
  const cardSet = new Set<string>();
  let complete = true;
  try {
    const visit = (path: string, depth: number): void => {
      let entries: string[];
      try {
        stamps.set(path, stamp(path));
        entries = readdirSync(path);
      } catch {
        complete = false;
        return;
      }
      for (const name of entries) {
        const child = join(path, name);
        let isDir = false;
        try { isDir = statSync(child).isDirectory(); } catch { complete = false; continue; }
        if (isDir) { if (depth > 0) visit(child, depth - 1); }
        else if (/\.ya?ml$/u.test(name)) {
          try {
            const fileStamp = stamp(child);
            const content = readFileSync(child, 'utf8');
            stamps.set(child, fileStamp);
            let doc: unknown;
            try { doc = graphDocument(content, child); } catch { doc = null; }
            for (const a of cardAddresses(doc)) cardSet.add(a);
          } catch {
            complete = false;
          }
        }
      }
    };
    visit(dir, 2);
    const book = readMailAddressBook();
    const set = withAliases(cardSet, book);
    // Do not cache a partial snapshot when a file or directory cannot be read.
    loopCardCache = complete ? { root, stamps, cardSet, book, set } : null;
    return set;
  } catch {
    loopCardCache = null;
    return new Set();
  }
}

let cache: { key: string; at: number; set: ReadonlySet<string> } | null = null;

/** The live set (sources from steward-mail.yaml `systemSenders` · cached `cacheSeconds`). Never throws: failure = empty set. */
export function liveSystemSenders(now = Date.now()): ReadonlySet<string> {
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { readStewardMailPolicy } = require('./steward-mail.js') as typeof import('./steward-mail.js');
    const sources = readStewardMailPolicy().systemSenders;
    const key = `${sources.cards.join(',')}|${sources.doors.join(',')}`;
    if (cache && cache.key === key && now - cache.at < sources.cacheMs) return cache.set;
    const set = deriveSystemSenders(sources);
    cache = { key, at: now, set };
    return set;
  } catch { return new Set(); }
}
