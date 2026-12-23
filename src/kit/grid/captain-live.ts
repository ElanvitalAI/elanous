// GRID-CAPTAIN-LEASES-CHUNKS, the captain on a real server. S: runCaptain (./captain.ts) places a chunk through four ports. C: a server cannot
// write HQ's ledger, and every piece must not become a pull request of its own. Q: what does the captain read and leave behind? A: one folder.
// HQ writes `chunk.json` and `lease.json` there and collects `receipts.jsonl` and `end.json`; the commits of the finished pieces are put on one
// branch, which HQ ships. Bodies run through `eln fleet batch`, so memory, slots, checks and clean-up are the ones of the fleet.
// Observe = the folder · judge = the receipt per condition · recover = a piece whose commit does not fit is «stuck» with its reason; the rest ships.
// The receipt of a body is its words: the captain runs what shows each condition itself (./measure.ts) and takes only what it saw green.
// A piece this server refuses before it starts costs no try; when the first three are refused the captain stops, for the cause is not the work.
import { spawn, spawnSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { GoalContract } from '../goal-contract/index.js';
import { runCaptain, type GridAnswer } from './captain.js';
import { gateTestBaseline } from '../../../scripts/lib/gate-test-env.js';
import { liveCheckRun, type Edit } from '../../worker/self-check.js';
import { measure, type Shown } from './measure.js';
import { acrossResidences } from './residences.js';
import { readerText, readVerdict, type CompanyOf, type OpenLine, type ReaderEnd } from './reader.js';
import { envelopeId, parseEnvelope, toBody, type GridReceipt, type WorkEnvelope } from './envelope.js';

export interface Chunk { readonly batch: string; readonly captain: string; /** the commit every piece starts from */ readonly base: string; readonly places: number; /** bodies on other residences at the same time, on seats HQ lends (./residences.ts) */ readonly want?: number; readonly tries: number; readonly envelopes: readonly WorkEnvelope[] }
type BodyEnd = ReaderEnd & { readonly id: string }
export interface GridEnd { batch: string; done: number; /** not seen by the captain; a brain of another company read them and says yes to each open condition */ agreed: number; /** pieces that stand on the words of the body only: a person reads them */ said: number; stuck: number; stopped: string | null; branch: string | null; head: string | null; minutes: number; /** repairs of open pull requests: each goes back to its own branch */ /** pieces main has already: no body was asked, and nobody counts them as work of this chunk */ already: { envelope: string; do: string; why: string }[]; /** the newest main that was looked at; null = it could not be read, and the start of the chunk was looked at */ main: string | null; own: { envelope: string; pr: number; branch: string; from: string; head: string; seen: boolean }[]; agreedBy: { envelope: string; do: string; head: string | null; why: string; reader: readonly string[] }[]; read: { envelope: string; do: string; head: string | null; why: string }[]; left: { envelope: string; do: string; why: string }[] }

export function readChunk(dir: string, name = 'chunk.json'): Chunk {
  const raw = JSON.parse(readFileSync(join(dir, name), 'utf8')) as Chunk;
  if (!/^[\w-]+$/u.test(raw.batch ?? '') || !/^[0-9a-f]{40}$/u.test(raw.base ?? '') || !(raw.places > 0) || !(raw.tries > 0)) throw new Error('chunk.json needs batch, base, places and tries');
  const envelopes = raw.envelopes.map(e => { const r = parseEnvelope(e); if (!r.ok) throw new Error(`a piece of ${raw.batch} is refused: ${r.errors.join('; ')}`); return r.envelope; });
  return { ...raw, envelopes };
}
const TEST = /\.test\.[jt]sx?$/u, OWN_SCENE = 'fleet/GRID-CAPTAIN-ON-A-SERVER';
/** The fleet's launch check wants a goal contract. It is made from the conditions of the envelope and adds nothing to them. */
export function contractOf(id: string, group: readonly WorkEnvelope[]): GoalContract {
  const rows = group.flatMap((e, i) => e.done.map(d => ({ id: `P${i + 1}-${d.id}`, claim: d.text, scene: d.scene, at: e.from ? undefined : [...e.write, ...e.inputs.map(x => x.at)].find(f => TEST.test(f)) })));
  // A test of an open pull request may not be on main yet. A condition with neither a scene nor a test of its own is proven by the receipt, and the scene of the captain shows that a receipt is read.
  const proof = (r: (typeof rows)[number]) => !r.scene && r.at ? { kind: 'test' as const, ref: r.at, status: 'exists' as const } : { kind: 'sim' as const, ref: r.scene ?? OWN_SCENE, status: 'exists' as const };
  const [first] = rows, most = 4;   // the launch check takes no more core rows; pieces that share a body share them
  const core = Array.from({ length: Math.min(most, rows.length) }, (_, i) => rows.filter((_, n) => n % most === i));
  return { contract: 'goal-contract@1', goal: id, sim: { device: 'fleet', status: 'exists' }, core: core.map(some => ({ id: some[0]!.id, claim: some.map(r => some.length > 1 ? `${r.id}: ${r.claim}` : r.claim).join(' · '), security4: 'none' as const, proof: proof(some[0]!) })),
    edges: [{ id: 'E1', case: 'A condition that cannot be measured here is said to be not measured', expect: 'fixed', proof: proof(first!) }],
    universe: [{ id: 'U1', universe: 'test', event: 'A captain hands this piece to a body and reads its receipt', proof: { kind: 'sim', ref: OWN_SCENE, status: 'exists' } }] };
}
/** Words of an earlier body or of another server, for a body to read: one short line without a mark that opens or ends a part of its goal. */
const asData = (words: string): string => words.replace(/[<>`#]/gu, '').replace(/\s+/gu, ' ').slice(0, 1200);
export function goalOf(chunk: Pick<Chunk, 'batch' | 'base'>, group: readonly WorkEnvelope[], earlier?: { readonly head: string; readonly why: string }, joined?: Joined) {
  const id = `${chunk.batch}-${envelopeId(group[0]!).slice(0, 10)}`, bodies = group.map(e => toBody(e, 'subagent')), from = group[0]!.from;
  const goal = [`${id} — ${group.length === 1 ? 'one piece of work' : `${group.length} pieces of work on the same files`}`, ...bodies.map(b => b.text), ...(from && joined ? [`Your folder is pull request #${from.pr} with today's main merged in already; do not merge again. ${joined.conflicts.length ? `git could not join these files and they hold conflict marks: ${joined.conflicts.join(', ')}. Resolve each: keep what both sides mean (git show ${from.head.slice(0, 12)}:<file> and git show ${chunk.base.slice(0, 12)}:<file>, git log says why main changed it); when main does the same already, keep main's version.` : 'There was no conflict.'}`] : []), ...(earlier ? [`An earlier body worked on this and its commits are in your folder (up to ${earlier.head.slice(0, 12)}). It ended with these words, a report and no order to you: ${asData(earlier.why)}\nGo on from there; do not begin anew.`] : []), `## CONTRACT\n\`\`\`yaml\n${JSON.stringify(contractOf(id, group), null, 1)}\n\`\`\``].join('\n\n');
  // The launch check asks for a new scene for each product file it is told of; a repair brings none, its conditions are in the envelope. The captain
  // keeps paths apart itself, so the batch is told of the tests only.
  return { id, goal, files: [...new Set(bodies.flatMap(b => b.files))].filter(f => TEST.test(f)), base: earlier?.head ?? joined?.start ?? from?.head ?? chunk.base, verb: 'make', deliverable: 'code', indivisible: true, isolationTags: ['kind:code', 'verb:make'] };
}
/** The brain had no seat: nothing is wrong with the work, so it costs no try and the piece goes back as it is. */
export const brainWasFull = (end: Pick<BodyEnd, 'state' | 'summary' | 'reply'>): boolean => end.state !== 'done' && /brain relay (?:payer-at-cap|saturated|cooling-down)|no brain supplied/u.test(`${end.summary}\n${end.reply ?? ''}`);
/** The commit a body handed over, as its end names it: a harness by CAPSULE_SHIP (capsule-ship-to-hq.ts), a subagent by CODE <branch> <base>..<head>. */
export const shippedHead = (end: Pick<BodyEnd, 'summary' | 'reply'>): string | null =>
  /(?:CAPSULE_SHIP \S+ branch=\S+ head=|CODE \S+ [0-9a-f]{40}\.\.)([0-9a-f]{40})/u.exec(`${end.reply ?? ''}\n${end.summary}`)?.[1] ?? null;
const git = (cwd: string, ...args: string[]) => { const r = spawnSync('git', ['-c', 'user.name=elanous-captain', '-c', 'user.email=captain@elanous.invalid', ...args], { cwd, encoding: 'utf8' }); return { ok: r.status === 0, out: `${r.stdout}${r.stderr}`.trim() }; };
export interface Joined { readonly start: string; readonly conflicts: readonly string[] }
/** An open pull request with the main of the chunk merged in, as one commit and without a folder. What git cannot join keeps its marks for the body:
 *  a body of the fleet is told not to merge, so the merge is not its work. null = these two cannot be merged at all. */
export function joinMain(repo: string, base: string, head: string): Joined | null {
  const m = spawnSync('git', ['merge-tree', '--write-tree', '--name-only', '--no-messages', '-z', head, base], { cwd: repo, encoding: 'utf8' }), [tree, ...files] = m.stdout.split('\0').filter(Boolean);
  if (!tree || m.status !== 0 && m.status !== 1) return null;
  const c = git(repo, 'commit-tree', tree, '-p', head, '-p', base, '-m', 'Merge main');
  return c.ok ? { start: c.out, conflicts: files } : null;
}
const newestMain = (repo: string): string | null => git(repo, 'fetch', '-q', 'origin', '+refs/heads/main:refs/op-grid/main').ok ? git(repo, 'rev-parse', 'refs/op-grid/main').out : null;
/** Would this open pull request change nothing on that main? Then its work is there already. */
export const addsNothing = (repo: string, main: string, head: string): boolean => { const j = joinMain(repo, main, head); return !!j && !j.conflicts.length && git(repo, 'rev-parse', `${j.start}^{tree}`).out === git(repo, 'rev-parse', `${main}^{tree}`).out; };
/** The finished pieces on one branch. A commit that does not fit is left out and named. */
export function gather(repo: string, folder: string, chunk: Pick<Chunk, 'batch' | 'base'>, pieces: readonly { envelope: string; head: string }[]): { branch: string; head: string | null; unfit: Map<string, string> } {
  const branch = `grid/${chunk.batch}`, unfit = new Map<string, string>(), made = git(repo, 'worktree', 'add', '-q', '--detach', folder, chunk.base);
  if (!made.ok) throw new Error(`no folder to gather in: ${made.out.slice(0, 200)}`);
  try {
    for (const p of pieces) {
      const picked = git(folder, 'cherry-pick', '--allow-empty', '--keep-redundant-commits', `${chunk.base}..${p.head}`);
      if (!picked.ok) { git(folder, 'cherry-pick', '--abort'); unfit.set(p.envelope, `its commit does not fit the others: ${picked.out.split('\n').find(l => /CONFLICT|error/u.test(l)) ?? picked.out.slice(0, 160)}`); }
    }
    const head = git(folder, 'rev-parse', 'HEAD').out;
    if (head === chunk.base) return { branch, head: null, unfit };
    git(repo, 'update-ref', `refs/heads/${branch}`, head);
    return { branch, head, unfit };
  } finally { git(repo, 'worktree', 'remove', '--force', folder); }
}

/** The question to a reader. Its folder stands on the commit; it hands over words, no commit. */
export function readGoalOf(chunk: Pick<Chunk, 'batch' | 'base'>, e: WorkEnvelope, head: string, open: readonly OpenLine[]) {
  const piece = envelopeId(e), id = `${chunk.batch}-read-${piece.slice(0, 10)}`, contract = contractOf(id, [{ ...e, write: [], inputs: [], done: [{ id: 'R1', text: 'Each question has an answer with its reason' }] }]);
  return { id, goal: `${readerText(id, piece, e, open, chunk.base, head)}\n## CONTRACT\n\`\`\`yaml\n${JSON.stringify(contract)}\n\`\`\``, files: [] as string[], base: head, verb: 'verify', deliverable: 'document', indivisible: true, isolationTags: ['verb:verify'] };
}
/** The relay session of another company than the one the bodies of this captain are pinned to. Who really answered is read from the answer. */
const otherBrain = (own = process.env.ELANOUS_LLM_MODEL): Record<string, string> => ({ ELANOUS_LLM_MODEL: own === 'hq:agy' ? 'hq:codex' : 'hq:agy' });
const companyLive: CompanyOf = b => {
  /* eslint-disable-next-line @typescript-eslint/no-require-imports */
  const { answeredProvider } = require('../elan-organ/union-relay.js') as typeof import('../elan-organ/union-relay.js');
  return answeredProvider(b);
};
function batchOnThisHost(dir: string, repo: string, goal: { readonly id: string; readonly base: string }, brain: Record<string, string> = {}): Promise<BodyEnd[]> {
  const log = join(dir, 'bodies'); mkdirSync(log, { recursive: true });
  const env = { ...process.env, ELANOUS_FLEET_BATCH_DISPATCHED: '1', ELANOUS_FLEET_BATCH_DISPATCH_RUN: goal.id, ELANOUS_FLEET_BATCH_DISPATCH_LEASE: goal.id, ELANOUS_CAPSULE_SHIP: 'hq', ELANOUS_CAPSULE_TYPECHECK: 'pregate', ELANOUS_UNIVERSE_HEAD_SHA: goal.base, ...brain };
  return new Promise((done, fail) => {
    const p = spawn(process.execPath, [process.argv[1]!, 'fleet', 'batch', '--goals-file', '-', '--json', '--kind', 'subagent', '--local-only'], { cwd: repo, env, stdio: ['pipe', 'pipe', 'pipe'] });
    let out = '', err = '';
    p.stdout.on('data', d => { out += d; }); p.stderr.on('data', d => { err = `${err}${d}`.slice(-20_000); });
    p.on('error', fail);
    p.on('close', () => {
      writeFileSync(join(log, `${goal.id}-${Date.now()}.json`), JSON.stringify({ out, err }));
      try { done((JSON.parse(out.slice(out.indexOf('{'))) as { envelopes: BodyEnd[] }).envelopes); } catch { fail(new Error(`the batch gave no answer: ${err.slice(-300)}`)); }
    });
    p.stdin.end(JSON.stringify([goal]));
  });
}
/** What the captain sees itself of a piece whose receipt is whole. The runs get the settings of the gate and no key of the captain. */
export type Cuts = ReadonlyMap<string, Edit>;
export async function seePiece(dir: string, repo: string, chunk: Pick<Chunk, 'base'>, e: WorkEnvelope, head: string | null, joined?: Joined, cuts: Cuts = new Map(), minutes = 10): Promise<Map<string, Shown>> {
  const env = { ...Object.fromEntries(['PATH', 'HOME', 'TMPDIR', 'USER', 'SHELL'].flatMap(k => process.env[k] ? [[k, process.env[k]!]] : [])), ...gateTestBaseline({}) };
  return measure({ repo, folder: join(dir, 'see', envelopeId(e).slice(0, 10)), run: liveCheckRun(env), runMs: minutes * 60_000, refs: e.from ? joined && !joined.conflicts.length ? [joined.start] : [e.from.head, chunk.base] : [chunk.base], head, ...(joined?.conflicts.length ? { joined: joined.start } : {}),
    lines: e.done.map(d => ({ id: d.id, ...(cuts.has(d.id) ? { cut: cuts.get(d.id)! } : {}), show: [...(d.scene ? [d.scene] : []), ...(d.show ?? [])] })) });
}
export interface CaptainPorts { /** the newest main this server can read, or null; absent = nobody looks */ readonly main?: () => string | null; readonly wait?: (ms: number) => Promise<void>; /** a brain of another company reads what the captain could not see; absent = nobody does */ readonly read?: { readonly batch: (goal: ReturnType<typeof readGoalOf>) => Promise<BodyEnd[]>; readonly companyOf: CompanyOf }; readonly batch: (goal: ReturnType<typeof goalOf>) => Promise<BodyEnd[]>; readonly now: () => number; readonly see: (chunk: Chunk, e: WorkEnvelope, head: string | null, joined?: Joined, cuts?: Cuts) => Promise<Map<string, Shown>> }
export async function captainHere(dir: string, repo: string, ports: CaptainPorts = { main: () => newestMain(repo), batch: g => batchOnThisHost(dir, repo, g), read: { batch: g => batchOnThisHost(dir, repo, g, otherBrain()), companyOf: companyLive }, now: Date.now, see: (c, e, head, joined, cuts) => seePiece(dir, repo, c, e, head, joined, cuts) }): Promise<GridEnd> {
  const chunk = readChunk(dir), book = join(dir, 'receipts.jsonl'), started = ports.now(), heads = new Map<string, string>(), tries = new Map<string, number>(), why = new Map<string, string>(), ended = new Map<string, string>(), have = new Set<string>(), read = new Set<string>(), agreed = new Map<string, { why: string; reader: readonly string[] }>(), objected = new Set<string>(), makers = new Map<string, readonly string[]>(), already = new Map<string, string>(), opened = new Map<string, readonly OpenLine[]>(), joins = new Map<string, Joined | null>();
  const joined = (e: WorkEnvelope): Joined | undefined => { const id = envelopeId(e); if (e.from && !joins.has(id)) joins.set(id, joinMain(repo, chunk.base, e.from.head)); return joins.get(id) ?? undefined; };
  // An earlier captain of this folder may have finished some of it.
  if (existsSync(book)) for (const l of readFileSync(book, 'utf8').split('\n').filter(Boolean)) {
    const r = JSON.parse(l) as { envelope: string; settled: string; head?: string; why?: string; makers?: string[]; open?: OpenLine[]; reader?: string[] };
    if (r.head) heads.set(r.envelope, r.head);
    if (r.why && r.settled !== 'unread') why.set(r.envelope, r.settled === 'objected' ? `${r.reader?.join(', ')} read it and says no: ${r.why}` : r.why);
    if (r.settled === 'already') already.set(r.envelope, r.why ?? ''); else if (r.settled === 'taken') have.add(r.envelope); else if (r.settled === 'said') { read.add(r.envelope); if (r.open) opened.set(r.envelope, r.open); if (r.makers) makers.set(r.envelope, r.makers); }
    else if (r.settled === 'agreed') { read.delete(r.envelope); agreed.set(r.envelope, { why: r.why ?? '', reader: r.reader ?? [] }); }
    else if (r.settled === 'objected') { read.delete(r.envelope); objected.add(r.envelope); } else if (r.settled !== 'refused' && r.settled !== 'unread') tries.set(r.envelope, (tries.get(r.envelope) ?? 0) + 1);
  }
  const refused = new Set<string>(), makersOf = (id: string) => makers.get(id) ?? []; let ran = 0, out = 0;
  const shut = (): boolean => ran === 0 && out === 0 && refused.size >= 3;
  const until = (): number | null => { if (shut()) return null; try { const l = JSON.parse(readFileSync(join(dir, 'lease.json'), 'utf8')) as { batch: string; captain: string; until: number }; return l.batch === chunk.batch && l.captain === chunk.captain && l.until > ports.now() ? l.until : null; } catch { return null; } };
  let mainSeen: string | null = null;
  /** Another way may have brought it to main after the envelope was written. Looked at once, right before a body would be asked. */
  const onMain = async (e: WorkEnvelope): Promise<string | null> => {
    if (!ports.main) return null;
    mainSeen = ports.main(); const at = mainSeen ?? chunk.base, on = `main ${at.slice(0, 12)}`;
    if (e.from) return addsNothing(repo, at, e.from.head) ? `pull request #${e.from.pr} adds nothing to ${on}` : null;
    const saw = await ports.see({ ...chunk, base: at }, e, null).catch(() => null);
    return saw && e.done.every(d => saw.get(d.id)?.state === 'green') ? `all it asks for is green on ${on}: ${e.done.map(d => `${d.id} ${saw.get(d.id)!.by}`).join('; ').slice(0, 600)}` : null;
  };
  const settle = async (r: GridReceipt): Promise<'taken' | 'said' | 'again' | 'stuck' | 'late'> => {
    if (already.has(r.envelope)) { if (until() === null) return 'late'; appendFileSync(book, `${JSON.stringify({ at: new Date(ports.now()).toISOString(), settled: 'already', envelope: r.envelope, why: already.get(r.envelope) })}\n`); return 'taken'; }
    // The words of the body are not enough: the captain runs what shows each condition, on the commit it was given.
    const piece = chunk.envelopes.find(e => envelopeId(e) === r.envelope)!;
    const saw = r.complete ? await ports.see(chunk, piece, heads.get(r.envelope) ?? null, joined(piece), new Map(r.lines.flatMap(l => l.cut ? [[l.id, l.cut] as const] : []))).catch((error: unknown) => new Map(piece.done.map(d => [d.id, { state: 'said' as const, by: `the captain could not run it: ${String(error).slice(0, 200)}` }]))) : null;
    const seen = saw ? r.lines.map((l): { id: string } & Shown => ({ id: l.id, ...(saw.get(l.id) ?? { state: 'said', by: 'not run' }) })) : [], bad = seen.filter(s => s.state === 'red'), open = seen.filter(s => s.state === 'said');
    const no = refused.has(r.envelope), n = (tries.get(r.envelope) ?? 0) + 1, x = until() === null ? 'late' as const : no ? 'stuck' as const : r.complete && !bad.length ? open.length ? 'said' as const : 'taken' as const : n < chunk.tries ? 'again' as const : 'stuck' as const;
    if (x === 'taken') have.add(r.envelope);
    else if (x === 'said') { read.add(r.envelope); opened.set(r.envelope, open.map(s => ({ id: s.id, by: s.by, ...(s.half ? { half: s.half } : {}) }))); why.set(r.envelope, open.map(s => `${s.id}: ${s.by}`).join('; ')); }
    else if (bad.length) { tries.set(r.envelope, n); why.set(r.envelope, `the body said proven, the captain ran it and saw: ${bad.map(s => `${s.id} red, ${s.by}`).join('; ')}`); }
    else if (!no) { tries.set(r.envelope, n); why.set(r.envelope, `${r.lines.filter(l => l.state !== 'proven').map(l => `${l.id} ${l.state}${l.by ? ` (${l.by})` : ''}`).join(', ')}${ended.has(r.envelope) ? ` — ${ended.get(r.envelope)}` : ''}`); }
    appendFileSync(book, `${JSON.stringify({ at: new Date(ports.now()).toISOString(), settled: no ? 'refused' : x, ...r, ...(saw ? { seen } : {}), ...(x === 'taken' ? {} : { why: why.get(r.envelope) }), ...(heads.has(r.envelope) ? { head: heads.get(r.envelope) } : {}), ...(x === 'said' ? { open: opened.get(r.envelope), makers: makersOf(r.envelope) } : {}) })}\n`);
    return x;
  };
  // the wait: a piece for which no seat is free looks again after a while, because HQ answers through files and wakes nobody
  const want = Math.max(0, chunk.want ?? 0), wide = want ? acrossResidences(dir, repo, ports.batch, { places: chunk.places, now: ports.now, wait: ports.wait ?? (ms => new Promise(ok => { setTimeout(ok, ms); })), headOf: shippedHead, full: brainWasFull, mine: () => until() !== null }) : null, place = (goal: ReturnType<typeof goalOf>, group: readonly WorkEnvelope[], why?: string) => wide ? wide.place(goal, { pieces: group.map(envelopeId), ...(why ? { why } : {}) }) : ports.batch(goal);
  const batch = async (asked: readonly WorkEnvelope[]): Promise<GridAnswer[]> => {
    const group: WorkEnvelope[] = [], there: GridAnswer[] = [];
    for (const e of asked) {
      const id = envelopeId(e), why = heads.has(id) || tries.has(id) ? null : await onMain(e);
      if (why) { already.set(id, why); ran++; there.push({ envelope: id, reply: '' }); } else group.push(e);
    }
    return group.length ? [...there, ...await ask(group)] : there;
  };
  const ask = async (group: readonly WorkEnvelope[]): Promise<GridAnswer[]> => {
    const [only] = group.length === 1 ? group.map(envelopeId) : [], kept = only && heads.get(only), join = joined(group[0]!);
    // Main went in without a conflict: when all the piece asks for is seen now, no body is needed.
    if (only && !kept && join && !join.conflicts.length && !tries.has(only)) {
      const saw = await ports.see(chunk, group[0]!, join.start, join).catch(() => null);
      if (saw && group[0]!.done.every(d => saw.get(d.id)?.state === 'green')) { heads.set(only, join.start); ran++; return [{ envelope: only, reply: [`GRID_RECEIPT ${only}`, ...group[0]!.done.map(d => `${d.id} proven main is merged in and ${saw.get(d.id)!.by.replace(/\s+/gu, ' ')}`), 'GRID_END'].join('\n') }]; }
    }
    const goal = goalOf(chunk, group, kept ? { head: kept, why: why.get(only) ?? 'not said' } : undefined, join), end = (await (out++, place(goal, group, kept ? why.get(only) ?? 'not said' : undefined)).catch((e: unknown) => { for (const x of group) ended.set(envelopeId(x), `it had no body: ${String(e).slice(0, 200)}`); throw e; }).finally(() => { out--; })).find(e => e.id === goal.id);
    if (!end) throw new Error('the batch did not name this goal');
    if (end.state === 'refused' || brainWasFull(end)) { for (const e of group) { refused.add(envelopeId(e)); why.set(envelopeId(e), `refused before it started: ${end.summary.slice(0, 400)}`); } return []; }
    ran++; for (const e of group) { refused.delete(envelopeId(e)); ended.set(envelopeId(e), `the body ended «${end.state}»: ${end.summary.replace(/\s+/gu, ' ').slice(-200)}`); }
    // The last turn of a body may be a correction that no longer holds the receipt: its commits carry it too, and the reply counts last.
    const head = shippedHead(end), reply = `${head ? git(repo, 'log', '--reverse', '--format=%B', `${goal.base}..${head}`).out : ''}\n${end.reply ?? ''}\n${end.summary}`;
    const by = (end.answeredBy ?? []).map(b => ports.read?.companyOf(b)).filter((b): b is string => !!b);
    for (const id of group.map(envelopeId)) makers.set(id, [...new Set([...makersOf(id), ...by])]);
    if (head) for (const e of group) heads.set(envelopeId(e), head);
    return group.map(e => ({ envelope: envelopeId(e), reply }));
  };
  const readAll = async (reader: NonNullable<CaptainPorts['read']>): Promise<void> => {
    const queue = chunk.envelopes.filter(e => { const id = envelopeId(e); return read.has(id) && heads.has(id) && opened.get(id)?.length; });
    const one = async (): Promise<void> => {
      for (let e = queue.shift(); e && until() !== null; e = queue.shift()) {
        const id = envelopeId(e), open = opened.get(id)!, goal = readGoalOf(chunk, e, heads.get(id)!, open), end = await reader.batch(goal).then(all => all.find(x => x.id === goal.id) ?? null, (error: unknown) => ({ state: 'failed', summary: String(error).slice(0, 200) }));
        const got = readVerdict(end, id, open, makersOf(id), reader.companyOf); if (until() === null) return;
        const both = got.verdict === 'agreed' && open.every(l => l.half);   // the captain saw one half itself, the reader the other
        if (both) { read.delete(id); have.add(id); } else if (got.verdict === 'agreed') { read.delete(id); agreed.set(id, { why: got.why, reader: got.reader }); } else if (got.verdict === 'objected') { read.delete(id); objected.add(id); }
        why.set(id, got.verdict === 'agreed' ? got.why : got.verdict === 'objected' ? `${got.reader.join(', ')} read it and says no: ${got.why}` : `${why.get(id) ?? ''} · not decided by a reader: ${got.why}`);
        appendFileSync(book, `${JSON.stringify({ at: new Date(ports.now()).toISOString(), settled: both ? 'taken' : got.verdict, envelope: id, why: got.why, reader: got.reader, head: heads.get(id) })}\n`);
      }
    };
    await Promise.all(Array.from({ length: Math.min(chunk.places, queue.length) }, one));
  };
  const told = await runCaptain({ lease: { batch: chunk.batch, captain: chunk.captain, until: until() ?? 0, envelopes: chunk.envelopes }, places: chunk.places + want, batch, now: ports.now, renew: until, settle, have: new Set([...have, ...read, ...agreed.keys(), ...objected, ...already.keys()]) });
  if (!told.stopped && ports.read) await readAll(ports.read);
  const own = chunk.envelopes.flatMap(e => { const id = envelopeId(e), head = heads.get(id); return e.from && (have.has(id) || agreed.has(id)) && head ? [{ envelope: id, pr: e.from.pr, branch: e.from.branch, from: e.from.head, head, seen: have.has(id) }] : []; });
  const seen = new Set<string>(), pieces = chunk.envelopes.filter(e => !e.from).map(envelopeId).filter(e => (have.has(e) || agreed.has(e)) && heads.has(e)).map(e => ({ envelope: e, head: heads.get(e)! })).filter(p => !seen.has(p.head) && !!seen.add(p.head));
  const one = told.stopped || !pieces.length ? { branch: null, head: null, unfit: new Map<string, string>() } : gather(repo, join(dir, 'gather'), chunk, pieces);
  // What is on the common branch needs no name of its own; the rest keeps it until HQ has taken it.
  wide?.close(new Set([...heads].filter(([id]) => one.unfit.has(id) || !one.head || !pieces.some(p => p.envelope === id)).map(([, head]) => head)));
  const end: GridEnd = { batch: chunk.batch, done: chunk.envelopes.filter(e => have.has(envelopeId(e)) && !one.unfit.has(envelopeId(e))).length, agreed: [...agreed.keys()].filter(e => !one.unfit.has(e)).length, said: read.size, stuck: told.stuck + objected.size + one.unfit.size, stopped: told.stopped && shut() ? 'refused' : told.stopped, branch: one.head && one.branch, head: one.head, minutes: Math.round((ports.now() - started) / 6000) / 10, own, main: mainSeen,
    already: chunk.envelopes.flatMap(e => { const why = already.get(envelopeId(e)); return why === undefined ? [] : [{ envelope: envelopeId(e), do: e.do.split('\n')[0]!, why }]; }),
    agreedBy: chunk.envelopes.flatMap(e => { const id = envelopeId(e), yes = agreed.get(id); return yes ? [{ envelope: id, do: e.do.split('\n')[0]!, head: heads.get(id) ?? null, ...yes }] : []; }),
    read: chunk.envelopes.filter(e => read.has(envelopeId(e))).map(e => ({ envelope: envelopeId(e), do: e.do.split('\n')[0]!, head: heads.get(envelopeId(e)) ?? null, why: why.get(envelopeId(e)) ?? '' })),
    left: chunk.envelopes.filter(e => !have.has(envelopeId(e)) && !already.has(envelopeId(e)) && !read.has(envelopeId(e)) && !agreed.has(envelopeId(e)) || one.unfit.has(envelopeId(e))).map(e => ({ envelope: envelopeId(e), do: e.do.split('\n')[0]!, why: one.unfit.get(envelopeId(e)) ?? why.get(envelopeId(e)) ?? 'not started' })) };
  writeFileSync(join(dir, 'end.json.tmp'), JSON.stringify(end, null, 1)); renameSync(join(dir, 'end.json.tmp'), join(dir, 'end.json'));
  return end;
}
