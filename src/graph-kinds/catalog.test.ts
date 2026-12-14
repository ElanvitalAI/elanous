// GRAPH-NODE-KIND-CATALOG — the shipped catalog loads and covers the registry; drift is refused; the brief is short.
import { describe, expect, test } from 'bun:test';
import { join } from 'node:path';
import { loadNodeKindCatalog, nodeKindBrief, parseNodeKindCatalog, renderNodeKindCatalog } from './catalog';

const REPO = join(import.meta.dir, '..', '..');
const FAKE_PATH = join(REPO, 'graphs', 'catalog', 'node-kinds.yaml');

const MINI = (extraKinds: string, groups = '  - { id: llm, label: LLM }\n') => `catalog_id: node-kinds
version: 1
brief_max_lines: 5
groups:
${groups}kinds:
${extraKinds}`;

describe('shipped node kind catalog', () => {
  test('loads with no errors and has a row for every harness core and kit kind', () => {
    const { catalog, errors } = loadNodeKindCatalog();
    expect(errors).toEqual([]);
    const kinds = new Set(catalog!.kinds.map((k) => k.kind));
    for (const k of ['agent', 'gate', 'git', 'judge', 'observe', 'hitl', 'subgraph', 'prompt', 'classify', 'capability', 'memory', 'decision',
      'kit:receipt', 'kit:host-pick', 'kit:reap', 'kit:mail-route', 'kit:trigger-lock', 'kit:secret-lease', 'kit:phase-guard',
      'autopsy@1', 'recover@1', 'fan-out', 'code-body']) expect(kinds.has(k)).toBe(true);
  });

  test('covers the four authoring groups the CEO named: LLM · decision · code · check', () => {
    const { catalog } = loadNodeKindCatalog();
    const groupOf = new Map(catalog!.kinds.map((k) => [k.kind, k.group]));
    expect(groupOf.get('prompt')).toBe('llm');
    expect(groupOf.get('decision')).toBe('decision');
    expect(groupOf.get('kit:receipt')).toBe('code');
    expect(groupOf.get('gate')).toBe('check');
  });

  test('unit rows get their envelope from the unit file', () => {
    const { catalog } = loadNodeKindCatalog();
    const recover = catalog!.kinds.find((k) => k.kind === 'recover@1')!;
    expect(recover.source).toBe('unit');
    expect(recover.exits).toContain('needs-human');
  });

  test('verbs come from the verbs catalog by reference', () => {
    const { catalog } = loadNodeKindCatalog();
    expect(catalog!.verbs.map((v) => v.verb)).toEqual(['watch', 'research', 'decide', 'make', 'execute', 'verify', 'remember']);
  });

  test('the brief is one line per group plus a header, within the line cap, and names decision and code', () => {
    const { catalog } = loadNodeKindCatalog();
    const brief = nodeKindBrief(catalog);
    const lines = brief.split('\n');
    expect(lines.length).toBeLessThanOrEqual(40);
    expect(lines[0]).toStartWith('Node kinds — use each for its job');
    expect(brief).toContain('[decision] decision: ');
    expect(brief).toContain('[code] ');
    expect(brief).toContain('[verbs] kind: subgraph · call: verb-watch@1');
  });

  test('render prints a block per group with avoid and example lines', () => {
    const { catalog } = loadNodeKindCatalog();
    const out = renderNodeKindCatalog(catalog!).join('\n');
    expect(out).toContain('■ decision — choose between named outcomes');
    expect(out).toContain('    avoid: hiding the choice inside a cmd script');
  });
});

describe('catalog drift is refused', () => {
  test('a missing core kind is an error', () => {
    const { catalog, errors } = parseNodeKindCatalog(MINI(`  - { kind: prompt, source: core, group: llm, when: w, avoid: a, example: e }\n`), FAKE_PATH, REPO);
    expect(catalog).toBeNull();
    expect(errors).toContain('core kind decision has no catalog row');
    expect(errors).toContain('kit kind kit:reap has no catalog row');
  });

  test('an unregistered core kind, an undeclared group and a unit with copied envelope are errors', () => {
    const { errors } = parseNodeKindCatalog(MINI([
      '  - { kind: teleport, source: core, group: llm, when: w, avoid: a, example: e }',
      '  - { kind: prompt, source: core, group: nowhere, when: w, avoid: a, example: e }',
      '  - { kind: recover@1, source: unit, group: llm, when: w, avoid: a, example: e, inputs: [ask] }',
      '  - { kind: nothing@9, source: unit, group: llm, when: w, avoid: a, example: e }',
    ].join('\n') + '\n'), FAKE_PATH, REPO);
    expect(errors).toContain('kinds[0] teleport: not a registered core kind');
    expect(errors).toContain('kinds[1] prompt: group nowhere is not declared in groups');
    expect(errors.some((e) => e.startsWith('kinds[2] recover@1: a unit\'s envelope comes from its unit file'))).toBe(true);
    expect(errors.some((e) => e.startsWith('kinds[3] nothing@9: unit call does not resolve'))).toBe(true);
  });

  test('a refused catalog yields an empty brief (callers keep the bare name list)', () => {
    expect(nodeKindBrief(null)).toBe('');
  });
});

describe('modular catalog', () => {
  test('refuses missing, recursive, and escaping fragments without throwing', async () => {
    const { mkdtempSync, writeFileSync, rmSync } = await import('node:fs');
    const { tmpdir } = await import('node:os');
    const dir = mkdtempSync(join(process.env.TMPDIR || tmpdir(), 'node-kind-test-'));
    try {
      const path = join(dir, 'catalog.yaml');
      for (const module of ['missing.yaml', '../outside.yaml', 'recursive.yaml']) {
        writeFileSync(path, `kind_modules: [${module}]\n`);
        writeFileSync(join(dir, 'recursive.yaml'), 'kind_modules: [recursive.yaml]\n');
        const result = loadNodeKindCatalog(path);
        expect(result.catalog).toBeNull();
        expect(result.errors.length).toBeGreaterThan(0);
      }
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
});
