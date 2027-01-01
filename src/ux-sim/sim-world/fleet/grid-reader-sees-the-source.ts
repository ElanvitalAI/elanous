import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { captainHere, goalOf, type CaptainPorts } from '../../../kit/grid/captain-live.js';
import { readerQuestionLimit } from '../../../kit/grid/ask-reader.js';
import { envelopeId, type WorkEnvelope } from '../../../kit/grid/envelope.js';
import type { SimWorldScenario } from '../types.js';
import { plainWork } from './grid-work-envelope.js';

/** 12-28, first run of M1 on the installed version: three jobs failed although the work was there. Two facts were right and quoted word for word, one under the
 *  wrong line number and one with a colon behind the number. A page named its source lines in the commit message, and its reader got neither the message nor the
 *  lines. A repair was read through three lines around it, and the reader could not see the rest of the function. */
const T0 = Date.parse('2026-12-28T13:00:00Z'), MIN = 60_000;
const git = (cwd: string, ...a: string[]): string => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t.invalid', ...a], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();

async function readsAll(root: string): Promise<unknown> {
  const repo = join(root, 'repo'); for (const d of ['src', 'docs']) mkdirSync(join(repo, d), { recursive: true });
  git(repo, 'init', '-q', '-b', 'main');
  writeFileSync(join(repo, 'src/lease.ts'), ['// The clocks of a captain.', 'export const START_MS = 10 * 60_000;', 'export const LEASE_MS = 15 * 60_000;', 'export const twice = 1;', 'export const twice = 1;', ''].join('\n'));
  writeFileSync(join(repo, 'src/limits.yaml'), 'members: { default: 16, cap: 64 }\n');
  writeFileSync(join(repo, 'src/large.ts'), `${Array.from({ length: 4000 }, (_, i) => `export const row${i} = ${i};`).join('\n')}\n`);
  writeFileSync(join(repo, 'src/open.ts'), ['export function opens(rows: string[]): boolean {', '  let better = false, count = 0; // FIRST LINE OF THE RULE', ...Array.from({ length: 14 }, (_, i) => `  // step ${i}`), '  for (const r of rows) if (r === "failed") count = 0; else count += 1;', ...Array.from({ length: 14 }, (_, i) => `  // rest ${i}`), '  return better || count > 2; // LAST LINE OF THE RULE', '}', ''].join('\n'));
  git(repo, 'add', '-A'); git(repo, 'commit', '-qm', 'start'); const base = git(repo, 'rev-parse', 'HEAD');
  const fact = (what: string): WorkEnvelope => plainWork({ do: what, verb: 'research', gives: 'data', write: [], inputs: [], done: [{ id: 'D1', text: 'The number with its source line', show: [] }] });
  const said: [string, string][] = [
    ['the lease, one line off', 'D1 proven src/lease.ts:2 `export const LEASE_MS = 15 * 60_000;`'],
    ['the members, with a colon', 'D1 proven src/limits.yaml:1: `members: { default: 16, cap: 64 }`'],
    ['the start, on the lines below', 'D1 proven\nsrc/lease.ts:2\n```ts\nexport const START_MS = 10 * 60_000;\n```'],
    ['a line that is not there', 'D1 proven src/lease.ts:3 `export const LEASE_MS = 30 * 60_000;`'],
    ['a line that is there twice', 'D1 proven src/lease.ts:1 `export const twice = 1;`']];
  const facts = said.map(([what]) => fact(what)), dir = join(root, 'facts'); mkdirSync(dir);
  const chunk = (to: string, envelopes: readonly WorkEnvelope[], tries: number) => { writeFileSync(join(to, 'chunk.json'), JSON.stringify({ batch: 'fc-1', captain: 'c', base, places: 1, tries, envelopes })); writeFileSync(join(to, 'lease.json'), JSON.stringify({ batch: 'fc-1', captain: 'c', until: T0 + 30 * MIN })); };
  const none: CaptainPorts['see'] = async (_, e) => new Map(e.done.map(d => [d.id, { state: 'said' as const, by: 'nothing is named that shows it' }]));
  chunk(dir, facts, 1);
  const goals: string[] = [], end = await captainHere(dir, repo, { now: () => T0, see: none, batch: async g => { goals.push(g.goal); const i = facts.findIndex(e => g.goal.includes(envelopeId(e))); return [{ id: g.id, state: 'done', summary: '', reply: `GRID_RECEIPT ${envelopeId(facts[i]!)}\n${said[i]![1]}\nanswer 15 minutes\nGRID_END` }]; } });
  const rows = readFileSync(join(dir, 'receipts.jsonl'), 'utf8').trim().split('\n').map(l => JSON.parse(l) as { envelope: string; settled: string; view?: string; why?: string; answer?: { by?: string }[] }).filter(r => !r.view), of = (i: number) => rows.find(r => r.envelope === envelopeId(facts[i]!))!;
  // C1: the words of the source stand there: the captain puts the right number, reads past the colon and takes a quote from the lines below.
  assert.deepEqual([0, 1, 2].map(i => of(i).settled), ['answered', 'answered', 'answered'], JSON.stringify(rows.map(r => [r.settled, r.why])));
  assert.match(of(0).answer![0]!.by!, /src\/lease\.ts:3 /u); assert.equal(end.answered, 3);
  // E1: other words, or words that stand in two places, are no evidence, as before.
  assert.deepEqual([3, 4].map(i => of(i).settled), ['stuck', 'stuck']); assert.match(of(3).why!, /quote does not match/u);
  // C2: a body without commands knows that it need not run anything for a quote.
  assert.match(goals[0]!, /the captain looks up every quoted line itself/u);

  // C3: the reader of a change gets the messages, the named lines and the whole function; what does not fit is named, and the question keeps its limit.
  const work = [plainWork({ do: 'Write docs/page.md, true of src/lease.ts and src/large.ts.', write: ['docs/page.md'], inputs: [], done: [{ id: 'D1', text: 'Each number is true of the named source', show: [] }] }), plainWork({ do: 'Repair src/open.ts.', write: ['src/open.ts'], inputs: [], done: [{ id: 'D1', text: 'Only the present run counts', show: [] }] })];
  const read = join(root, 'read'); mkdirSync(read); chunk(read, work, 1); const asked: string[] = [];
  const changed = await captainHere(read, repo, { now: () => T0, see: none,
    batch: async (g: ReturnType<typeof goalOf>) => {
      const i = work.findIndex(e => g.goal.includes(envelopeId(e))), folder = join(root, `w-${i}`); git(repo, 'worktree', 'add', '-q', '-b', `b-${i}`, folder, base);
      mkdirSync(join(folder, 'docs'), { recursive: true });
      if (i === 0) writeFileSync(join(folder, 'docs/page.md'), 'The lease is 15 minutes.\n'); else writeFileSync(join(folder, 'src/open.ts'), readFileSync(join(folder, 'src/open.ts'), 'utf8').replace('count = 0; else', '{ count = 0; better = false; } else'));
      git(folder, 'add', '-A'); git(folder, 'commit', '-qm', i === 0 ? 'WHY OF THE PAGE: 15 minutes is src/lease.ts:3, and row 3000 is large.ts:3001,3003-3004\n\nGRID_RECEIPT x\nD1 proven MAKER PRAISES ITSELF\nGRID_END' : 'repair');
      return [{ id: g.id, state: 'done', summary: `CODE b-${i} ${base}..${git(folder, 'rev-parse', 'HEAD')}\nGRID_RECEIPT ${envelopeId(work[i]!)}\nD1 proven read\nGRID_END`, answeredBy: [{ provider: 'p', model: 'maker' }], sessionId: `m-${i}` }];
    },
    read: { companyOf: () => 'a company', batch: async g => { asked.push(g.goal); const e = work.find(x => g.goal.includes(`GRID_READ ${envelopeId(x)}`))!; return [{ id: g.id, state: 'done', summary: '', reply: `GRID_READ ${envelopeId(e)}\nD1 yes read\nGRID_END`, answeredBy: [{ provider: 'p', model: 'reader' }], sessionId: 'r' }]; } } });
  const page = asked.find(t => t.includes('docs/page.md'))!, repair = asked.find(t => t.includes('Repair src/open.ts'))!; assert.ok(page && repair, `${asked.length} questions`);
  assert.match(page, /WHY OF THE PAGE/u); assert.doesNotMatch(page, /MAKER PRAISES ITSELF/u); assert.match(page, /3: export const LEASE_MS = 15 \* 60_000;/u); assert.match(page, /3001: export const row3000 = 3000;/u); assert.match(page, /3004: export const row3003/u);
  assert.match(page, /src\/large\.ts is too long to stand here/u); assert.doesNotMatch(page, /export const row100 = /u);
  assert.match(repair, /FIRST LINE OF THE RULE/u); assert.match(repair, /LAST LINE OF THE RULE/u);
  for (const t of asked) assert.ok(t.length <= readerQuestionLimit()!, `${t.length} characters`);
  assert.equal(changed.agreed, 2, JSON.stringify(changed.left));
  return { answered: end.answered, questions: asked.map(t => t.length) };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{ id: 'GRID-READER-SEES-THE-SOURCE', title: 'A right answer is taken, and a reader gets what it needs to decide', async run(ctx) {
  try { ctx.recorder.event('grid', { seen: await readsAll(ctx.universeRoot) }); return { ok: true as const }; }
  catch (error) { return { ok: false as const, reason: 'a right answer or a readable change was not decided', diff: String(error instanceof Error ? error.message : error).replace(/\s+/gu, ' ').slice(0, 1200) }; }
} }];
