// ELANOUS-BROWSER-PROFILES stage 0 — named browser boxes for agents, one per account.
// A profile = partition name (stage 1, built-in browser) + the Aside sub-profile it maps to now + the vault reference its
// sign-in uses (names only) + the Elan that owns it. The one browser contract (contract.ts) creates a profile on first use
// and reuses it after; this file keeps the book and the rules. Policy = graphs/policies/browser-profiles.yaml.
// Three faces: observe = book in <config dir>/browser-profiles/profiles.json · cards.jsonl · `[browser-profiles]` debug lines /
// judge = owner · name rules · max count · per-site sign-in state / repair & hand-off = one sign-in card per profile · site
// until a step there succeeds; a box that cannot be kept apart (stage 0: the built-in browser has one agent jar) is refused.

import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import policyPack from '../../graphs/policies/browser-profiles.yaml';
import { debug } from '../debug/log.js';

export interface ProfilesPolicy {
  partitionPrefix: string;
  namePattern: RegExp;
  maxProfiles: number;
  order: string[];
  asideProfileTemplate: string;
  vaultRefTemplate: string;
  card: { title: string; body: string };
  ledger: { dir: string; book: string; cards: string };
}

function text(v: unknown, at: string): string {
  if (typeof v !== 'string' || !v) throw new Error(`browser-profiles policy: ${at} must be text (graphs/policies/browser-profiles.yaml)`);
  return v;
}
function count(v: unknown, at: string): number {
  if (typeof v !== 'number' || !Number.isFinite(v) || v < 0) throw new Error(`browser-profiles policy: ${at} must be a number (graphs/policies/browser-profiles.yaml)`);
  return v;
}

export function parseProfilesPolicy(raw: unknown = policyPack): ProfilesPolicy {
  const p = raw as Record<string, any>;
  if (!Array.isArray(p.order) || p.order.length === 0) throw new Error('browser-profiles policy: order must be a non-empty list');
  return {
    partitionPrefix: text(p.partition_prefix, 'partition_prefix'),
    namePattern: new RegExp(text(p.name_pattern, 'name_pattern')),
    maxProfiles: count(p.max_profiles, 'max_profiles'),
    order: p.order.map(String),
    asideProfileTemplate: text(p.aside?.profile_template, 'aside.profile_template'),
    vaultRefTemplate: text(p.vault_ref_template, 'vault_ref_template'),
    card: { title: text(p.sign_in_card?.title, 'sign_in_card.title'), body: text(p.sign_in_card?.body, 'sign_in_card.body') },
    ledger: { dir: text(p.ledger?.dir, 'ledger.dir'), book: text(p.ledger?.book, 'ledger.book'), cards: text(p.ledger?.cards, 'ledger.cards') },
  };
}

export interface BrowserProfile {
  name: string;
  owner: string;
  /** Stage-1 partition of this box in the built-in browser. */
  partition: string;
  aside: { profile: string; account: string | null };
  createdAt: string;
  /** body → site → state. `signed-in` after a step there succeeded; `needs-sign-in` after a wall (card raised). */
  sites: Record<string, Record<string, 'signed-in' | 'needs-sign-in'>>;
}

export interface SignInCard { id: string; profile: string; body: string; host: string; title: string; text: string; at: string }

interface BookData { profiles: Record<string, BrowserProfile> }

export interface ProfileStore { read(): BookData | null; write(data: BookData): void; appendCard(card: SignInCard): void }

/** File store under <config dir>/<ledger.dir>/ (book = one JSON file, cards = JSONL). */
export function fileProfileStore(configDir: string, policy: ProfilesPolicy): ProfileStore {
  const dir = join(configDir, policy.ledger.dir);
  let writes = 0;
  const book = join(dir, policy.ledger.book);
  return {
    read() {
      if (!existsSync(book)) return null;
      // An unreadable book is an error, never an empty book: writing over it would lose every profile.
      let data: unknown;
      try { data = JSON.parse(readFileSync(book, 'utf8')); } catch (err) {
        throw new Error(`the browser profile book ${book} cannot be read (${err instanceof Error ? err.message : String(err)}); fix or move it, then retry`);
      }
      if (!data || typeof data !== 'object' || typeof (data as BookData).profiles !== 'object') throw new Error(`the browser profile book ${book} is not a profile book; fix or move it, then retry`);
      return data as BookData;
    },
    write(data) {
      mkdirSync(dir, { recursive: true });
      const tmp = `${book}.${process.pid}.${++writes}.tmp`;
      writeFileSync(tmp, JSON.stringify(data, null, 2));
      renameSync(tmp, book);
    },
    appendCard(card) {
      mkdirSync(dir, { recursive: true });
      appendFileSync(join(dir, policy.ledger.cards), `${JSON.stringify(card)}\n`);
    },
  };
}

export type ProfileRefusal = { ok: false; code: 'bad-name' | 'limit' | 'owned' | 'shared-box'; detail: string };

function fill(template: string, vars: Record<string, string>): string {
  return template.replace(/\{(\w+)\}/g, (_, k: string) => vars[k] ?? `{${k}}`);
}

// Own keys only: a profile, body or host may be any valid name — `constructor` or `toString` included — so lookups never
// read inherited Object properties.
function own<T>(rec: Record<string, T> | undefined, key: string): T | undefined {
  return rec && Object.hasOwn(rec, key) ? rec[key] : undefined;
}
function siteOf(p: BrowserProfile | undefined, body: string, host: string): 'signed-in' | 'needs-sign-in' | undefined {
  return p ? own(own(p.sites, body), host) : undefined;
}
function setSite(p: BrowserProfile, body: string, host: string, state: 'signed-in' | 'needs-sign-in'): void {
  let sites = own(p.sites, body);
  if (!sites) { sites = {}; Object.defineProperty(p.sites, body, { value: sites, enumerable: true, writable: true, configurable: true }); }
  Object.defineProperty(sites, host, { value: state, enumerable: true, writable: true, configurable: true });
}

export class ProfileBook {
  constructor(readonly policy: ProfilesPolicy, private readonly store: ProfileStore, private readonly now: () => number = Date.now) {}

  private load(): BookData { return this.store.read() ?? { profiles: {} }; }

  list(): BrowserProfile[] { return Object.values(this.load().profiles); }

  get(name: string): BrowserProfile | null { return own(this.load().profiles, name) ?? null; }

  /** Create on first use, reuse after. Another Elan's box is refused (owners do not share sign-ins). */
  ensure(req: { name: string; owner: string; asideProfile?: string; asideAccount?: string }): { ok: true; profile: BrowserProfile; created: boolean } | ProfileRefusal {
    const name = req.name.trim();
    if (!this.policy.namePattern.test(name)) return { ok: false, code: 'bad-name', detail: `profile name «${name}» must match ${this.policy.namePattern.source}` };
    const owner = req.owner.trim() || 'agent';
    const data = this.load();
    const found = own(data.profiles, name);
    if (found) {
      if (found.owner !== owner) return { ok: false, code: 'owned', detail: `profile ${name} belongs to ${found.owner}` };
      return { ok: true, profile: found, created: false };
    }
    if (Object.keys(data.profiles).length >= this.policy.maxProfiles) {
      return { ok: false, code: 'limit', detail: `this machine already has ${this.policy.maxProfiles} browser profiles (graphs/policies/browser-profiles.yaml max_profiles)` };
    }
    const aside = { profile: req.asideProfile?.trim() || fill(this.policy.asideProfileTemplate, { name }), account: req.asideAccount?.trim() || null };
    // One Aside sub-profile = one cookie jar: two profiles on it would share an account.
    const clash = Object.values(data.profiles).find((p) => p.aside.profile === aside.profile && p.aside.account === aside.account);
    if (clash) return { ok: false, code: 'shared-box', detail: `Aside sub-profile «${aside.profile}» already belongs to profile ${clash.name}; each profile needs its own` };
    const profile: BrowserProfile = {
      name,
      owner,
      partition: `${this.policy.partitionPrefix}${name}`,
      aside,
      createdAt: new Date(this.now()).toISOString(),
      sites: {},
    };
    Object.defineProperty(data.profiles, name, { value: profile, enumerable: true, writable: true, configurable: true });
    this.store.write(data);
    debug.log('browser-profiles', 'created', { name, owner });
    return { ok: true, profile, created: true };
  }

  vaultRef(name: string, host: string): string { return fill(this.policy.vaultRefTemplate, { name, host }); }

  /** Sign-in state of a box on a site ('' = not seen). */
  siteState(name: string, body: string, host: string): 'signed-in' | 'needs-sign-in' | '' {
    return siteOf(own(this.load().profiles, name), body, host) ?? '';
  }

  /** A step on host succeeded without a wall: the box is signed in there. */
  markSignedIn(name: string, body: string, host: string): void {
    const data = this.load();
    const p = own(data.profiles, name);
    if (!p || siteOf(p, body, host) === 'signed-in') return;
    setSite(p, body, host, 'signed-in');
    this.store.write(data);
  }

  /** A sign-in wall on host: one card until a step there succeeds (a second wall before that raises nothing new). */
  signInNeeded(name: string, body: string, host: string, bodyLabel: string): SignInCard | null {
    const data = this.load();
    const p = own(data.profiles, name);
    if (!p) return null;
    if (siteOf(p, body, host) === 'needs-sign-in') return null;
    const vars = { name, host, body: bodyLabel, box: p.aside.profile };
    const card: SignInCard = {
      id: `sign-in:${name}:${body}:${host}:${this.now()}`,
      profile: name, body, host,
      title: fill(this.policy.card.title, vars),
      text: fill(this.policy.card.body, vars),
      at: new Date(this.now()).toISOString(),
    };
    // The card first: if it cannot be written the site is not marked, so the next wall tries again.
    this.store.appendCard(card);
    setSite(p, body, host, 'needs-sign-in');
    this.store.write(data);
    debug.log('browser-profiles', 'sign-in-card', { name, body, host });
    return card;
  }
}

/** Host of a URL (lower-case) — '' when it is not an http(s) URL. */
export function hostOf(url: unknown): string {
  if (typeof url !== 'string') return '';
  try {
    const u = new URL(url);
    return u.protocol === 'http:' || u.protocol === 'https:' ? u.hostname.toLowerCase() : '';
  } catch { return ''; }
}
