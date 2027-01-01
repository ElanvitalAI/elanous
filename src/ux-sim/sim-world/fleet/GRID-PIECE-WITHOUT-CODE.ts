import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { captainHere, goalOf, seePiece } from '../../../kit/grid/captain-live.js';
import { envelopeId, parseEnvelope, toBody } from '../../../kit/grid/envelope.js';
import { carryOnce, type CarryBook, type CarryPorts } from '../../../kit/grid/carry.js';
import { estateOf } from '../../../kit/grid/next-captain.js';
import { runCaptain } from '../../../kit/grid/captain.js';
import { envelope, plainWork } from './grid-work-envelope.js';
import type { SimWorldScenario } from '../types.js';

const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-c', 'user.name=test', '-c', 'user.email=test@invalid', ...args], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const now = 1800000000000;
async function run(root: string) {
  const repo = join(root, 'repo'), dir = join(root, 'chunk'); mkdirSync(repo, { recursive: true }); mkdirSync(dir);
  git(repo, 'init', '-q'); writeFileSync(join(repo, 'facts.txt'), 'A fact\n'); git(repo, 'add', '.'); git(repo, 'commit', '-qm', 'base');
  const base = git(repo, 'rev-parse', 'HEAD');
  const words = (name: string) => plainWork({ do: name, verb: 'verify', gives: 'document', write: [], inputs: [], done: [{ id: 'D1', text: 'The fact is there' }] });
  const good = words('good'), missing = words('missing'), wrong = words('wrong'), extra = words('extra'), data = { ...words('data'), gives: 'data' as const, done: [{ id: 'D1', text: `Commit ${base} is in the history` }] }, code = plainWork({ do: 'code', write: ['code.ts'], inputs: [], done: [{ id: 'D1', text: 'code is done' }] });
  const work = [good, missing, wrong, extra, data, code], calls: Record<string, number> = {};
  const legacy = envelope(), defaultGoal = goalOf({ batch: 'b', base }, [legacy]);
  assert.equal(defaultGoal.verb, 'make'); assert.equal(defaultGoal.deliverable, 'code'); assert.equal(envelopeId(legacy), '48691491624360e6194fb1bc156956a883b57fd0bf9b2dac0aef92b51ece6d09');
  const unknown = parseEnvelope({ ...good, verb: 'invent' }); assert.ok(!unknown.ok && unknown.errors.some(x => x.startsWith('verb:')));
  assert.ok(!parseEnvelope({ ...good, gives: 'bad' }).ok); assert.ok(!parseEnvelope({ ...good, write: ['x'] }).ok); assert.ok(!parseEnvelope({ ...good, from: { pr: 1, branch: 'b', head: base } }).ok);
  const goal = goalOf({ batch: 'b', base }, [good]); assert.equal(goal.verb, 'verify'); assert.equal(goal.deliverable, 'document'); assert.equal(goalOf({ batch: 'b', base }, [data]).deliverable, 'data'); assert.deepEqual(goal.isolationTags, ['kind:doc', 'repo:read', 'verb:verify']); assert.match(toBody(good, 'subagent').text, /Commit nothing/u);
  const placed: string[][] = [], other = { ...code, do: 'other', verb: 'verify' as const };
  await runCaptain({ lease: { batch: 'b', captain: 'c', until: now + 1000, envelopes: [code, other] }, places: 1, now: () => now, renew: () => now + 1000, batch: group => { placed.push(group.map(e => e.do)); return []; }, settle: () => 'said' });
  assert.deepEqual(placed, [['code'], ['other']]);
  writeFileSync(join(dir, 'chunk.json'), JSON.stringify({ batch: 'b', captain: 'c', base, places: 2, tries: 2, envelopes: work }));
  writeFileSync(join(dir, 'lease.json'), JSON.stringify({ batch: 'b', captain: 'c', until: now + 3600000 }));
  const ports = { now: () => now, see: (c: any, e: any, head: any, joined: any, cuts: any) => seePiece(dir, repo, c, e, head, joined, cuts), batch: async (g: ReturnType<typeof goalOf>) => {
    const item = work.find(e => g.goal.includes(envelopeId(e)))!; calls[item.do] = (calls[item.do] ?? 0) + 1;
    const evidence = item === missing ? 'unsubstantiated words' : item === wrong ? 'facts.txt:1 "wrong"' : item === data ? base : item === extra ? 'facts.txt:1 "A fact" ghp_0123456789abcdefghijklmnopqrstuvwxyzAB' : 'facts.txt:1 "A fact"';
    return [{ id: g.id, state: 'done', summary: item === extra ? `CODE unwanted ${base}..${base}` : '', reply: `GRID_RECEIPT ${envelopeId(item)}\nD1 proven ${evidence}\nGRID_END` }];
  } };
  const end = await captainHere(dir, repo, ports);
  const rows = readFileSync(join(dir, 'receipts.jsonl'), 'utf8').trim().split('\n').map(x => JSON.parse(x));
  const of = (e: typeof good) => rows.filter(x => x.envelope === envelopeId(e) && !x.view);
  assert.equal(end.answered, 3); assert.equal(end.done, 0); assert.equal(end.branch, null); assert.equal(end.head, null);
  assert.equal(of(good)[0].settled, 'answered'); assert.match(of(good)[0].answer[0].by, /A fact/u);
  assert.equal(of(missing)[0].settled, 'said'); assert.equal(of(wrong)[0].settled, 'again'); assert.match(of(wrong)[0].why, /quote does not match/u); assert.equal(calls.wrong, 2);
  assert.notEqual(of(code).at(-1).settled, 'taken'); assert.match(of(extra)[0].discarded, /left out/u); assert.equal(of(extra)[0].head, undefined); assert.ok(!JSON.stringify(of(extra)).includes('ghp_0123456789abcdefghijklmnopqrstuvwxyzAB')); assert.equal(of(data)[0].settled, 'answered');
  const resumed = await captainHere(dir, repo, ports); assert.equal(resumed.answered, 3); assert.equal(calls.good, 1);
  // HQ receives a body that nevertheless names a commit. It carries only the answer, not the commit.
  const chunk = { batch: 'b', captain: 'c', base, places: 1, tries: 2, envelopes: [extra] };
  const remoteGoal = goalOf(chunk, [extra]), job = { name: 'j', pieces: [envelopeId(extra)], goal: remoteGoal };
  const book = { batch: 'b', captain: 'c', at: 'captain', dir: 'chunk', until: now + 60000, want: 0, chunk, seats: [], running: { j: { host: 'body', seat: 's', epoch: 1, goal: remoteGoal.id, misses: 0, job } }, done: [], rows: [of(extra)[0]] } as unknown as CarryBook;
  let brought = 0, kept = 0, returned: unknown;
  const carry = { root: join(root, 'carry'), now: () => now, look: () => ({ out: [], keep: [], without: [], ended: false, quiet: 0 }), put: (_h: string, _d: string, name: string, value: unknown) => { if (name.startsWith('in/')) returned = value; return true; }, hostOf: () => 'body', read: () => JSON.stringify({ envelopes: [{ id: remoteGoal.id, state: 'done', summary: `CODE unwanted ${base}..${base}` }] }), bring: () => { brought++; return null; }, keep: () => { kept++; return { ok: true }; }, working: () => {}, save: () => {} } as unknown as CarryPorts;
  await carryOnce(book, carry); assert.equal(brought, 0); assert.equal(kept, 0); assert.ok(returned); assert.equal((estateOf(book).rows[0] as { settled?: string }).settled, 'answered');
  return { answered: end.answered, said: end.said, stuck: end.stuck };
}
export const simWorldScenarios: readonly SimWorldScenario[] = [{ id: 'GRID-PIECE-WITHOUT-CODE', title: 'A piece may answer with evidence instead of a commit', async run(ctx) {
  try { ctx.recorder.event('grid', { seen: await run(ctx.universeRoot) }); return { ok: true as const }; }
  catch (error) { return { ok: false as const, reason: 'the piece did not end as promised', diff: String(error instanceof Error ? error.stack : error).replace(/\s+/gu, ' ').slice(0, 1800) }; }
} }];
