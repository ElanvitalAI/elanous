// UNION-MEMBERS-ON-THE-GRID — the six patterns of a union with their members at captains on servers. Real code: runUnionDocument, membersOnGrid, memberPorts, runJob, the captain, its
// places and HQ's round (the world of CAPTAIN-SPREADS-GRIDS). Made up: servers are folders, and a body answers from the question it is given.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { stringify } from 'yaml';
import { membersOnGrid, memberPorts, staysHere, PLAIN_ANSWER, type MemberGrid, type Turn } from '../../../kit/grid/member.js';
import { captainBodies } from '../../../kit/grid/job-live.js';
import { runUnionDocument } from '../../../kit/union-spec/document.js';
import { parseUnionSpec } from '../../../kit/union-spec/schema.js';
import type { UnionSpec } from '../../../kit/union-spec/types.js';
import type { SimWorldScenario } from '../types.js';
import { world, type Body } from './captain-spreads-grids.js';

const topologies = [
  { pattern: 'sequential', stages: [{ name: 'facts', body: 'light' }, { name: 'risks', body: 'heavy' }] },
  { pattern: 'orchestrator-workers', map: { body: 'light', over: { items: ['a', 'b'] }, shardSize: 1, maxShards: 2 }, reduce: { strategy: 'concat' } },
  { pattern: 'handoff', agents: [{ name: 'finder', body: 'light', scope: 'finds' }, { name: 'wording', body: 'heavy', scope: 'writes' }], first: 'finder', maxHandoffs: 2 },
  { pattern: 'generator-verifier', make: { body: 'light' }, verify: { body: 'heavy', checks: ['lines'] }, maxRounds: 1 },
  { pattern: 'group-chat', members: [{ name: 'a', body: 'light' }, { name: 'b', body: 'heavy' }], chair: 'a', maxTurns: 3, decide: 'the shorter way' },
  { pattern: 'blackboard', tasks: ['one', { name: 'two', waitsFor: ['one'] }], workers: [{ name: 'a', body: 'light' }, { name: 'b', body: 'heavy' }], claimFor: '40m' },
];
const [light, heavy] = captainBodies() as [string, string];
const doc = (topology: unknown, over: { goal?: string; report?: boolean; verb?: string } = {}): UnionSpec => {
  const spec = parseUnionSpec(stringify({ apiVersion: 'elanous/v1', kind: 'Union', metadata: { name: 'scene' }, spec: { goal: over.goal ?? 'say what the start file says',
    bodies: { light: { needs: { verbs: [over.verb ?? 'research'] }, only: [light] }, heavy: { needs: { verbs: ['verify'] }, only: [heavy] } }, topology, placement: { spread: { minHosts: 2 } }, failure: { retry: 0 }, budgets: { wall: '3h' }, ...(over.report === false ? {} : { output: { kind: 'report' } }) } }));
  assert.ok(!Array.isArray(spec), JSON.stringify(spec)); return spec as UnionSpec;
};
/** A body that reads its question and answers in the form that is asked for. */
const reply = (asked: string): string => /Return JSON: \{"answer"/u.test(asked) ? JSON.stringify({ answer: 'the first', newFacts: ['it says start'], ...(/member "a"/u.test(asked) ? { decision: { choice: 'the first', evidence: 'start', openDoubt: 'another file' } } : {}) })
  : /Return JSON \{"answer"/u.test(asked) ? JSON.stringify({ answer: 'start', shared: ['seen'] }) : /one JSON object and nothing else/u.test(asked) ? JSON.stringify({ pass: true })
  : /"scope":"finds","others"/u.test(asked) ? JSON.stringify({ done: 'line 1', open: 'the words', to: 'wording', refusal: 'I only find' }) : /"scope":"writes","others"/u.test(asked) ? JSON.stringify({ done: 'all', open: '', result: 'it says start' }) : /risks/u.test(asked) ? `risks from ${/lantern-\d+/u.exec(asked)?.[0] ?? 'nothing'}` : 'lantern-7';

export const simWorldScenarios: readonly SimWorldScenario[] = [{ id: 'UNION-MEMBERS-ON-THE-GRID', title: 'The members of a union of ours work with captains on servers, and on this computer when no server takes them; nobody works twice', async run(ctx) {
  const servers = { desk: 'local', spot: 'spot', other: 'spot' }, common = { place_min: 3, minutes: 30, round_sec: 15, here: 2, captains: 4, places: 4 };
  const play = (name: string, o: { full?: boolean; base?: MemberGrid['base']; never?: string[]; silent?: boolean; rules?: Partial<typeof common>; cutAfterMin?: number; says?: (q: string, b: Body) => Promise<string>; proof?: string } = {}) => {
    const rules = { ...common, ...o.rules }, asked: string[] = [], here: string[] = []; let told: Parameters<MemberGrid['carry']>[0] = () => {}, off: AbortSignal | undefined, turn: Turn | undefined;
    const one = world(join(ctx.universeRoot, name), servers, { ...(o.full ? { full: true } : {}), ...(o.proof ? { proof: o.proof } : {}), says: async (e, b) => { assert.equal(e.verb, 'research', 'a verdict on a tree is no answer to a question'); asked.push(`${b.host} ${b.file}`); return o.says ? o.says(e.do, b) : reply(e.do); },
      ports: (live, book) => { told(book); const p = memberPorts(live, book, rules, off, turn); return o.silent ? { ...p, look: (h, d, n) => (book.captains ?? 0) > 0 ? (p.look('nowhere', d, n), null) : p.look(h, d, n) } : p; } });
    const grid: MemberGrid = { now: one.p.now, rules, base: o.base ?? (() => one.w.base), bodies: [light, heavy], never: o.never ?? [], here: async task => { here.push(task.taskId); return { ok: true, output: reply(task.prompt) }; },
      carry: (t, signal, line) => (chunk, c) => { told = t; off = signal; turn = line; return one.p.carry(chunk, { ...c, ...(o.cutAfterMin !== undefined && /-c1$/u.test(chunk.batch) ? { cutAfterMin: o.cutAfterMin } : {}) }); } };
    const run = (spec: UnionSpec) => runUnionDocument(spec, { now: one.p.now, record() {}, launch: membersOnGrid(spec, grid, name), check: async () => ({ status: 'passed', evidence: 'counted' }) });
    return { one, asked, here, grid, run };
  };
  const sum: Record<string, unknown> = {};
  for (const [i, topology] of topologies.entries()) {
    const g = play(`p${i}`), { record } = await g.run(doc(topology, topology.pattern === 'generator-verifier' ? { verb: 'make' } : {})); await g.one.over();
    const said = `${topology.pattern}: ${JSON.stringify(record).slice(0, 900)}`;
    // C1: every member worked with a captain, on two servers, with both kinds of body, and each once.
    assert.equal(record.endReason, 'done', said); assert.deepEqual(g.here, [], said);
    const on = new Set(record.attempts.map(a => a.ran?.on)), kinds = new Set(record.attempts.flatMap(a => a.ran?.body ?? []));
    assert.ok(on.size >= 2 && [...on].every(s => s! in servers), said); assert.deepEqual([...kinds].sort(), topology.pattern === 'orchestrator-workers' ? [light] : [heavy, light].sort(), said);
    assert.equal(g.asked.length, record.attempts.length, `${topology.pattern}: ${g.asked.length} bodies for ${record.attempts.length} members`);
    // C2: a stage goes on from what the one before it handed over.
    if (topology.pattern === 'sequential') assert.match(JSON.stringify(record.output), /risks from lantern-7/u);
    sum[topology.pattern] = { servers: on.size, kinds: kinds.size, members: record.attempts.length };
  }
  const steps = topologies[0]!, only = (g: ReturnType<typeof play>, record: Awaited<ReturnType<typeof g.run>>['record'], why: RegExp, what: string) => {
    assert.equal(record.endReason, 'done', what); assert.equal(g.here.length, 2, `${what}: ${g.here}`); assert.equal(g.asked.length, 0, `${what}: a server worked too`);
    assert.ok(record.attempts.every(a => a.ran?.on === 'this computer' && why.test(a.ran.why ?? '')), `${what}: ${JSON.stringify(record.attempts)}`);
  };
  // C3: no server has a place: the member works here after three minutes, once, and the record says why.
  const full = play('full', { full: true }), began = full.one.w.now; only(full, (await full.run(doc(steps))).record, /no server had a place for 3 minutes/u, 'no place'); assert.ok(full.one.w.now - began < 2 * 5 * 60_000, 'it waited too long');
  // C4: work about money, secrets or people, work that makes files here, and a folder the servers do not know stay here, and no captain is asked.
  const stay = async (name: string, spec: UnionSpec, why: RegExp, o: Parameters<typeof play>[1] = {}) => { const g = play(name, o); only(g, (await g.run(spec)).record, why, name); assert.equal(g.one.w.books.length, 0, `${name}: a captain was asked`); };
  await stay('words', doc(steps, { goal: 'who may read the secret' }), /name «secret»/u, { never: ['secret'] });
  // C10: a member that only reads is kept by what it is asked, not by a file name in its list. A file of secrets, a member that makes files, and a grid without the list stay as strict as before.
  const never = ['\\bpaid\\b', 'money', 'secret', 'delet'], names = ['secret', '\\.env'], goal = (text: string, o = {}) => doc(steps, { goal: text, ...o }), stays = (text: string, o = {}, list: string[] | undefined = names) => staysHere(goal(text, o), never, list);
  assert.deepEqual(['read a-paid-seat.ts and src/kit/money/delete-row.ts', 'read money.ts, then move the money', 'read src/kit/secret-note.ts', 'look into .env now', 'delete a-row.ts'].map(t => stays(t)), [null, 'its words name «money»', 'its words name «secret»', 'its words name «\\.env»', 'its words name «delet»']);
  assert.match(stays('write a-paid-seat.ts', { verb: 'make' }) ?? '', /paid/u); assert.match(staysHere(goal('read a-paid-seat.ts'), never) ?? '', /paid/u);
  await stay('files', doc(steps, { verb: 'make', report: false }), /makes files in this folder/u);
  await stay('acts', doc(steps, { verb: 'execute' }), /has to execute/u);
  await stay('dirty', doc(steps), /changes the servers do not have/u, { base: () => ({ no: 'this folder has changes the servers do not have' }) });
  await stay('server', doc(steps, { goal: 'ask ssh somewhere' }), /server or address/u);
  // C10: twelve parts that start together are one job: two captains with two places each, not twelve searches for a seat. Every part is asked once and its answer comes back to whoever asked. When a server goes, only what was
  // open there is done again, and in the end no seat is out.
  for (const cut of [false, true]) {
    const count = new Map<string, number>(); let wait = '';
    const many = play(cut ? 'many-cut' : 'many', { rules: { captains: 2, places: 2, minutes: 90 }, ...(cut ? { cutAfterMin: 5 } : {}), says: async (q, b) => {
      const part = /part-\d+/u.exec(q)![0]; count.set(part, (count.get(part) ?? 0) + 1); const book = many.one.w.books.find(x => x.batch === b.batch)!;
      if (cut && /-c1$/u.test(b.batch) && !book.cut && !wait && count.size > 4) { wait = part; for (let n = 0; !book.cut; n++) { assert.ok(n < 4000, 'the server is never cut'); await new Promise(ok => { setTimeout(ok, 5); }); } }
      return `seen ${part}`; } });
    const launch = membersOnGrid(doc(steps), many.grid, cut ? 'many-cut' : 'many'), parts = Array.from({ length: 12 }, (_, i) => `part-${i + 1}`);
    const back = await Promise.all(parts.map(taskId => launch({ needs: { verbs: ['research'] }, task: { taskId, description: taskId, prompt: `read ${taskId}`, subagentType: 'research', depth: 0 } }))); await many.one.over();
    const said = JSON.stringify([many.one.w.books.map(b => [b.batch, b.at, b.captains, b.over, b.chunk.envelopes.length]), many.here, [...count].filter(x => x[1] !== 1), wait, back.map(x => `${x.output} ${x.ran?.on}`)]).slice(0, 900);
    assert.deepEqual(back.map(x => x.output), parts.map(x => `seen ${x}`), said); assert.deepEqual(many.here, [], said); assert.ok(many.one.w.books.length <= (cut ? 4 : 2), said); assert.ok(cut || new Set(back.map(x => x.ran?.on)).size >= 2, said);
    assert.deepEqual([...count].filter(([part, n]) => n !== 1 && !(part === wait && n === 2)), [], `a finished part was done again: ${said}`); assert.equal(!!wait, cut, said);
    const out = Object.values((JSON.parse(readFileSync(join(ctx.universeRoot, cut ? 'many-cut' : 'many', 'state/loop-agents/fleet-conductor/ledger.json'), 'utf8')) as { lent?: Record<string, { until: number }> }).lent ?? {}).filter(x => x.until > many.one.w.now); assert.deepEqual(out, [], 'a seat is still out');
  }
  // C9: six members that no server takes do not begin in the same moment: two at a time, each once, and one that is called off while it waits does not begin.
  const wide = play('wide', { base: () => ({ no: 'kept here' }) }), order: string[] = [], quit = new AbortController(); let now = 0, most = 0;
  const line = membersOnGrid(doc(steps), { ...wide.grid, here: async t => { order.push(t.taskId); most = Math.max(most, ++now); await new Promise(ok => { setTimeout(ok, 5); }); now--; return { ok: true, output: 'seen' }; } }, 'wide');
  const six = Promise.all(['a', 'b', 'c', 'd', 'e', 'f'].map(taskId => line({ needs: { verbs: ['research'] }, task: { taskId, description: taskId, prompt: 'say it', subagentType: 'research', depth: 0 } }, taskId === 'f' ? quit.signal : undefined)));
  setTimeout(() => { quit.abort(); }, 2); const got = await six; assert.deepEqual([most, [...order].sort(), got.map(r => r.ok)], [2, ['a', 'b', 'c', 'd', 'e'], [true, true, true, true, true, false]]);
  // C6: every member is told to say conditions and to look at its quotes again. A wrong quote of an answer made here is put right once; one that stays wrong is said in the record.
  const mended = async (answers: string[]) => {
    const g = play(`mend-${answers.length}-${answers.at(-1)}`, { base: () => ({ no: 'kept here' }) }), prompts: string[] = [], launch = membersOnGrid(doc(steps), { ...g.grid, quotes: a => ({ answer: a, wrong: /wrong/u.test(a) ? 'quote does not match a.ts:1' : null }), here: async t => { prompts.push(t.prompt); return { ok: true, output: answers[prompts.length - 1]! }; } }, 'mend');
    const r = await launch({ needs: { verbs: ['research'] }, task: { taskId: 'a', description: 'a', prompt: 'say it', subagentType: 'research', depth: 0 } }); assert.ok(prompts.every(p => p.includes(PLAIN_ANSWER))); return { prompts, output: r.output, why: r.ran?.why ?? '', not: r.ran?.unconfirmed };
  };
  const right = await mended(['wrong', 'right']), wrong = await mended(['wrong', 'still wrong']), once = await mended(['right']);
  assert.deepEqual([right.output, right.prompts.length, right.why, once.prompts.length], ['right', 2, 'kept here', 1]); assert.match(right.prompts[1]!, /quote does not match a\.ts:1/u);
  assert.equal(wrong.prompts.length, 2); assert.equal(wrong.output, 'still wrong\n\nNot confirmed: quote does not match a.ts:1'); assert.deepEqual([right.not, wrong.not], [undefined, 'quote does not match a.ts:1']);
  const told = play('told', { base: () => ({ no: 'kept here' }) }), { record: seen } = await runUnionDocument(doc({ ...steps, stages: [{ name: 'facts', body: 'light' }] }), { now: told.one.p.now, record() {}, launch: membersOnGrid(doc(steps), { ...told.grid, quotes: a => ({ answer: a, wrong: 'quote does not match a.ts:1' }) }, 'told') });
  assert.deepEqual(seen.notConfirmed, ['This line is not confirmed: quote does not match a.ts:1'], JSON.stringify(seen)); assert.match(JSON.stringify(seen.output), /Not confirmed: quote/u);
  // C7: the answer of a server is read the same way: its lines are lines, a wrong number is put right, and a quote that stands nowhere is said. Nobody works again for it.
  const far = play('far', { says: async () => 'one\\ntwo a.ts:69 wrong' }), shown = (await membersOnGrid(doc(steps), { ...far.grid, quotes: a => ({ answer: a.replace(':69', ':68'), wrong: 'quote does not match a.ts:68' }) }, 'far')({ needs: { verbs: ['research'] }, task: { taskId: 'a', description: 'a', prompt: 'say it', subagentType: 'research', depth: 0 } })); await far.one.over();
  assert.deepEqual([shown.output, shown.ran?.unconfirmed, far.asked.length, far.here.length], ['one\ntwo a.ts:68 wrong\n\nNot confirmed: quote does not match a.ts:68', 'quote does not match a.ts:68', 1, 0], JSON.stringify(shown));
  // C5: a server that no longer answers. Its captain has a lease, so nobody begins before that is over, and then exactly one does.
  const mute = play('mute', { silent: true }), before = mute.one.w.now, spec = doc({ ...steps, stages: [{ name: 'facts', body: 'light' }] }), quiet = (await mute.run(spec)).record.attempts; await mute.one.over();
  assert.equal(quiet.length, 1); assert.ok(mute.here.length <= 1, `${mute.here}`);
  if (mute.here.length) assert.ok(mute.one.w.books.every(b => mute.one.w.now > (b.leaseUntil ?? 0)) && mute.one.w.now - before > 15 * 60_000, 'this computer began while a captain could still work');
  // C8: an answer that names no line reaches the person with that said, and is not made again here.
  const plain = play('plain', { proof: 'I read it all' }), loose = (await plain.run(spec)).record; await plain.one.over();
  assert.deepEqual([plain.asked.length, plain.here.length, loose.notConfirmed], [1, 0, ['This line is not confirmed: it names no line of the code that can be looked up']], JSON.stringify(loose)); assert.match(JSON.stringify(loose.output), /lantern-7.*Not confirmed/u);
  // E2: a body that ends with a proof and without words is asked once more. Then the member works here, and the record says which server gave nothing.
  const bare = play('bare', { says: async () => '' }), empty = (await bare.run(spec)).record.attempts; await bare.one.over();
  assert.deepEqual([bare.asked.length, bare.here.length, empty[0]!.ran?.on], [2, 1, 'this computer'], JSON.stringify(empty)); assert.match(empty[0]!.ran?.why ?? '', /a captain on a server gave no result/u);
  // E1: a member that is called off ends with its captain, and the next one waits for that.
  let free: () => void = () => {}; const held = new Promise<void>(ok => { free = ok; }), stop = new AbortController(), off = play('off', { says: async q => { if (/facts/u.test(q)) await held; return 'lantern-7'; } }), launch = membersOnGrid(spec, off.grid, 'off');
  const ask = (taskId: string, prompt: string, signal: AbortSignal) => launch({ needs: { verbs: ['research'] }, task: { taskId, description: taskId, prompt, subagentType: 'research', depth: 0 } }, signal);
  const first = ask('a', 'facts', stop.signal); while (!off.asked.length) await new Promise(ok => { setTimeout(ok, 5); });
  stop.abort(); const second = ask('b', 'next', new AbortController().signal); await new Promise(ok => { setTimeout(ok, 200); }); assert.equal(off.asked.length, 1, 'the next member began beside the one that was called off');
  free(); const [a, b] = await Promise.all([first, second]); await off.one.over(); assert.equal(a.ok, false); assert.equal(b.ok, true, JSON.stringify(b)); assert.deepEqual([off.asked.length, off.here.length], [2, 0]);
  ctx.recorder.event('grid', { patterns: sum, quiet: quiet[0]!.ran }); return { ok: true as const };
} }];
