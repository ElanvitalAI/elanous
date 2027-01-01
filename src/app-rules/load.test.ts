import { expect, test } from 'bun:test';
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadAppRules } from './load.js';
import { parse, stringify } from 'yaml';

test('loads rules citing shipped architecture cards', () => {
  expect(loadAppRules().map(rule => rule.id)).toContain('form-records');
});
test('rejects a missing card and multiple reason sentences', () => {
  const root = mkdtempSync(join(tmpdir(), 'app-rules-'));
  try {
    cpSync('graphs/policies', join(root, 'graphs/policies'), { recursive: true });
    cpSync('packs/system-architecture-public/knowledge-pack.json', join(root, 'packs/system-architecture-public/knowledge-pack.json'), { recursive: true });
    const path = join(root, 'graphs/policies/app-build-rules.yaml');
    const source = readFileSync(path, 'utf8');
    writeFileSync(path, source.replace('system-design-baseline-01', 'missing-card'));
    expect(() => loadAppRules(root)).toThrow('signin-private: missing card missing-card');
    writeFileSync(path, source.replace('Private use does not require a separate sign-in.', 'One sentence. Another sentence.'));
    expect(() => loadAppRules(root)).toThrow('signin-private: expected one en reason sentence');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('load rejects overlapping rules by naming both and rejects invalid policy values', () => {
  const root = mkdtempSync(join(tmpdir(), 'app-rules-overlap-'));
  try {
    cpSync('graphs/policies/app-build-rules.yaml', join(root, 'graphs/policies/app-build-rules.yaml'), { recursive: true });
    cpSync('packs/system-architecture-public/knowledge-pack.json', join(root, 'packs/system-architecture-public/knowledge-pack.json'), { recursive: true });
    const path = join(root, 'graphs/policies/app-build-rules.yaml');
    const doc = parse(readFileSync(path, 'utf8'));
    doc.rules.push({ ...doc.rules[0], id: 'overlap', when: {} });
    // An empty condition is invalid rather than a hidden universal rule.
    writeFileSync(path, stringify(doc));
    expect(() => loadAppRules(root)).toThrow('overlap: invalid rule values');
    doc.rules.at(-1).when = { audience: ['self'] };
    writeFileSync(path, stringify(doc));
    expect(() => loadAppRules(root)).toThrow('signin-private and overlap choose sign_in');
    doc.rules.pop();
    doc.rules[0].choose.sign_in = 'invented';
    writeFileSync(path, stringify(doc));
    expect(() => loadAppRules(root)).toThrow('signin-private: invalid rule values');
  } finally { rmSync(root, { recursive: true, force: true }); }
});
