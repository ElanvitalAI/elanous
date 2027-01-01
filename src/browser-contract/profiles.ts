// ELANOUS-BROWSER-PROFILES — named browser boxes for agents, one per account.
// A profile = the built-in browser partition + the Aside sub-profile it can use after consent + the vault reference its
// sign-in uses (names only) + the Elan that owns it. The one browser contract (contract.ts) creates a profile on first use
// and reuses it after; this file keeps the book and the rules. Policy = graphs/policies/browser-profiles.yaml.
// Three faces: observe = book in <config dir>/browser-profiles/profiles.json · cards.jsonl · `[browser-profiles]` debug lines /
// judge = owner · name rules · max count · per-site sign-in state / repair & hand-off = one sign-in card per profile · site
// until a step there succeeds; a box that cannot be kept apart is refused.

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
  aside: { profile: string; account: string | null; allowed?: boolean; used?: boolean };
  createdAt: string;
  /** body → site → state. `signed-in` after a step there succeeded; `needs-sign-in` after a wall (card raised). */
  sites: Record<string, Record<string, 'signed-in' | 'needs-sign-in'>>;
  /** Remember the account selected for each host in this box. Older books may omit this field. */
  accounts?: Record<string, string>;
  signOutPending?: boolean;
}

export interface SignInCard { id: string; profile: string; body: string; host: string; title: string; text: string; at: string }

export function profileOwner(value: unknown): string {
  return typeof value === 'string' && value.trim() ? value.trim() : 'agent';
}

interface BookData { profiles: Record<string, BrowserProfile>; retired?: Record<string, true>; choices?: Record<string, string>; signOutPending?: Record<string, true> }

export function boxCandidatesForSite(profiles: readonly BrowserProfile[], owner: string, host: string, choices?: Record<string, string>): string[] {
  const resolvedOwner = profileOwner(owner);
  return profiles.filter((profile) => {
    if (profile.owner !== resolvedOwner) return false;
    const account = own(profile.accounts, host);
    return (
      own(own(profile.sites, 'desktop'), host) === 'signed-in' ||
      (typeof account === 'string' && account.length > 0) ||
      own(choices, `${resolvedOwner}\u0000${host}`) === profile.name
    );
  }).map((profile) => profile.name);
}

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

export type ProfileRefusal = { ok: false; code: 'bad-name' | 'limit' | 'owned' | 'shared-box' | 'retired'; detail: string };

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
    const name = req.name;
    if (!this.policy.namePattern.test(name)) return { ok: false, code: 'bad-name', detail: `profile name «${name}» must match ${this.policy.namePattern.source}` };
    const owner = profileOwner(req.owner);
    const data = this.load();
    if (data.retired && Object.hasOwn(data.retired, name)) return { ok: false, code: 'retired', detail: `browser box name «${name}» was retired and cannot be reused` };
    const found = own(data.profiles, name);
    if (found) {
      if (found.owner !== owner) return { ok: false, code: 'owned', detail: `profile ${name} belongs to ${found.owner}` };
      return { ok: true, profile: found, created: false };
    }
    if (Object.keys(data.profiles).length >= this.policy.maxProfiles) {
      const names = Object.keys(data.profiles).sort();
      return { ok: false, code: 'limit', detail: `this machine already has ${this.policy.maxProfiles} browser profiles (graphs/policies/browser-profiles.yaml max_profiles). Existing boxes: ${names.length ? names.join(', ') : '(none)'}` };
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
  /** Account last selected for this box on a host, or null when no choice exists. */
  accountOf(name: string, host: string): string | null {
    const p = own(this.load().profiles, name);
    const account = own(p?.accounts, host);
    return typeof account === 'string' && account ? account : null;
  }

  /** Persist the account selected for this box on a host. */
  setAccount(name: string, host: string, account: string): void {
    const data = this.load();
    const p = own(data.profiles, name);
    if (!p) return;
    if (!p.accounts) p.accounts = {};
    Object.defineProperty(p.accounts, host, { value: account, enumerable: true, writable: true, configurable: true });
    this.store.write(data);
  }

  boxForSite(owner: string, host: string): string | null {
    const resolvedOwner = profileOwner(owner);
    const data = this.load();
    const choice = own(data.choices, `${resolvedOwner}\u0000${host}`);
    return typeof choice === 'string' && own(data.profiles, choice)?.owner === resolvedOwner ? choice : null;
  }

  noBoxForSite(owner: string, host: string): boolean {
    const resolvedOwner = profileOwner(owner);
    const data = this.load();
    return own(data.choices, `${resolvedOwner}\u0000${host}`) === '';
  }

  setNoBoxForSite(owner: string, host: string): boolean {
    const resolvedOwner = profileOwner(owner);
    const data = this.load();
    if (!Object.values(data.profiles).some((profile) => profile.owner === resolvedOwner)) return false;
    data.choices ??= {};
    Object.defineProperty(data.choices, `${resolvedOwner}\u0000${host}`, { value: '', enumerable: true, writable: true, configurable: true });
    this.store.write(data);
    return true;
  }

  candidatesForSite(owner: string, host: string): string[] {
    const data = this.load();
    return boxCandidatesForSite(Object.values(data.profiles), owner, host, data.choices);
  }

  setBoxForSite(owner: string, host: string, name: string): boolean {
    const resolvedOwner = profileOwner(owner);
    const data = this.load();
    const profile = own(data.profiles, name);
    if (!profile || profile.owner !== resolvedOwner) return false;
    data.choices ??= {};
    Object.defineProperty(data.choices, `${resolvedOwner}\u0000${host}`, { value: name, enumerable: true, writable: true, configurable: true });
    this.store.write(data);
    return true;
  }

  /** Whether the person has allowed this box to run in Aside when Elanous cannot. */
  asideAllowed(name: string): boolean {
    const p = own(this.load().profiles, name);
    return p?.aside.allowed === true || p?.aside.used === true || Object.keys(own(p?.sites, 'aside') ?? {}).length > 0;
  }

  /** A legacy/stage-0 box that already has an Aside sign-in stays on Aside. */
  asideResident(name: string): boolean {
    const p = own(this.load().profiles, name);
    return p?.aside.used === true || Object.keys(own(p?.sites, 'aside') ?? {}).length > 0;
  }

  /** Record a successful Aside step for this box. */
  markAsideUsed(name: string): void {
    const data = this.load();
    const p = own(data.profiles, name);
    if (!p) return;
    p.aside.used = true;
    this.store.write(data);
  }

  markAsideAllowed(name: string): void {
    const data = this.load();
    const p = own(data.profiles, name);
    if (!p) return;
    p.aside.allowed = true;
    this.store.write(data);
  }

  rename(oldName: string, newName: string, owner: string): { ok: true; profile: BrowserProfile } | ProfileRefusal {
    if (!this.policy.namePattern.test(newName)) return { ok: false, code: 'bad-name', detail: `profile name «${newName}» must match ${this.policy.namePattern.source}` };
    const data = this.load();
    const current = own(data.profiles, oldName);
    if (!current) return { ok: false, code: 'bad-name', detail: `browser box «${oldName}» does not exist` };
    if (current.owner !== profileOwner(owner)) return { ok: false, code: 'owned', detail: `profile ${oldName} belongs to ${current.owner}` };
    if (own(data.profiles, newName) || (data.retired && Object.hasOwn(data.retired, newName))) return { ok: false, code: 'shared-box', detail: `browser box «${newName}» already exists or was retired` };
    const renamed = { ...current, name: newName };
    delete data.profiles[oldName];
    Object.defineProperty(data.profiles, newName, { value: renamed, enumerable: true, writable: true, configurable: true });
    if (data.choices) for (const [key, selected] of Object.entries(data.choices)) if (selected === oldName) data.choices[key] = newName;
    if (data.signOutPending?.[`${current.owner}\u0000${oldName}`]) {
      delete data.signOutPending[`${current.owner}\u0000${oldName}`];
      data.signOutPending[`${current.owner}\u0000${newName}`] = true;
    }
    data.retired ??= {};
    data.retired[oldName] = true;
    this.store.write(data);
    return { ok: true, profile: renamed };
  }

  signOut(name: string, owner: string): boolean {
    const data = this.load();
    const p = own(data.profiles, name);
    if (!p || p.owner !== profileOwner(owner)) return false;
    p.sites = {};
    if (data.choices) for (const [key, selected] of Object.entries(data.choices)) if (selected === name) delete data.choices[key];
    this.store.write(data);
    return true;
  }

  /** Remove a box after its partition has been signed out and cleared. */
  remove(name: string, owner: string): boolean {
    const data = this.load();
    const p = own(data.profiles, name);
    if (!p || p.owner !== profileOwner(owner)) return false;
    delete data.profiles[name];
    if (data.choices) for (const [key, selected] of Object.entries(data.choices)) if (selected === name) delete data.choices[key];
    const key = `${p.owner}\u0000${name}`;
    if (data.signOutPending) delete data.signOutPending[key];
    this.store.write(data);
    debug.log('browser-profiles', 'removed', { name, owner: p.owner });
    return true;
  }

  markSignOutPending(name: string, owner: string): boolean {
    const data = this.load();
    const p = own(data.profiles, name);
    if (!p || p.owner !== profileOwner(owner)) return false;
    data.signOutPending ??= {};
    data.signOutPending[`${p.owner}\u0000${name}`] = true;
    p.signOutPending = true;
    this.store.write(data);
    return true;
  }

  pendingSignOuts(): Array<{ name: string; owner: string }> {
    const data = this.load();
    const marked = Object.entries(data.profiles).filter(([, profile]) => profile.signOutPending === true).map(([name, profile]) => ({ name, owner: profile.owner }));
    const indexed = Object.keys(data.signOutPending ?? {}).flatMap((key) => {
      const [owner, name] = key.split('\u0000');
      return owner && name && own(data.profiles, name)?.owner === owner ? [{ name, owner }] : [];
    });
    return [...marked, ...indexed].filter((item, index, all) => all.findIndex(other => other.name === item.name && other.owner === item.owner) === index);
  }

  clearSignOutPending(name: string, owner: string): void {
    const data = this.load();
    const key = `${profileOwner(owner)}\u0000${name}`;
    const profile = own(data.profiles, name);
    if ((!data.signOutPending || !Object.hasOwn(data.signOutPending, key)) && profile?.signOutPending !== true) return;
    if (data.signOutPending) delete data.signOutPending[key];
    if (profile) delete profile.signOutPending;
    this.store.write(data);
  }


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
