import { expect, test } from 'bun:test';
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildCloudExitSummary } from './cloud-leave-list.js';
import { generateStructuredDesign } from './structured-design.js';

const ICON = {
  run: 'Unique Icons/Cloud Run/PNG/CloudRun-512-color-rgb.png',
  sql: 'Unique Icons/Cloud SQL/PNG/CloudSQL-512-color.png',
  storage: 'Unique Icons/Cloud Storage/PNG/Cloud_Storage-512-color.png',
  spanner: 'Unique Icons/Cloud Spanner/PNG/CloudSpanner-512-color.png',
  integration: 'Category Icons/Integration Services/PNG/IntegrationServices-512-color.png',
};

function baseDesign(provider: 'gcp' | 'local', nodes: Array<Record<string, unknown>>) {
  return {
    schemaVersion: 1,
    title: 'Booking App',
    version: '1.0',
    summary: 'Booking app design',
    background: 'Simple booking service',
    deployment: { provider, project: 'p1', region: 'asia-northeast3', vpc: 'main-vpc' },
    nodes,
    flows: [
      { from: nodes[0]!.id, to: nodes[1]!.id, label: 'request', kind: 'sync' },
      { from: nodes[1]!.id, to: nodes[2]!.id, label: 'store', kind: 'sync' },
    ],
    requirements: [{ id: 'R1', kind: 'functional', statement: 'Store bookings', verification: 'test' }],
    security: [{ class: 'internal', data: 'bookings', controls: 'auth' }],
    capacity: [{ item: 'requests', assumption: '100/day', verification: 'load' }],
    costs: [{ item: 'compute', formula: 'flat', monthlyUsd: 0 }],
    savings: [{ name: 'local', mechanism: 'single host', guardrail: 'backup' }],
    alternatives: [{ name: 'local', when: 'small', tradeoff: 'manual' }],
    decisions: [{ id: 'D1', decision: 'pick storage', rationale: 'simple', revisit: 'growth' }],
    references: [{ title: 'leave-again', url: 'https://cloud.google.com/exit-cloud' }],
  };
}

test('cloud design with database and files ends with exit summary from pack', () => {
  const design = baseDesign('gcp', [
    { id: 'users', label: 'Users', service: 'Browser clients', layer: 'users', zone: 'external' },
    { id: 'app', label: 'App', service: 'Cloud Run', layer: 'application', zone: 'project', icon: ICON.run },
    { id: 'db', label: 'Database', service: 'Cloud SQL', layer: 'data', zone: 'project', icon: ICON.sql },
    { id: 'files', label: 'Files', service: 'Cloud Storage', layer: 'data', zone: 'project', icon: ICON.storage },
    { id: 'queue', label: 'Queue', service: 'Pub/Sub', layer: 'data', zone: 'project', icon: ICON.integration },
  ]);
  const first = generateStructuredDesign(design);
  const second = generateStructuredDesign(design);
  expect(first).toEqual(second);
  expect(first.html).toContain('data-el="design.cloud.leave-list"');
  // 출처: #64351 — SQL must occur inside the exit section, after the start of the HTML document.
  expect(first.html.indexOf('Cloud SQL', first.html.indexOf('data-el="design.cloud.leave-list"'))).toBeGreaterThan(0);
  expect(first.html.slice(first.html.indexOf('data-el="design.cloud.leave-list"'))).toContain('Cloud Storage');
  expect(first.hardParts).toEqual([]);
  expect(first.hardPartWarning).toBeNull();
  expect(first.exitSummary.map(e => [e.service, e.difficulty, e.leaveWhen])).toEqual([
    ['Cloud Run', 'easy', 'one computer holds the measured peak'],
    ['Cloud SQL', 'easy', 'a daily copy on one computer is enough'],
    ['Cloud Storage', 'easy', 'files and their copy fit on one disk'],
    ['Pub/Sub', 'middle', 'few tasks a day'],
  ]);
  expect(first.exitSummary.find(e => e.service === 'Cloud SQL')?.exportHow).toContain('pg_dump');
  expect(first.exitSummary.find(e => e.service === 'Cloud Storage')?.exportHow).toContain('Download files to a local folder');
});

test('hard cloud part is disclosed before the choice and in the exit summary', () => {
  const design = baseDesign('gcp', [
    { id: 'users', label: 'Users', service: 'Browser clients', layer: 'users', zone: 'external' },
    { id: 'app', label: 'App', service: 'Cloud Run', layer: 'application', zone: 'project', icon: ICON.run },
    { id: 'db', label: 'Database', service: 'Spanner', layer: 'data', zone: 'project', icon: ICON.spanner },
    { id: 'files', label: 'Files', service: 'Cloud Storage', layer: 'data', zone: 'project', icon: ICON.storage },
  ]);
  const out = generateStructuredDesign(design);
  // 출처: #64351 — the warning is rendered after the start of the HTML document.
  expect(out.html.indexOf('data-el="design.cloud.hard-leave-warning"')).toBeGreaterThan(0);
  expect(out.html.indexOf('data-el="design.cloud.hard-leave-warning"')).toBeLessThan(out.html.indexOf('<h2>대안</h2>'));
  expect(out.html.slice(out.html.indexOf('data-el="design.cloud.leave-list"'))).toContain('Spanner');
  expect(out.hardParts).toEqual(['Spanner']);
  expect(out.hardPartWarning).toContain('Spanner');
  expect(out.exitSummary.find(e => e.service === 'Spanner')?.difficulty).toBe('hard');
});

test('saved ticketing bundle and hard disclosure share the generated output contract', () => {
  const root = join(import.meta.dir, '../../..');
  const input = JSON.parse(readFileSync(join(root, 'plugins/architecture-deliverables/examples/structured-ticketing-pro.json'), 'utf8'));
  const saved = readFileSync(join(root, 'docs/samples/architecture-deliverables/sysarch-pro-ticketing/architecture.html'), 'utf8');
  expect(generateStructuredDesign(input).html).toBe(saved);
  const hard = baseDesign('gcp', [
    { id: 'users', label: 'Users', service: 'Browser clients', layer: 'users', zone: 'external' },
    { id: 'app', label: 'App', service: 'Cloud Run', layer: 'application', zone: 'project', icon: ICON.run },
    { id: 'db', label: 'Database', service: 'Spanner', layer: 'data', zone: 'project', icon: ICON.spanner },
    { id: 'files', label: 'Files', service: 'Cloud Storage', layer: 'data', zone: 'project', icon: ICON.storage },
  ]);
  const out = generateStructuredDesign(hard);
  expect(out.html).toContain('data-el="design.cloud.hard-leave-warning"');
  expect(out.html.indexOf('data-el="design.cloud.hard-leave-warning"')).toBeLessThan(out.html.indexOf('<h2>대안</h2>'));
  expect(out.html).toContain('data-el="design.cloud.leave-list"');
  expect(out.hardParts).toEqual(['Spanner']);
});

test('local design without cloud parts has no exit summary or warning', () => {
  const design = baseDesign('local', [
    { id: 'users', label: 'Users', service: 'Browser clients', layer: 'users', zone: 'external' },
    { id: 'app', label: 'App', service: 'One process', layer: 'application', zone: 'vpc' },
    { id: 'db', label: 'Database', service: 'SQLite file', layer: 'data', zone: 'vpc' },
    { id: 'files', label: 'Files', service: 'Local folder', layer: 'data', zone: 'vpc' },
  ]);
  const out = generateStructuredDesign(design);
  expect(out.html).not.toContain('data-el="design.cloud.leave-list"');
  expect(out.exitSummary).toEqual([]);
  expect(out.hardParts).toEqual([]);
  expect(out.hardPartWarning).toBeNull();
});

test('missing pack fails loudly rather than returning empty exit summary', () => {
  const missing = mkdtempSync(join(tmpdir(), 'missing-pack-'));
  try {
    expect(() => buildCloudExitSummary('gcp', [{ id: 'db', label: 'DB', service: 'Cloud SQL', layer: 'data', zone: 'project' }], missing)).toThrow();
  } finally {
    rmSync(missing, { recursive: true, force: true });
  }
});


test('exit guidance and leave conditions are read from the pack', () => {
  const root = mkdtempSync(join(tmpdir(), 'exit-pack-'));
  try {
    cpSync(join(import.meta.dir, '../../../packs/cloud-expansion'), root, { recursive: true });
    const cardPath = join(root, 'content/leave-again.json');
    const card = JSON.parse(readFileSync(cardPath, 'utf8'));
    const tablePath = join(root, 'references/building-blocks.json');
    const table = JSON.parse(readFileSync(tablePath, 'utf8'));
    const rule = card.exit_guidance.files;
    rule.export_how = 'Fixture file export';
    rule.difficulty = 'hard';
    table.blocks.find((block: { id: string }) => block.id === 'files').leave_when = 'Fixture condition';
    writeFileSync(cardPath, JSON.stringify(card));
    writeFileSync(tablePath, JSON.stringify(table));
    const result = buildCloudExitSummary('gcp', [{ id: 'f', label: 'Files', service: 'Cloud Storage', layer: 'data', zone: 'project' }], root);
    expect(result.entries[0]).toMatchObject({ exportHow: 'Fixture file export', difficulty: 'hard', leaveWhen: 'Fixture condition' });
    expect(result.hardPartWarning).toContain('Cloud Storage');
  } finally { rmSync(root, { recursive: true, force: true }); }
});
