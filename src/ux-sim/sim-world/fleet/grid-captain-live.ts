import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { captainHere, contractOf, type CaptainPorts } from '../../../kit/grid/captain-live.js';
import { envelopeId, type WorkEnvelope } from '../../../kit/grid/envelope.js';
import type { SimWorldScenario } from '../types.js';
import { plainWork } from './grid-work-envelope.js';

const T0 = Date.parse('2026-12-23T13:00:00Z'), MIN = 60_000;
const git = (cwd: string, ...a: string[]): string => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t.invalid', ...a], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();

const goalContract = (goal: string): unknown => { const c = JSON.parse(/```yaml\n([^]*?)\n```/u.exec(goal)![1]!) as { core: { proof: unknown }[]; edges: { proof: unknown }[] }; return [...c.core, ...c.edges].map(x => x.proof); };
/** What the captain sees is the matter of GRID-CAPTAIN-MEASURES. */
const green: CaptainPorts['see'] = async (_, e) => new Map(e.done.map(d => [d.id, { state: 'green', by: 'seen' }]));
async function onAServer(root: string): Promise<unknown> {
  const repo = join(root, 'repo'), dir = join(root, 'chunk'), ran: string[] = [];
  for (const d of [join(repo, 'src'), dir]) mkdirSync(d, { recursive: true });
  git(repo, 'init', '-q', '-b', 'main');
  for (const f of ['a', 'b', 'c', 'shared']) writeFileSync(join(repo, `src/${f}.ts`), `export const ${f} = 0;\n`);
  git(repo, 'add', '-A'); git(repo, 'commit', '-qm', 'start');
  const base = git(repo, 'rev-parse', 'HEAD'), work: WorkEnvelope[] = ['a', 'b', 'c', 'd'].map(f => plainWork({ do: `Repair src/${f}.ts.`, write: [`src/${f}.ts`] }));
  const of = (l: string) => work.find(e => e.write[0] === `src/${l}.ts`)!, lease = (until: number, captain = 'captain-a') => writeFileSync(join(dir, 'lease.json'), JSON.stringify({ batch: 'fc-7', captain, until }));
  writeFileSync(join(dir, 'chunk.json'), JSON.stringify({ batch: 'fc-7', captain: 'captain-a', base, places: 1, tries: 2, envelopes: work }));
  // The body commits on its own branch from the base. b and c both touch a file neither of them named; d cannot prove its work.
  const starts: string[] = [];
  const batch: CaptainPorts['batch'] = async goal => {
    if (/src\/d\.ts/u.test(goal.goal)) { starts.push(goal.base); if (starts.length === 2) assert.match(goal.goal, /An earlier body worked on this[^]*D2 not-done \(the cause is in another file\)/u); }
    assert.ok(!/src\/[a-d]\.ts/u.test(JSON.stringify(goalContract(goal.goal))), 'a product file is no proof');
    const l = /src\/([a-d])\.ts/u.exec(goal.goal)![1]!, e = of(l), folder = join(root, `w-${ran.length}`); ran.push(l);
    if (l === 'c' && ran.filter(x => x === 'c').length === 1) { lease(T0 - MIN); return [{ id: goal.id, state: 'failed', summary: 'the server is taken back' }]; }
    const said = [`GRID_RECEIPT ${envelopeId(e)}`, ...e.done.map((d, i) => l === 'd' && i === 1 ? `${d.id} not-done the cause is in another file` : `${d.id} proven the check is clean`), 'GRID_END'].join('\n');
    git(repo, 'worktree', 'add', '-q', '-b', `body-${ran.length}`, folder, goal.base);
    writeFileSync(join(folder, `src/${l}.ts`), `export const ${l} = ${ran.filter(x => x === l).length};\n`); if ('bc'.includes(l)) writeFileSync(join(folder, 'src/shared.ts'), `export const shared = '${l}';\n`);
    git(folder, 'add', '-A'); git(folder, 'commit', '-qm', `repair ${l}\n\n${said}`);
    // a answers as a harness does and says its receipt; the others end like a subagent, whose last words hold no receipt any more.
    const head = git(folder, 'rev-parse', 'HEAD');
    return [{ id: goal.id, state: 'done', summary: l === 'a' ? `CAPSULE_SHIP ${goal.id} branch=body-1 head=${head}\n${said}` : `The report is corrected.\nCODE body-${ran.length} ${goal.base}..${head}` }];
  };
  lease(T0 + 20 * MIN);
  const first = await captainHere(dir, repo, { batch, see: green, now: () => T0 });
  assert.deepEqual([first.stopped, first.branch, ran.join('')], ['lease-lost', null, 'abc'], 'the lease ended while c ran: nothing more is started and nothing is shipped');
  // The next lease of the same chunk does only what has no result.
  lease(T0 + 40 * MIN);
  const end = await captainHere(dir, repo, { batch, see: green, now: () => T0 + 21 * MIN });
  assert.equal(ran.join(''), 'abccdd', 'a and b are not done again; d gets its second try');
  assert.deepEqual([end.stopped, end.done, end.branch, end.left.length], [null, 2, 'grid/fc-7', 2], JSON.stringify(end));
  assert.match(end.left.find(x => x.do.includes('c.ts'))!.why, /does not fit/u);
  assert.match(end.left.find(x => x.do.includes('d.ts'))!.why, /D2 not-done \(the cause is in another file\)/u);
  assert.deepEqual([starts[0], git(repo, 'log', '--format=%s', `${base}..${starts[1]}`)], [base, 'repair d'], 'the second try starts from the commit of the first');
  assert.equal(contractOf('x', [...work, ...work]).core.length, 4, 'the launch check takes four core rows');
  assert.deepEqual(['a', 'b', 'c', 'shared'].map(f => git(repo, 'show', `${end.head}:src/${f}.ts`)), ['export const a = 1;', 'export const b = 1;', 'export const c = 0;', "export const shared = 'b';"]);
  assert.equal(git(repo, 'rev-parse', 'grid/fc-7'), end.head);
  assert.ok(readFileSync(join(dir, 'end.json'), 'utf8').includes(end.head!));
  // Another captain holds the chunk: this one does nothing.
  lease(T0 + 90 * MIN, 'captain-b'); const n = ran.length;
  assert.deepEqual([(await captainHere(dir, repo, { batch, see: green, now: () => T0 + 41 * MIN })).stopped, ran.length], ['lease-lost', n]);
  // A server that refuses every piece before it starts: the captain stops, keeps the reason, and no piece has lost a try.
  const no = join(root, 'refused'); let asked = 0; mkdirSync(no);
  writeFileSync(join(no, 'chunk.json'), JSON.stringify({ batch: 'fc-8', captain: 'captain-a', base, places: 1, tries: 1, envelopes: work })); writeFileSync(join(no, 'lease.json'), JSON.stringify({ batch: 'fc-8', captain: 'captain-a', until: T0 + 60 * MIN }));
  const shut = await captainHere(no, repo, { batch: async g => { asked++; return [{ id: g.id, state: 'refused', summary: 'this server has no login' }]; }, see: green, now: () => T0 });
  assert.deepEqual([shut.stopped, asked], ['refused', 3], JSON.stringify(shut));
  assert.match(shut.left[0]!.why, /refused before it started: this server has no login/u);
  asked = 0; const again = await captainHere(no, repo, { batch: async g => { asked++; return [{ id: g.id, state: asked === 1 ? 'refused' : 'failed', summary: asked === 1 ? 'busy' : 'the test stays red' }]; }, see: green, now: () => T0 });
  assert.deepEqual([asked, again.stopped, again.stuck], [4, null, 4], 'every piece is asked for again, and one refusal does not stop the others');
  assert.match(again.left[1]!.why, /D1 not-done.*the body ended «failed»: the test stays red/u);
  // One body works while the others are refused: its result is waited for and counts.
  const mixed = join(root, 'mixed'); mkdirSync(mixed); let slow: (() => void) | undefined; asked = 0;
  writeFileSync(join(mixed, 'chunk.json'), JSON.stringify({ batch: 'fc-9', captain: 'captain-a', base, places: 2, tries: 1, envelopes: work })); writeFileSync(join(mixed, 'lease.json'), JSON.stringify({ batch: 'fc-9', captain: 'captain-a', until: T0 + 60 * MIN }));
  const both = await captainHere(mixed, repo, { see: green, now: () => T0, batch: async g => {
    if (++asked === 1) { await new Promise<void>(ok => { slow = ok; }); return [{ id: g.id, state: 'done', summary: [`GRID_RECEIPT ${envelopeId(work[0]!)}`, ...work[0]!.done.map(d => `${d.id} proven seen`), 'GRID_END'].join('\n') }]; }
    if (asked === 4) setTimeout(() => slow!(), 5);
    return [{ id: g.id, state: 'refused', summary: 'no room' }];
  } });
  assert.deepEqual([both.done, both.stopped, asked], [1, null, 4], JSON.stringify(both));
  // Every brain is full while three pieces run: they lost no try, and the next captain does them.
  const full = join(root, 'full'); mkdirSync(full); asked = 0;
  writeFileSync(join(full, 'chunk.json'), JSON.stringify({ batch: 'fc-13', captain: 'captain-a', base, places: 1, tries: 1, envelopes: work })); writeFileSync(join(full, 'lease.json'), JSON.stringify({ batch: 'fc-13', captain: 'captain-a', until: T0 + 60 * MIN }));
  const answers = (goal: string) => { const e = work.find(x => goal.includes(envelopeId(x)))!; return [`GRID_RECEIPT ${envelopeId(e)}`, ...e.done.map(d => `${d.id} proven seen`), 'GRID_END'].join('\n'); };
  // A full brain is waited out until the lease ends, so time has to pass here.
  let clock = T0;
  const dry = await captainHere(full, repo, { see: green, now: () => clock, wait: async ms => { clock += ms; }, batch: async g => ++asked === 1 ? [{ id: g.id, state: 'done', summary: answers(g.goal) }] : [{ id: g.id, state: 'failed', summary: 'brain relay saturated: codex stayed full' }] });
  assert.deepEqual([dry.done, dry.left.length], [1, 3], JSON.stringify(dry));
  assert.ok(clock >= T0 + 60 * MIN && asked < 60, `the full brain was not waited out: ${asked} asks`);
  writeFileSync(join(full, 'lease.json'), JSON.stringify({ batch: 'fc-13', captain: 'captain-a', until: clock + 60 * MIN }));
  const wet = await captainHere(full, repo, { see: green, now: () => clock, batch: async g => [{ id: g.id, state: 'done', summary: answers(g.goal) }] });
  assert.deepEqual([wet.done, wet.stuck], [4, 0], 'one try each, and the full brain did not use it');
  // Three repairs of the same file in three open pull requests, and main has moved. The captain merges main itself: 1 conflicts and needs a body,
  // 2 is whole after the merge and needs none, 3 merges cleanly and is still red. None comes onto the common branch.
  const prs = join(root, 'prs'), heads = [1, 2, 3].map(n => { git(repo, 'branch', `pr-${n}`, base); git(repo, 'worktree', 'add', '-q', join(root, `pr-${n}`), `pr-${n}`); if (n === 1) { writeFileSync(join(root, 'pr-1/src/a.ts'), 'export const a = 1;\n'); git(join(root, 'pr-1'), 'add', '-A'); } git(join(root, `pr-${n}`), 'commit', '-q', '--allow-empty', '-m', `pr ${n}`); return git(repo, 'rev-parse', `pr-${n}`); }); mkdirSync(prs);
  writeFileSync(join(repo, 'src/a.ts'), 'export const a = 2;\n'); git(repo, 'commit', '-qam', 'main goes on'); const now = git(repo, 'rev-parse', 'HEAD');
  const measurableDone = plainWork().done.map(d => d.scene === undefined && d.show === undefined ? { ...d, show: ['own'] } : d);
  const fix = heads.map((head, i) => plainWork({ do: `Repair ${i + 1}.`, done: measurableDone, write: ['src/a.ts'], from: { pr: i + 1, branch: `pr-${i + 1}`, head } })), froms: string[] = [];
  writeFileSync(join(prs, 'chunk.json'), JSON.stringify({ batch: 'fc-10', captain: 'captain-a', base: now, places: 2, tries: 1, envelopes: fix })); writeFileSync(join(prs, 'lease.json'), JSON.stringify({ batch: 'fc-10', captain: 'captain-a', until: T0 + 60 * MIN }));
  const back = await captainHere(prs, repo, { see: async (_, e, head, joined) => new Map(e.done.map(d => [d.id, { state: e.from!.pr === 3 && head === joined!.start ? 'red' : 'green', by: 'seen' }])), now: () => T0, batch: async g => {
    // The head of the pull request with main in it. In the first both sides changed one file: the marks are the work of the body.
    const i = heads.indexOf(git(repo, 'rev-parse', `${g.base}^1`)), at = join(root, `pr-${i + 1}`), marks = git(repo, 'show', `${g.base}:src/a.ts`).includes('<<<<<<<'); froms.push(g.base);
    assert.deepEqual([git(repo, 'rev-parse', `${g.base}^2`), marks, /do not merge again\. git could not join these files and they hold conflict marks: src\/a\.ts/u.test(g.goal)], [now, i === 0, i === 0], g.goal);
    git(at, 'reset', '-q', '--hard', g.base); if (marks) { writeFileSync(join(at, 'src/a.ts'), 'export const a = 12;\n'); git(at, 'add', '-A'); }
    git(at, 'commit', '-q', '--allow-empty', '-m', [`GRID_RECEIPT ${envelopeId(fix[i]!)}`, ...fix[i]!.done.map(d => `${d.id} proven seen`), 'GRID_END'].join('\n'));
    return [{ id: g.id, state: 'done', summary: `CODE pr-${i + 1} ${g.base}..${git(at, 'rev-parse', 'HEAD')}` }];
  } });
  assert.deepEqual([back.done, back.branch, back.own.map(o => [o.pr, o.branch, o.from]), froms.length], [3, null, heads.map((h, i) => [i + 1, `pr-${i + 1}`, h]), 2], JSON.stringify(back));
  for (const o of back.own) assert.equal(git(repo, 'merge-base', '--is-ancestor', o.from, o.head) + git(repo, 'merge-base', '--is-ancestor', now, o.head), '', 'each holds its pull request and today\'s main');
  assert.equal(git(repo, 'show', `${back.own[0]!.head}:src/a.ts`), 'export const a = 12;');
  return end;
}
export const simWorldScenarios: readonly SimWorldScenario[] = [{ id: 'GRID-CAPTAIN-ON-A-SERVER', title: 'On a server the captain keeps what is finished in one folder, goes on after a new lease, and gathers the finished pieces on one branch', async run(ctx) {
  try { ctx.recorder.event('grid', { seen: await onAServer(ctx.universeRoot) }); return { ok: true as const }; }
  catch (error) { return { ok: false as const, reason: 'the chunk is not gathered', diff: String(error instanceof Error ? error.message : error).replace(/\s+/gu, ' ').slice(0, 1800) }; }
} }];
