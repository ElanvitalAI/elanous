import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { captainHere, type CaptainPorts } from '../../../kit/grid/captain-live.js';
import { envelopeId, type WorkEnvelope } from '../../../kit/grid/envelope.js';
import type { SimWorldScenario } from '../types.js';
import { plainWork } from './grid-work-envelope.js';

const T0 = Date.parse('2026-12-23T15:00:00Z');
const git = (cwd: string, ...a: string[]): string => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t.invalid', ...a], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
type Says = { readonly says: (piece: string) => string; readonly by: string; /** answers in the conversation that did the work */ readonly self?: true; readonly ends: 'agreed' | 'objected' | 'unread'; readonly why?: RegExp };
const answer = (piece: string, ...lines: string[]): string => [`GRID_READ ${piece}`, ...lines, 'GRID_END'].join('\n');
/** Every body of this chunk was company one. The captain saw nothing of D1 and D3 of any piece. */
const READERS: Record<string, Says> = {
  'another company says yes': { says: p => answer(p, 'D1 yes src/x.ts:1 holds it', 'D3 yes the case still asks for it'), by: 'two', ends: 'agreed' },
  'it says no to one line': { says: p => answer(p, 'D1 yes src/x.ts:1', 'D3 no the assertion of src/x.test.ts:9 is gone'), by: 'two', ends: 'objected', why: /two read it and says no: D3: the assertion/u },
  'it cannot tell': { says: p => answer(p, 'D1 yes src/x.ts:1', 'D3 unsure no commit is named'), by: 'two', ends: 'unread', why: /not decided by a reader: D3: no commit is named/u },
  'it leaves one line out': { says: p => answer(p, 'D1 yes src/x.ts:1'), by: 'two', ends: 'unread', why: /D3: not answered/u },
  // 12-26: a new conversation is enough, also of the same company. The conversation that did the work is none.
  'the company that did the work says yes in a new conversation': { says: p => answer(p, 'D1 yes fine', 'D3 yes fine'), by: 'one', ends: 'agreed' },
  'the conversation that did the work says yes': { says: p => answer(p, 'D1 yes fine', 'D3 yes fine'), by: 'one', self: true, ends: 'unread', why: /conversation/u },
  'the company that did the work says no': { says: p => answer(p, 'D1 yes fine', 'D3 no the check is gone'), by: 'one', ends: 'objected', why: /one read it and says no: D3: the check is gone/u },
  'nobody can tell who answered': { says: p => answer(p, 'D1 yes fine', 'D3 yes fine'), by: 'nameless', ends: 'unread', why: /nobody can tell which company answered/u },
  'a notes-only maker answers in place of another': { says: p => answer(p, 'D1 yes fine', 'D3 yes fine'), by: 'zai', ends: 'unread', why: /notes-only maker/u },
  'the answer is about another piece': { says: () => answer('0'.repeat(64), 'D1 yes fine', 'D3 yes fine'), by: 'two', ends: 'unread', why: /not in the asked form/u },
  'the change is longer than one reading': { says: () => { throw new Error('nobody is asked'); }, by: 'two', ends: 'unread', why: /longer than one reading holds/u },
  'the complete question exceeds the limit': { says: () => { throw new Error('nobody is asked'); }, by: 'two', ends: 'unread', why: /question is longer than the limit/u },
};
const LONG = 'the change is longer than one reading';
async function reads(root: string): Promise<unknown> {
  const repo = join(root, 'repo'), dir = join(root, 'chunk'); mkdirSync(repo, { recursive: true }); mkdirSync(dir);
  git(repo, 'init', '-q', '-b', 'main'); writeFileSync(join(repo, 'x.txt'), 'start\n'); git(repo, 'add', '-A'); git(repo, 'commit', '-qm', 'start (#4242)', '-m', 'commit body must not enter the question');
  const base = git(repo, 'rev-parse', 'HEAD'), names = Object.keys(READERS), work: WorkEnvelope[] = names.map(n => plainWork({ do: n, write: [], inputs: [] })), asked: string[] = [], made = new Map<string, string>(); let bodies = 0;
  const nameOf = (goal: string) => names[work.findIndex(e => goal.includes(envelopeId(e)))]!, lease = (at: number) => writeFileSync(join(dir, 'lease.json'), JSON.stringify({ batch: 'fc-12', captain: 'captain-a', until: at + 60 * 60_000 }));
  writeFileSync(join(dir, 'chunk.json'), JSON.stringify({ batch: 'fc-12', captain: 'captain-a', base, places: 2, tries: 1, envelopes: work })); lease(T0);
  const ports = (now: number, by: (n: string) => string): CaptainPorts => ({ now: () => now,
    see: async (_, e) => new Map(e.done.map(d => [d.id, d.id === 'D2' ? { state: 'green', by: 'seen' } : { state: 'said', by: 'green only with the test the body changed' }])),
    batch: async g => { const n = nameOf(g.goal), at = join(root, `w${bodies}`), branch = `body-${bodies++}`; made.set(n, `maker-${branch}`); git(repo, 'worktree', 'add', '-q', '-b', branch, at, g.base); writeFileSync(join(at, `${names.indexOf(n)}.txt`), n === LONG ? `${'long '.repeat(9)}\n`.repeat(4000) : n === 'the complete question exceeds the limit' ? `${'long '.repeat(9)}\n`.repeat(2300) : `was wrong since #4242 ${n}\n`); git(at, 'add', '-A');
      git(at, 'commit', '-qm', [n, '', `GRID_RECEIPT ${envelopeId(work[names.indexOf(n)]!)}`, ...['D1', 'D2', 'D3'].map(d => `${d} proven done`), 'GRID_END'].join('\n'));
      return [{ id: g.id, state: 'done', summary: `CODE ${branch} ${g.base}..${git(at, 'rev-parse', 'HEAD')}`, sessionId: made.get(n)!, answeredBy: [{ provider: 'relay', model: 'one' }] }]; },
    read: { companyOf: b => b.model === 'nameless' ? null : b.model, batch: async g => {
      const n = nameOf(g.goal), piece = envelopeId(work[names.indexOf(n)]!); asked.push(n);
      assert.equal(git(repo, 'log', '-1', '--format=%s', g.base), n, 'the folder of the reader stands on the commit it judges');
      assert.deepEqual([/- D1: /u.test(g.goal), /- D2: /u.test(g.goal), /- D3: /u.test(g.goal), g.deliverable], [true, false, true, 'document'], 'it is asked about what the captain did not see, and only that');
      assert.ok(g.goal.includes(`git diff ${base} ${g.base}`), 'it is told where the change is');
      // 12-24: thirteen readers of thirteen could run no git, so they could say yes to nothing. All they need is in the question.
      assert.ok(g.goal.includes(`+was wrong since #4242 ${n}`) && /Commit [0-9a-f]+ on main: start \(#4242\)/u.test(g.goal), 'the change and the commit title stand in the question');
      // 12-29: two right repairs came back «unsure», because the reader had only the title of the commit that made the new value right.
      assert.match(g.goal, /What commit [0-9a-f]{10} of main changed:\ndiff --git a\/x\.txt[^]*?\n\+start\n/u, 'and what that commit changed');
      assert.ok(!g.goal.includes('commit body must not enter the question') && g.goal.includes('You have no commands or folder'), 'the reader gets no commit body, commands or folder');
      assert.match(g.goal, /the words a person reads.+a name of our code there, an error code, or an identifier\?/u, 'what a person reads is asked about');
      assert.match(g.goal, /no conflict mark is left in the commit/u, 'what git can tell is not asked'); assert.match(g.goal, /has run itself on this commit/u, 'no reader has to say «I could not run it»');
      return [{ id: g.id, state: 'done', summary: 'GRID_END', reply: READERS[n]!.says(piece), sessionId: READERS[n]!.self && now === T0 ? made.get(n)! : `reader-${asked.length}`, answeredBy: [{ provider: 'relay', model: by(n) }] }];
    } } });
  const end = await captainHere(dir, repo, ports(T0, n => READERS[n]!.by)), of = (x: Says['ends']) => names.filter(n => READERS[n]!.ends === x);
  assert.deepEqual([end.done, end.agreed, end.said, end.stuck], [0, of('agreed').length, of('unread').length, of('objected').length], JSON.stringify(end));
  assert.deepEqual([end.agreedBy.map(a => a.do), end.agreedBy[0]!.reader, end.read.map(r => r.do), end.left.map(r => r.do)], [of('agreed'), ['two'], of('unread'), of('objected')], 'a yes of a reader is counted apart from what the captain saw');
  for (const r of [...end.read, ...end.left]) assert.match(r.why, READERS[r.do]!.why!, r.do);
  assert.deepEqual(git(repo, 'log', '--format=%s', `${base}..${end.head}`).split('\n').sort(), of('agreed').sort(), 'only what was seen or agreed is on the branch');
  // The next captain of the chunk asks again for what nobody decided, and for nothing else.
  const n = asked.length; lease(T0 + 120 * 60_000);
  const again = await captainHere(dir, repo, ports(T0 + 120 * 60_000, () => 'two'));
  assert.deepEqual([asked.slice(n).sort(), bodies], [of('unread').filter(x => x !== LONG && x !== 'the complete question exceeds the limit').sort(), names.length], 'no body works again');
  assert.deepEqual([again.agreed, again.said, again.stuck], [5, 5, of('objected').length], JSON.stringify(again));
  return { asked: asked.length, rows: readFileSync(join(dir, 'receipts.jsonl'), 'utf8').trim().split('\n').map(l => (JSON.parse(l) as { settled: string }).settled) };
}
export const simWorldScenarios: readonly SimWorldScenario[] = [{ id: 'GRID-CAPTAIN-ASKS-A-READER', title: 'What the captain could not see itself is read by a brain of another company: its yes is counted apart, and of the company that did the work only its no counts', async run(ctx) {
  try { ctx.recorder.event('grid', { seen: await reads(ctx.universeRoot) }); return { ok: true as const }; }
  catch (error) { return { ok: false as const, reason: 'the words of a body stay unread', diff: String(error instanceof Error ? error.message : error).replace(/\s+/gu, ' ').slice(0, 1800) }; }
} }];
