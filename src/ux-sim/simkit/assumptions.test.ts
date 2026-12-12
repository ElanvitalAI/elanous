import { describe, expect, test } from 'bun:test';
import { emptyAssumptions, mergeAssumptions, parseAssumptions, pickSet, validateAssumptions } from './assumptions.js';

const TEXT = `apiVersion: elanous.dev/simkit-assumptions/v1
graph: g
default: b
sets:
  - { name: a, llm: stub }
  - { name: b, seed: 2, clock: '2026-01-01T00:00:00Z', stubs: { notify: { ok: false, outcome: fail, delayMs: 5 } }, failFirst: { extract.item@1: 1 } }
`;

describe('simkit-assumptions@1', () => {
  test('parse · default set · named set · built-in', () => {
    const doc = parseAssumptions(TEXT);
    expect(pickSet(doc).name).toBe('b');
    expect(pickSet(doc, 'a').llm).toBe('stub');
    expect(pickSet(undefined).name).toBe('기본');
    expect(() => pickSet(doc, 'zzz')).toThrow(/not found/);
  });

  test('refuses unknown keys, live LLM, bad clock, duplicate names, wrong apiVersion', () => {
    const v = validateAssumptions({ apiVersion: 'elanous.dev/weave-play/v1', graph: 'g', sets: [{ name: 'a', llm: 'live', clock: 'x', extra: 1 }, { name: 'a' }] });
    expect(v.ok).toBe(false);
    if (!v.ok) {
      const all = v.errors.join('\n');
      for (const needle of ['apiVersion', 'llm', 'clock', 'extra', 'duplicate']) expect(all).toContain(needle);
    }
    expect(validateAssumptions({ apiVersion: 'elanous.dev/simkit-assumptions/v1', graph: 'g', sets: [{ name: 'a', clock: 'now' }] }).ok).toBe(true);
  });

  test('refuses credential-shaped values anywhere in a set', () => {
    const v = validateAssumptions({ apiVersion: 'elanous.dev/simkit-assumptions/v1', graph: 'g', sets: [{ name: 'a', trigger: { token: 'ghp_' + 'a'.repeat(30) }, vars: { n: { key: 'sk-' + 'b'.repeat(24) } } }] });
    expect(v.ok).toBe(false);
    if (!v.ok) expect(v.errors.filter(e => e.includes('credential'))).toHaveLength(2);
  });

  test('inline set replaces the stored one by name; stored is not mutated', () => {
    const stored = parseAssumptions(TEXT);
    const inline = { apiVersion: 'elanous.dev/simkit-assumptions/v1' as const, graph: 'g', sets: [{ name: 'a', seed: 9 }] };
    const merged = mergeAssumptions(stored, inline)!;
    expect(pickSet(merged, 'a').seed).toBe(9);
    expect(pickSet(stored, 'a').seed).toBeUndefined();
    expect(emptyAssumptions('g', '기본').sets).toHaveLength(1);
  });
});
