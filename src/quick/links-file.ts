import { lstatSync } from 'node:fs';
import { readBrowserJson } from './json-file.js';

export interface Quicklink { keyword: string; title: string; url: string }

/** Validate desktop records and their template authority before substitution. */
export function validateQuicklinks(raw: unknown): asserts raw is Quicklink[] {
  if (!Array.isArray(raw)) throw new Error('Invalid quicklinks configuration');
  const seen = new Set<string>();
  for (const link of raw) {
    if (!link || typeof link.keyword !== 'string' || !link.keyword || /\s/.test(link.keyword) || typeof link.title !== 'string' || !link.title || typeof link.url !== 'string') throw new Error('Invalid quicklink');
    const key = link.keyword.toLowerCase();
    if (seen.has(key)) throw new Error('Duplicate quicklink keyword');
    seen.add(key);
    // Placeholders can only appear after the authority: values must never alter host or scheme.
    if (!/^https?:\/\//i.test(link.url) || /^https?:\/\/[^/?#]*[{}]/i.test(link.url)) throw new Error('Invalid quicklink URL');
    let url: URL;
    try { url = new URL(link.url.replace(/\{[^{}]+\}/gu, 'example')); } catch { throw new Error('Invalid quicklink URL'); }
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) throw new Error('Invalid quicklink URL');
  }
}

/** A missing file is an empty collection; a corrupt or inaccessible one is not. */
export function readQuicklinksFile(path: string): Quicklink[] {
  let raw: unknown;
  try { raw = readBrowserJson(path); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      // A dangling symlink is an existing, unreadable configuration, not an empty store.
      try { lstatSync(path); } catch (statError) {
        if ((statError as NodeJS.ErrnoException).code === 'ENOENT') return [];
        throw statError;
      }
    }
    throw error;
  }
  validateQuicklinks(raw);
  return raw;
}
