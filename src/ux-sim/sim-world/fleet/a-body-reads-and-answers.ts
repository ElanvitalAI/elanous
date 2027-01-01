// A-BODY-READS-AND-ANSWERS — the first real run of the six patterns (12-29): a member placed on a child harness ended after ten seconds with nothing, because its kind of
// work had no repository; another member answered without the asked block. Both were written down as read, and the server counted as finished.
// Here: the real driver with a made-up process, the real file tools on a real folder, the real captain with made-up bodies.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { captainHere, type HowBody } from '../../../kit/grid/captain-live.js';
import { captainBodies } from '../../../kit/grid/job-live.js';
import { envelopeId } from '../../../kit/grid/envelope.js';
import { READS_ENV, copyTools } from '../../../worker/capsule-snapshot-tools.js';
import { createChildHarnessFleetDriver, type ChildHarnessHost } from '../../../worker/fleet-child-harness.js';
import { loadWorkerFleetPolicy } from '../../../worker/fleet.js';
import { plainWork } from './grid-work-envelope.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const git = (cwd: string, ...a: string[]): string => execFileSync('git', ['-c', 'user.name=sim', '-c', 'user.email=sim@invalid', ...a], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const now = 1_800_000_000_000, block = (id: string, words = 'It is old.') => `GRID_RECEIPT ${id}\nD1 proven facts.txt:1 const old = "base";\nanswer ${words}\nGRID_END`;

/** One child harness that is asked for words about the repository. `replies` = what its process says, turn by turn. */
async function child(root: string, name: string, replies: string[], copy: (base: string) => string) {
  const repo = join(root, 'repo'), base = git(repo, 'rev-parse', 'HEAD~1'), turns: { argv: readonly string[]; cwd: string; env: Record<string, string> }[] = [], gits: string[][] = [], asked: string[] = []; let given = 0;
  const host: ChildHarnessHost = {
    git(cwd, args) { gits.push([...args]); return execFileSync('git', [...args], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }); },
    start(argv, cwd, env) {
      turns.push({ argv, cwd, env: { ...env } as Record<string, string> });
      const p = new EventEmitter() as EventEmitter & { stdout: EventEmitter; stderr: EventEmitter; kill: () => boolean }, reply = replies[turns.length - 1] ?? 'CHILD_HARNESS_END blocked nothing more';
      p.stdout = new EventEmitter(); p.stderr = new EventEmitter(); p.kill = () => true;
      setTimeout(() => { p.stdout.emit('data', Buffer.from(`${JSON.stringify({ sessionId: 'S1', reply })}\n`)); p.emit('close', 0); }, 1);
      return p as unknown as ChildProcess;
    }, rssBytes: () => null, prExists: () => null };
  const driver = createChildHarnessFleetDriver(host, { continueSettings: { maxContinues: 1, perTurnWallMs: 900_000 }, afterDone: null,
    acquireSnapshot: async (_repo, at) => { asked.push(at); return { root: copy(at), release: () => { given++; } }; } });
  const policy = loadWorkerFleetPolicy().drivers['child-harness']!, goal = `What is it called?\nGRID_RECEIPT ${name}\nD1 proven <what shows it>\nGRID_END`;
  const spawned = await driver.spawn({ goal, owner: 'sim', params: { repo, base, verb: 'research', deliverable: 'data', isolationTags: ['kind:doc', 'repo:read', 'verb:research'] } }, policy, () => {}).catch((e: unknown) => String(e));
  if (typeof spawned === 'string') return { refused: spawned, turns, asked, given: () => given, base, gits, end: null };
  await driver.cleanup!(spawned.ref, policy);
  return { refused: null, turns, asked, given: () => given, base, gits, end: driver.end(spawned.ref)! };
}

async function answers(root: string): Promise<unknown> {
  const repo = join(root, 'repo'); mkdirSync(repo, { recursive: true }); git(repo, 'init', '-q'); writeFileSync(join(repo, 'facts.txt'), 'const old = "base";\n'); git(repo, 'add', '.'); git(repo, 'commit', '-qm', 'base');
  const base = git(repo, 'rev-parse', 'HEAD'); writeFileSync(join(repo, 'facts.txt'), 'const name = "newer";\n'); git(repo, 'commit', '-qam', 'newer');
  const copyOf = (at: string): string => { const dir = join(root, `copy-${at.slice(0, 8)}`); if (!existsSync(dir)) { mkdirSync(dir); writeFileSync(join(dir, 'facts.txt'), git(repo, 'show', `${at}:facts.txt`)); } return dir; };
  // C1: a child harness that is asked for words gets the agent with a copy of the repository, no folder to write in, and its answer is its result.
  const good = await child(root, 'good', [`${block('good')}\nCHILD_HARNESS_END done`], copyOf);
  assert.equal(good.end?.state, 'done', JSON.stringify(good.end ?? good.refused)); assert.match(good.end!.reply, /answer It is old\./u);
  assert.deepEqual([good.turns.length, good.turns[0]!.argv.includes('agent'), good.turns[0]!.env[READS_ENV]], [1, true, copyOf(base)]);
  assert.ok(!good.gits.some(a => ['worktree', 'push', 'commit'].includes(a[0]!)), JSON.stringify(good.gits)); assert.equal(good.given(), 1, 'the copy is given back');
  // E1: main went on. The copy is the one of the asked commit, and the newest one is not looked at.
  assert.deepEqual(good.asked, [base]); assert.match(readFileSync(join(good.turns[0]!.env[READS_ENV]!, 'facts.txt'), 'utf8'), /old/u);
  // C2: what the body can do in there: read, list, find. Nothing outside, no writing, no shell, no other tool.
  const tools = copyTools(copyOf(base)); writeFileSync(join(root, 'secret.txt'), 'the key'); symlinkSync(join(root, 'secret.txt'), join(copyOf(base), 'link.txt'));
  assert.deepEqual(tools.specs.map(s => s.name).sort(), ['Glob', 'Grep', 'ListDir', 'Read']); assert.match(String(await tools.dispatch('Read', { file_path: 'facts.txt' })), /old/u);
  for (const [name, args] of [['Read', { file_path: join(root, 'secret.txt') }], ['Read', { file_path: '../secret.txt' }], ['Read', { file_path: 'link.txt' }], ['Write', { file_path: 'facts.txt', content: 'x' }], ['Edit', { file_path: 'facts.txt' }], ['Bash', { command: 'cat facts.txt' }], ['ToolSearch', { query: 'Bash' }]] as const) {
    const got = await tools.dispatch(name, args); assert.ok(typeof (got as { error?: string }).error === 'string' && !JSON.stringify(got).includes('the key'), `${name} ${JSON.stringify(got)}`); }
  assert.equal(readFileSync(join(copyOf(base), 'facts.txt'), 'utf8').trim(), 'const old = "base";');
  // C3: a body that says it is done with nothing in its hands is asked again in the same session, and is not done when it stays so.
  const nothing = await child(root, 'nothing', ['CHILD_HARNESS_END done', 'CHILD_HARNESS_END done'], copyOf); assert.notEqual(nothing.end?.state, 'done'); assert.equal(nothing.turns.length, 2); assert.match(nothing.end!.reason, /no answer/u); assert.equal(nothing.given(), 1);
  // E2: the answer is there and not in the asked block: the same session writes it again.
  const loose = await child(root, 'loose', ['answer It is old.\nCHILD_HARNESS_END done', `${block('loose')}\nCHILD_HARNESS_END done`], copyOf); assert.equal(loose.end?.state, 'done', JSON.stringify(loose.end)); assert.equal(loose.turns.length, 2); assert.match(loose.end!.reply, /GRID_RECEIPT loose/u);
  // E3: the server has no room for the copy. The body does not start, and the reason is said.
  const full = await child(root, 'full', [], () => { throw new Error('no space left on device'); }); assert.match(full.refused!, /no read-only copy .*no space left/u); assert.equal(full.turns.length, 0);

  // C4: the captain. A light body with empty hands is no answer: the next kind is asked once and told why; a second pair of empty hands ends it, open and with the reason.
  const words = (name: string) => plainWork({ do: name, verb: 'research', gives: 'data', write: [], inputs: [], done: [{ id: 'D1', text: 'What it is called' }] }), [light, heavy] = captainBodies() as [string, string];
  const pieces = ['first', 'empty', 'loose', 'both', 'honest', 'under'].map(words), ran: Record<string, { kind: string; goal: string }[]> = {}, dir = join(root, 'chunk'); mkdirSync(dir);
  writeFileSync(join(dir, 'chunk.json'), JSON.stringify({ batch: 'b', captain: 'c', base, places: 1, tries: 1, bodies: [light, heavy], envelopes: pieces })); writeFileSync(join(dir, 'lease.json'), JSON.stringify({ batch: 'b', captain: 'c', until: now + 3_600_000 }));
  const end = await captainHere(dir, repo, { now: () => now, see: async () => new Map(), batch: async (g, how?: HowBody) => {
    const e = pieces.find(p => g.goal.includes(envelopeId(p)))!, mine = ran[e.do] ??= []; mine.push({ kind: how!.kind, goal: g.goal }); const n = mine.length;
    // E4: the word «answer» stands alone and the words are below it.
    const reply = e.do === 'under' ? `GRID_RECEIPT ${envelopeId(e)}\nD1 proven facts.txt:1 const old = "base";\nanswer\nIt is old.\n- twice\nGRID_END` : e.do === 'honest' ? `GRID_RECEIPT ${envelopeId(e)}\nD1 not-done it is not written there\nGRID_END` : e.do === 'first' || (n === 2 && e.do !== 'both') ? block(envelopeId(e)) : e.do === 'loose' ? 'D1 proven facts.txt:1 const old = "base";\nanswer It is old.' : '';
    return [{ id: g.id, state: 'done', summary: '', reply }]; } });
  const kinds = Object.fromEntries(Object.entries(ran).map(([k, v]) => [k, v.map(x => x.kind)])), rows = readFileSync(join(dir, 'receipts.jsonl'), 'utf8').trim().split('\n').map(s => JSON.parse(s) as { envelope: string; settled: string; view?: string; why?: string; words?: string });
  const of = (name: string) => rows.filter(r => r.envelope === envelopeId(pieces.find(p => p.do === name)!) && r.view === undefined);
  assert.deepEqual(kinds, { first: [light], empty: [light, heavy], loose: [light, heavy], both: [light, heavy], honest: [light], under: [light] });
  assert.deepEqual(['first', 'empty', 'loose', 'both', 'honest', 'under'].map(n => of(n).map(r => r.settled)), [['answered'], ['again', 'answered'], ['again', 'answered'], ['again', 'stuck'], ['said'], ['answered']]);
  assert.match(of('empty')[0]!.why!, /^no answer in the asked block/u); assert.match(ran.empty![1]!.goal, /no answer in the asked block/u); assert.match(of('both')[1]!.why!, /^no answer in the asked block/u); assert.deepEqual([end.answered, end.stuck], [4, 1]); assert.equal(of('under')[0]!.words, 'It is old.\n- twice');
  return { kinds, turns: { good: good.turns.length, nothing: nothing.turns.length, loose: loose.turns.length, full: full.turns.length } };
}
export const simWorldScenarios: readonly SimWorldScenario[] = [{ id: 'A-BODY-READS-AND-ANSWERS', title: 'A child harness answers from a read-only copy of the repository, and empty hands go to the next body once', async run(ctx) {
  try { ctx.recorder.event('body', { seen: await answers(ctx.universeRoot) }); return { ok: true as const }; }
  catch (error) { return simWorldFailure(String(error instanceof Error ? error.message : error).replace(/\s+/gu, ' ').slice(0, 900), 'a body with empty hands is counted as an answer'); }
} }];
