// Cards become work, round after round: the shipped graph, book, goal texts, checks, doors and the line of the fleet's conductor are real, and so is the
// repository. Made up are the clock, the bodies on the servers, the commands that a door starts, and the reader.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { commandHands } from '../../../kit/grid/green-command-live.js';
import { cardsPath } from '../../../kit/grid/green-triage.js';
import { conductorOverflowFleet } from '../../../kit/fleet-conductor/external-goal.js';
import { liveDeps } from '../../../kit/fleet-conductor/graph-nodes.js';
import { closeEndedNeeds } from '../../../kit/grid/green-command-live.js';
import { saveCard } from '../../../kit/grid/green-triage.js';
import { liveHq } from './live-round.js';
import { contractFromDocument, type GoalContract } from '../../../kit/goal-contract/index.js';
import { principlesDoor } from '../../../kit/principles-lint/live.js';
import { handsOn, readHandsBook, runGreenHands, type HandCard, type HandsPolicy } from '../../../kit/grid/green-hands.js';
import { closedByConductor, handCards, liveHands, newTextNo, runHandDoor, textBack, textsDir, type HandAsk } from '../../../kit/grid/green-hands-live.js';
import { prepareBookPath, readPrepareBook, runGreenPrepare, type PrepareCell } from '../../../kit/grid/green-prepare.js';
import type { NamedCell } from '../../../kit/grid/green-triage-live.js';
import { countGreenTransitions } from '../../../loops/greens-flow.js';
import { appendRunLedgerEntry, runLedgerDir } from '../../../self-implement/run-ledger.js';
import { submitAskFleet } from '../../../self-dev/harness-ask-fleet.js';
import { contractHash } from '../../../kit/cell-proof/index.js';
import type { SimWorldScenario } from '../types.js';
import { saw } from './saw.js';

const MIN = 60_000, HOUR = 60 * MIN, FILE = 'src/kit/widget.ts', HELPER = 'src/ux-sim/sim-world/shared-helper.ts', CODE = "export const other = 1;\n\nexport function paint(color: string): string {\n  const shade = color.trim();\n  return `painted ${shade}`;\n}\n";
const POLICY: HandsPolicy = { goals: 24, round: 4, cells: 10, shared: 5, readFirst: 2, read: 0, doorMs: 45 * MIN, landMs: 48 * HOUR };
/** a word that only this cell has */ const own = (cell: string): string => `${[...cell].reverse().join('')}ish`;
const contractOf = (cell: string, claim = `the wall of ${cell} is painted`, more: Partial<GoalContract> = {}): GoalContract => { const proof = { kind: 'sim' as const, ref: `fleet/${cell}`, status: 'exists' as const };
  return { contract: 'goal-contract@1', sim: { device: 'fleet', status: 'exists' }, core: [{ id: 'C1', claim, security4: 'none', proof }, { id: 'C2', claim: `the colour of ${cell} is kept after a restart`, security4: 'none', proof }], edges: [{ id: 'E1', case: `the ${own(cell)} brush gets no colour`, expect: 'pinned', proof }], universe: [{ id: 'U1', universe: 'test', event: `the order for the ${own(cell)} brush arrives`, proof }], ...more }; };

export const simWorldScenarios: readonly SimWorldScenario[] = [{ id: 'GREEN-HANDS-WORK', title: 'A card becomes a goal of the fleet, and what comes back is looked at before anything changes', async run(ctx) {
  const office = (name: string) => {
    const root = mkdtempSync(join(ctx.universeRoot, `${name}-`)), repo = join(root, 'repo'), fleetDir = join(root, 'loop-agents/fleet-conductor'); mkdirSync(repo, { recursive: true }); mkdirSync(fleetDir, { recursive: true }); writeFileSync(join(fleetDir, 'ledger.json'), JSON.stringify({ goals: {}, batches: {}, pregates: {} }));
    const git = (...args: string[]): string => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', '-C', repo, ...args], { encoding: 'utf8' }).trim(), put = (file: string, text: string): void => { mkdirSync(dirname(join(repo, file)), { recursive: true }); writeFileSync(join(repo, file), text); };
    git('init', '-q', '-b', 'main'); put(FILE, CODE); put(HELPER, 'export const help = (): number => 1;\n'); git('add', '-A'); git('commit', '-qm', 'widget (#41)');
    const w = { now: Date.parse('2026-12-25T09:00:00Z'), board: [] as NamedCell[], cards: [] as HandCard[], landed: new Set<number>(), closed: new Set<number>(), busy: [] as string[], calls: [] as string[][], asks: 0, refuse: '' as string, reader: '{"less":false,"why":"the same"}' as string | null, main: git('rev-parse', 'HEAD') };
    const cell = (id: string, contract: unknown = contractOf(id)): void => { w.board = [...w.board.filter(c => c.id !== id), { id, title: `Paint ${id}`, status: 'yellow', evidence: '#41', contract }]; };
    const card = (id: string, verdict: string, more: Partial<HandCard> = {}): void => { w.cards = [...w.cards.filter(c => c.cell !== id), { cell: id, promise: '', organ: 'src/kit', sensitive: false, verdict, depth: 'D3', at: [`${FILE}:5`], why: `nobody looks at the wall of ${id}`, next: `compare the text of paint for ${id}`, when: w.now, ...more }]; };
    const needs = (): PrepareCell[] => w.board.filter(c => c.status === 'yellow').map(c => ({ cell: c.id, promise: contractHash(c.contract as GoalContract), organ: 'src/kit', need: 'rescene', why: 'x', mark: 'x' })), queue: (() => Promise<void>)[] = [];
    const ledger = (): { goals: Record<string, { status: string; askRunId?: string; pr?: number; commit?: { head: string }; goal?: string; why?: string; terms?: { commitOnly?: boolean; measures?: unknown } }> } => JSON.parse(readFileSync(join(fleetDir, 'ledger.json'), 'utf8'));
    /** what a command of a door does here */
    const command = async (args: readonly string[]): Promise<{ status: number; out: string; err: string }> => {
      w.calls.push([...args]); if (w.refuse && args.join(' ').includes(w.refuse)) return { status: 1, out: '', err: 'refused here' }; if (args[0] !== 'harness') return { status: 0, out: '', err: '' };
      const runId = `run-${name}-${++w.asks}`, fleet = conductorOverflowFleet({ dir: fleetDir, staleMin: 10, policy: {} as never, world: 'ops', version: 'ask', runId, now: () => new Date(w.now) });
      const got = await submitAskFleet({ fleet, runId, goal: readFileSync(args[2]!, 'utf8'), host: 'one', why: 'sim', seat: 'OP', terms: args.includes('--commit-only') ? { commitOnly: true } : null, append: () => {} }); return got.ok ? { status: 0, out: JSON.stringify({ runId, substrate: 'fleet' }), err: '' } : { status: 1, out: '', err: got.refused };
    };
    const round = async (policy: Partial<HandsPolicy> = {}) => {
      const list = needs(), cards = w.cards.map(c => ({ ...c, promise: list.find(n => n.cell === c.cell)?.promise ?? '' }));
      const ports = liveHands({ root, repo, stampRoot: root, main: w.main, board: w.board, view: { of: () => ({ prs: [41] }) as never, named: new Map() }, minutes: 120, now: () => w.now, needs: list, cards, elsewhere: () => w.busy, landed: pr => w.landed.has(pr), closed: pr => w.closed.has(pr), fleet: { dir: fleetDir, goals: () => ledger().goals },
        spawn: (from, to) => { queue.push(async () => { const ask = JSON.parse(readFileSync(from, 'utf8')) as HandAsk, done: { status: number; out: string; err: string }[] = [], plan: (readonly string[])[] = [];
          // The door asks one command after the other; here each is answered before the door goes on.
          for (;;) { let missing: readonly string[] | undefined, n = 0; const said = await runHandDoor(ask, { run: args => { if (n < done.length) return done[n++]!; missing ??= args; return { status: 0, out: '', err: '' }; }, reader: async () => w.reader === null ? null : ({ state: 'done', summary: '', reply: w.reader, sessionId: 'reader-session', answeredBy: [{ provider: 'claude', model: 'sim' }] }) }); if (!missing) { writeFileSync(to, JSON.stringify(said)); break; } plan.push(missing); done.push(await command(missing)); } }); return process.pid; } });
      const line = await runGreenHands(root, ports, { ...POLICY, ...policy }); for (const q of queue.splice(0)) await q(); w.now += 5 * MIN; return line;
    };
    const finish = (id: string, more: Record<string, unknown>): void => { const l = ledger(), run = book().goals.find(g => g.id === id)!.run, row = Object.values(l.goals).find(g => g.askRunId === run)!; Object.assign(row, more); if (more.commit && run) appendRunLedgerEntry({ runId: run, event: 'fleet-result', data: { envelope: { sessionId: 'maker-session', answeredBy: [{ provider: 'codex', model: 'sim' }] } } }, runLedgerDir(root)); writeFileSync(join(fleetDir, 'ledger.json'), JSON.stringify(l)); };
    const book = () => readHandsBook(root), goalText = (id: string): string => { const run = book().goals.find(g => g.id === id)!.run; return Object.values(ledger().goals).find(g => g.askRunId === run)!.goal ?? readFileSync(w.calls.find(c => c[0] === 'harness' && c.includes(id))![2]!, 'utf8'); };
    const commit = (files: Record<string, string>): string => { git('checkout', '-qB', 'work', 'main'); for (const [f, t] of Object.entries(files)) put(f, t); git('add', '-A'); git('commit', '-qm', 'texts'); const head = git('rev-parse', 'HEAD'); git('checkout', '-q', 'main'); return head; };
    return { root, repo, w, cell, card, needs, round, finish, book, goalText, commit };
  };
  const ids = (n: number, p = 'c'): string[] => Array.from({ length: n }, (_, i) => `${p}${i + 1}`);
  try {
    // One scene, one goal. The goal holds the promise, the lines, the next step and the function around the line; the fleet takes it with its contract.
    const a = office('one'); a.cell('WALL'); a.card('WALL', 'scene'); await a.round(); await a.round(); const g = a.book().goals[0]!, text = a.goalText(g.id);
    assert.deepEqual([a.book().goals.map(x => [x.kind, x.cells]), a.w.calls.map(c => [c[0], c.at(-1)])], [[['scene', ['WALL']]], [['harness', 'WALL']]]);
    for (const part of ['the wall of WALL is painted', 'nobody looks at the wall of WALL', `Where: ${FILE}:5`, 'compare the text of paint for WALL', '3: export function paint(color: string): string {', `5:   return 'painted \${shade}';`, 'Not one old check line is taken out']) assert.ok(text.includes(part), `the goal has no «${part}»`);
    assert.ok(!text.includes('1: export const other'), 'only the function around the line stands in the goal'); const parsed = contractFromDocument(text); assert.ok('value' in parsed && !parsed.incomplete && parsed.value.core[0]!.claim === 'the wall of WALL is painted');
    // A reader that points at much code: the text is cut, and the contract below it is still found.
    const wide = office('wide'), long = 'src/kit/long.ts'; wide.w.main = wide.commit({ [long]: Array.from({ length: 600 }, (_, i) => `  // line ${i} ${'x'.repeat(400)}`).join('\n') });
    wide.cell('WALL'); wide.card('WALL', 'scene', { at: [100, 300, 500].map(n => `${long}:${n}`) }); await wide.round(); await wide.round();
    const wideText = wide.goalText(wide.book().goals[0]!.id), wideParsed = contractFromDocument(wideText); assert.ok(wideText.length > 24_000 && 'value' in wideParsed, `expected the contract below 24,000 characters of code to be found, observed «${'error' in wideParsed ? wideParsed.error : wideText.length}»`);
    const above = wideText.slice(0, wideText.indexOf('\n## CONTRACT')).split('\n').filter(l => l.startsWith('```')); assert.ok(above.length >= 2 && above.length % 2 === 0, `expected every code block above ## CONTRACT to be closed, observed ${above.length} fence lines`);
    // The same card is not taken twice; its pull request has to land, and then the preparing side may expect a result.
    await a.round(); assert.equal(a.w.asks, 1); assert.equal(handsOn(a.book(), 'WALL'), 'lives'); a.finish(g.id, { status: 'done', pr: 77 }); await a.round(); assert.equal(a.book().goals.length, 1, 'a pull request that did not land is no result'); a.w.landed.add(77); await a.round();
    assert.deepEqual([a.book().goals, Object.keys(a.book().told.WALL as object)], [[], ['at']]); await a.round(); assert.equal(a.w.asks, 1); a.card('WALL', 'scene'); await a.round(); assert.equal(a.w.asks, 2, 'a newer card is new work');
    await a.round(); a.finish(a.book().goals[0]!.id, { status: 'done', pr: 78 }); await a.round(); a.w.now += 49 * HOUR; await a.round(); assert.equal((a.book().told.WALL as { no?: string }).no, '#78 did not land in time');

    // More than five cells that point at one file: one goal for the shared part. Five or fewer go alone, a few in a round.
    const b = office('shared'); for (const c of ids(6)) { b.cell(c); b.card(c, 'scene', { at: [`${HELPER}:1`] }); } for (const c of ids(5, 'k')) { b.cell(c); b.card(c, 'method', { at: [`${FILE}:4`] }); } await b.round();
    assert.deepEqual(b.book().goals.map(x => [x.kind, x.cells.length, x.key]), [['shared', 6, HELPER], ['scene', 1, undefined], ['scene', 1, undefined], ['scene', 1, undefined]]); await b.round(); assert.deepEqual(b.book().goals.length, 6);
    const shared = b.goalText(b.book().goals[0]!.id); assert.ok(shared.includes('One shared part keeps 6 cells') && shared.includes('칸: c1, c2, c3, c4, c5, c6') && shared.includes('export const help'));
    const core = contractFromDocument(shared); assert.deepEqual('value' in core && ids(6).filter(c => !core.value.core.some(r => r.claim.includes(`${c}: `))), [], 'the contract speaks of every cell');
    // A cell that comes to a part under repair waits for it, and is seen again after it.
    b.cell('late'); b.card('late', 'scene', { at: [`${HELPER}:1`] }); await b.round(); assert.ok(!b.book().goals.some(x => x.cells.includes('late'))); b.finish(b.book().goals[0]!.id, { status: 'done', pr: 5 }); b.w.landed.add(5); await b.round(); assert.ok(b.book().goals.some(x => x.kind === 'scene' && x.cells[0] === 'late'));

    // One place only. The goal of the first card has its pull request open and waits for the train: no body works on it, so the second card gets the place; the cell of
    // the first stays taken until its pull request lands.
    const p = office('place'); p.cell('first'); p.card('first', 'scene'); p.cell('second'); p.card('second', 'scene', { at: [`${FILE}:3`] }); await p.round({ goals: 1 }); await p.round({ goals: 1 });
    assert.deepEqual(p.book().goals.map(x => x.cells[0]), ['first'], 'one place, one goal'); p.finish(p.book().goals[0]!.id, { status: 'done', pr: 91 }); await p.round({ goals: 1 }); await p.round({ goals: 1 });
    assert.deepEqual([p.book().goals.map(x => x.cells[0]).sort(), handsOn(p.book(), 'first')], [['first', 'second'], 'lives'], 'expected the second card to get the place of a goal whose pull request is open, and the first cell to stay taken');

    // Words come back as a commit. A program looks first, then DIRECTOR reads the first ones, then another company, and only then the board changes.
    const c = office('words'); for (const id of ['good', 'less', 'same', 'none']) { c.cell(id); c.card(id, 'words', { at: ['goal:C1'], depth: 'D1' }); } await c.round(); await c.round(); const t = c.book().goals[0]!; assert.deepEqual([t.kind, t.cells.length, c.w.calls[0]!.includes('--commit-only')], ['text', 4, true]);
    // The body starts only when the door of a mission takes the goal: the shipped lint of that door reads the text as the server will.
    const words = c.goalText(t.id); assert.doesNotThrow(() => principlesDoor('launch', { subject: 'goal', id: 'mission run', evidenceTags: [], contract: contractFromDocument(words), goalText: words }, { warn: () => {} }), 'the door of a mission takes the goal of words');
    const better = contractOf('good', 'a person sees the wall of good in the ordered colour'), shrunk = { ...contractOf('less', 'a person sees the wall of less'), core: [contractOf('less', 'a person sees the wall of less').core[0]!] };
    c.finish(t.id, { status: 'done', commit: { head: c.commit({ 'docs/goals/good.contract.yaml': JSON.stringify(better), 'docs/goals/less.contract.yaml': JSON.stringify(shrunk), 'docs/goals/same.contract.yaml': JSON.stringify(contractOf('same')) }) } }); await c.round();
    const told = (id: string): string | undefined => { const h = handsOn(c.book(), id); return h === 'lives' ? 'lives' : h?.no; }; assert.deepEqual(['good', 'less', 'same', 'none'].map(told), ['lives', 'C2 is gone: the promise got smaller', 'the text did not change', 'no text was written for it']);
    assert.deepEqual([c.book().reading, c.w.calls.length, existsSync(join(textsDir(c.root), 'good.before.yaml'))], [['good'], 1, true], 'nothing changes on the board before the first texts are read'); await c.round({ read: 1 }); await c.round({ read: 1 });
    assert.deepEqual([c.w.calls[1]!.slice(0, 4), told('good'), c.book().waiting], [['release', 'checklist', 'set', 'good'], undefined, []]);
    // One command per cell takes a text back, and only while nobody wrote another one.
    const said: string[][] = [], again = (contract: unknown) => textBack(c.root, 'good', [{ id: 'good', status: 'yellow', contract }], args => { said.push([...args]); return { status: 0, out: '', err: '' }; }); assert.equal(again(contractOf('good', 'a third text')), 'somebody changed its text after green-hands');
    assert.deepEqual([again(better), JSON.parse(readFileSync(said[0]![5]!, 'utf8')), again(better)], [null, contractOf('good'), 'green-hands did not change its text']);
    // DIRECTOR takes one back; another reader finds one that promises less; nobody can be asked.
    for (const [id, how, why] of [['a1', 'gone', 'DIRECTOR did not take its new text'], ['a2', 'less', 'another reader says that it promises less: the colour is gone'], ['a3', 'mute', 'nobody read the new text'], ['a4', 'moved', 'the promise changed while its text waited']] as const) {
      const x = office(how); x.cell(id); x.card(id, 'words', { depth: 'D1' }); await x.round(); await x.round(); x.finish(x.book().goals[0]!.id, { status: 'done', commit: { head: x.commit({ [`docs/goals/${id}.contract.yaml`]: JSON.stringify(contractOf(id, `a person sees ${id}`)) }) } }); await x.round();
      if (how === 'gone') rmSync(join(textsDir(x.root), `${id}.after.yaml`)); if (how === 'moved') x.cell(id, contractOf(id, 'somebody wrote it meanwhile')); x.w.reader = how === 'less' ? '{"less":true,"why":"the colour is gone"}' : how === 'mute' ? null : x.w.reader; await x.round({ read: 2 }); await x.round({ read: 2 });
      assert.deepEqual([(x.book().told[id] as { no?: string }).no, x.w.calls.filter(q => q[0] === 'release').length], [why, 0]);
    }

    // The returned files go through the same shipped door as the earlier less/same/none cases.
    const faults = office('whole-promise'), make = (id: string, claim: string) => contractOf(id, claim);
    const lines: Record<string, string> = {
      number: 'the worker waits 30 minutes before the wall is painted',
      undo: 'the wall is painted; put back the old repair and the scene fails',
      register: 'the wall is painted; the number is registered as an operating value',
      policy: 'the worker waits 30 minutes before the policy wall is painted',
    };
    for (const [id, line] of Object.entries(lines)) { faults.cell(id, make(id, line)); faults.card(id, 'words'); }
    faults.cell('splitlost'); faults.card('splitlost', 'split'); faults.cell('synthetic'); faults.card('synthetic', 'words');
    await faults.round(); await faults.round();
    const synt = contractOf('synthetic', 'the synthetic wall is painted anew'); synt.universe![0]!.proof = { kind: 'synthetic', ref: 'fleet/CHOSEN-MODEL-IS-USED', status: 'exists' };
    faults.finish(faults.book().goals[0]!.id, { status: 'done', commit: { head: faults.commit({
      'docs/goals/number.contract.yaml': JSON.stringify(make('number', 'the worker waits before the wall is painted')),
      'docs/goals/undo.contract.yaml': JSON.stringify(make('undo', 'the wall is painted')),
      'docs/goals/register.contract.yaml': JSON.stringify(make('register', 'the wall is painted')),
      'docs/goals/policy.contract.yaml': JSON.stringify(make('policy', 'the worker waits 240 minutes from graphs/policies/hand-mission-control.yaml#duration before the policy wall is painted')),
      'docs/goals/splitlost.contract.yaml': JSON.stringify({ ...contractOf('splitlost'), core: [contractOf('splitlost').core[0]!] }),
      'docs/goals/splitlost.part-2.contract.yaml': `# title: restart colour\n${JSON.stringify({ ...contractOf('splitlost'), core: [contractOf('splitlost').core[1]!], edges: [{ ...contractOf('splitlost').edges[0]!, case: 'the split part has no brush' }], universe: [{ ...contractOf('splitlost').universe![0]!, event: 'the split part gets a brush' }] })}`,
      'docs/goals/synthetic.contract.yaml': JSON.stringify(synt),
    }) } }); await faults.round();
    for (const [id, expected] of [['number', '30 minutes'], ['undo', 'put back the old repair and the scene fails'], ['register', 'the number is registered as an operating value'], ['splitlost', 'the colour of splitlost is kept after a restart'], ['synthetic', 'write kind: sim or the command eln sim run']] as const) {
      const observed = faults.book().told[id]?.no ?? ''; assert.ok(observed.includes(expected), `${id}: expected refusal quoting ${expected}; observed ${observed}`);
    }
    assert.equal(handsOn(faults.book(), 'policy'), 'lives', 'expected a policy-pinned changed number to be taken; observed refusal');
    {
    const ended = office('landed-words'); ended.cell('LAND-REPAIR-41-REST'); ended.card('LAND-REPAIR-41-REST', 'words'); ended.w.landed.add(41); await ended.round();
    assert.deepEqual([ended.w.calls.length, ended.book().told['LAND-REPAIR-41-REST']?.no], [0, 'its pull request #41 already landed: it ends, it is not written again'], 'expected no goal and an ended notice; observed calls and notice');

    // Run the command itself with live conductor ports: only GitHub's PR state is faked.
    for (const [name, id, evidence, state] of [
      ['closed-id', 'LAND-REPAIR-42-REST', '', 'CLOSED'],
      ['closed-evidence', 'EVIDENCE-ONLY', 'Pull request #42 was closed without landing', 'CLOSED'],
      ['merged-evidence', 'MERGED-ONLY', 'Pull request #42 was merged', 'MERGED'],
    ] as const) {
      const x = liveHq(ctx.universeRoot, name, { [id]: 'red' }, []);
      x.board[0] = { ...x.board[0]!, evidence, contract: contractOf(id) };
      const policy = x.facts.fresh().policy, at = x.q.w.now, calls: string[][] = [];
      const sceneGh: NonNullable<Parameters<typeof liveDeps>[1]>['sceneGh'] = args => {
        calls.push(args); assert.deepEqual(args, ['api', 'repos/{owner}/{repo}/pulls/42']);
        return { ok: true, exitCode: 0, stdout: Buffer.from(JSON.stringify({ state: 'closed', merged: state === 'MERGED', draft: false, labels: [], changed_files: 1, head: { sha: 'a'.repeat(40), ref: 'work', repo: { full_name: 'a/b' } }, base: { ref: 'main', repo: { full_name: 'a/b' } } })), stderr: Buffer.alloc(0), maybeTruncated: false };
      };
      const fresh = () => liveDeps({ input: { vars: { stateRoot: x.home, seatState: x.home } } }, { policy: { ...policy, ship: { ...policy.ship, cwd: x.h.repo } }, sceneGh });
      x.put(join(x.home, 'loop-agents/fleet-conductor/ledger.json'), JSON.stringify({ goals: {}, batches: {}, pregates: {} }));
      x.put(join(x.home, 'loop-agents/grid/green-prepare.json'), JSON.stringify({ count: 0, bundles: [], cells: { [id]: { need: 'implement', why: 'waiting', mark: 'old', turns: 0, card: { verdict: 'words', body: 'green-hands', at: at - 1 } } }, people: {}, ready: [], stock: 0, needs: {}, cards: {}, idle: {} }));
      x.put(cardsPath(x.home), JSON.stringify({ cell: id, verdict: 'words', depth: 'D3', at: [], why: 'rewrite', next: 'rewrite', body: 'green-hands', back: 0, sensitive: false, brain: 'scene', at_ms: at - 1, took_ms: 1, mark: 'old' }) + '\n');
      const result = await x.round({ fresh, hands: o => commandHands(o, { root: x.home, repo: x.h.repo, stampRoot: x.h.stampRoot, now: () => x.q.w.now, spawn: () => { throw new Error('a words goal must not start'); } }) });
      assert.equal(result.outcome, 'ok'); assert.equal(calls.length, 1, JSON.stringify(result));
      assert.equal(readHandsBook(x.home).goals.length, 0);
      assert.equal(readPrepareBook(x.home).cells[id]?.need, 'close', JSON.stringify(result));
    }

    // Number boundaries and citations tied to the clause they qualify.
    const quant = contractOf('QUANT', 'The wall lasts 30 minutes');
    const qc = { id: 'QUANT', status: 'yellow', contract: quant };
    const qnext = { ...quant, core: quant.core.map(r => r.id === 'C1' ? { ...r, claim: 'The wall lasts 130 minutes' } : r) };
    assert.match(newTextNo(qc, [{ id: 'QUANT', contract: qnext }], [], [qc]) ?? '', /30 minutes/u);
    const multi = contractOf('MULTI'), oldMulti = { ...multi, edges: multi.edges.map(e => ({ ...e, case: 'It waits 30 minutes. It lasts 4 hours.' })) };
    const newMulti = { ...multi, edges: multi.edges.map(e => ({ ...e, case: 'It waits 40 minutes per graphs/policies/wall.yaml#wait. It lasts longer.' })) };
    const mc = { id: 'MULTI', status: 'yellow', contract: oldMulti };
    assert.match(newTextNo(mc, [{ id: 'MULTI', contract: newMulti }], [], [mc]) ?? '', /4 hours/u);
    const endedSensitive = office('ended-sensitive'); endedSensitive.cell('LAND-REPAIR-41'); endedSensitive.card('LAND-REPAIR-41', 'words', { sensitive: true }); endedSensitive.w.landed.add(41); await endedSensitive.round();
    assert.equal(endedSensitive.book().goals.length, 0); assert.match(endedSensitive.book().told['LAND-REPAIR-41']?.no ?? '', /DIRECTOR/u);
    const island = office('island'); island.cell('ISLAND'); island.w.board = island.w.board.map(c => ({ ...c, title: 'The island displays #41', evidence: '' })); island.card('ISLAND', 'words'); island.w.landed.add(41); await island.round();
    assert.ok(island.book().goals.some(g => g.kind === 'text'));
    }
    {
    const tokenOld = contractOf('token', 'the worker waits 30 minutes');
    const tokenCell = { id: 'token', status: 'yellow', contract: tokenOld } as NamedCell;
    assert.match(newTextNo(tokenCell, [{ id: 'token', contract: contractOf('token', 'the worker waits 130 minutes') }], [], [tokenCell]) ?? '', /30 minutes/u);
    const twoBase = contractOf('two'), two = { ...twoBase, edges: [{ ...twoBase.edges[0]!, case: 'the worker waits 30 minutes; the other waits 2 hours' }] };
    const twoCell = { id: 'two', status: 'yellow', contract: two } as NamedCell;
    const changed = { ...twoBase, edges: [{ ...twoBase.edges[0]!, case: 'the worker waits 40 minutes from graphs/policies/example.yaml#duration; the other waits' }] };
    assert.match(newTextNo(twoCell, [{ id: 'two', contract: changed }], [], [twoCell]) ?? '', /2 hours/u);
    const splitOld = contractOf('rewrite', 'wait 30 minutes; put back the repair and it fails; the wait is registered in the ledger');
    const splitCell = { id: 'rewrite', status: 'yellow', contract: splitOld } as NamedCell;
    const rewritten = { ...splitOld, core: [{ ...splitOld.core[0]!, claim: 'after 30 minutes the worker starts; put back the repair and it fails; the wait is registered in the ledger' }, splitOld.core[1]!] };
    const splitPart = contractOf('rewrite-part', 'the extra brush is blue');
    assert.equal(newTextNo(splitCell, [{ id: 'rewrite', contract: rewritten }, { id: 'rewrite-part', contract: splitPart }], [], [splitCell]), null);
    const moved = { ...rewritten, core: [{ ...rewritten.core[0]!, claim: 'the worker starts; put back the repair and it fails; the wait is registered in the ledger' }, rewritten.core[1]!] };
    assert.match(newTextNo(splitCell, [{ id: 'rewrite', contract: moved }, { id: 'rewrite-part', contract: contractOf('rewrite-part', 'the extra brush waits 30 minutes') }], [], [splitCell]) ?? '', /30 minutes/u);
    const sensitive = office('sensitive-ended'); sensitive.cell('LAND-REPAIR-41-SENSITIVE'); sensitive.card('LAND-REPAIR-41-SENSITIVE', 'words', { sensitive: true }); sensitive.w.landed.add(41); await sensitive.round();
    assert.deepEqual([sensitive.book().goals.length, sensitive.book().told['LAND-REPAIR-41-SENSITIVE']?.no], [0, 'its pull request #41 already landed: it ends, it is not written again']);
    const island = office('island'); island.cell('island'); island.w.board = island.w.board.map(c => ({ ...c, title: 'The island displays #41' })); island.card('island', 'words'); island.w.landed.add(41); await island.round();
    assert.equal(island.book().goals.length, 1);
    const ended = office('landed-words'); ended.cell('LAND-REPAIR-41-REST'); ended.card('LAND-REPAIR-41-REST', 'words'); ended.w.landed.add(41); await ended.round();
    assert.deepEqual([ended.w.calls.length, ended.book().told['LAND-REPAIR-41-REST']?.no], [0, 'its pull request #41 already landed: it ends, it is not written again'], 'expected no goal and an ended notice; observed calls and notice');

    // Only GitHub's answer is faked: liveDeps builds the real conductor PR-state port.
    const closed = office('closed-words'), ghAsked: string[] = [];
    assert.equal(closed.repo, join(closed.root, 'repo'), 'the closed-cell path uses its real repository');
    const dep = liveDeps({ input: { vars: { stateRoot: closed.root, seatState: closed.root } } } as never, { sceneGh: ((args: string[]) => {
      ghAsked.push(args.join(' ')); const pr = Number(args.at(-1)?.split('/').at(-1));
      const body = { state: pr === 42 || pr === 43 ? 'closed' : 'open', merged: pr === 44, draft: false, labels: [], changed_files: 1, head: { sha: 'a'.repeat(40), ref: 'repair', repo: { full_name: 'x/y' } }, base: { ref: 'main', repo: { full_name: 'x/y' } } };
      return { ok: true, stdout: Buffer.from(JSON.stringify(body)), stderr: Buffer.alloc(0) };
    }) as never });
    for (const [id, evidence] of [['LAND-REPAIR-42-REST', '#41'], ['evidence-only', 'The repair was closed in #43'], ['landed-evidence', 'The repair was merged in #44']] as const) {
      closed.cell(id); closed.card(id, 'words'); closed.w.board = closed.w.board.map(c => c.id === id ? { ...c, evidence } : c);
    }
    const closedNeeds = closed.needs(), closedCards = closed.w.cards.map(c => ({ ...c, promise: closedNeeds.find(n => n.cell === c.cell)!.promise }));
    const closedPorts = liveHands({ root: closed.root, repo: closed.repo, stampRoot: closed.root, main: closed.w.main, board: closed.w.board, view: { of: () => ({ prs: [] }) as never, named: new Map() }, minutes: 120, now: () => closed.w.now, needs: closedNeeds, cards: closedCards, elsewhere: () => [], landed: () => false, closed: closedByConductor(dep), fleet: { dir: dep.dir, goals: () => ({}) }, spawn: () => { throw new Error('ended cells must not start'); } });
    await runGreenHands(closed.root, closedPorts, POLICY); closeEndedNeeds(closedNeeds, closed.book());
    assert.deepEqual(closed.book().goals, []); assert.deepEqual(closedNeeds.map(n => [n.cell, n.need]), [['LAND-REPAIR-42-REST', 'close'], ['evidence-only', 'close'], ['landed-evidence', 'close']]);
    assert.deepEqual(ghAsked.map(s => s.split('/').at(-1)).sort(), ['42', '43', '44']);

    // One round of the shipped command, including its saved card and close preparation.
    const road = liveHq(ctx.universeRoot, 'hands-command-road', { 'LAND-REPAIR-42-REST': 'red', 'evidence-only': 'red' }, []);
    road.board.splice(0, road.board.length, ...closed.w.board.slice(0, 2));
    const keep = readPrepareBook(road.home);
    for (const c of road.board) {
      keep.cells[c.id] = { need: 'rescene', why: 'a card waits', mark: 'old', turns: 0, card: { verdict: 'words', body: 'green-hands', at: road.q.w.now } };
      assert.equal(saveCard(road.home, { cell: c.id, depth: 'D3', verdict: 'words', at: ['goal:C1'], why: 'the words need a look', next: 'write them', body: 'green-hands', back: 0, sensitive: false, brain: 'sim', at_ms: road.q.w.now, took_ms: 1, mark: 'old' }), null);
    }
    road.put(prepareBookPath(road.home), JSON.stringify(keep));
    const sent: { id: string; need: string }[] = [];
    const roadLine = await road.round({ fresh: () => { const world = road.facts.fresh(); return { ...world, finishedPr: dep.finishedPr }; }, hands: o => liveHands({ ...o, root: road.home, repo: road.h.repo, stampRoot: road.h.stampRoot, now: () => road.q.w.now, fleet: { dir: dep.dir, goals: () => ({}) }, landed: pr => o.view.round.lastLanded([pr]) !== undefined, closed: closedByConductor(o.fleet), spawn: () => { throw new Error('ended cells must not start'); } }), prepare: () => ({ does: ['close'], start: (_id, need, cells) => { sent.push(...cells.map(c => ({ id: c.cell, need }))); }, said: () => 'runs' }) });
    assert.equal(Object.keys(readHandsBook(road.home).told).length, 2, JSON.stringify([roadLine, readHandsBook(road.home), readPrepareBook(road.home)]));
    assert.deepEqual(readHandsBook(road.home).goals, [], JSON.stringify(roadLine));
    assert.deepEqual(road.board.map(c => [c.id, readPrepareBook(road.home).cells[c.id]?.need]), [['LAND-REPAIR-42-REST', 'close'], ['evidence-only', 'close']], JSON.stringify([roadLine, readHandsBook(road.home), readPrepareBook(road.home), sent]));
    }

    // A split: the parts that are not done get their own cells first, then the old one gives them away.
    const d = office('split'), whole = contractOf('big'), part = (n: number, title: string): string => `# title: ${title}\n${JSON.stringify({ ...contractOf('big'), core: [whole.core[n]!], edges: [{ ...whole.edges[0]!, case: `edge of part ${n}` }], universe: [{ ...whole.universe![0]!, event: `event of part ${n}` }] })}`; d.cell('big'); d.card('big', 'split'); await d.round(); await d.round();
    d.finish(d.book().goals[0]!.id, { status: 'done', commit: { head: d.commit({ 'docs/goals/big.contract.yaml': JSON.stringify({ ...whole, edges: [{ ...whole.edges[0]!, case: 'the big brush is empty at the wall' }] }), 'docs/goals/big.part-2.contract.yaml': part(1, 'The colour is kept after a restart') }) } }); await d.round(); await d.round({ read: 2 }); await d.round({ read: 2 });
    assert.deepEqual(d.w.calls.filter(q => q[0] === 'release').map(q => q.slice(2, 5)), [['add', 'big-PART-2', 'The colour is kept after a restart'], ['set', 'big', '--contract']]);
    // Taking it back ends the new part too; a try that stopped half way is taken up again.
    const did: string[] = [], ends: string[] = [], undo = (contract: unknown, broken: boolean) => textBack(d.root, 'big', [{ id: 'big', status: 'yellow', contract }], args => { did.push(args[3]!); if (args[4] === '--status') ends.push(args[5]!); return { status: broken && args[3] === 'big-PART-2' ? 1 : 0, out: '', err: 'no' }; }), now = JSON.parse(readFileSync(join(textsDir(d.root), 'big.after.yaml'), 'utf8')) as unknown;
    assert.deepEqual([undo(now, true), undo(whole, false), did], ['big-PART-2 is still open: no', null, ['big', 'big-PART-2', 'big-PART-2']]);
    // A part that was never built ends as «done», and neither the new greens of the hour nor those of the day count it.
    assert.deepEqual([ends, countGreenTransitions(ends.map((to, i) => ({ cellId: 'big-PART-2', version: 'v', field: 'status', from: 'yellow', to, at: new Date(d.w.now - i).toISOString() })) as never, d.w.now, 24 * HOUR)], [['done', 'done'], 0]);
    assert.equal(newTextNo({ id: 'n', status: 'yellow', contract: contractOf('n') }, [{ id: 'n', contract: contractOf('n', 'x', { core: contractOf('n').core.map(r => ({ ...r, security4: 'secret' as const })) }) }], [], []), 'C1: its security mark changed');

    // What a program already knows takes no body: a landing is bound, and a line that is only a step goes the way of every new text.
    const e = office('known'); e.cell('bound'); e.card('bound', 'method', { depth: 'D0', at: ['goal:title'], next: 'bind #410, #420 to the cell and measure it' }); e.cell('step'); e.card('step', 'method', { depth: 'D0', at: ['goal:C2'], drops: ['C2'] }); await e.round();
    assert.deepEqual([e.w.asks, e.w.calls.map(q => q.slice(3)), e.book().reading], [0, [['add', 'bound', '#410'], ['add', 'bound', '#420']], ['step']]);

    // Money and the like: the goal says who reads it first, and its pull request is put on hold as soon as it is there, again if that failed.
    const f = office('money'); f.cell('pay'); f.card('pay', 'rebuild', { sensitive: true }); await f.round(); await f.round(); const pay = f.goalText(f.book().goals[0]!.id); assert.ok(pay.startsWith('Read first: DIRECTOR') && pay.includes('PROMISE-KEPT-pay') && pay.includes('Everything that the scenes of pay check today still holds'));
    f.w.refuse = 'land hold'; f.finish(f.book().goals[0]!.id, { status: 'ship', pr: 90 }); await f.round(); f.w.refuse = ''; await f.round(); await f.round(); await f.round(); assert.deepEqual(f.w.calls.filter(q => q[0] === 'land').map(q => q[2]), ['90', '90']); assert.deepEqual(f.book().goals.map(x => x.kind), ['product']);

    // A goal without a result gives its cell back with the cause, as one turn of the preparing side; while it runs, no time is counted against the card.
    const h = office('back'); h.cell('v'); h.card('v', 'scene'); const cellsOf = (): PrepareCell[] => h.needs(), prepare = async () => runGreenPrepare(h.root, { now: () => h.w.now, cells: cellsOf, elsewhere: () => [], does: ['rescene'], others: [], hands: id => handsOn(readHandsBook(h.root), id), start: () => {}, said: () => ({ answers: [{ cell: 'v', verdict: 'scene', body: 'green-hands' }] }) }, { places: 1, cells: 3, turns: 3, bundleMs: HOUR, resultMs: HOUR });
    await prepare(); h.w.now += MIN; await prepare(); assert.deepEqual(handCards(readPrepareBook(h.root), cellsOf(), [{ ...h.w.cards[0]!, body: 'green-hands', back: 0, brain: 'x', at_ms: 1, took_ms: 1, mark: 'x', verdict: 'scene', depth: 'D3' }]).map(x => [x.cell, x.when]), [['v', 1]]);
    await h.round(); await h.round(); h.w.now += 20 * HOUR; await prepare(); assert.equal(readPrepareBook(h.root).cells.v!.turns, 0, 'its goal still runs'); h.finish(h.book().goals[0]!.id, { status: 'card', why: 'PRODUCT: paint drops the colour' }); await h.round(); await prepare();
    assert.deepEqual([readPrepareBook(h.root).cells.v!.turns, readPrepareBook(h.root).cells.v!.why], [1, 'scene: PRODUCT: paint drops the colour']);

    // No program changes the promise of a sensitive cell.
    const q = office('sensitive'); q.cell('w'); q.card('w', 'words', { sensitive: true }); await q.round(); assert.deepEqual([q.w.asks, (q.book().told.w as { no?: string }).no], [0, 'DIRECTOR writes the text of a sensitive cell']);

    // The stop switch: nothing new, and what runs is taken in. A cell another program works on is left alone. A refused ask says why.
    const s = office('stop'); s.cell('x'); s.card('x', 'scene'); s.w.busy = ['x']; await s.round(); s.w.busy = []; const shut = await s.round({ goals: 0 }); assert.deepEqual([s.w.asks, shut.why], [0, 'goals are switched off']); s.w.refuse = 'harness'; await s.round(); await s.round(); assert.equal((s.book().told.x as { no?: string }).no, 'the fleet did not take it: refused here');
  } catch (error) { return { ok: false, reason: 'the work behind the cards is broken', diff: saw(error) }; }
  return { ok: true };
} }];
