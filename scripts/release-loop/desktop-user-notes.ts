import { randomUUID } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { lte, rcompare, valid } from 'semver';
import type { FeedPolicy, PublishPlan } from './desktop-feed-publish.js';

type Entry = { version: string; date: string };
export type LiveNotes = { versions: Entry[]; generation: string } | { error: string };
const internal = /#\d+|\b[A-Z][A-Z0-9]*(?:-[A-Z][A-Z0-9]*)+\b|\b[0-9a-f]{7,40}\b/;
const privateHost = /\.internal\b|tailnet|\bts\.net\b/i;
const record = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value);

function isEntry(value: unknown): boolean {
  if (!record(value) || typeof value.version !== 'string' || !valid(value.version) ||
      internal.test(value.version) || privateHost.test(value.version) || typeof value.date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value.date)) return false;
  const time = Date.parse(value.date);
  return Number.isFinite(time) && new Date(time).toISOString().startsWith(value.date);
}

export function validateUserNotes(json: unknown) {
  const errors: string[] = [];
  if (!record(json)) return { ok: false, errors: ['Expected a notes object'] };
  const keys = ['v', 'version', 'date', 'critical', 'summary', 'highlights', 'items'];
  if (Object.keys(json).some(key => !keys.includes(key))) errors.push('Unexpected notes field');
  if (json.v !== 1 || !isEntry(json)) errors.push('Expected v=1, a release version and a valid YYYY-MM-DD date');
  if ('critical' in json && typeof json.critical !== 'boolean') errors.push('Expected boolean critical');
  function line(value: unknown, path: string, limit: number) {
    if (!record(value) || Object.keys(value).some(k => k !== 'en' && k !== 'ko')) {
      errors.push(path + ' must contain only en and ko');
      return;
    }
    for (const lang of ['en', 'ko']) {
      const text = value[lang];
      if (typeof text !== 'string' || !text.trim() || [...text].length > limit)
        errors.push(`${path}.${lang} must contain 1–${limit} characters`);
      else if (internal.test(text) || privateHost.test(text)) errors.push(`${path}.${lang} contains an internal reference`);
    }
  }
  line(json.summary, 'summary', 200);
  for (const [key, min, max] of [['highlights', 1, 5], ['items', 0, 30]] as const) {
    const lines = json[key];
    if (!Array.isArray(lines) || lines.length < min || lines.length > max)
      errors.push(`${key} must contain ${min}–${max} lines`);
    else lines.forEach((value, i) => line(value, `${key}[${i}]`, 160));
  }
  return { ok: !errors.length, errors };
}

export function parseNotesIndex(json: unknown, generation: string | null): LiveNotes {
  if (!generation || !/^\d+$/.test(generation)) return { error: 'The CDN notes index has no GCS generation' };
  if (!record(json) || json.v !== 1 || !Array.isArray(json.versions) || !json.versions.every(isEntry))
    return { error: 'Invalid live notes index' };
  return { versions: json.versions, generation };
}

// Replace the directory entry without following a pre-existing destination symlink.
export function writeStagedJson(file: string, data: unknown) {
  const temp = file + '.' + randomUUID();
  try {
    writeFileSync(temp, JSON.stringify(data) + '\n', { flag: 'wx' });
    renameSync(temp, file);
  } finally {
    rmSync(temp, { force: true });
  }
}

export const checkoutNotes = join(import.meta.dir, '../../docs/desktop-notes');

// The detached build tree is removed before the release graph publishes.
export function preserveBuildNotes(tree: string, stagedDir: string) {
  const source = join(tree, 'docs/desktop-notes');
  try {
    if (existsSync(source)) {
      if (!lstatSync(source).isDirectory()) throw new Error();
      renameSync(source, join(stagedDir, 'desktop-notes'));
    }
  } catch {
    return ['Cannot preserve desktop notes from build checkout'];
  }
  return [];
}

export function planUserNotes(root: string, policy: FeedPolicy, versions: Set<string>, live: LiveNotes, repo: string) {
  const uploads: PublishPlan['uploads'] = [];
  const errors: string[] = [];
  const notes = policy.notes;
  const folder = join(root, notes.publish_staged_dir);
  const cacheControl = policy.cache_control.metadata;
  const entries = new Map<string, Entry>();
  const limit = Math.max(1, Math.min(50, Math.trunc(notes.publish_index_limit) || 50));
  const latest = [...versions].sort(rcompare)[0];
  const indexed = new Set('versions' in live ? live.versions.map(entry => entry.version) : []);
  const candidates = new Set(versions);
  try {
    if (latest && existsSync(repo)) {
      if (!lstatSync(repo).isDirectory()) throw new Error();
      for (const name of readdirSync(repo)) {
        if (!name.endsWith('.json')) continue;
        const version = name.slice(0, -5);
        if (valid(version) && lte(version, latest) && !indexed.has(version)) candidates.add(version);
      }
    }
  } catch {
    errors.push('Cannot list repository notes');
  }
  for (const version of [...candidates].sort(rcompare)) {
    if (uploads.length >= limit) break;
    const file = join(folder, version + '.json');
    const staged = existsSync(file);
    if (!staged && indexed.has(version)) continue;
    const source = staged ? file : join(repo, version + '.json');
    if (!existsSync(source)) continue;
    try {
      if (!lstatSync(staged ? folder : repo).isDirectory() || !lstatSync(source).isFile()) throw new Error();
      const json = JSON.parse(readFileSync(source, 'utf8'));
      const result = validateUserNotes(json);
      if (!result.ok || json.version !== version) {
        errors.push(version + ' skipped: ' + (result.errors.join(', ') || 'version mismatch'));
        continue;
      }
      if (!staged) {
        mkdirSync(folder, { recursive: true });
        if (!lstatSync(folder).isDirectory()) throw new Error();
        writeStagedJson(file, json);
      }
      entries.set(version, { version, date: json.date });
      const object = policy.feed_prefix + notes.publish_version_path.replace('{version}', version);
      uploads.push({ file, object, cacheControl, notes: true });
    } catch {
      errors.push(version + ' skipped: unreadable notes JSON');
    }
  }
  // UPDATE-GUIDE — 0.4.22 and 0.4.24 went out without one, and the dialog of the app before them had no line of ours under its title.
  if (latest && !entries.has(latest) && !indexed.has(latest) && !errors.some(line => line.startsWith(latest + ' ')))
    errors.push(`${latest} has no update text (docs/desktop-notes/${latest}.json): the update dialog of earlier releases stays without it`);
  if (uploads.length && 'error' in live) {
    errors.push(live.error);
    uploads.length = 0;
  } else if (uploads.length && 'versions' in live) {
    for (const { version, date } of live.versions) {
      if (!entries.has(version)) entries.set(version, { version, date });
    }
    const versions = [...entries.values()].sort((a, b) =>
      rcompare(a.version, b.version)).slice(0, limit);
    const file = join(folder, 'index.json');
    try {
      writeStagedJson(file, { v: 1, versions });
      uploads.push({ file, object: policy.feed_prefix + notes.publish_index_path, cacheControl,
        notes: true, generation: live.generation });
    } catch {
      errors.push('Cannot stage notes index');
      uploads.length = 0;
    }
  }
  return { uploads, errors };
}
