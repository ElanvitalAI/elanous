import { Database } from 'bun:sqlite';
import { randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { readQuicklinksFile, validateQuicklinks, type Quicklink } from './links-file.js';
import { writeBrowserJson } from './json-file.js';
import { withoutSecrets } from '../share/shared-thing.js';

export class InvalidQuicklink extends Error {}
const blanks = /\{([^{}]+)\}/gu;

/** Keep the JSON as the single data store. SQLite holds only an OS-released cross-process lock. */
export class QuickLinks {
  private path: string;
  constructor(private configDir: string) { this.path = join(configDir, 'desktop', 'quicklinks.json'); }
  list(): Quicklink[] { return readQuicklinksFile(this.path); }
  private update(change: (links: Quicklink[]) => Quicklink[]): void {
    mkdirSync(join(this.configDir, 'desktop'), { recursive: true, mode: 0o700 });
    const db = new Database(join(this.configDir, 'desktop', 'quicklinks-lock.sqlite'), { create: true });
    try {
      db.exec('PRAGMA busy_timeout = 5000'); // not-policy: bounded cross-process lock wait in milliseconds
      db.transaction(() => {
        const next = change(this.list());
        validateQuicklinks(next);
        writeBrowserJson(this.path, next);
      }).immediate();
    } finally { db.close(); }
  }
  save(keyword: unknown, title: unknown, url: unknown): { removed: number } {
    const candidate = { keyword, title, url };
    try { validateQuicklinks([candidate]); } catch { throw new InvalidQuicklink(); }
    // Mask blanks through URL parsing so withoutSecrets cannot percent-encode them.
    const replacements = new Map<string, string>();
    const masked = (url as string).replace(blanks, token => { const key = `blank${randomUUID().replaceAll('-', '')}end`; replacements.set(key, token); return key; });
    const cleaned = withoutSecrets(masked);
    if (!cleaned) throw new InvalidQuicklink();
    let clean = cleaned.url;
    for (const [key, token] of replacements) clean = clean.replaceAll(key, token);
    const link = { keyword: keyword as string, title: title as string, url: clean };
    try { validateQuicklinks([link]); } catch { throw new InvalidQuicklink(); }
    this.update(links => [...links.filter(row => row.keyword.toLowerCase() !== link.keyword.toLowerCase()), link]);
    return { removed: cleaned.removed };
  }
  delete(keyword: string): void {
    this.update(links => links.filter(row => row.keyword.toLowerCase() !== keyword.toLowerCase()));
  }
  fill(keyword: string, values: Record<string, string>): { url: string; needs: string[] } | null {
    const link = this.list().find(row => row.keyword.toLowerCase() === keyword.toLowerCase());
    if (!link) return null;
    const needs: string[] = [];
    let url: string;
    try {
      url = link.url.replace(blanks, (token, name: string) => {
        if (!Object.hasOwn(values, name)) { if (!needs.includes(name)) needs.push(name); return token; }
        return encodeURIComponent(values[name]!);
      });
    } catch { throw new InvalidQuicklink(); }
    return { url, needs };
  }
}
