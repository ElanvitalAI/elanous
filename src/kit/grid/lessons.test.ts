import { expect, test } from 'bun:test';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { Database } from 'bun:sqlite';
import { envelope } from '../../ux-sim/sim-world/fleet/grid-work-envelope.js';
import { lessonSafe, recallLessons, recordLessons } from './lessons.js';
import { envelopeId, readReceipt } from './envelope.js';
import { chunkOf } from '../../ux-sim/sim-world/fleet/grid-borrows.js';
import { goalOfJob } from './carry.js';
import { goalOf } from './captain-live.js';

const work = envelope({ skills: [] });
function setup() { const root = mkdtempSync(join(tmpdir(), 'grid-lessons-')); mkdirSync(join(root, 'land-graph')); writeFileSync(join(root, 'land-graph', 'customer-names.txt'), 'Example Customer\n'); return root; }

test('HQ refuses unsafe and unknown names and retains each distinct evidence on retry', () => {
  const root = setup();
  try {
    expect(lessonSafe(root, 'Use Example Customer', ['worker-one'])).toBe(false);
    expect(lessonSafe(root, 'Use worker-one', ['worker-one'])).toBe(false);
    expect(lessonSafe(root, 'db_password example123456', ['worker-one'])).toBe(false);
    expect(lessonSafe(root, '', [])).toBe(false);
    for (const text of ['Use Example Customer', 'Use worker-one', 'db_password example123456']) recordLessons(root, 'b', work, envelopeId(work), [{ text, evidence: 'proof' }], ['worker-one']);
    expect(recallLessons(root, ['worker-one'])).toEqual([]);
    for (let i = 0; i < 2; i++) recordLessons(root, 'b', work, envelopeId(work), [{ text: 'Check first', evidence: 'proof' }], ['worker-one']);
    recordLessons(root, 'b', work, envelopeId(work), [{ text: 'Check first', evidence: 'another proof' }], ['worker-one']);
    expect(recallLessons(root, ['worker-one'])[0]?.evidence.map(e => e.evidence)).toEqual(['another proof', 'proof']);
    rmSync(join(root, 'land-graph', 'customer-names.txt'));
    expect(recallLessons(root, ['worker-one'])).toEqual([]);
    expect(lessonSafe(root, 'Check first', [])).toBe(false);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('two carrier processes and a rolled back interruption preserve one entry and both evidence rows', async () => {
  const root = setup();
  try {
    const id = envelopeId(work), module = resolve('src/kit/grid/lessons.ts');
    const code = `import { recordLessons } from ${JSON.stringify(module)}; const [root, id, evidence] = process.argv.slice(1); recordLessons(root, 'batch', { kind: 'type-fix' }, id, [{ text: 'Check first', evidence }], []);`;
    const run = (evidence: string) => new Promise<number | null>((done, fail) => { const p = spawn(process.execPath, ['-e', code, root, id, evidence], { stdio: 'ignore' }); p.on('error', fail); p.on('close', done); });
    expect(await Promise.all([run('first'), run('second')])).toEqual([0, 0]);
    const db = new Database(join(root, 'memory', 'grid-lessons.sqlite'));
    db.run('BEGIN'); db.run("INSERT INTO evidence VALUES ('type-fix', 'Check first', 'batch', 'cut', 'unfinished')"); db.run('ROLLBACK'); db.close();
    expect(await run('first')).toBe(0);
    const rows = recallLessons(root, []); expect(rows).toHaveLength(1); expect(rows[0]?.evidence.map(e => e.evidence)).toEqual(['first', 'second']);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('local and borrowed bodies receive both remembered lessons and pinned skills', async () => {
  const root = mkdtempSync(join(tmpdir(), 'grid-lesson-skill-'));
  try {
    const skill = { name: 'demo', version: '1.2.3', sha256: '7cfb59364a3813c06cb860c590c53d4102af254deef35708a5d49837860814d3' };
    const c = await chunkOf(root, 'both', { pieces: 1, hosts: 1, want: 0,
      files: { 'plugins/demo/plugin.json': JSON.stringify({ version: '1.2.3', contributes: { skills: [{ id: 'demo', path: './skills/demo/SKILL.md' }] } }), 'plugins/demo/skills/demo/SKILL.md': 'Read carefully.\n' },
      work: i => envelope({ do: `Make piece ${i}.`, write: [`src/p${i}.ts`], skills: [skill] }), lesson: () => undefined });
    const lessons = [
      { kind: 'type-fix', text: 'Check first', evidence: [{ batch: 'earlier', envelope: 'prior', evidence: 'proof' }] },
      { kind: 'different-kind', text: 'Unrelated lesson', evidence: [{ batch: 'earlier', envelope: 'other', evidence: 'proof' }] },
    ];
    writeFileSync(join(c.w.dir, 'lessons.json'), JSON.stringify(lessons));
    expect((await c.run()).done).toBe(1);
    expect(c.w.goals[0]).toContain('Check first');
    expect(c.w.goals[0]).not.toContain('Unrelated lesson');
    expect(c.w.goals[0]).toContain('| Read carefully.');
    const e = c.work[0]!, chunk = c.book.chunk;
    const job = { name: 'job', seat: 'seat', epoch: 1, residence: 'place', goal: { id: goalOf(chunk, [e]).id, base: c.w.base }, pieces: [envelopeId(e)] };
    const borrowed = goalOfJob(c.w.repo('hq'), chunk, job, lessons);
    expect('no' in borrowed).toBe(false);
    if ('no' in borrowed) throw new Error(borrowed.no);
    expect(borrowed.goal).toContain('Check first');
    expect(borrowed.goal).not.toContain('Unrelated lesson');
    expect(borrowed.goal).toContain('| Read carefully.');
    const missing = { ...e, skills: [{ ...skill, sha256: '0'.repeat(64) }] };
    const badChunk = { ...chunk, envelopes: [missing] };
    const refused = goalOfJob(c.w.repo('hq'), badChunk, { ...job, pieces: [envelopeId(missing)] }, lessons);
    expect(refused).toEqual({ no: 'skill demo hash does not match', keep: true });
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 120000);

test('sequential same-file work carries both the prior change and the remembered lesson', async () => {
  const root = mkdtempSync(join(tmpdir(), 'grid-lesson-line-'));
  try {
    const texts = ['a'.repeat(40_000), 'b'.repeat(40_000)];
    const pins = texts.map((text, i) => ({ name: `skill${i}`, version: '1.2.3', sha256: createHash('sha256').update(text).digest('hex') }));
    const c = await chunkOf(root, 'line', { pieces: 2, hosts: 0, want: 0, lesson: () => undefined,
      files: { 'plugins/demo/plugin.json': JSON.stringify({ version: '1.2.3', contributes: { skills: pins.map(p => ({ id: p.name, path: `./skills/${p.name}/SKILL.md` })) } }), 'plugins/demo/skills/skill0/SKILL.md': texts[0]!, 'plugins/demo/skills/skill1/SKILL.md': texts[1]! },
      work: i => envelope({ do: `Make piece ${i}.`, write: ['src/shared.ts'], skills: [pins[i]!] }) });
    writeFileSync(join(c.w.dir, 'lessons.json'), JSON.stringify([{ kind: 'type-fix', text: 'Check first', evidence: [{ batch: 'earlier', envelope: 'prior', evidence: 'proof' }] }]));
    expect((await c.run()).done).toBe(2);
    expect(c.w.goals).toHaveLength(2);
    expect(c.w.goals[1]).toContain('Another piece on the same files is done, and its commits are here. Keep what they changed.');
    expect(c.w.goals[1]).toContain('Check first');
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 120000);

test('part-list goals retain recalled lessons and their specialized instructions', () => {
  const part = { ...work, kind: 'part-lists' };
  const lessons = [{ text: 'Check first', evidence: [{ batch: 'earlier', envelope: 'prior', evidence: 'proof' }] }];
  const goal = goalOf({ batch: 'batch', base: 'a'.repeat(40) }, [part], undefined, undefined, new Map([['part-lists', lessons]])).goal;
  expect(goal).toContain('Check first');
  expect(goal).toContain('Use only the contract rows. Do not write a scene or product code.');
  expect(goal).not.toContain('For each goal document you write');
});

test('broken lesson lines and absent or wrong receipts do not propose a lesson', () => {
  const id = envelopeId(work);
  expect(readReceipt(work, `GRID_RECEIPT ${id}\nlesson broken\nGRID_END`).lessons).toBeUndefined();
  expect(readReceipt(work, `GRID_RECEIPT ${'0'.repeat(64)}\nlesson {"text":"Check first","evidence":"proof"}\nGRID_END`).lessons).toBeUndefined();
  expect(readReceipt(work, '').complete).toBe(false);
});
