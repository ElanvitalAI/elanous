import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { captainHere, goalOf } from '../../../kit/grid/captain-live.js';
import { answerEvidence, answerLimit } from '../../../kit/grid/evidence.js';
import { envelopeId, parseEnvelope, toBody } from '../../../kit/grid/envelope.js';
import { envelope, plainWork } from './grid-work-envelope.js';
import type { SimWorldScenario } from '../types.js';

const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-c', 'user.name=test', '-c', 'user.email=test', ...args], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const now = 1800000000000;
async function run(root: string) {
  const repo = join(root, 'repo'), dir = join(root, 'chunk'); mkdirSync(repo, { recursive: true }); mkdirSync(dir);
  git(repo, 'init', '-q'); writeFileSync(join(repo, 'facts.txt'), '  const old = "base";  \nsecond old line\n'); git(repo, 'add', '.'); git(repo, 'commit', '-qm', 'base');
  const base = git(repo, 'rev-parse', 'HEAD');
  writeFileSync(join(repo, 'facts.txt'), '  const name = "head";  \n  `quoted` line here  \nxy\n\n'); git(repo, 'commit', '-qam', 'head');
  const head = git(repo, 'rev-parse', 'HEAD');
  const words = (name: string) => plainWork({ do: name, verb: 'verify', gives: 'document', write: [], inputs: [], about: head, done: [{ id: 'D1', text: 'Review the source' }] });
  const good = words('good'), wrong = words('wrong'), short = words('short'), empty = words('empty'), unsure = words('unsure'), undone = words('undone');
  const { about: _about, ...legacy } = words('legacy');
  const work = [good, wrong, short, empty, unsure, undone, legacy], calls: Record<string, number> = {};
  // 1. A commit alone answers only a condition that names it, and only when it is in the history.
  assert.equal(answerEvidence(repo, head, base, `Commit ${base.slice(0, 12)} is in the history`), null);
  assert.match(answerEvidence(repo, head, base, 'The reader refuses an empty file')!, /does not name/u);
  assert.match(answerEvidence(repo, base, head, `Commit ${head} is in the history`)!, /^commit is not/u);
  // 5. Absent about must not alter the legacy identifier.
  assert.equal(envelopeId(envelope()), '48691491624360e6194fb1bc156956a883b57fd0bf9b2dac0aef92b51ece6d09');
  // 2. Words may name a full head; code may not, nor may malformed hashes.
  assert.ok(parseEnvelope(good).ok); assert.ok(!parseEnvelope({ ...envelope(), about: head }).ok); assert.ok(!parseEnvelope({ ...good, about: 'bad' }).ok);
  assert.match(toBody(good, 'subagent').text, new RegExp(`git show ${head}:<path>`)); assert.ok(goalOf({ batch: 'b', base }, [good]).goal.includes(`git diff ${base} ${head}`));
  // 4. Every state and the free answer are offered to the body.
  for (const term of ['proven', 'not-measured', 'not-done', 'answer']) assert.ok(toBody(good, 'subagent').text.includes(term));
  const chunk = (pieces: typeof work) => writeFileSync(join(dir, 'chunk.json'), JSON.stringify({ batch: 'b', captain: 'c', base, places: 2, tries: 2, envelopes: pieces }));
  writeFileSync(join(dir, 'lease.json'), JSON.stringify({ batch: 'b', captain: 'c', until: now + 3600000 }));
  // A missing named commit asks no body and names the hash; another piece of the same chunk still runs.
  const absent = 'f'.repeat(40), far = { ...good, about: absent }; chunk([far, legacy]);
  let asked = 0;
  const ports = { now: () => now, see: async () => new Map(), batch: async (g: ReturnType<typeof goalOf>) => {
    asked++; const item = work.find(e => g.goal.includes(envelopeId(e)))!; calls[item.do] = (calls[item.do] ?? 0) + 1;
    const n = calls[item.do];
    if (item === wrong && n === 2) { assert.match(g.goal, /facts.txt:2/u); assert.match(g.goal, /quoted.*line here/u); }
    const evidence = item === wrong && n === 1 ? 'facts.txt:1 const name = "head"; facts.txt:2 wrong' : item === short ? 'facts.txt:3 xy' : item === empty ? 'facts.txt:4 blank' : item === legacy ? 'facts.txt:1 const old = "base";' : 'facts.txt:1 const name = "head"; facts.txt:2 `quoted` line here';
    const line = item === unsure ? 'D1 not-measured could not inspect' : item === undone ? 'D1 not-done unfinished' : `D1 proven ${evidence}`;
    return [{ id: g.id, state: 'done', summary: '', reply: `GRID_RECEIPT ${envelopeId(item)}\n${line}\nanswer Report ghp_0123456789abcdefghijklmnopqrstuvwxyzAB ${'x'.repeat(answerLimit())}\nGRID_END` }];
  } };
  const first = await captainHere(dir, repo, ports); assert.equal(asked, 1); assert.equal(first.stuck, 1); assert.equal(first.answered, 1);
  assert.match(first.left.find(x => x.envelope === envelopeId(far))!.why, new RegExp(absent)); rmSync(join(dir, 'receipts.jsonl')); asked = 0;
  // A place in quotation marks or before a comma is looked up like any other.
  assert.match(answerEvidence(repo, head, 'facts.txt:1 const name = "head"; and `facts.txt:2`, wrong', 'Review the source')!, /facts.txt:2/u);
  chunk(work); const end = await captainHere(dir, repo, ports);
  const rows = readFileSync(join(dir, 'receipts.jsonl'), 'utf8').trim().split('\n').map(s => JSON.parse(s));
  // The captain also records waiting/running observations; they are not settlements.
  assert.ok(rows.some(r => r.envelope === envelopeId(good) && r.settled === 'unread' && r.view === 'running'));
  const of = (e: typeof good) => rows.filter(r => r.envelope === envelopeId(e) && r.view === undefined);
  // 1 and 2. The trimmed head lines, containing both quote kinds, are accepted.
  assert.equal(of(good)[0].settled, 'answered'); assert.equal(of(legacy)[0].settled, 'answered'); assert.equal(end.answered, 3);
  assert.equal(of(short)[0].settled, 'again'); assert.equal(of(empty)[0].settled, 'again');
  // 3. The second bad location is retried with actual contents, then corrected.
  assert.equal(of(wrong)[0].settled, 'again'); assert.match(of(wrong)[0].why, /facts.txt:2/u); assert.equal(calls.wrong, 2); assert.equal(of(wrong)[1].settled, 'answered');
  // 4. Unmeasured stays unmeasured, and free text is bounded and redacted in the receipt.
  assert.equal(of(unsure)[0].settled, 'said'); assert.equal(of(unsure)[0].answer[0].state, 'not-measured'); assert.equal(of(undone)[0].answer[0].state, 'not-done');
  assert.ok(of(good)[0].words.startsWith('Report ')); assert.ok(of(good)[0].words.length <= answerLimit()); assert.ok(!of(good)[0].words.includes('ghp_0123456789abcdefghijklmnopqrstuvwxyzAB'));
  return { rows: [
    { point: 1, quoted: of(good)[0].settled, short: of(short)[0].settled, empty: of(empty)[0].settled },
    { point: 2, head: of(good)[0].settled, missing: absent, bodiesAskedBeforeRefusal: 0 },
    { point: 3, first: of(wrong)[0].settled, second: of(wrong)[1].settled, calls: calls.wrong },
    { point: 4, unmeasured: of(unsure)[0].answer[0].state, undone: of(undone)[0].answer[0].state, answerLength: of(good)[0].words.length },
    { point: 5, id: envelopeId(envelope()), base: of(legacy)[0].settled },
  ] };
}
export const simWorldScenarios: readonly SimWorldScenario[] = [{ id: 'GRID-EVIDENCE-OF-WORDS', title: 'Evidence of words follows every source place at the named commit', async run(ctx) {
  try { ctx.recorder.event('grid', { seen: await run(ctx.universeRoot) }); return { ok: true as const }; }
  catch (error) { return { ok: false as const, reason: 'words evidence did not hold', diff: String(error instanceof Error ? error.stack : error).replace(/\s+/gu, ' ').slice(0, 1800) }; }
} }];
