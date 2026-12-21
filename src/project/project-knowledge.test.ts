// DESKTOP-PROJECT-KNOWLEDGE — expectations are literals written from the fixtures below, never from product constants.
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { resetElanousConfigDir, setElanousConfigDir } from '../elanous-config-dir.js';
import { createSession } from '../session/index.js';
import { ProjectStore } from './project-store.js';
import { ProjectKnowledge, getProjectKnowledge, parseProjectKnowledgePolicy, type ProjectKnowledgePolicy } from './project-knowledge.js';
import { resolveSessionProjectContext, resolveSessionProjectKnowledge, PROJECT_READ_HINT } from './session-context.js';

let root: string;
let store: ProjectKnowledge | null = null;
const saved = { session: process.env.ELANOUS_SESSION_ROOT, state: process.env.ELANOUS_STATE_DIR };

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'project-knowledge-'));
  setElanousConfigDir(join(root, 'config'));
  process.env.ELANOUS_SESSION_ROOT = join(root, 'sessions');
  process.env.ELANOUS_STATE_DIR = join(root, 'state');
});
afterEach(() => {
  store?.close();
  store = null;
  resetElanousConfigDir();
  for (const [key, value] of [['ELANOUS_SESSION_ROOT', saved.session], ['ELANOUS_STATE_DIR', saved.state]] as const) {
    if (value === undefined) delete process.env[key]; else process.env[key] = value;
  }
  rmSync(root, { recursive: true, force: true });
});

const POLICY: ProjectKnowledgePolicy = parseProjectKnowledgePolicy({
  version: 1,
  project_knowledge: {
    chunk_chars: 400, top_k: 3, candidate_pool: 20, min_vector_similarity: 0.25, max_file_bytes: 4096, max_chat_raw_bytes: 8192, // 출처: 내부 문서 `DESKTOP-APP` — fixture value, not a bound
    max_context_chars: 3000, max_instructions_chars: 500, max_files_per_folder: 10, resync_interval_seconds: 0, // 출처: 내부 문서 `DESKTOP-APP` — fixture value, not a bound
    query_suffixes: ['된', '은', '는'], query_stop_words: ['보여줘'], read_max_rows: 100, read_max_files: 20, // fixture values, not bounds
  },
});

function project(name: string): { id: string; folder: string } {
  const folder = join(root, name);
  mkdirSync(folder, { recursive: true });
  const p = new ProjectStore(join(root, 'config')).create({ name, primaryFolder: folder });
  return { id: p.id, folder };
}

function open(): ProjectKnowledge {
  store = new ProjectKnowledge({ configRoot: join(root, 'config'), dbPath: join(root, 'knowledge.db'), policy: POLICY });
  return store;
}

const enc = (s: string): Uint8Array => new TextEncoder().encode(s);

/** A minimal two-page PDF (one text line per page) with a correct xref table. */
function twoPagePdf(page1: string, page2: string): Uint8Array {
  const objs = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R 4 0 R] /Count 2 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 7 0 R >> >> /Contents 5 0 R >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 7 0 R >> >> /Contents 6 0 R >>',
  ];
  for (const text of [page1, page2]) {
    const stream = `BT /F1 12 Tf 72 700 Td (${text}) Tj ET`;
    objs.push(`<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`);
  }
  objs.push('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>');
  let out = '%PDF-1.4\n';
  const offsets: number[] = [];
  objs.forEach((body, i) => { offsets.push(out.length); out += `${i + 1} 0 obj\n${body}\nendobj\n`; });
  const xref = out.length;
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}`;
  out += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return enc(out);
}

test('dropped files are indexed and a question retrieves the right passage with a file citation', async () => {
  const a = project('acme');
  const k = open();
  await k.addUpload(a.id, 'refund-policy.md', enc('# Refunds\nAnnual plans can be refunded within 30 days.\nMonthly plans are not refundable.\nContact billing@acme.test for refunds.\n'));
  await k.addUpload(a.id, 'office.txt', enc('The Acme office is in Busan.\nOpening hours are 9 to 6.\n'));
  await k.addUpload(a.id, 'prices.csv', enc('plan,price\nstarter,9\nteam,29\n'));

  const entries = k.list(a.id);
  expect(entries.map((e) => [e.name, e.status])).toEqual([
    ['refund-policy.md', 'indexed'], ['office.txt', 'indexed'], ['prices.csv', 'indexed'],
  ]);
  expect(entries.every((e) => e.chunks >= 1 && e.bytes > 0)).toBe(true);

  const hits = k.search(a.id, 'How many days do I have to refund an annual plan?');
  expect(hits[0]!.name).toBe('refund-policy.md');
  expect(hits[0]!.locator).toBe('lines 1–4');
  expect(hits[0]!.text).toContain('within 30 days');

  const turn = k.turnKnowledge(a.id, 'Where is the office?');
  expect(turn!.hits[0]!.name).toBe('office.txt');
  expect(turn!.block).toContain('[1] office.txt · lines 1–2');
  expect(turn!.block).toContain('The Acme office is in Busan.');
});

test('PDF pages are cited by page number', async () => {
  const a = project('papers');
  const k = open();
  const entry = await k.addUpload(a.id, 'handbook.pdf', twoPagePdf('Vacation is fifteen days per year', 'Parking is free in lot C'));
  expect(entry.status).toBe('indexed');
  const hits = k.search(a.id, 'Where is parking?');
  expect(hits[0]!.name).toBe('handbook.pdf');
  expect(hits[0]!.locator).toBe('p. 2');
  expect(hits[0]!.text).toContain('Parking is free in lot C');
});

test('project A never sees project B files unless B is named explicitly (cross-project suggestion)', async () => {
  const a = project('alpha');
  const b = project('beta');
  const k = open();
  await k.addUpload(a.id, 'alpha-notes.md', enc('The launch codename is Falcon.\n'));
  await k.addUpload(b.id, 'beta-notes.md', enc('The launch codename is Heron.\n'));

  expect(k.search(a.id, 'launch codename').map((h) => h.name)).toEqual(['alpha-notes.md']);
  expect(k.search(b.id, 'launch codename').map((h) => h.name)).toEqual(['beta-notes.md']);
  expect(k.search(a.id, 'Heron').map((h) => h.name)).toEqual([]);
  const cross = k.search(a.id, 'launch codename', { alsoProjects: [b.id] });
  expect(cross.map((h) => h.name).sort()).toEqual(['alpha-notes.md', 'beta-notes.md']);
});

test('changes are re-indexed incrementally; deleted and removed files leave the index', async () => {
  const a = project('incremental');
  const k = open();
  const file = join(a.folder, 'menu.md');
  writeFileSync(file, 'Today the soup is tomato.\n');
  const entry = await k.addPath(a.id, file);
  expect(entry.origin).toBe('path');
  expect(k.search(a.id, 'soup')[0]!.text).toContain('tomato');

  expect(await k.sync(a.id)).toEqual({ indexed: 0, removed: 0, unchanged: 1, failed: 0 });

  writeFileSync(file, 'Today the soup is pumpkin and extra long now.\n');
  expect((await k.sync(a.id)).indexed).toBe(1);
  expect(k.search(a.id, 'soup').map((h) => h.text)).toEqual(['Today the soup is pumpkin and extra long now.']);

  unlinkSync(file);
  await k.sync(a.id);
  expect(k.list(a.id)[0]!.status).toBe('missing');
  expect(k.search(a.id, 'soup')).toEqual([]);

  await k.addUpload(a.id, 'drinks.md', enc('Lemonade is sold out.\n'));
  const drinks = k.list(a.id).find((e) => e.name === 'drinks.md')!;
  expect(k.remove(a.id, drinks.id)).toBe(true);
  expect(k.search(a.id, 'lemonade')).toEqual([]);
});

test('a folder is walked for supported files; limits and unsupported types are reported in English', async () => {
  const a = project('folder');
  const k = open();
  const docs = join(a.folder, 'docs');
  mkdirSync(join(docs, 'node_modules'), { recursive: true });
  writeFileSync(join(docs, 'setup.md'), 'Run the installer twice.\n');
  writeFileSync(join(docs, 'tool.ts'), 'export const retries = 3;\n');
  writeFileSync(join(docs, 'image.png'), 'not text');
  writeFileSync(join(docs, 'node_modules', 'dep.md'), 'ignored dependency readme\n');
  const entry = await k.addPath(a.id, docs);
  expect(entry.type).toBe('folder');
  expect(entry.files).toBe(2);
  expect(k.search(a.id, 'installer')[0]!.name).toBe('docs/setup.md');
  expect(k.search(a.id, 'dependency readme')).toEqual([]);

  await expect(k.addUpload(a.id, 'photo.png', enc('x'))).rejects.toThrow('Unsupported file type: .png');
  await expect(k.addUpload(a.id, 'big.txt', new Uint8Array(5000))).rejects.toThrow('File is larger than 4 KB.');
  expect(() => k.writeInstructions(a.id, 'x'.repeat(501))).toThrow('Instructions are longer than 500 characters.');
});

test('instructions and retrieved passages reach every turn of the project conversation', async () => {
  const a = project('turns');
  const other = project('other');
  // The process-wide store the turn path uses (config dir + ELANOUS_STATE_DIR knowledge.db from beforeEach).
  const k = getProjectKnowledge();
  k.writeInstructions(a.id, 'Answer in formal English. Mention the policy name.');
  await k.addUpload(a.id, 'leave.md', enc('Parental leave is twelve weeks at full pay.\n'));

  const session = createSession({ projectId: a.id });
  const ctx = resolveSessionProjectContext(session.id)!;
  expect(ctx.panelInstructions).toBe('Project instructions (set in the Elanous Project panel):\nAnswer in formal English. Mention the policy name.');
  expect(ctx.instructions).toBe(ctx.panelInstructions);

  const block = resolveSessionProjectKnowledge(session.id, 'How long is parental leave?')!;
  expect(block).toContain('[1] leave.md · line 1');
  expect(block).toContain('Parental leave is twelve weeks at full pay.');

  const otherSession = createSession({ projectId: other.id });
  // Another project's file is never cited; the project turn still names its read tool (PROJECT-CHAT-READ).
  const otherBlock = resolveSessionProjectKnowledge(otherSession.id, 'How long is parental leave?') ?? '';
  expect(otherBlock).not.toContain('Parental leave');
  expect(otherBlock).toBe('');
  expect(block).toContain(PROJECT_READ_HINT);
  expect(resolveSessionProjectKnowledge(createSession().id, 'How long is parental leave?')).toBeUndefined();
});

test('policy numbers are validated (fail closed)', () => {
  expect(() => parseProjectKnowledgePolicy({ version: 1, project_knowledge: { min_vector_similarity: 0.2, chunk_chars: 10 } }))
    .toThrow('project-knowledge policy: chunk_chars must be an integer >= 200');
  expect(() => parseProjectKnowledgePolicy({ version: 2 })).toThrow('project-knowledge policy: version must be 1');
});
