// Small apps made in a chat: one page, a name and its versions, on the computer that runs Elanous. A page never holds a key: what needs
// one (an AI, a voice) is asked of this computer through a closed list (routes.ts).
import { createHash } from 'node:crypto';
import { acquireLockSync } from '../storage/file-lock.js';
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { debug } from '../debug/log.js';
import { instantAppSays, type InstantAppSays } from './says.js';
import { recordInstantAiCall, recordInstantSent } from './ai-usage.js';

export interface InstantAppVersion { readonly n: number; readonly at: string; readonly sha: string; readonly preview?: boolean; readonly base?: number }
export interface InstantApp { readonly slug: string; readonly title: string; readonly current: number; readonly previous?: number; readonly versions: readonly InstantAppVersion[]; readonly allowed?: readonly InstantAppAbility[] }
/** What an app asks the person for, once, the first time it uses it. The rest (words from an AI, a voice) needs no question. */
export const INSTANT_APP_ABILITIES = ['microphone'] as const;
export type InstantAppAbility = (typeof INSTANT_APP_ABILITIES)[number];
export type SaveResult = { readonly ok: true; readonly app: InstantApp; readonly added: boolean; /** The version that is this page. */ readonly version: number } | { readonly ok: false; readonly error: 'name' | 'page' | 'large' | 'capacity' };

const SLUG = /^[a-z0-9][a-z0-9-]{0,47}$/u;
export const isInstantSlug = (slug: string): boolean => SLUG.test(slug);

export function createInstantAppStore(root: string, limits: { readonly pageBytes: number; readonly versions: number }, now: () => Date = () => new Date()) {
  const dir = (slug: string) => join(root, slug);
  const pageFile = (slug: string, n: number) => join(dir(slug), `v${n}.html`);
  const write = (path: string, text: string) => { writeFileSync(`${path}.tmp`, text, { mode: 0o600 }); renameSync(`${path}.tmp`, path); };

  function read(slug: string): InstantApp | null {
    if (!isInstantSlug(slug) || !existsSync(join(dir(slug), 'app.json'))) return null;
    try { return JSON.parse(readFileSync(join(dir(slug), 'app.json'), 'utf8')) as InstantApp; } catch (error) {
      debug.log('instant-apps', 'app.unreadable', { slug, error: String(error) }, { level: 'warn' });
      return null;
    }
  }
  /** Read once per page: a list is asked for every few seconds. */
  const said = new Map<string, InstantAppSays>();
  function says(app: InstantApp): InstantAppSays {
    const version = app.versions.find(one => one.n === app.current);
    const key = `${app.slug}:${version?.sha}:${app.allowed?.join()}`;
    let have = said.get(key);
    if (!have) {
      const file = pageFile(app.slug, app.current);
      have = instantAppSays(existsSync(file) ? readFileSync(file, 'utf8') : '', app.slug, app.allowed?.includes('microphone') === true);
      said.set(key, have);
    }
    return have;
  }
  function keep(app: InstantApp): InstantApp { write(join(dir(app.slug), 'app.json'), JSON.stringify(app)); return app; }
  function locked<T>(fn: () => T): T {
    mkdirSync(root, { recursive: true, mode: 0o700 });
    const release = acquireLockSync(join(root, '.store.lock'), { breakDeadHolder: true });
    try { return fn(); } finally { release(); }
  }

  return {
    root,
    list(): (InstantApp & InstantAppSays)[] {
      if (!existsSync(root)) return [];
      return readdirSync(root).map(read).filter((app): app is InstantApp => app !== null)
        .sort((a, b) => (b.versions.at(-1)?.at ?? '').localeCompare(a.versions.at(-1)?.at ?? ''))
        .map(app => ({ ...app, ...says(app) }));
    },
    read,
    recordAiCall(slug: string): void {
      if (!isInstantSlug(slug)) throw new Error('invalid instant app slug');
      recordInstantAiCall(root, slug);
    },
    recordSent(slug: string, bytes: number): void {
      if (!isInstantSlug(slug)) throw new Error('invalid instant app slug');
      recordInstantSent(root, slug, bytes);
    },
    page(slug: string, n?: number): string | null {
      const app = read(slug);
      const version = app?.versions.find(one => one.n === (n ?? app.current));
      return version && existsSync(pageFile(slug, version.n)) ? readFileSync(pageFile(slug, version.n), 'utf8') : null;
    },
    /** The same page again (a chat opened later) changes nothing: an old answer never takes the place of a newer version. */
    save(slug: string, title: string, html: string): SaveResult {
      return locked<SaveResult>(() => {
      if (!isInstantSlug(slug)) return { ok: false, error: 'name' };
      if (!/<\/html\s*>\s*$/iu.test(html)) return { ok: false, error: 'page' };
      if (Buffer.byteLength(html) > limits.pageBytes) return { ok: false, error: 'large' };
      const sha = createHash('sha256').update(html).digest('hex');
      const had = read(slug);
      const same = had?.versions.find(one => one.sha === sha);
      if (had && same) return { ok: true, app: had, added: false, version: same.n };
      const n = (had?.versions.at(-1)?.n ?? 0) + 1;
      mkdirSync(dir(slug), { recursive: true, mode: 0o700 });
      write(pageFile(slug, n), html);
      const versions = [...(had?.versions ?? []), { n, at: now().toISOString(), sha }].slice(-limits.versions);
      for (const old of had?.versions ?? []) {
        if (!versions.some(v => v.n === old.n)) for (const size of ['wide', 'phone']) rmSync(join(dir(slug), `v${old.n}.${size}.png`), { force: true });
      }
      return { ok: true, added: true, version: n, app: keep({ ...(had ?? {}), slug, title: title.replace(/\s+/gu, ' ').trim().slice(0, 60) || had?.title || slug, current: n, ...(had ? { previous: had.current } : {}), versions }) };
      });
    },
    /** Add a preview without changing the version served to existing users. */
    preview(slug: string, html: string, expectedCurrent?: number): SaveResult {
      return locked<SaveResult>(() => {
      if (!isInstantSlug(slug)) return { ok: false, error: 'name' };
      if (!/<\/html\s*>\s*$/iu.test(html)) return { ok: false, error: 'page' };
      if (Buffer.byteLength(html) > limits.pageBytes) return { ok: false, error: 'large' };
      const had = read(slug);
      if (!had || limits.versions < 2 || (expectedCurrent !== undefined && had.current !== expectedCurrent)) return { ok: false, error: 'name' };
      const sha = createHash('sha256').update(html).digest('hex');
      const same = had.versions.find(one => one.sha === sha);
      if (same) return { ok: true, app: had, added: false, version: same.n };
      const n = Math.max(...had.versions.map(one => one.n)) + 1;
      if (had.versions.length >= limits.versions) return { ok: false, error: 'capacity' };
      const versions = [...had.versions, { n, at: now().toISOString(), sha, preview: true, base: had.current }];
      write(pageFile(slug, n), html);
      return { ok: true, added: true, version: n, app: keep({ ...had, versions }) };
      });
    },
    /** Atomically publish only an intact preview based on the live version the owner saw. */
    publishPreview(slug: string, n: number, expectedCurrent: number, expectedSha: string): InstantApp | null {
      return locked(() => {
        const app = read(slug);
        const version = app?.versions.find(one => one.n === n && one.preview === true);
        if (!app || !version || version.base !== expectedCurrent || version.sha !== expectedSha || !/^[a-f0-9]{64}$/.test(expectedSha)) return null;
        const html = this.page(slug, n);
        if (!html || !/<\/html\s*>\s*$/iu.test(html) || Buffer.byteLength(html) > limits.pageBytes
          || createHash('sha256').update(html).digest('hex') !== expectedSha) return null;
        if (app.current === n) return app;
        if (app.current !== expectedCurrent) return null;
        return keep({ ...app, previous: app.current, current: n });
      });
    },
    rollback(slug: string, current: number, previous: number): InstantApp | null {
      return locked(() => {
        const app = read(slug);
        if (!app || app.current !== current || app.previous !== previous || !app.versions.some(version => version.n === previous) || !this.page(slug, previous)) return null;
        return keep({ ...app, current: previous, previous: current });
      });
    },
    use(slug: string, n: number): InstantApp | null {
      return locked(() => {
      const app = read(slug);
      if (!app?.versions.some(one => one.n === n) || !existsSync(pageFile(slug, n))) return null;
      return app.current === n ? app : keep({ ...app, previous: app.current, current: n });
      });
    },
    allow(slug: string, ability: string, on: boolean): InstantApp | null {
      return locked(() => {
      const app = read(slug);
      const known = INSTANT_APP_ABILITIES.find(one => one === ability);
      return app && known ? keep({ ...app, allowed: [...(app.allowed ?? []).filter(one => one !== known), ...(on ? [known] : [])] }) : null;
      });
    },
    /** Out of the list, not off the disk: its folder moves to `.put-away` with the time in its name. */
    putAway(slug: string): boolean {
      return locked(() => {
      if (!read(slug)) return false;
      mkdirSync(join(root, '.put-away'), { recursive: true, mode: 0o700 });
      renameSync(dir(slug), join(root, '.put-away', `${slug}-${now().getTime()}`));
      return true;
      });
    },
  };
}
export type InstantAppStore = ReturnType<typeof createInstantAppStore>;
