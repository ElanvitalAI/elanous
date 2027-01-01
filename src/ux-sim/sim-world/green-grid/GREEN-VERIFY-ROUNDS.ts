// The way of a cell by its scene, round after round, with the shipped graph, book, command line for the server, asks, and the sealed store. The repository is
// real; the servers, the measuring command and the readers are made up.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { gitAt, SMART_MERGE_IDENTITY } from '../../../git-fs/smart-run.js';
import { contractHash, readProofRecords, type CellProof } from '../../../kit/cell-proof/index.js';
import { recordCellProofs, type ProofIn } from '../../../kit/cell-proof/door.js';
import { lend, readLoans } from '../../../kit/cell-proof/unmeasured.js';
import type { GoalContract } from '../../../kit/goal-contract/index.js';
import type { HostExecReceipt } from '../../../kit/host-exec/index.js';
import type { BoardCell } from '../../../kit/grid/green-state-live.js';
import { judgeWords, runDoor, storedByDoor, verifyCells, type DoorHq } from '../../../kit/grid/green-verify-live.js';
import { proveAsk } from '../../../kit/cell-proof/prove.js';
import { readVerifyBook, runGreenVerify, type DoorSaid, type VerifyLine, type VerifyPolicy } from '../../../kit/grid/green-verify.js';
import type { SimWorldScenario } from '../types.js';
import { saw } from './saw.js';

type Truth = 'proved' | 'dull' | 'red-main' | 'breaks' | 'no-method' | 'edge' | 'edge-paid' | 'critical';
const MIN = 60_000, REF = 'supervisors/ONE', SOURCE = 'src/ux-sim/sim-world/supervisors/one.ts', PACK = 'src/ux-sim/worlds/packs/supervisors/one.yaml', PRODUCT = 'src/kit/a.ts', PR = 1001;
const proof = { kind: 'sim', ref: REF, status: 'exists' } as const;
// `dull` and `broken` repair a red that happened, so they owe a red without their change (ONLY-A-REPAIR-OWES-A-RED). Every other cell goes to the readers.
const promise = (id: string): GoalContract => ({ contract: 'goal-contract@1', ...(id === 'dull' || id === 'broken' ? { repairs_red: `${id} was lost on 12-24` } : {}), sim: { device: 'supervisors', status: 'exists' }, core: [{ id: 'C1', claim: `${id} is kept`, security4: 'none', proof }],
  edges: [{ id: 'E1', case: 'nothing is there', expect: 'pinned', proof }], universe: [{ id: 'U1', universe: 'test', event: `${id} arrives`, proof }] }) as unknown as GoalContract;

function office(root: string, truth: Record<string, Truth>) {
  const repo = join(root, 'repo'), stampRoot = join(root, 'store'), home = join(root, 'home'); for (const d of [repo, stampRoot, home]) mkdirSync(d, { recursive: true });
  const git = (...a: string[]): string => { const r = gitAt(repo)([...SMART_MERGE_IDENTITY, ...a]); if (r.status !== 0) throw new Error(r.stderr); return r.stdout.trim(); };
  const commit = (path: string, text: string, subject: string): string => { mkdirSync(dirname(join(repo, path)), { recursive: true }); writeFileSync(join(repo, path), text); git('add', '.'); git('commit', '-qm', subject); const head = git('rev-parse', 'HEAD'); git('update-ref', 'refs/remotes/origin/main', head); return head; };
  git('init', '-q'); commit(PACK, `schema: 1\nworld: supervisors\nscenarios:\n  - id: ONE\n    module: ${SOURCE}\n`, 'pack'); const parent = commit(PRODUCT, 'export const kept = false;\n', 'before');
  mkdirSync(dirname(join(repo, SOURCE)), { recursive: true }); writeFileSync(join(repo, SOURCE), "import { kept } from '../../../kit/a.js';\nif (!kept) throw new Error('C1');\n");
  const landing = commit(PRODUCT, 'export const kept = true;\n', `It is kept (#${PR})`);
  const board: BoardCell[] = Object.keys(truth).map(id => ({ id, status: 'yellow', evidence: `#${PR}`, contract: promise(id) }));
  const w = { now: Date.parse('2026-12-25T09:00:00Z'), main: landing, hosts: ['s1', 's2', 's3'], /** a server that goes away after so many cells */ dies: new Map<string, number>(), /** doors nobody hears from */ silent: new Set<string>(), /** servers whose copy of main is old */ stale: new Set<string>(), /** the one short transfer cannot complete */ syncFails: new Set<string>(), synced: [] as string[], /** the holds that name a cell now */ holds: {} as Record<string, string>, noRegister: false, elsewhere: [] as string[],
    proven: [] as { host: string; cells: string[] }[], /** proofs a round had to store itself · starts of a command for one ask */ roundStored: 0, askStarts: 0, readings: [] as string[], registered: [] as string[], open: new Map<string, () => DoorSaid>(), scripts: [] as string[] };
  const ran = (green: boolean, crash = false) => ({ scene: REF, green, crash, line: green ? '' : crash ? 'SyntaxError' : 'C1', seconds: 1 });
  /** what `eln sim prove-ask` says at HQ */
  const own = (args: readonly string[]) => {
    const cell = args[2]!, t = truth[cell]!;
    if (args[1] === 'prove-ask') { w.askStarts++; return { why: '', line: t === 'no-method' ? { cell, cannot: 'no-method' } : { v: 1, cell, version: '9.9.9', contractHash: contractHash(promise(cell)), pr: PR, commit: landing, parent, main: w.main, scenes: [REF], reverted: [PRODUCT], kept: [] } }; }
    w.readings.push(cell); const last = readProofRecords(stampRoot).filter((r): r is CellProof => r.kind === 'proof' && r.cell === cell).at(-1)!, rows = ['C1', 'E1', 'U1'].map(row => ({ row, seen: true, line: 'if (!kept)', hole: t.startsWith('edge') && row === 'E1' ? 'edge' : t === 'critical' && row === 'C1' ? 'critical' : 'none', text: t.startsWith('edge') && row === 'E1' ? (t === 'edge' ? 'nobody looks at the empty case' : 'nobody looks at a payment that is charged twice') : '' }));
    return { why: '', line: { v: 1, kind: 'reading', cell, contractHash: last.contractHash, proofCommit: last.commit, ...(last.without.every(r => r.green) ? { asked: 'without-red' as const } : {}), readers: [1, 2].map(n => ({ brain: 'reader', conversation: `talk-${w.readings.length}-${n}`, rows, goal: { covers: 'whole', text: '' } })) } };
  };
  /** what a server does with the command it is sent: one line for each ask it reads out of it */
  const server = (r: { host: string; command: string }): HostExecReceipt => {
    w.scripts.push(r.command); const asks = Buffer.from(/printf %s '([^']+)'/u.exec(r.command)![1]!, 'base64').toString().trim().split('\n').map(l => JSON.parse(l) as ProofIn), lives = w.dies.get(r.host) ?? Infinity;
    w.proven.push({ host: r.host, cells: asks.map(a => a.cell) });
    const lines = asks.slice(0, lives).map(a => { const t = truth[a.cell]!, crash = t === 'breaks'; if (w.stale.has(r.host)) return JSON.stringify({ ...a, host: r.host, with: [], without: [], onmain: [], outcome: 'cannot-measure', cause: 'a commit of the ask is not on this server', seconds: 0 }); return JSON.stringify({ ...a, host: 'somebody else', with: [ran(true)], without: [ran(t === 'dull', crash)], onmain: [ran(t !== 'red-main')], outcome: crash ? 'cannot-measure' : t === 'dull' ? 'scene-does-not-measure' : t === 'red-main' ? 'main-red' : 'proved', cause: crash ? 'the build breaks without the change' : '', seconds: 1 }); });
    return { status: lives < asks.length ? 'timeout' : 'ok', stdout: `noise\n${lines.join('\n')}\n`, stderr: '', stdoutTruncated: false } as unknown as HostExecReceipt;
  };
  const ports = { repo, root: stampRoot, now: () => new Date(w.now), cell: (id: string) => board.find(c => c.id === id) as never, register: (i: { id: string }) => { if (!w.noRegister) { w.registered.push(i.id); board.push({ id: i.id, status: 'red' }); } }, onBoard: (id: string) => board.some(c => c.id === id) };
  /** HQ's side of a proving door: every ask of the door in one look, and the answers stored by the door itself. */
  const hq: DoorHq = { asks: a => { const lines: Record<string, unknown>[] = [], asks: Record<string, unknown>[] = []; for (const cell of a.cells) { const t = truth[cell]; if (t === 'no-method') lines.push({ cell, ask: null, cause: 'no-method' }); else asks.push({ v: 1, cell, version: '9.9.9', contractHash: contractHash(promise(cell)), pr: PR, commit: landing, parent, main: w.main, scenes: [REF], reverted: [PRODUCT], kept: [] }); } return { lines, asks, cut: '' }; },
    sync: a => w.syncFails.has(a.host) ? { ok: false, why: 'the connection ended while carrying main' } : (w.stale.delete(a.host), w.synced.push(a.host), { ok: true, missing: 1 }),
    record: (_a, lines) => recordCellProofs(lines, ports as never) };
  const door = (id: string, kind: 'prove' | 'read', host: string, cells: readonly string[], limitMs: number): void => { let said: DoorSaid | undefined; w.open.set(id, () => w.silent.has(host) && kind === 'prove' ? 'runs' : said ??= runDoor({ kind, host, cells, version: '9.9.9', repo, stampRoot, limitMs }, server as never, own as never, hq)); };
  const round = (policy: Partial<VerifyPolicy> = {}): Promise<VerifyLine> => runGreenVerify(home, {
    now: () => w.now, hosts: () => w.hosts, elsewhere: () => w.elsewhere, cells: () => verifyCells({ board, repo, main: w.main, stampRoot, organ: id => id.startsWith('far') ? 'src/far' : id.startsWith('testonly') ? '' : 'src/kit', loans: readLoans(stampRoot).open, judge: judgeWords(home), holds: cell => w.holds[cell] ?? '' }),
    prove: (id, host, cells, ms) => door(id, 'prove', host, cells, ms), read: (id, cell, ms) => door(id, 'read', '', [cell], ms), said: id => w.open.get(id)?.() ?? { lines: [], cut: 'the door did not start' },
    record: lines => { const door = storedByDoor(lines); if (door) return door; if (lines.some(l => (l as { kind?: string }).kind === 'proof')) w.roundStored++; return recordCellProofs(lines, ports as never); },
  }, { doors: 1, cells: 20, readers: 8, attempts: 3, doorMs: 120 * MIN, hostRestMs: 10 * MIN, cellMs: 15 * MIN, readMs: 30 * MIN, asideMs: 24 * 60 * MIN, ...policy });
  const rounds = async (n: number, policy: Partial<VerifyPolicy> = {}): Promise<void> => { for (let i = 0; i < n; i++) { await round(policy); w.now += 5 * MIN; } };
  const state = (): Record<string, string> => Object.fromEntries(verifyCells({ board, repo, main: w.main, stampRoot, organ: id => id.startsWith('far') ? 'src/far' : id.startsWith('testonly') ? '' : 'src/kit', loans: [] }).map(c => [c.cell, c.state.state === 'waits' ? `waits:${c.state.next ?? '-'}` : c.state.state]));
  /** The judge's own file of its last round, as HQ has it: `text` = what stands in it. */
  const judge = (text: string): void => { mkdirSync(join(home, 'loop-agents/judge-butler'), { recursive: true }); writeFileSync(join(home, 'loop-agents/judge-butler/last-tick.json'), text); };
  const tick = (cells: Record<string, string>, more: Record<string, unknown> = {}): string => JSON.stringify({ level: 'live', at: new Date(w.now).toISOString(), signed: [], signRefused: [], notSigned: Object.entries(cells).map(([cell, why]) => ({ cell, why })), ...more });
  return { w, board, commit, round, rounds, state, home, stampRoot, repo, landing, parent, judge, tick };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{ id: 'GREEN-VERIFY-ROUNDS', title: 'Cells are proven by their scene on servers and read at HQ, from an empty store', async run(ctx) {
  const make = (name: string, truth: Record<string, Truth>) => office(mkdtempSync(join(ctx.universeRoot, `${name}-`)), truth);
  try {
    // Every kind of cell in one door, and a store without any record.
    const a = make('all', { good: 'proved', dull: 'dull', redm: 'red-main', broken: 'breaks', bare: 'no-method', gap: 'edge', crit: 'critical' });
    await a.rounds(1); assert.deepEqual(a.w.proven.length, 0, 'a round opens doors and waits for none'); assert.equal(readVerifyBook(a.home).doors[0]?.cells.length, 7, 'an empty store starts');
    await a.rounds(1); assert.deepEqual(a.w.proven.map(p => [p.host, p.cells.length]), [['s1', 6]], 'one server got every ask that could be made');
    assert.ok(a.w.scripts.every(s => !/token|secret|gho_|github/iu.test(Buffer.from(/printf %s '([^']+)'/u.exec(s)![1]!, 'base64').toString() + s)), 'no login goes to a server');
    await a.rounds(8);
    assert.deepEqual(a.state(), { good: 'accepted', dull: 'waits:repair', redm: 'refused', broken: 'waits:prove', bare: 'none', gap: 'accepted', crit: 'refused' });
    assert.deepEqual(a.w.registered, [], 'no cell is made of the scene that does not measure (its state above says «repair»), and none of the hole'); assert.deepEqual([...a.w.readings].sort(), ['crit', 'gap', 'good'], 'only what is proven is read, and once');
    assert.deepEqual(a.w.proven.filter(p => p.cells.includes('broken')).map(p => p.host), ['s1', 's2'], 'a second server says the same about the code, so no third one is asked');
    const free = make('free', { plain: 'dull' }); await free.rounds(6); assert.deepEqual([free.state(), free.w.registered, free.w.readings], [{ plain: 'accepted' }, [], ['plain']], 'a cell that repairs no red is read instead, and no new scene is ordered');
    const kept = readVerifyBook(a.home); assert.deepEqual(Object.entries(kept.aside).map(([c, x]) => [c, x.why]), [['bare', 'no-method'], ['broken', '2 tries: the build breaks without the change']], 'both wait for a person with the cause');
    assert.ok(readProofRecords(a.stampRoot).every(r => r.kind !== 'proof' || r.host !== 'somebody else'), 'HQ writes which server it was'); const settled = a.w.proven.length;
    await a.rounds(12); assert.equal(a.w.proven.length, settled, 'nothing is measured twice');
    // The door did HQ's part itself: no command was started for one ask, and no round had to store a proof (12-26: 21 to 29 minutes of a door, and 130 s of the round after it).
    assert.deepEqual([a.w.askStarts, a.w.roundStored], [0, 0], 'expected no start of a command for a single ask and no proof stored by a round');
    // The landing of a pull request is the same whether the history of main is read once for many cells or once for each.
    const lines = gitAt(a.repo)(['log', '--first-parent', '--format=%H %P %s', a.w.main]).stdout.split('\n'), one = { id: 'good', contract: promise('good') }, file = () => SOURCE;
    assert.deepEqual(proveAsk(one, '9.9.9', [PR], a.repo, a.w.main, file, pr => lines.find(l => l.endsWith(`(#${pr})`))), proveAsk(one, '9.9.9', [PR], a.repo, a.w.main, file));
    assert.equal((proveAsk(one, '9.9.9', [PR], a.repo, a.w.main, file) as { commit?: string }).commit, a.landing);

    // A server goes away after two cells: those two count, the others go to another server.
    const b = make('gone', { c1: 'proved', c2: 'proved', c3: 'proved', c4: 'proved' }); b.w.dies.set('s1', 2); await b.rounds(5);
    assert.deepEqual(b.w.proven, [{ host: 's1', cells: ['c1', 'c2', 'c3', 'c4'] }, { host: 's2', cells: ['c3', 'c4'] }]); assert.deepEqual(new Set(Object.values(b.state())), new Set(['accepted']));

    // A server that says nothing: the door is given up after its time, and what it says later is not taken.
    const c = make('mute', { c1: 'proved' }); c.w.silent.add('s1'); await c.rounds(4); assert.equal(c.w.proven.length, 0); c.w.now += 60 * MIN; await c.rounds(1);
    assert.deepEqual(readVerifyBook(c.home).doors.map(d => d.host), ['s2'], 'the next door stands on another server'); c.w.silent.clear(); await c.rounds(3); assert.deepEqual(c.w.proven.map(p => p.host), ['s2']); assert.deepEqual(c.state(), { c1: 'accepted' });

    // A cell without a pull request has no change to take back: no server is asked, and the cell behind it is proven.
    const n = make('nopr', { away: 'proved', c1: 'proved' }); delete (n.board[0] as { evidence?: string }).evidence; await n.rounds(4, { cells: 1 }); assert.deepEqual([n.w.proven, n.state()], [[{ host: 's1', cells: ['c1'] }], { c1: 'accepted' }]);

    // A hole about money needs its card. The card cannot be registered: the reading is kept and nobody reads again, the round says why, and the cell is accepted as soon as the card is there.
    const d = make('noreg', { gap: 'edge-paid' }); d.w.noRegister = true; await d.rounds(4); assert.deepEqual([d.state(), d.w.registered, d.w.readings], [{ gap: 'refused' }, [], ['gap']]); assert.match((await d.round()).why, /1 good readings wait for a follow-up cell: .*FU-EDGE-gap is not on the board/u);
    d.w.noRegister = false; await d.rounds(1); assert.deepEqual([d.state(), d.w.registered, d.w.readings], [{ gap: 'accepted' }, ['FU-EDGE-gap'], ['gap']]);

    // The product changes after the proof: the cell is proven again on the new main.
    const e = make('moved', { c1: 'proved' }); await e.rounds(4); assert.deepEqual(e.state(), { c1: 'accepted' }); e.w.main = e.commit(PRODUCT, 'export const kept = 1 > 0;\n', 'later'); assert.deepEqual(e.state(), { c1: 'waits:prove' }); await e.rounds(4); assert.deepEqual([e.state(), e.w.proven.length], [{ c1: 'accepted' }, 2]);

    {
    // The order: what was proven and moved, then a landing that changed the product, then a cell that could not be measured, then a landing of tests only.
    const o = make('order', { testonly: 'proved', broken: 'breaks', fresh: 'proved', old: 'proved' }); o.w.elsewhere = ['testonly', 'broken', 'fresh']; await o.rounds(3); o.w.main = o.commit(PRODUCT, 'export const kept = 2 > 1;\n', 'later'); o.w.elsewhere = ['testonly', 'fresh', 'old']; await o.rounds(2); o.w.elsewhere.push('broken'); await o.rounds(2);
    const past = o.w.proven.length; o.w.elsewhere = []; o.w.hosts = ['s9']; await o.rounds(12, { cells: 1, attempts: 9 }); assert.deepEqual(o.w.proven.slice(past).map(x => x.cells[0]).filter((c, i, all) => all.indexOf(c) === i), ['fresh', 'old']);
    }
    {
    // The product moves under a scene that does not look at the promise: no server is asked again before the scene is repaired.
    const q = make('gapmoved', { crit: 'critical', dull: 'dull' }); await q.rounds(5); const asked = q.w.proven.length; q.w.main = q.commit(PRODUCT, 'export const kept = 3 > 2;\n', 'later'); await q.rounds(3); assert.deepEqual([q.state(), q.w.proven.length], [{ crit: 'refused', dull: 'waits:repair' }, asked]);

    // The order: a landing that changed the product and was never measured, then what was proven and moved, then a cell that could not be measured, then a landing of tests only.
    const o = make('order', { testonly: 'proved', broken: 'breaks', fresh: 'proved', old: 'proved' }); o.w.elsewhere = ['testonly', 'broken', 'fresh']; await o.rounds(3); o.w.main = o.commit(PRODUCT, 'export const kept = 2 > 1;\n', 'later'); o.w.elsewhere = ['testonly', 'fresh', 'old']; await o.rounds(1); o.w.elsewhere.push('broken'); await o.rounds(2);
    const past = o.w.proven.length; o.w.elsewhere = []; o.w.hosts = ['s9']; await o.rounds(12, { cells: 1, attempts: 9 }); assert.deepEqual(o.w.proven.slice(past).map(x => x.cells[0]).filter((c, i, all) => all.indexOf(c) === i), ['fresh', 'old', 'broken']);

    // The judge's file as HQ really has it. A round that was cut names the cell with a hold: it counts for nothing. A file nobody can read: nothing. A finished round
    // that names the cell with a hold, and a later finished round that names it no more: the older no is gone. In all three the cell is measured at once when main moves.
    for (const [name, write] of [['cut', (j: ReturnType<typeof make>) => j.judge(j.tick({ c1: 'a registered HOLD names this cell — H-2' }, { partial: true, killedBy: 'wall-watchdog' }))], ['broken', (j: ReturnType<typeof make>) => j.judge('{"at":')],
      ['later', (j: ReturnType<typeof make>) => { j.judge(j.tick({ c1: 'a registered HOLD names this cell — H-2' })); }]] as const) {
      const j = make(`judge-${name}`, { c1: 'proved' }); await j.rounds(6); assert.deepEqual(j.state(), { c1: 'accepted' }); write(j); await j.rounds(1);
      if (name === 'later') { assert.equal(readVerifyBook(j.home).unsigned?.c1?.no, 'a registered HOLD names this cell — H-2', 'a finished round of the judge that names the cell is read from its file'); j.judge(j.tick({})); await j.rounds(1); }
      const was = j.w.proven.length; j.w.main = j.commit(PRODUCT, 'export const kept = 5 > 4;\n', 'later'); await j.rounds(3);
      assert.deepEqual([j.w.proven.length - was, Object.keys(readVerifyBook(j.home).held ?? {})], [1, []], `expected the cell to be measured at once and not held (${name})`);
    }

    // A stale checkout receives today's main before the door sends its asks; the
    // same server then proves the cells and never enters the rest list.
    const st = make('stale', { c1: 'proved', c2: 'proved', c3: 'proved' }); for (const h of ['s1', 's2', 's3']) st.w.stale.add(h); st.w.hosts = ['s1', 's2', 's3', 's4']; const rests: string[][] = [];
    for (let i = 0; i < 4; i++) { rests.push([...(await st.round()).resting ?? []]); st.w.now += 5 * MIN; }
    const stBook = readVerifyBook(st.home); assert.deepEqual([st.state(), Object.keys(stBook.aside), st.w.proven.at(-1)?.host, st.w.synced], [{ c1: 'accepted', c2: 'accepted', c3: 'accepted' }, [], 's1', ['s1']], 'expected a stale server to receive main and prove its door');
    assert.ok(rests.every(r => !r.includes('s1')) && readProofRecords(st.stampRoot).every(r => r.kind !== 'proof' || r.outcome === 'proved'), 'a successful main transfer leaves no resting server or refusal proof');

    // If the transfer is cut, the door ends before prove-cell: no cell gets a
    // try, the checkout remains unchanged, and the seat rests for ten minutes.
    const cut = make('transfer-cut', { c1: 'proved', c2: 'proved' }); cut.w.syncFails.add('s1'); await cut.rounds(1); await cut.round();
    const cutBook = readVerifyBook(cut.home); assert.deepEqual([cut.w.proven, Object.values(cutBook.tries).map(t => t.n), cutBook.rests?.s1?.why], [[], [0, 0], "the server could not receive today's main: the connection ended while carrying main"], 'a cut transfer must not spend cell tries');
    cut.w.now += 11 * MIN; cut.w.syncFails.delete('s1'); await cut.rounds(3); assert.equal(cut.w.proven[0]?.host, 's2', 'the next round takes another server after the short rest');

    // Preserve the two-cell hold contract with an actual judge decision for each cell.
    {
    const k = make('held', { stuck: 'proved', stuck2: 'proved' }); await k.rounds(8); assert.deepEqual(k.state(), { stuck: 'accepted', stuck2: 'accepted' }); const before = k.w.proven.length;
    const HOLD = 'a registered HOLD names this cell — H-1'; k.judge(k.tick({ stuck: HOLD, stuck2: HOLD })); await k.rounds(1);
    k.w.main = k.commit(PRODUCT, 'export const kept = 4 > 3;\n', 'later'); assert.deepEqual(k.state(), { stuck: 'waits:prove', stuck2: 'waits:prove' });
    k.board.push({ id: 'newcomer', status: 'yellow', evidence: `#${PR}`, contract: promise('newcomer') });
    let heldSeen = 0; for (let i = 0; i < 6; i++) { heldSeen = Math.max(heldSeen, (await k.round()).held ?? 0); k.w.now += 5 * MIN; }
    assert.deepEqual([heldSeen, k.w.proven.slice(before).flatMap(x => x.cells)], [2, ['newcomer']], 'expected the two held cells to wait and only the new cell to be measured');
    k.board[k.board.findIndex(c => c.id === 'stuck2')] = { id: 'stuck2', status: 'yellow', evidence: `#${PR} #${PR + 1}`, contract: promise('stuck2') }; await k.rounds(3);
    assert.deepEqual(k.w.proven.slice(before).flatMap(x => x.cells), ['newcomer', 'stuck2'], 'a new landing bound to a held cell is a new question');
    k.w.now += 120 * MIN; await k.rounds(3); assert.deepEqual(k.w.proven.slice(before).flatMap(x => x.cells), ['newcomer', 'stuck2', 'stuck'], 'after the time of a door the held cell is measured again');
    }

    // Keep the earlier two-cell checks alongside main's newer explicit-judge case.
    {
    const k = make('held', { stuck: 'proved', stuck2: 'proved' }); await k.rounds(8); assert.deepEqual(k.state(), { stuck: 'accepted', stuck2: 'accepted' }); const before = k.w.proven.length;
    k.judge(k.tick({ stuck: 'a registered HOLD names this cell — H-1', stuck2: 'a registered HOLD names this cell — H-1' })); await k.rounds(1);
    k.w.main = k.commit(PRODUCT, 'export const kept = 4 > 3;\n', 'later'); assert.deepEqual(k.state(), { stuck: 'waits:prove', stuck2: 'waits:prove' });
    k.board.push({ id: 'newcomer', status: 'yellow', evidence: `#${PR}`, contract: promise('newcomer') });
    let heldSeen = 0; for (let i = 0; i < 6; i++) { heldSeen = Math.max(heldSeen, (await k.round()).held ?? 0); k.w.now += 5 * MIN; }
    assert.deepEqual([heldSeen, k.w.proven.slice(before).flatMap(x => x.cells)], [2, ['newcomer']], 'expected the two held cells to wait and only the new cell to be measured');
    k.board[k.board.findIndex(c => c.id === 'stuck2')] = { id: 'stuck2', status: 'yellow', evidence: `#${PR} #${PR + 1}`, contract: promise('stuck2') }; await k.rounds(3);
    assert.deepEqual(k.w.proven.slice(before).flatMap(x => x.cells), ['newcomer', 'stuck2'], 'a new landing bound to a held cell is a new question');
    k.w.now += 120 * MIN; await k.rounds(3); assert.deepEqual(k.w.proven.slice(before).flatMap(x => x.cells), ['newcomer', 'stuck2', 'stuck'], 'after the time of a door the held cell is measured again');
    }

    // Cells stand proven and read. The judge names two of them and says that a hold stands; a third it has not come to (its facts are not read), and of a fourth it
    // says nothing. When main moves under them, the two wait for the time of a door; the other two are measured at once, as a cell that is new, and so is a held one
    // when a new landing is bound to it. The judge that cannot finish its round is not a fault of the cell.
    const k = make('held', { stuck: 'proved', stuck2: 'proved', stuck3: 'proved', unread: 'proved', unnamed: 'proved' }); k.w.holds.stuck3 = 'H-9'; await k.rounds(8); assert.deepEqual(new Set(Object.values(k.state())), new Set(['accepted']));
    const HOLD = 'a registered HOLD names this cell — H-1'; k.judge(k.tick({ stuck: HOLD, stuck2: HOLD, stuck3: HOLD, unread: 'Waiting for PR facts' })); await k.rounds(1); const before = k.w.proven.length;
    k.w.main = k.commit(PRODUCT, 'export const kept = 4 > 3;\n', 'later'); assert.deepEqual(new Set(Object.values(k.state())), new Set(['waits:prove']));
    k.board.push({ id: 'newcomer', status: 'yellow', evidence: `#${PR}`, contract: promise('newcomer') });
    let heldSeen = 0; for (let i = 0; i < 6; i++) { heldSeen = Math.max(heldSeen, (await k.round()).held ?? 0); k.w.now += 5 * MIN; }
    assert.deepEqual([heldSeen, k.w.proven.slice(before).flatMap(x => x.cells).sort()], [3, ['newcomer', 'unnamed', 'unread']], 'expected the three cells the judge refused to wait, and the new cell and the two the judge did not judge to be measured');
    k.board[k.board.findIndex(c => c.id === 'stuck2')] = { id: 'stuck2', status: 'yellow', evidence: `#${PR} #${PR + 1}`, contract: promise('stuck2') }; await k.rounds(3);
    assert.deepEqual(k.w.proven.slice(before).flatMap(x => x.cells).slice(3), ['stuck2'], 'a new landing bound to a held cell is a new question');
    // A person takes the hold of a held cell away: that is what it waited for, so it is measured at once.
    delete k.w.holds.stuck3; await k.rounds(3); assert.deepEqual(k.w.proven.slice(before).flatMap(x => x.cells).slice(3), ['stuck2', 'stuck3'], 'expected the cell whose hold was taken away to be measured in the next rounds');
    k.w.now += 120 * MIN; await k.rounds(3); assert.deepEqual(k.w.proven.slice(before).flatMap(x => x.cells).slice(3), ['stuck2', 'stuck3', 'stuck'], 'after the time of a door the held cell is measured again');

    // Keep the original two-held-cell contract alongside main's three-held-cell contract.
    {
    const k = make('held', { stuck: 'proved', stuck2: 'proved', unread: 'proved', unnamed: 'proved' }); await k.rounds(8); assert.deepEqual(new Set(Object.values(k.state())), new Set(['accepted']));
    const HOLD = 'a registered HOLD names this cell — H-1'; k.judge(k.tick({ stuck: HOLD, stuck2: HOLD, unread: 'Waiting for PR facts' })); await k.rounds(1); const before = k.w.proven.length;
    k.w.main = k.commit(PRODUCT, 'export const kept = 4 > 3;\n', 'later'); assert.deepEqual(new Set(Object.values(k.state())), new Set(['waits:prove']));
    k.board.push({ id: 'newcomer', status: 'yellow', evidence: `#${PR}`, contract: promise('newcomer') });
    let heldSeen = 0; for (let i = 0; i < 6; i++) { heldSeen = Math.max(heldSeen, (await k.round()).held ?? 0); k.w.now += 5 * MIN; }
    assert.deepEqual([heldSeen, k.w.proven.slice(before).flatMap(x => x.cells).sort()], [2, ['newcomer', 'unnamed', 'unread']], 'expected the two cells the judge refused to wait, and the new cell and the two the judge did not judge to be measured');
    k.board[k.board.findIndex(c => c.id === 'stuck2')] = { id: 'stuck2', status: 'yellow', evidence: `#${PR} #${PR + 1}`, contract: promise('stuck2') }; await k.rounds(3);
    assert.deepEqual(k.w.proven.slice(before).flatMap(x => x.cells).slice(3), ['stuck2'], 'a new landing bound to a held cell is a new question');
    k.w.now += 120 * MIN; await k.rounds(3); assert.deepEqual(k.w.proven.slice(before).flatMap(x => x.cells).slice(3), ['stuck2', 'stuck'], 'after the time of a door the held cell is measured again');
    }
    }

    // The stop switch: nothing new opens, and what runs is taken in.
    const f = make('stop', { c1: 'proved', c2: 'proved' }); await f.rounds(1, { cells: 1 }); await f.rounds(3, { doors: 0 }); assert.equal((await f.round({ doors: 0, shut: 'HQ load limit' })).why, 'HQ load limit', 'a closed door says why'); assert.deepEqual([f.w.proven, f.state()], [[{ host: 's1', cells: ['c1'] }], { c1: 'waits:read', c2: 'none' }]);

    // Another program proves one of the cells: no door opens for it here until it is let go, and a door that already runs for a cell keeps its answer.
    const g = make('shared', { c1: 'proved', c2: 'proved' }); g.w.elsewhere = ['c1']; await g.rounds(4); assert.deepEqual([g.w.proven, g.state()], [[{ host: 's1', cells: ['c2'] }], { c1: 'none', c2: 'accepted' }]);
    g.w.elsewhere = []; await g.rounds(1); g.w.elsewhere = ['c1']; await g.rounds(3); assert.deepEqual([g.w.proven.length, g.state().c1, g.w.readings], [2, 'waits:read', ['c2']]); g.w.elsewhere = []; await g.rounds(3); assert.deepEqual([g.w.proven.length, g.state().c1], [2, 'accepted']);

    // Cells that were signed without a new run are green, and they are measured before every yellow one, the oldest first, once each.
    const h = make('lent', { new1: 'proved', far1: 'proved', lent1: 'proved', faraway: 'red-main', dull: 'dull' }); const signed = (id: string, at: number): void => { Object.assign(h.board.find(c => c.id === id)!, { status: 'green' }); lend(h.stampRoot, { cell: id, at: new Date(at).toISOString(), version: '9.9.9', main: h.w.main, proven: h.w.main }); };
    signed('faraway', h.w.now - 20 * MIN); signed('lent1', h.w.now - 50 * MIN); signed('dull', h.w.now - 5 * MIN); await h.rounds(2);
    assert.deepEqual(h.w.proven, [{ host: 's1', cells: ['lent1', 'faraway', 'dull'] }], 'the loans share the first door, the oldest first'); await h.rounds(8);
    assert.deepEqual(h.w.proven.slice(1).map(p => p.cells), [['new1', 'far1']], 'then the yellow cells of every organ in one door, and no loan twice');
    return { ok: true };
  } catch (error) { return { ok: false, reason: 'the way of a cell by its scene is broken', diff: saw(error) }; }
} }];
