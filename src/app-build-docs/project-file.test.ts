import { afterEach, expect, test } from 'bun:test';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parse } from 'yaml';
import { writeProjectFromArchitecture } from './project-file.js';

const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });
function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'project-file-')); roots.push(root);
  mkdirSync(join(root, 'docs'));
  const architecture = { nodes: [{ id: 'SVC-p', name: 'page', folder: 'page', kind: 'page', values: ['API'] }], edges: [] as { from: string; to: string }[] };
  const save = () => writeFileSync(join(root, 'docs/architecture.json'), JSON.stringify(architecture));
  save();
  return { root, architecture, save, file: join(root, 'elanous-project.yaml') };
}
test('preserves manual YAML and applies independent architecture changes', () => {
  const { root, architecture, save, file } = fixture();
  expect(writeProjectFromArchitecture(root).conflicts).toEqual([]);
  const initial = readFileSync(file, 'utf8');
  expect(writeProjectFromArchitecture(root).changes).toEqual([]);
  expect(readFileSync(file, 'utf8')).toBe(initial);
  writeFileSync(file, initial.replace('- API', '- API\n      - MANUAL # person'));
  architecture.nodes[0]!.values.push('NEW');
  save();
  expect(writeProjectFromArchitecture(root).changes).toContain('apps.page.values');
  const text = readFileSync(file, 'utf8');
  expect(parse(text).apps.page.values).toEqual(['API', 'NEW', 'MANUAL']);
  expect(text).toContain('# person');
});
test('kind disagreement reports both and leaves all file bytes unchanged', () => {
  const { root, architecture, save, file } = fixture();
  writeProjectFromArchitecture(root);
  architecture.nodes[0]!.kind = 'service'; save();
  const before = readFileSync(file, 'utf8').replace('kind: page', 'kind: worker');
  writeFileSync(file, before);
  expect(writeProjectFromArchitecture(root).conflicts).toEqual(['apps.page.kind: project=worker, architecture=service']);
  expect(readFileSync(file, 'utf8')).toBe(before);
});
test('refuses cycles and invalid architecture without changing project', () => {
  const { root, architecture, save, file } = fixture();
  writeProjectFromArchitecture(root);
  const before = readFileSync(file, 'utf8');
  architecture.edges.push({ from: 'SVC-p', to: 'SVC-p' }); save();
  expect(() => writeProjectFromArchitecture(root)).toThrow('Dependency cycle at page');
  expect(readFileSync(file, 'utf8')).toBe(before);
  writeFileSync(join(root, 'docs/architecture.json'), 'bad');
  expect(() => writeProjectFromArchitecture(root)).toThrow();
  expect(readFileSync(file, 'utf8')).toBe(before);
});
