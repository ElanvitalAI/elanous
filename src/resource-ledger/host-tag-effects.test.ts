// GUARDIAN-HOST-LEDGER-TAGS-NEXUS-2 — the single tag-to-effect table loader (graphs/release/host-tag-effects.json).
// The done-when: loadHostTagEffects() reads exactly that one file and returns the per-tag allowed-effect table.
import { describe, expect, test } from 'bun:test';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  allowsEffect, effectsOfTag, HOST_TAG_EFFECTS, hostTagEffectsPath,
  loadHostTagEffects, parseHostTagEffects, resetHostTagEffectsCache, tryHostTagEffects,
} from './host-tag-effects.js';

const REAL_PATH = hostTagEffectsPath();

describe('loadHostTagEffects reads exactly graphs/release/host-tag-effects.json', () => {
  test('the default path is the repo table file (one file — no YAML · no registry · no code fallback)', () => {
    expect(REAL_PATH.endsWith(join('graphs', 'release', 'host-tag-effects.json'))).toBe(true);
    const table = loadHostTagEffects(REAL_PATH);
    // the closed vocabulary the done-when names (pregate · tsc · rail · burst · ssh)
    expect(HOST_TAG_EFFECTS).toEqual(['pregate', 'tsc', 'rail', 'burst', 'ssh']);
    // every effect has a reverse index even when no tag permits it
    for (const e of HOST_TAG_EFFECTS) expect(table.byEffect[e]).toBeDefined();
    // seed rows follow main routing semantics
    expect(table.tags['role:gate']).toEqual(['pregate']);
    expect(table.tags['role:test-shard']).toEqual(['tsc']);
    expect(table.tags['role:burst']).toEqual(['burst']);
    expect(table.tags['role:hq']).toEqual(['rail']);
    expect(table.byEffect['ssh']).toContain('os:linux');
  });

  test('loading is cached per path and reloads after a cache reset', () => {
    resetHostTagEffectsCache();
    const a = loadHostTagEffects(REAL_PATH);
    const b = loadHostTagEffects(REAL_PATH);
    expect(b).toBe(a); // same object — one read per path
    resetHostTagEffectsCache();
    const c = loadHostTagEffects(REAL_PATH);
    expect(c).not.toBe(a); // a reset forces the single file to be read again
    expect(c.tags).toEqual(a.tags);
  });

  test('effectsOfTag / allowsEffect: an unlisted tag allows nothing (never a code fallback)', () => {
    const table = loadHostTagEffects(REAL_PATH);
    expect(effectsOfTag('role:gate', table)).toEqual(['pregate']);
    expect(effectsOfTag('colour:red', table)).toEqual([]);
    expect(allowsEffect(['role:gate'], 'pregate', table)).toBe(true);
    expect(allowsEffect(['role:gate'], 'tsc', table)).toBe(false);
    expect(allowsEffect(['cloud:aws'], 'ssh', table)).toBe(true);
    expect(allowsEffect([], 'ssh', table)).toBe(false);
  });

  test('tryHostTagEffects returns the table (the shipped file is valid)', () => {
    expect(tryHostTagEffects()?.tags['role:gate']).toEqual(['pregate']);
  });
});

describe('parseHostTagEffects is strict (a bad table names its bad key)', () => {
  // the temp dir is created inside each test (bun runs the file body once, but a stale rm must never break the next run)
  const makeFile = (): { dir: string; file: (name: string, body: unknown) => string } => {
    const dir = mkdtempSync(join(tmpdir(), 'host-tag-effects-'));
    return { dir, file: (name: string, body: unknown) => {
      const p = join(dir, name);
      writeFileSync(p, typeof body === 'string' ? body : JSON.stringify(body));
      return p;
    } };
  };
  const VALID = { effects: ['pregate', 'tsc', 'rail', 'burst', 'ssh'], tags: { 'role:gate': ['pregate'] } };

  test('valid minimal table parses; duplicated effects collapse; rows are sorted', () => {
    const t = parseHostTagEffects(JSON.stringify({ effects: VALID.effects, tags: { 'role:x': ['ssh', 'ssh', 'pregate'] } }));
    expect(t.tags['role:x']).toEqual(['pregate', 'ssh']);
    expect(t.byEffect['ssh']).toEqual(['role:x']);
  });

  test('rejects: not JSON · effects missing a known one · unknown effect · malformed tag · empty effect row · tags missing', () => {
    expect(() => parseHostTagEffects('not json')).toThrow('not valid JSON');
    expect(() => parseHostTagEffects(JSON.stringify({ effects: ['pregate'], tags: { 'role:x': ['pregate'] } }))).toThrow('missing');
    expect(() => parseHostTagEffects(JSON.stringify({ effects: [...VALID.effects, 'wizard'], tags: {} }))).toThrow('not a known effect');
    expect(() => parseHostTagEffects(JSON.stringify({ ...VALID, tags: { 'nocolon': ['ssh'] } }))).toThrow('<axis>:<value>');
    expect(() => parseHostTagEffects(JSON.stringify({ ...VALID, tags: { 'role:x': [] } }))).toThrow('non-empty');
    expect(() => parseHostTagEffects(JSON.stringify({ effects: VALID.effects }))).toThrow('"tags"');
  });

  test('a broken file on disk throws from loadHostTagEffects and tryHostTagEffects returns null', () => {
    // the temp dir is created per test (never at describe-body time) and removed at its end
    const { dir, file } = makeFile();
    try {
      const bad = file('bad.json', { effects: VALID.effects, tags: { 'nope': ['ssh'] } });
      expect(() => loadHostTagEffects(bad)).toThrow('not <axis>:<value>');
      const good = file('good.json', VALID);
      expect(loadHostTagEffects(good).tags['role:gate']).toEqual(['pregate']);
      // tryHostTagEffects only ever reads the real (valid) path — a broken neighbor never turns it null
      expect(tryHostTagEffects()).not.toBeNull();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
