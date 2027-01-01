import { expect, test } from 'bun:test';
import { planDocuments } from './write-set.js';

const markdown = [
  '## context\n### SCR-booking\nBooking screen.',
  '## dataModel\n### TBL-booking\nBooking record.\n```mermaid\nerDiagram\n BOOKING {\n string id\n }\n```',
  '## api\n### API-book\nPOST /bookings',
  '## sequences\n```mermaid\nsequenceDiagram\n Browser->>API: Book\n```',
  '## deployment\nRuns locally.',
  '## security\nValidate input.',
  '## tradeOffs\n### NFR-1\nOne local instance.',
  '## operations\nHealth check.',
].join('\n');

test('maps the architecture and assumptions to readable documents and diagram text', () => {
  const docs = planDocuments({ ask: 'Booking app', assumptions: [{ statement: 'REQ-1: Book an appointment' }], markdown });
  expect(Object.keys(docs)).toHaveLength(11);
  expect(docs['01-requirements.md']).toContain('REQ-1');
  expect(docs['02-ux.md']).toContain('SCR-booking');
  expect(docs['04-backend.md']).toContain('API-book');
  expect(docs['05-data.md']).toContain('TBL-booking');
  expect(docs['sequence.mmd']).toStartWith('sequenceDiagram');
  expect(docs['data.mmd']).toStartWith('erDiagram');
});

test('explicit absence of a database is represented as one sentence', () => {
  const docs = planDocuments({ ask: 'Static page', assumptions: [], markdown: markdown.replace(/## dataModel[\s\S]*?(?=## api)/u, '## dataModel\nThis plan uses no database.\n') });
  expect(docs['05-data.md']).toBe('This plan does not use a database.\n');
  expect(docs['data.mmd']).toBeUndefined();
});

test('existing documents are retained and new versions are offered beside them', async () => {
  const { mkdtemp, readFile, writeFile, rm, readdir } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const { writeSet } = await import('./write-set.js');
  const folder = await mkdtemp(join(tmpdir(), 'write-set-'));
  try {
    const plan = { ask: 'Booking app', assumptions: [{ statement: 'Book an appointment' }], markdown };
    await writeSet(folder, plan);
    await writeFile(join(folder, 'docs/01-requirements.md'), 'My edit\n');
    const result = await writeSet(folder, plan);
    expect(await readFile(join(folder, 'docs/01-requirements.md'), 'utf8')).toBe('My edit\n');
    expect(result.proposals).toEqual([{ path: 'docs/01-requirements.md', proposal: 'docs/01-requirements.proposal.md', reason: 'changed' }]);
    expect(await readFile(join(folder, 'docs/01-requirements.proposal.md'), 'utf8')).toContain('Book an appointment');
    await writeSet(folder, { ...plan, assumptions: [{ statement: 'Book two appointments' }] });
    expect(await readdir(join(folder, 'docs'))).toContain('01-requirements.proposal-2.md');
    expect(await readFile(join(folder, 'docs/01-requirements.proposal.md'), 'utf8')).toContain('Book an appointment');
  } finally { await rm(folder, { recursive: true, force: true }); }
});

test('replanning changes an untouched runs document and preserves a personal edit', async () => {
  const { mkdtemp, readFile, writeFile, rm, readdir } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const { writeSet } = await import('./write-set.js');
  const folder = await mkdtemp(join(tmpdir(), 'runs-replan-'));
  const base = { ask: 'Booking app', assumptions: [{ statement: 'assumed: Step a: This computer can run the app natively.' }], markdown };
  const always = { ...base, assumptions: [{ statement: 'assumed: Step c: The app must run while this computer is off.' }] };
  try {
    await writeSet(folder, base);
    await writeSet(folder, always);
    const path = join(folder, 'docs/06-runs.md');
    const updated = await readFile(path, 'utf8');
    expect(updated).toContain('# Runs on a joined computer (step c)');
    expect(updated).toContain('Before: step a.');
    await writeSet(folder, always);
    expect(await readFile(path, 'utf8')).toBe(updated);
    expect((await readdir(join(folder, 'docs'))).filter(name => name.startsWith('06-runs.proposal'))).toEqual([]);
    await writeFile(path, updated + 'My notes.\n');
    await writeSet(folder, base);
    expect(await readFile(path, 'utf8')).toBe(updated + 'My notes.\n');
    expect(await readFile(join(folder, 'docs/06-runs.proposal.md'), 'utf8')).toContain('# Runs on this computer (step a)');
  } finally { await rm(folder, { recursive: true, force: true }); }
});
