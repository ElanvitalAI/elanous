// HARNESS-TO-GRAPH-COMPLETE slice 1 — the seven verbs resolve to units with typed envelopes.
// Expected values are literals written here (rule 11), not read from the catalog or the unit files.
import { describe, expect, test } from 'bun:test';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { checkVerbPayload, loadVerbCatalog, resolveVerb, verbUnitCalls } from './verb-catalog.js';
import { parseElanPack } from '../loop-agent/v5/elan-pack.js';

const shipped = () => {
  const r = loadVerbCatalog();
  expect(r.errors).toEqual([]);
  return r.catalog!;
};

describe('shipped verb catalog', () => {
  test('exactly the seven verbs, each with its unit call', () => {
    const catalog = shipped();
    expect(catalog.verbs.map((v) => [v.verb, v.call])).toEqual([
      ['watch', 'verb-watch@1'],
      ['research', 'verb-research@1'],
      ['decide', 'verb-decide@1'],
      ['make', 'verb-make@1'],
      ['execute', 'verb-execute@1'],
      ['verify', 'verb-verify@1'],
      ['remember', 'verb-remember@1'],
    ]);
  });

  test('envelopes come from the unit files', () => {
    const catalog = shipped();
    const watch = resolveVerb(catalog, 'watch')!;
    expect(watch.inputs).toEqual(['ask', 'context', 'prior']);
    expect(watch.outputs).toEqual(['result', 'evidence']);
    expect(watch.exits).toEqual(['done', 'rework', 'needs-human', 'failed']);
    expect(watch.path.endsWith('graphs/units/verbs/watch.yaml')).toBe(true);
    expect(resolveVerb(catalog, 'execute')!.outputs).toEqual(['result', 'evidence', 'undo']);
    const research = resolveVerb(catalog, 'research')!;
    expect(research.inputs).toEqual(['ask']);
    expect(research.exits).toEqual(['done', 'failed']);
    const make = resolveVerb(catalog, 'make')!;
    expect(make.variants.map((v) => [v.call, v.exits])).toEqual([
      ['make-code@1', ['launched', 'needs-human', 'failed']],
      ['verb-make-doc@1', ['done', 'rework', 'needs-human', 'failed']],
    ]);
  });

  test('«collect» is watch; unknown names resolve to nothing', () => {
    const catalog = shipped();
    expect(resolveVerb(catalog, 'collect')!.verb).toBe('watch');
    expect(resolveVerb(catalog, ' Collect ')!.verb).toBe('watch');
    expect(resolveVerb(catalog, 'deploy')).toBeNull();
  });

  test('unit calls an organ may use', () => {
    expect(verbUnitCalls(shipped())).toEqual([
      'verb-watch@1', 'verb-research@1', 'verb-decide@1', 'verb-make@1', 'make-code@1', 'verb-make-doc@1',
      'verb-execute@1', 'verb-verify@1', 'verb-remember@1',
    ]);
  });

  test('payload types are checked against the envelope', () => {
    const catalog = shipped();
    expect(checkVerbPayload(catalog, 'decide', 'inputs', { ask: 'pick one', context: {}, prior: {} })).toEqual([]);
    expect(checkVerbPayload(catalog, 'decide', 'inputs', { ask: 3, context: [], extra: 1 })).toEqual([
      'decide inputs: «ask» must be string',
      'decide inputs: «context» must be object',
      'decide inputs: «prior» missing',
      'decide inputs: «extra» is not in the envelope (ask · context · prior)',
    ]);
    expect(checkVerbPayload(catalog, 'execute', 'outputs', { result: null, evidence: {}, undo: {} })).toEqual([]);
    expect(checkVerbPayload(catalog, 'teleport', 'inputs', {})[0]).toBe(
      '«teleport» is not one of the verbs (watch · research · decide · make · execute · verify · remember)');
  });
});

describe('catalog refusals', () => {
  const write = (body: string): string => {
    const dir = mkdtempSync(join(tmpdir(), 'verb-catalog-'));
    mkdirSync(join(dir, 'units'), { recursive: true });
    writeFileSync(join(dir, 'units', 'odd.yaml'), [
      'graph_id: odd-unit', 'version: 1', 'entry_node: go', 'terminal_nodes: [done]',
      'unit: { inputs: [ask, mystery], outputs: [result], exits: [done] }', 'nodes:',
      "  - { node_id: go, kind: agent, recipe: 'prompt:go', max_visits: 1, contract: { inputs: [ask, mystery], tools: none, outputs: [outcome, result] } }",
      '  - { node_id: done, kind: gate, recipe: none, max_visits: 1, contract: { inputs: [], tools: none, outputs: [result] } }',
      'edges:', '  - { from: go, on: outcome, map: { done: done } }', '',
    ].join('\n'));
    writeFileSync(join(dir, 'units', 'recipes.yaml'), 'go:\n  prompt: go\n');
    const path = join(dir, 'verbs.yaml');
    writeFileSync(path, body);
    return path;
  };

  test('an envelope field without a declared type is refused', () => {
    const r = loadVerbCatalog(write('version: 1\nfield_types: { ask: string, result: any }\nverbs:\n  - { verb: odd, call: odd-unit@1 }\n'));
    expect(r.catalog).toBeNull();
    expect(r.errors).toEqual(['verbs[0] odd: odd-unit@1 envelope field «mystery» has no type in field_types']);
  });

  test('a name used twice and a missing unit are refused', () => {
    const r = loadVerbCatalog(write([
      'version: 1', 'field_types: { ask: string, mystery: any, result: any }', 'verbs:',
      '  - { verb: odd, call: odd-unit@1, aliases: [twin] }',
      '  - { verb: twin, call: nowhere@1 }', '',
    ].join('\n')));
    expect(r.catalog).toBeNull();
    expect(r.errors[0]).toBe('verbs[1] twin: «twin» names two verbs');
    expect(r.errors[1]!.startsWith('verbs[1] twin: nowhere@1 does not resolve')).toBe(true);
  });
});

describe('Elan pack verb bindings', () => {
  test('an alias binds the canonical verb', () => {
    const r = parseElanPack('version: 1\nverbs:\n  collect: firecrawl\n  execute: shell-mission\n', 'x');
    expect(r.errors).toEqual([]);
    expect(r.pack!.verbs).toEqual({ watch: 'firecrawl', execute: 'shell-mission' });
  });

  test('a binding outside the seven verbs, or one verb twice, is refused', () => {
    const r = parseElanPack('version: 1\nverbs:\n  deploy: x\n  watch: a\n  collect: b\n', 'x');
    expect(r.pack).toBeNull();
    expect(r.errors).toEqual([
      'verbs.deploy: not one of the verbs (watch · research · decide · make · execute · verify · remember)',
      'verbs.collect: binds watch twice',
    ]);
  });
});
