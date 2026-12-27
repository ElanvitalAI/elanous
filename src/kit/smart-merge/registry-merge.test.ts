import { describe, expect, test } from 'bun:test';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { denormalizeJsonCommas, isRegistryFile, mergeRegistry, mergeValue, normalizeJsonCommas, parseRegistryPolicy, registryFiles } from './registry-merge.js';
import { classifyConflict, loadSmartMergeV2Policy } from './v2.js';

// 11-30 #41078 shape: compact one-line entries · both sides append a block after the last entry (multi-line on the PR side).
const BASE = `{
  "schema": 1,
  "entries": {
    "supervisors/A": {"expect": "green", "reason": "a"},
    "supervisors/B": {
      "expect": "green",
      "reason": "b"
    }
  }
}
`;
const MAIN = `{
  "schema": 1,
  "entries": {
    "supervisors/A": {"expect": "green", "reason": "a"},
    "supervisors/M": {"expect": "green", "reason": "m"},
    "supervisors/B": {
      "expect": "green",
      "reason": "b"
    },
    "supervisors/N": {
      "expect": "green",
      "reason": "n"
    }
  }
}
`;
const PR = `{
  "schema": 1,
  "entries": {
    "supervisors/A": {"expect": "green", "reason": "a"},
    "supervisors/B": {
      "expect": "green",
      "reason": "b"
    },
    "supervisors/P": {
      "expect": "green",
      "reason": "p"
    }
  }
}
`;

describe('registry-merge JSON', () => {
  test('two PRs add different keys → union · every main line kept byte-identical · valid JSON', () => {
    const r = mergeRegistry('x/supervisors.json', BASE, PR, MAIN);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    for (const line of MAIN.split('\n')) expect(r.text.split('\n')).toContain(line);
    const v = JSON.parse(r.text) as { entries: Record<string, unknown> };
    expect(Object.keys(v.entries).sort()).toEqual(['supervisors/A', 'supervisors/B', 'supervisors/M', 'supervisors/N', 'supervisors/P']);
    expect(r.text).toContain('"supervisors/P": {\n      "expect": "green",\n      "reason": "p"\n    }\n  }');
  });
  test('same key, different values → semantic with the key and its lines', () => {
    const pr2 = MAIN.replace('"supervisors/M": {"expect": "green", "reason": "m"}', '"supervisors/M": {"expect": "red", "reason": "m2"}').replace(`    "supervisors/N": {
      "expect": "green",
      "reason": "n"
    }`, `    "supervisors/Q": {"expect": "green", "reason": "q"}`);
    const main2 = MAIN.replace('"supervisors/M": {"expect": "green", "reason": "m"}', '"supervisors/M": {"expect": "green", "reason": "m3"}');
    const r = mergeRegistry('x/supervisors.json', MAIN, pr2, main2);
    expect(r.ok).toBe(false);
    if (r.ok || !r.semantic) throw new Error('want semantic');
    expect(r.keys).toEqual(['.entries.supervisors/M.reason']);
    expect(r.lines).toContain('"supervisors/M": {"expect": "red", "reason": "m2"},');
  });
  test('the same key added with the same value on both sides is not a conflict', () => {
    const r = mergeRegistry('a.json', '{"a": 1}\n', '{"a": 1, "b": 2}\n', '{"a": 1, "b": 2}\n');
    expect(r).toEqual({ ok: true, text: '{"a": 1, "b": 2}\n' });
  });
  test('comma normalize / denormalize are inverse on member lines', () => {
    const t = '{\n  "a": 1,\n  "b": [\n    1,\n    2\n  ]\n}\n';
    expect(normalizeJsonCommas(t)).toBe('{\n  "a": 1,\n  "b": [\n    1,\n    2,\n  ],\n}\n');
    expect(denormalizeJsonCommas(normalizeJsonCommas(t))).toBe(t);
  });
});

describe('registry-merge YAML list', () => {
  const base = 'schema: 1\nscenarios:\n  - { id: S1, module: a.ts }\n  - { id: S2, module: b.ts }\n';
  test('two PRs append different items at the end → both kept · main first', () => {
    const main = `${base}  - { id: S3, module: c.ts }\n`;
    const pr = `${base}  - { id: S4, module: d.ts }\n`;
    expect(mergeRegistry('w.yaml', base, pr, main)).toEqual({ ok: true, text: `${base}  - { id: S3, module: c.ts }\n  - { id: S4, module: d.ts }\n` });
  });
  test('same id, different module → semantic', () => {
    const main = `${base}  - { id: S3, module: c.ts }\n`;
    const pr = `${base}  - { id: S3, module: other.ts }\n`;
    const r = mergeRegistry('w.yaml', base, pr, main);
    expect(r.ok).toBe(false);
    if (r.ok || !r.semantic) throw new Error('want semantic');
    expect(r.keys).toEqual(['.scenarios[id=S3]']);
  });
  test('main renames SUP-HAND-STEWARD -> SUP-DSP while PR appends a new id → clean merge (zero false semantic clash)', () => {
    const b2 = 'schema: 1\nscenarios:\n  - { id: S1, module: a.ts }\n  - { id: SUP-HAND-STEWARD, module: h.ts }\n  - { id: S2, module: b.ts }\n';
    const main2 = 'schema: 1\nscenarios:\n  - { id: S1, module: a.ts }\n  - { id: SUP-DSP, module: h.ts }\n  - { id: S2, module: b.ts }\n  - { id: S3, module: c.ts }\n';
    const pr2 = `${b2}  - { id: S4, module: d.ts }\n`;
    expect(mergeRegistry('sim-world-supervisors.yaml', b2, pr2, main2)).toEqual({
      ok: true,
      text: `${main2}  - { id: S4, module: d.ts }\n`,
    });
    // Adjacent tail rename + PR append in the same hunk also merges cleanly
    const bAdj = 'schema: 1\nscenarios:\n  - { id: S1, module: a.ts }\n  - { id: SUP-HAND-STEWARD, module: h.ts }\n';
    const mainAdj = 'schema: 1\nscenarios:\n  - { id: S1, module: a.ts }\n  - { id: SUP-DSP, module: h.ts }\n';
    const prAdj = `${bAdj}  - { id: S4, module: d.ts }\n`;
    expect(mergeRegistry('sim-world-supervisors.yaml', bAdj, prAdj, mainAdj)).toEqual({
      ok: true,
      text: `${mainAdj}  - { id: S4, module: d.ts }\n`,
    });
  });
  test('same id edited differently on both sides → semantic: true refused (never unioned)', () => {
    const main2 = base.replace('module: b.ts', 'module: b-main.ts');
    const pr2 = base.replace('module: b.ts', 'module: b-pr.ts');
    const r = mergeRegistry('sim-world-supervisors.yaml', base, pr2, main2);
    expect(r.ok).toBe(false);
    if (r.ok || !r.semantic) throw new Error('want semantic');
    expect(r.keys).toEqual(['.scenarios[id=S2]']);
  });
  test('one side deletes/renames an id while the other side modifies it → semantic: true refused (never unioned)', () => {
    const main2 = 'schema: 1\nscenarios:\n  - { id: S1, module: a.ts }\n  - { id: S2-RENAMED, module: b.ts }\n';
    const pr2 = base.replace('module: b.ts', 'module: b-edited.ts');
    const r = mergeRegistry('sim-world-supervisors.yaml', base, pr2, main2);
    expect(r.ok).toBe(false);
    if (r.ok || !r.semantic) throw new Error('want semantic');
    expect(r.keys).toEqual(['.scenarios[id=S2]']);
  });
});

// SIMWORLD-SCENARIOS-MERGE (12-01): main renamed one scenario (#41243 SUP-HAND-STEWARD → SUP-DSP) · 7 PRs that only appended
// scenarios were refused as a whole-`.scenarios` clash. Keyed lists (policy `list_keys: [id]`) merge per id.
describe('registry-merge YAML keyed list (list_keys: [id])', () => {
  const base = 'schema: 1\nscenarios:\n  - { id: S1, module: a.ts }\n  - { id: S2, module: b.ts }\n  - { id: S3, module: c.ts }\n';
  test('main renames one item and appends · the PR appends another → union · the rename kept · the old id gone', () => {
    const main = 'schema: 1\nscenarios:\n  - { id: S1, module: a.ts }\n  - { id: S2-NEW, module: b.ts }\n  - { id: S3, module: c.ts }\n  - { id: M1, module: m.ts }\n';
    const pr = 'schema: 1\nscenarios:\n  - { id: S1, module: a.ts }\n  - { id: S2, module: b.ts }\n  - { id: S3, module: c.ts }\n  # P1 comment\n  - { id: P1, module: p.ts }\n';
    expect(mergeRegistry('w.yaml', base, pr, main)).toEqual({ ok: true, text:
      'schema: 1\nscenarios:\n  - { id: S1, module: a.ts }\n  - { id: S2-NEW, module: b.ts }\n  - { id: S3, module: c.ts }\n  - { id: M1, module: m.ts }\n  # P1 comment\n  - { id: P1, module: p.ts }\n' });
  });
  test('main edits an item body · the PR appends → union with main\'s edit', () => {
    const main = 'schema: 1\nscenarios:\n  - { id: S1, module: a2.ts }\n  - { id: S2, module: b.ts }\n  - { id: S3, module: c.ts }\n';
    const pr = `${base}  - { id: P1, module: p.ts }\n`;
    expect(mergeRegistry('w.yaml', base, pr, main)).toEqual({ ok: true, text:
      'schema: 1\nscenarios:\n  - { id: S1, module: a2.ts }\n  - { id: S2, module: b.ts }\n  - { id: S3, module: c.ts }\n  - { id: P1, module: p.ts }\n' });
  });
  test('both sides add the same id with the same body → once', () => {
    const both = `${base}  - { id: X1, module: x.ts }\n`;
    expect(mergeRegistry('w.yaml', base, both, both)).toEqual({ ok: true, text: both });
  });
  test('both sides edit the same id differently → semantic on that id', () => {
    const main = base.replace('{ id: S2, module: b.ts }', '{ id: S2, module: main.ts }');
    const pr = base.replace('{ id: S2, module: b.ts }', '{ id: S2, module: pr.ts }');
    const r = mergeRegistry('w.yaml', base, pr, main);
    expect(r).toEqual({ ok: false, semantic: true, keys: ['.scenarios[id=S2]'], lines: ['- { id: S2, module: pr.ts }', '- { id: S2, module: main.ts }'] });
  });
  test('one side removes an item the other side edited → semantic on that id', () => {
    const main = base.replace('  - { id: S2, module: b.ts }\n', '');
    const pr = base.replace('{ id: S2, module: b.ts }', '{ id: S2, module: pr.ts }');
    const r = mergeRegistry('w.yaml', base, pr, main);
    expect(r.ok).toBe(false);
    if (r.ok || !r.semantic) throw new Error('want semantic');
    expect(r.keys).toEqual(['.scenarios[id=S2]']);
  });
  test('without list keys a renamed item is still a whole-list clash (the old set rule)', () => {
    const clash: string[] = [];
    mergeValue([{ id: 'A' }, { id: 'B' }], [{ id: 'A' }, { id: 'B' }, { id: 'P' }], [{ id: 'A' }, { id: 'B2' }], '.scenarios', clash, []);
    expect(clash).toEqual(['.scenarios']);
    const keyed: string[] = [];
    expect(mergeValue([{ id: 'A' }, { id: 'B' }], [{ id: 'A' }, { id: 'B' }, { id: 'P' }], [{ id: 'A' }, { id: 'B2' }], '.scenarios', keyed, ['id']))
      .toEqual([{ id: 'A' }, { id: 'B2' }, { id: 'P' }]);
    expect(keyed).toEqual([]);
  });
  test('the shipped policy declares id as the list key', () => {
    const text = 'schema: smart-merge-policy/1\nregistry_files:\n  paths: [w.yaml]\n  list_keys: [id]\n';
    expect(parseRegistryPolicy(text)?.listKeys).toEqual(['id']);
  });
});

describe('registry policy', () => {
  test('paths ⊕ the churn top JSON / YAML files', () => {
    const text = 'schema: smart-merge-policy/1\nregistry_files:\n  paths: [a/reg.json]\n  auto_candidates: { window_days: 7, top: 3 }\n';
    expect(parseRegistryPolicy(text)).toEqual({ paths: ['a/reg.json'], autoTop: 3, autoWindowDays: 7, listKeys: [] });
    expect(registryFiles({ policyText: text, churn: () => ['src/x.ts', 'b/list.yaml', 'a/reg.json'] })).toEqual(['a/reg.json', 'b/list.yaml']);
  });
  test('no registry_files block → no policy', () => {
    expect(parseRegistryPolicy('schema: smart-merge-policy/1\n')).toBeNull();
  });
});

// HOT-FILE-SPLIT-SIM-WORLD-SUPERVISORS-2CF625: the supervisors world monolith's rows moved into responsibility shards under
// packs/supervisors/ — each shard keeps the monolith's merge treatment (registry by id ⊕ append conflict kind).
describe('supervisors world split shards', () => {
  const worlds = join(import.meta.dir, '../../ux-sim/worlds');
  const split = readdirSync(join(worlds, 'packs/supervisors')).filter(name => name.startsWith('sim-world-supervisors-')).sort()
    .map(name => `src/ux-sim/worlds/packs/supervisors/${name}`);
  test('every split shard is a registry file and an append-kind conflict file', () => {
    expect(split.length).toBeGreaterThanOrEqual(2);
    const policy = loadSmartMergeV2Policy();
    for (const path of split) {
      expect(isRegistryFile(path)).toBe(true);
      expect(classifyConflict([path], policy)).toBe('append');
    }
    expect(classifyConflict(['src/ux-sim/worlds/sim-world-supervisors.yaml'], policy)).toBe('append');
  });
  test('two PRs adding different ids to one split shard union by id', () => {
    const path = split[0]!;
    const base = readFileSync(join(worlds, '../../..', path), 'utf8');
    const row = (id: string) => `  - { id: ${id}, module: src/ux-sim/sim-world/supervisors/${id.toLowerCase()}.ts }\n`;
    const r = mergeRegistry(path, base, base + row('SPLIT-PR'), base + row('SPLIT-MAIN'));
    expect(r.ok).toBe(true);
    if (!r.ok) throw new Error('want merged');
    expect(r.text).toContain('id: SPLIT-PR');
    expect(r.text).toContain('id: SPLIT-MAIN');
    expect(r.text.startsWith(base)).toBe(true);
  });
});

describe('record and ledger key merges', () => {
  test('main owns expectation metadata and deletions; new branch scene survives', () => {
    const file = 'src/ux-sim/worlds/expect/supervisors/example.json';
    const b = JSON.stringify({ entries: { a: { title: 'old', reason: 'old', greenSince: 'old' }, gone: { expect: 'green' } } });
    const o = JSON.stringify({ entries: { a: { title: 'branch', reason: 'branch', greenSince: 'branch' }, gone: { expect: 'green' }, added: { expect: 'green' } } });
    const t = JSON.stringify({ entries: { a: { title: 'main', reason: 'main', greenSince: 'main' } } });
    const r = mergeRegistry(file, b, o, t);
    expect(r.ok).toBe(true);
    if (r.ok) expect(JSON.parse(r.text).entries).toEqual({ a: { title: 'main', reason: 'main', greenSince: 'main' }, added: { expect: 'green' } });
  });
  test('same ledger addition at different positions and unrelated changes merge, different money value names key', () => {
    const path = 'graphs/policies/ops-values.yaml';
    const b = 'version: 1\nkeys:\n  a: { max: 1 }\n  b: { max: 2 }\n';
    const o = 'version: 1\nkeys:\n  money: { type: money, max: 3 }\n  a: { max: 1 }\n  b: { max: 2 }\n';
    const t = 'version: 1\nkeys:\n  a: { max: 2 }\n  money: { type: money, max: 3 }\n  b: { max: 4 }\n';
    expect(mergeRegistry(path, b, o, t)).toEqual({ ok: true, text: t });
    const clash = mergeRegistry(path, b, o.replace('max: 3', 'max: 5'), t);
    expect(clash.ok).toBe(false);
    if (!clash.ok && clash.semantic) expect(clash.keys.join(' ')).toContain('money');
    else throw Error('money conflict must be semantic');
  });
});

test('expect records merge every field three ways and name delete/edit clashes', () => {
  const path = 'src/ux-sim/worlds/expect/example.json';
  const wrap = (entries: unknown) => JSON.stringify({ schema: 1, entries }, null, 2);
  const base = { a: { expect: 'red', reason: 'old', title: 'old', greenSince: 'old' }, gone: { expect: 'green' } };
  const branch = { a: { ...base.a, reason: 'branch', title: 'branch' } };
  const main = { a: { ...base.a, expect: 'green', title: 'main' }, gone: base.gone };
  const result = mergeRegistry(path, wrap(base), wrap(branch), wrap(main));
  expect(result.ok).toBe(true);
  if (result.ok) expect(JSON.parse(result.text).entries).toEqual({ a: { expect: 'green', reason: 'branch', title: 'main', greenSince: 'old' } });
  const conflict = mergeRegistry(path, wrap(base), wrap(branch), wrap({ ...main, gone: { expect: 'red' } }));
  expect(!conflict.ok && conflict.semantic && conflict.keys.includes('.entries.gone')).toBe(true);
  const clashing = mergeRegistry(path, wrap(base), wrap({ ...base, a: { ...base.a, expect: 'yellow' } }), wrap(main));
  expect(!clashing.ok && clashing.semantic && clashing.keys.includes('.entries.a.expect')).toBe(true);
});
