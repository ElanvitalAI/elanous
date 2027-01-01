import { readdirSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { parse } from 'yaml';

export interface PhoneDoorReference { route: string; file: string }
export interface PhoneMarker { door: string; word: string; allowedFiles?: readonly string[] }
export interface PhoneWordFound { door: string; file: string }

/** Search a trial home only. Exceptions belong to individual accepted markers and exact files. */
export function findPhoneWords(trialHome: string, markers: readonly PhoneMarker[]): PhoneWordFound[] {
  if (!markers.length || markers.some(marker => !marker.word)) throw new Error('phone markers must not be empty');
  const root = realpathSync(trialHome), found: PhoneWordFound[] = [];
  const walk = (dir: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const path = join(dir, entry.name), file = relative(root, path);
      if (entry.isSymbolicLink()) throw new Error(`trial home symlink not allowed: ${file}`);
      if (entry.isDirectory()) { walk(path); continue; }
      if (!entry.isFile()) throw new Error(`trial home non-file not allowed: ${file}`);
      const bytes = readFileSync(path);
      for (const marker of markers) {
        const utf16le = Buffer.from(marker.word, 'utf16le');
        const utf16be = Buffer.from(utf16le).swap16();
        if (!marker.allowedFiles?.includes(file) && (file.includes(marker.word) || bytes.includes(Buffer.from(marker.word)) || bytes.includes(utf16le) || bytes.includes(utf16be))) {
          found.push({ door: marker.door, file });
        }
      }
    }
  };
  walk(root);
  return found;
}

/** Conservatively include route-looking text, including comments, rather than silently ignoring a new call.
 * Swift interpolations are a single path segment; query strings are not part of a route. */
export function phoneRouteReferences(source: string, file: string): PhoneDoorReference[] {
  const paths = source.matchAll(/\/v1\/(?:[a-zA-Z0-9_.-]+|\\\([^()\n]*\)|\/)+/g);
  return Array.from(paths, (match) => ({
    route: match[0].replace(/\\\([^()\n]*\)/g, ':value').replace(/\/+$/, '').replace(/\.$/, ''),
    file,
  }));
}

/** Read only checked-in phone source and the explicit inventory, never service state or logs. */
export function checkPhoneDoorInventory(repo: string): { routes: string[]; missing: PhoneDoorReference[] } {
  const policy = parse(readFileSync(join(repo, 'graphs/policies/phone-doors.yaml'), 'utf8')) as unknown;
  if (!policy || typeof policy !== 'object' || !('routes' in policy) || !Array.isArray(policy.routes) ||
      !policy.routes.length || policy.routes.some((route: unknown) => typeof route !== 'string' || !/^\/v1\/[a-zA-Z0-9_./:-]+$/.test(route))) {
    throw new Error('phone-doors.yaml: expected a nonempty routes list of /v1 paths');
  }
  const routes = policy.routes as string[];
  if (new Set(routes).size !== routes.length) throw new Error('phone-doors.yaml: duplicate route');
  const known = new Set(routes), missing: PhoneDoorReference[] = [];
  const root = join(repo, 'apps/ios');
  let files = 0;
  const realRoot = realpathSync(root);
  const walk = (dir: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const path = join(dir, entry.name);
      if (entry.isDirectory() && !/^(?:Tests|tests|ElanousiOSKitTests)$/.test(entry.name)) walk(path);
      else if ((entry.isFile() || entry.isSymbolicLink()) && entry.name.endsWith('.swift')) {
        if (entry.isSymbolicLink()) {
          const target = realpathSync(path);
          if (!target.startsWith(realRoot + sep) || !statSync(target).isFile()) throw new Error(`phone source symlink not allowed: ${relative(repo, path)}`);
        }
        files++;
        for (const reference of phoneRouteReferences(readFileSync(path, 'utf8'), relative(repo, path))) {
          if (!known.has(reference.route) && !missing.some((item) => item.route === reference.route && item.file === reference.file)) missing.push(reference);
        }
      }
    }
  };
  walk(root);
  if (!files) throw new Error('apps/ios: no Swift source files found');
  return { routes: [...routes], missing };
}
