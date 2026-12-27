import assert from 'node:assert/strict';
import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { BrainDoor, thisHost } from '../../../kit/brain-door/index.js';
import { probeHere } from '../../../kit/brain-door/probe.js';
import { execFileSync } from 'node:child_process';
import { lookedAt, lookScript } from '../../../kit/grid/carry.js';
import { join } from 'node:path';
import type { SimWorldScenario } from '../types.js';
import { chunkOf } from './grid-borrows.js';
import type { ReaderOutside, ReaderQuestion } from '../../../kit/grid/ask-reader.js';
import { hqReader, livePorts } from '../../../kit/grid/carry-live.js';
import { world, cut } from './grid-next-captain.js';
type Choice = Parameters<ReaderOutside['run']>[0];

async function reads(root: string): Promise<void> {
  const c = await chunkOf(root, 'reads-as-they-end', { pieces: 3, hosts: 1, want: 0, keepMost: 20 * 1024 * 1024,
    see: async (_, e) => new Map(e.done.map(d => [d.id, { state: 'said' as const, by: 'not visible to the captain' }])) });
  let whileWorking = false;
  const calls = new Map<string, number>();
  const carry = c.carry as { reader?: typeof c.carry.reader };
  const usage = [{ provider: 'agy', account: 'default', status: 'ok', usedPercent: 100, observedAtMs: c.w.now }, { provider: 'claude', account: 'default', status: 'ok', usedPercent: 30, observedAtMs: c.w.now }];
  const ledgerPath = join(root, 'reader-brain-facts.jsonl');
  const facts = { usage, caps: {}, defaultCapPct: 95, pace: {}, routerUses: {}, routerRoutes: {} };
  const door = new BrainDoor({ ledgerPath, now: () => c.w.now, gradeSteps: () => [], append: f => appendFileSync(ledgerPath, `${JSON.stringify(f)}\n`), buildFacts: () => facts });
  await probeHere(door, door.policy().policy!, thisHost(), { detect: async () => (['agy', 'claude'] as const).map(provider => ({ provider, available: true, agent: { cli: provider, loggedIn: true } })), ping: async () => null, pingModel: () => null }, { ping: false, nowMs: c.w.now });
  const liveBook = new Proxy(c.book, { get: (target, key, receiver) => key === 'dir' ? '~/chunk' : Reflect.get(target, key, receiver) });
  carry.reader = livePorts(c.carry.root, liveBook, c.carry.save, c.carry.working, undefined, {
    now: c.w.now, facts, door,
    run: async (choice: Choice, question: ReaderQuestion) => { assert.equal(choice.provider, 'claude'); const key = `${question.envelope}-${question.head}`; calls.set(key, (calls.get(key) ?? 0) + 1); return { state: 'done', sessionId: 'reader-session', summary: '', reply: `GRID_READ ${question.envelope}\n${question.open.map(line => `${line.id} yes the change shows it`).join('\n')}\nGRID_END`, answeredBy: [{ provider: choice.provider, model: choice.model }] }; },
  } as unknown as ReaderOutside).reader;
  c.w.onRound = () => {
    const ask = join(c.w.dir, 'ask');
    if (c.w.here.length >= 2 && existsSync(ask) && readdirSync(ask).some(n => /^[0-9a-f]{64}-[0-9a-f]{40}\.json$/u.test(n))) whileWorking = true;
  };
  const end = await c.run();
  assert.ok(end.agreed > 0, 'the captain counts an independent reader answer before the chunk ends');
  assert.ok(whileWorking, 'a question is written while another piece works');
  const ask = join(c.w.dir, 'ask'), questions = readdirSync(ask).filter(n => /^[0-9a-f]{64}-[0-9a-f]{40}\.json$/u.test(n));
  assert.ok(questions.length, 'the captain wrote a question');
  assert.deepEqual((JSON.parse(readFileSync(join(ask, questions[0]!), 'utf8')) as { makers: string[] }).makers, ['codex'], 'the question keeps the actual maker without a legacy reader');
  await c.tick();
  assert.ok(Object.keys(c.book.questions ?? {}).length, 'HQ keeps the question in the chunk book');
  assert.ok(existsSync(join(ask, questions[0]!.replace(/\.json$/u, '.answer.json'))), 'HQ answers the question beside it');
  await c.tick();
  assert.ok(calls.size > 0 && [...calls.values()].every(n => n === 1), 'HQ never asks a kept question twice');
  const daily = c.book.readerDaily?.['2026-12-24']?.claude;
  assert.ok(daily && daily.questions === calls.size && daily.agreed === calls.size && daily.charsIn > 0 && daily.charsOut > 0, 'the chunk book counts questions and answers by day and actual maker');
}
async function concurrency(root: string): Promise<void> {
  const c = await chunkOf(root, 'reader-concurrency', { pieces: 5, hosts: 1, want: 0, keepMost: 20 * 1024 * 1024,
    see: async (_, e) => new Map(e.done.map(d => [d.id, { state: 'said' as const, by: 'not visible' }])) });
  const candidate = { id: 'claude', provider: 'claude', billing: 'subscription', accounts: [], model: 'sim', signin: null };
  let active = 0, peak = 0, sawBusy = false;
  const release: (() => void)[] = [];
  (c.carry as { reader?: typeof c.carry.reader }).reader = hqReader(c.carry.root, {
    now: c.w.now, facts: { usage: [{ provider: 'claude', account: 'default', status: 'ok', usedPercent: 20, observedAtMs: c.w.now }], pace: {} },
    door: { policy: () => ({ policy: { staleAfterMin: 30 } }), candidatesFor: () => [candidate], ask: () => ({ ok: true, ...candidate }) },
    run: async (choice: Choice, q: ReaderQuestion) => {
      active++; peak = Math.max(peak, active);
      await new Promise<void>(resolve => release.push(resolve)); active--;
      return { state: 'done', sessionId: 'reader-session', summary: '', reply: `GRID_READ ${q.envelope}\n${q.open.map(l => `${l.id} yes shown`).join('\n')}\nGRID_END`, answeredBy: [{ provider: choice.provider, model: choice.model }] };
    },
  } as unknown as ReaderOutside, c.book, c.carry.save);
  c.w.afterRound = () => {
    const dir = join(c.w.dir, 'ask');
    if (release.length >= 2 && existsSync(dir) && readdirSync(dir).some(n => n.endsWith('.status.json'))) {
      sawBusy = true; for (const done of release.splice(0)) done();
    }
    if (sawBusy) for (const done of release.splice(0)) done();
  };
  await c.run();
  for (const done of release.splice(0)) done();
  assert.equal(peak, 2, 'two independent questions can run at once');
  assert.ok(sawBusy, 'a third question waits for an HQ reader slot');
}
/** 12-24: agy 100 %, grok 79 %; first both reading places are taken, then Claude is over its line. GLM has room and is still never asked: reading is a review. */
async function glmNever(root: string): Promise<void> {
  const c = await chunkOf(root, 'reader-glm-never', { pieces: 3, hosts: 1, want: 0, keepMost: 20 * 1024 * 1024,
    see: async (_, e) => new Map(e.done.map(d => [d.id, { state: 'said' as const, by: 'not visible' }])) });
  const usage = Object.entries({ agy: 100, claude: 64, grok: 79, zai: 5 }).map(([provider, usedPercent]) => ({ provider, account: 'default', status: 'ok', usedPercent, observedAtMs: c.w.now })), candidates = usage.map(u => u.provider).map(provider => ({ id: provider, provider, billing: 'subscription', accounts: [], model: 'sim', signin: null })), calls: string[] = [];
  const slots = join(c.carry.root, 'loop-agents', 'grid', 'reader-slots');
  for (const n of ['0', '1']) { mkdirSync(join(slots, n), { recursive: true }); writeFileSync(join(slots, n, 'pid'), String(process.pid)); }
  (c.carry as { reader?: typeof c.carry.reader }).reader = hqReader(c.carry.root, {
    now: c.w.now, facts: { usage, pace: {} },
    door: { policy: () => ({ policy: { staleAfterMin: 30 } }), candidatesFor: () => candidates, ask: ({ candidates: list }: { candidates: typeof candidates }) => ({ ok: true, ...list[0] }) },
    run: async (choice: Choice, q: ReaderQuestion) => { calls.push(choice.provider); return { state: 'done', sessionId: 'reader-session', summary: '', reply: `GRID_READ ${q.envelope}\n${q.open.map(l => `${l.id} yes shown`).join('\n')}\nGRID_END`, answeredBy: [{ provider: choice.provider, model: choice.model }] }; },
  } as unknown as ReaderOutside, c.book, c.carry.save);
  const claude = usage.find(u => u.provider === 'claude')!; let rounds = 0, before = -1;
  c.w.afterRound = () => { 
    if (Object.keys(c.book.questions ?? {}).length < 3) return;
    if (++rounds === 1) { claude.usedPercent = 80; rmSync(slots, { recursive: true, force: true }); }
    if (rounds === 2) { before = calls.length; claude.usedPercent = 64; }
  };
  const end = await c.run();
  assert.equal(before, 0, `while Claude cannot read nobody is asked: ${calls.join(', ')}`);
  assert.deepEqual([...new Set(calls)], ['claude'], 'GLM is never asked to read');
  assert.equal(end.agreed, 3, `the questions come to their turn when Claude can read again: ${end.agreed} of 3`);
}
async function noRoom(root: string): Promise<void> {
  const c = await chunkOf(root, 'reader-no-room', { pieces: 3, hosts: 1, want: 0, keepMost: 20 * 1024 * 1024,
    see: async (_, e) => new Map(e.done.map(d => [d.id, { state: 'said' as const, by: 'not visible' }])) });
  const candidates = [{ id: 'paid-agy', provider: 'agy', billing: 'credit', accounts: [], model: 'sim' }, { id: 'claude', provider: 'claude', billing: 'subscription', accounts: [], model: 'sim' }];
  const outside = { now: c.w.now, facts: { usage: candidates.map((x, i) => ({ provider: x.provider, account: 'default', status: 'ok', usedPercent: i ? 80 : 20, observedAtMs: c.w.now })), pace: {} }, door: { policy: () => ({ policy: { staleAfterMin: 30 } }), candidatesFor: () => candidates, ask: ({ candidates: list }: { candidates: typeof candidates }) => ({ ok: true, ...list[0] }) },
    run: async () => { throw new Error('no model should be asked'); } } as unknown as ReaderOutside;
  (c.carry as { reader?: typeof c.carry.reader }).reader = hqReader(c.carry.root, outside, c.book, c.carry.save);
  let stale = false;
  c.w.onRound = () => {
    const ask = join(c.w.dir, 'ask');
    if (stale || !existsSync(ask)) return;
    const name = readdirSync(ask).find(n => /^[0-9a-f]{64}-[0-9a-f]{40}\.json$/u.test(n));
    if (!name) return;
    const q = JSON.parse(readFileSync(join(ask, name), 'utf8')) as { envelope: string; open: { id: string }[] };
    writeFileSync(join(ask, name.replace(/\.json$/u, '.answer.json')), JSON.stringify({ envelope: q.envelope, head: '0'.repeat(40), end: { state: 'done', sessionId: 'reader-session', summary: '', reply: `GRID_READ ${q.envelope}\n${q.open.map(l => `${l.id} yes shown`).join('\n')}\nGRID_END`, answeredBy: [{ provider: 'claude', model: 'sim' }] } }));
    stale = true;
  };
  const end = await c.run();
  assert.ok(stale && end.agreed === 0, 'an answer for an older commit cannot agree to the current one');
  assert.ok(end.said > 0 && end.read.some(r => r.why.includes('No eligible reader is available')), 'the piece remains said with the HQ reason');
  assert.equal(Object.keys(c.book.readerTries ?? {}).length, 0, 'no room does not use a question try');
}
async function actualMaker(root: string): Promise<void> {
  const c = await chunkOf(root, 'reader-actual-maker', { pieces: 3, hosts: 1, want: 0, keepMost: 20 * 1024 * 1024,
    see: async (_, e) => new Map(e.done.map(d => [d.id, { state: 'said' as const, by: 'not visible' }])) });
  const candidate = { id: 'claude', provider: 'claude', billing: 'subscription', accounts: [], model: 'sim', signin: null };
  let calls = 0;
  (c.carry as { reader?: typeof c.carry.reader }).reader = hqReader(c.carry.root, {
    now: c.w.now, facts: { usage: [{ provider: 'claude', account: 'default', status: 'ok', usedPercent: 20, observedAtMs: c.w.now }], pace: {} },
    door: { policy: () => ({ policy: { staleAfterMin: 30 } }), candidatesFor: () => [candidate], ask: () => ({ ok: true, ...candidate }) },
    run: async (_: Choice, q: ReaderQuestion) => { calls++; return { state: 'done', sessionId: 'reader-session', summary: '', reply: `GRID_READ ${q.envelope}\n${q.open.map(l => `${l.id} yes shown`).join('\n')}\nGRID_END`, answeredBy: [{ provider: 'codex', model: 'sim' }] }; },
  } as unknown as ReaderOutside, c.book, c.carry.save);
  const end = await c.run();
  assert.ok(calls > 0 && end.agreed > 0, 'a new conversation of the actual maker may agree');
  assert.ok(readFileSync(join(c.w.dir, 'receipts.jsonl'), 'utf8').includes('\"sameCompany\":true'), 'the actual maker and same-company fact reach the receipt');
}
/** `glm`: Claude is asked, and the record says GLM answered. Its «no» sends no piece back. */
async function objection(root: string, glm = false): Promise<void> {
  const c = await chunkOf(root, glm ? 'reader-glm-objection' : 'reader-objection', { pieces: 3, hosts: 1, want: 0, retryChanges: true, keepMost: 20 * 1024 * 1024,
    see: async (_, e) => new Map(e.done.map(d => [d.id, { state: 'said' as const, by: 'not visible' }])) });
  const file = join(c.w.dir, 'chunk.json'), chunk = JSON.parse(readFileSync(file, 'utf8')); chunk.tries = 2;
  writeFileSync(file, JSON.stringify(chunk)); Object.assign(c.book.chunk, { tries: 2 });
  const provider = 'claude';
  const candidate = { id: provider, provider, billing: 'subscription', accounts: [], model: 'sim', signin: null };
  let first = '';
  (c.carry as { reader?: typeof c.carry.reader }).reader = hqReader(c.carry.root, {
    now: c.w.now, facts: { usage: [{ provider, account: 'default', status: 'ok', usedPercent: 20, observedAtMs: c.w.now }], pace: {} },
    door: { policy: () => ({ policy: { staleAfterMin: 30 } }), candidatesFor: () => [candidate], ask: () => ({ ok: true, ...candidate }) },
    run: async (choice: Choice, q: ReaderQuestion) => {
      if (!first) first = q.envelope;
      return { state: 'done', sessionId: 'reader-session', summary: '', reply: `GRID_READ ${q.envelope}\n${q.open.map(l => `${l.id} ${q.envelope === first ? 'no fix the missing assertion' : 'yes shown'}`).join('\n')}\nGRID_END`, answeredBy: [{ provider: glm ? 'zai' : choice.provider, model: choice.model }] };
    },
  } as unknown as ReaderOutside, c.book, c.carry.save);
  const ended = await c.run();
  if (glm) { assert.ok(first && c.w.here.length === 3 && ended.agreed === 0, `an answer of GLM neither agrees nor sends a piece back: ${c.w.here.length} bodies, ${ended.agreed} agreed`); return; }
  assert.ok(c.w.here.filter(id => id.endsWith(first.slice(0, 10))).length >= 2, 'an objection causes one more body try');
  assert.ok(c.w.goals.some(goal => goal.includes('fix the missing assertion')), 'the next try receives the objection');
  assert.ok(c.w.here.length <= 4, 'the objection does not exceed the piece try limit');
}
async function handover(root: string): Promise<void> {
  const c = await world(root, 'reader-handover', { pieces: 4, see: async (_, e) => new Map(e.done.map(d => [d.id, { state: 'said' as const, by: 'not visible' }])) });
  const ledgerPath = join(root, 'handover-brain.jsonl'), facts = { usage: [{ provider: 'claude', account: 'default', status: 'ok', usedPercent: 20, observedAtMs: c.w.now }], caps: {}, defaultCapPct: 95, pace: {}, routerUses: {}, routerRoutes: {} };
  const door = new BrainDoor({ ledgerPath, now: () => c.w.now, gradeSteps: () => [], append: f => appendFileSync(ledgerPath, `${JSON.stringify(f)}\n`), buildFacts: () => facts });
  await probeHere(door, door.policy().policy!, thisHost(), { detect: async () => [{ provider: 'claude', available: true, agent: { cli: 'claude', loggedIn: true } }], ping: async () => null, pingModel: () => null }, { ping: false, nowMs: c.w.now });
  let release!: () => void; const calls = new Map<string, number>(), pending = new Promise<void>(ok => { release = ok; });
  Object.assign(c.carry, { reader: hqReader(c.carry.root, { now: c.w.now, facts, door, run: async (choice: Choice, q: ReaderQuestion) => { const key = `${q.envelope}-${q.head}`; calls.set(key, (calls.get(key) ?? 0) + 1); await pending; return { state: 'done', sessionId: 'reader-session', summary: '', reply: `GRID_READ ${q.envelope}\n${q.open.map(x => `${x.id} yes shown`).join('\n')}\nGRID_END`, answeredBy: [{ provider: choice.provider, model: choice.model }] }; } } as unknown as ReaderOutside, c.book, c.carry.save) });
  await cut(c, () => Object.values(c.book.readerAnswers ?? {}).some(x => x.state === 'asking'));
  const key = Object.entries(c.book.readerAnswers ?? {}).find(([, x]) => x.state === 'asking')![0], piece = c.book.questions![key]!.envelope;
  let carried = false; const place = c.carry.place!; Object.assign(c.carry, { place: async (...args: Parameters<typeof place>) => { carried = args[0].questions.some(q => `${q.envelope}-${q.head}` === key); return place(...args); } });
  await c.tick(); c.s.away = c.s.ended = true; await c.tick(); assert.equal(c.begun.length, 1, 'a successor takes over the open question'); assert.ok(carried, 'the estate carries the open question');
  release(); const end = await c.heirs[0]!;
  assert.ok(end.agreedBy.some(x => x.envelope === piece), 'the successor consumes that returned answer'); assert.equal(calls.get(key), 1, 'the open question is not asked twice');
}
/** The answers of the last pieces come when no work is left. */
async function late(root: string, closed = false): Promise<void> {
  const c = await chunkOf(root, closed ? 'reader-late-closed' : 'reader-late', { pieces: 3, hosts: 1, want: 0, keepMost: 20 * 1024 * 1024,
    see: async (_, e) => new Map(e.done.map(d => [d.id, { state: 'said' as const, by: 'not visible' }])) });
  const candidate = { id: 'claude', provider: 'claude', billing: 'subscription', accounts: [], model: 'sim', signin: null }, release: (() => void)[] = [];
  // `closed`: nobody can read while the pieces work, a reader is free again two rounds later, and its answer takes two more
  const usage = [{ provider: 'claude', account: 'default', status: 'ok', usedPercent: closed ? 80 : 20, observedAtMs: c.w.now }];
  (c.carry as { reader?: typeof c.carry.reader }).reader = hqReader(c.carry.root, {
    now: c.w.now, facts: { usage, pace: {} },
    door: { policy: () => ({ policy: { staleAfterMin: 30 } }), candidatesFor: () => [candidate], ask: () => ({ ok: true, ...candidate }) },
    run: async (choice: Choice, q: ReaderQuestion) => { await new Promise<void>(ok => release.push(ok)); return { state: 'done', sessionId: 'reader-session', summary: '', reply: `GRID_READ ${q.envelope}\n${q.open.map(l => `${l.id} yes shown`).join('\n')}\nGRID_END`, answeredBy: [{ provider: choice.provider, model: choice.model }] }; },
  } as unknown as ReaderOutside, c.book, c.carry.save);
  let rounds = 0;
  c.w.afterRound = () => {
    const file = join(c.w.dir, 'receipts.jsonl'), said = existsSync(file) ? new Set(readFileSync(file, 'utf8').split('\n').filter(l => l.includes('"settled":"said"')).map(l => (JSON.parse(l) as { envelope: string }).envelope)).size : 0;
    if (said < 3) return;
    if (++rounds === 2) usage[0]!.usedPercent = 20;
    if (rounds > (closed ? 4 : 2)) for (const done of release.splice(0)) done();
  };
  const end = await c.run(); for (const done of release.splice(0)) done();
  assert.equal(end.agreed, 3, `the captain hears the answers that come after its last piece: ${end.agreed} of 3`);
}
/** HQ's process ended while it waited for an answer: its book still says asking, and nobody will answer that one. */
async function restarted(root: string): Promise<void> {
  const c = await chunkOf(root, 'reader-restarted', { pieces: 3, hosts: 1, want: 0, keepMost: 20 * 1024 * 1024,
    see: async (_, e) => new Map(e.done.map(d => [d.id, { state: 'said' as const, by: 'not visible' }])) });
  const left = new Set<string>(), answered = new Set<string>();
  (c.carry as { reader?: typeof c.carry.reader }).reader = q => {
    const key = `${q.envelope}-${q.head}`;
    if (!left.has(key)) { left.add(key); (c.book.readerAnswers ??= {})[key] = { state: 'asking' }; return null; }
    return async () => { answered.add(key); return { state: 'done', sessionId: 'reader-session', summary: '', reply: `GRID_READ ${q.envelope}\n${q.open.map(l => `${l.id} yes shown`).join('\n')}\nGRID_END`, answeredBy: [{ provider: 'claude', model: 'sim' }] }; };
  };
  const end = await c.run();
  // HQ's word about the very last one was «no reader», and for that a captain does not wait.
  assert.ok(answered.size >= left.size - 1 && answered.size > 0 && end.agreed === answered.size, `a question left behind by an ended process is asked again: ${answered.size} of ${left.size}`);
}
export const simWorldScenarios: readonly SimWorldScenario[] = [{ id: 'GRID-READ-AS-THEY-END', title: 'HQ reads each finished piece while the rest of its chunk runs', async run(ctx) {
  try {
    const dir = join(ctx.universeRoot, 'look', 'ask'); mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'piece.json'), JSON.stringify({ envelope: 'piece', head: 'head', text: 'question' }));
    writeFileSync(join(dir, 'other.status.json'), '{}');
    const stdout = execFileSync('sh', ['-c', lookScript('~/look')], { encoding: 'utf8', env: { ...process.env, HOME: ctx.universeRoot } });
    assert.equal(lookedAt({ status: 0, stdout })?.questions?.length, 1, 'HQ reads questions, not its own word about one');
    await reads(ctx.universeRoot); await concurrency(ctx.universeRoot); await glmNever(ctx.universeRoot); await noRoom(ctx.universeRoot); await actualMaker(ctx.universeRoot); await objection(ctx.universeRoot); await objection(ctx.universeRoot, true); await late(ctx.universeRoot); await late(ctx.universeRoot, true); await restarted(ctx.universeRoot); await handover(ctx.universeRoot); return { ok: true as const }; }
  catch (error) { return { ok: false as const, reason: 'the reader did not return its answer', diff: String(error instanceof Error ? error.stack ?? error.message : error).replace(/\s+/gu, ' ').slice(0, 1800) }; }
} }];
