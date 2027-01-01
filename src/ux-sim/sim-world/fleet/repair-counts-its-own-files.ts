// REPAIR-COUNTS-ITS-OWN-FILES — 12-23: not one repair by a subagent reached its pull request. Five were done and refused for a file that only
// main had changed, two ended because the receipt lay on another server, and that receipt said the gate's own server had failed.
// Real: the place, harvest, ship and gate nodes, the push of HQ between four git repositories, the receipt archive and the text of the goal.
// Synthetic: the commits of the body, the archive's content, the ssh hop and the list of pull requests.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { goalFactReader, liveGoalFactPorts } from '../../../kit/fleet-conductor/goal-facts.js';
import { loadFleetConductorPolicy, nodeHarvest, nodePlace, nodePregate, readCheckpointState, readLedger, type ConductorDeps, type ConductorPorts, type Ledger } from '../../../kit/fleet-conductor/graph-nodes.js';
import { repairPin } from '../../../kit/fleet-conductor/light-repair.js';
import { askRefusedShipsAgain } from '../../../kit/fleet-conductor/refused-ship-again.js';
import { nodeShipRound } from '../../../kit/fleet-conductor/ship-round.js';
import { checkpointPass, type CheckpointRow } from '../../../kit/fleet-conductor/spot-checkpoint-hq.js';
import { getTestStateRoot, setTestStateRoot } from '../../../nexus/paths.js';
import { loadSpotCheckpointPolicy, spotCheckpointPolicyPath } from '../../../worker/spot-checkpoint.js';
import type { SimWorldScenario } from '../types.js';
import { git, world } from './repair-goals-go-to-subagents.js';

const KEPT = 'src/auth/session.py', PART = 'src/part.py', BRANCH = 'fleet/part-42';
const scene = (id: string, title: string, body: (root: string) => Promise<unknown>): SimWorldScenario => ({ id: `REPAIR-COUNTS-ITS-OWN-FILES-${id}`, title, async run(ctx) {
  const before = getTestStateRoot(); setTestStateRoot(join(ctx.universeRoot, 'test-state'));
  try { ctx.recorder.event('repair-files', { seen: await body(ctx.universeRoot) }); return { ok: true as const }; }
  catch (e) { return { ok: false as const, reason: 'a repair was judged by the wrong files or left without its receipt', diff: String(e instanceof Error ? e.message : e).replace(/\s+/gu, ' ').slice(0, 1500) }; }
  finally { setTestStateRoot(before ?? null); }
} });

/** main changes the kept file while a body repairs #42; the body merges main and does `own` on top or inside the merge. */
async function merged(root: string, own: (folder: string) => void) {
  const w = await world(root, { 42: { branch: BRANCH } }), [x] = w.placed(), before = w.tip(BRANCH);
  w.push('main', KEPT, 'main went on\n');
  w.answer(x!, folder => {
    git(folder, ['fetch', '-q', 'origin']); git(folder, ['merge', '-q', '--no-commit', '--no-ff', 'origin/main']);
    own(folder); git(folder, ['add', '-A']); git(folder, ['commit', '-qm', 'merge main and repair']);
  });
  await w.harvest();
  return { pushed: w.tip(BRANCH) !== before, kept: w.show(BRANCH, KEPT), level: w.row().isolationLevel, why: /"why":"the repair touched: [^"]*session\.py/u.test(w.log()) };
}
const repair = (folder: string) => writeFileSync(join(folder, PART), 'repaired\n');

const HEAD = 'ab12'.repeat(10), CELL = 'LAND-REPAIR-51570', KEY = `ghp_${'a1B2'.repeat(9)}`;
/** The archive as the gate's wrapper leaves it at HQ. */
function archive(seat: string, pr: number, head: string, files: Record<string, string>) {
  const dir = join(seat, 'RES/evidence/PREGATE-RED', `${pr}-${head.slice(0, 12)}-gate-a-101500`), from = join(seat, 'pack');
  mkdirSync(dir, { recursive: true }); mkdirSync(from, { recursive: true });
  for (const [name, text] of Object.entries(files)) writeFileSync(join(from, name), text);
  execFileSync('tar', ['-cf', join(dir, 'red.tar'), '-C', from, ...Object.keys(files)]);
}
const receipt = (failure: string, steps: unknown[]) => JSON.stringify({ pr: 51570, head: HEAD, status: 'RED', failure, steps });
const goal = `${CELL} — repair\n\nTask: Repair the sealed failure at commit ${HEAD} on gate-a. The failure receipt is /tmp/res-1/receipt.json.\n\n## CONTRACT\nc\n`;
const told = (root: string, seat: string, text = goal) => goalFactReader({ ...liveGoalFactPorts(root, seat), cellBodies: () => new Map(), cellVersions: () => [] }).text({ id: CELL, version: '9.9.9' }, text);

export const simWorldScenarios: readonly SimWorldScenario[] = [
  scene('MERGE', 'A security file that came in with the merge of main does not stop the repair; the same file changed by the body does', async root => {
    const clean = await merged(join(root, 'clean'), repair);
    assert.deepEqual(clean, { pushed: true, kept: 'main went on\n', level: clean.level, why: false });
    assert.notEqual(clean.level, 'L3');
    // The body changed the file itself, and then the merge left it other than main has it.
    const own = await merged(join(root, 'own'), f => { repair(f); writeFileSync(join(f, KEPT), 'main went on\nand so did the body\n'); });
    const undone = await merged(join(root, 'undone'), f => { repair(f); git(f, ['checkout', '-q', 'HEAD', '--', KEPT]); });
    assert.deepEqual([own, undone].map(x => [x.pushed, x.level, x.why]), [[false, 'L3', true], [false, 'L3', true]], JSON.stringify({ own, undone }));
    const w = await world(join(root, 'direct'), { 42: { branch: BRANCH } }), [x] = w.placed(), at = w.tip(BRANCH);
    w.answer(x!, KEPT); await w.harvest();
    assert.deepEqual([w.tip(BRANCH) === at, w.row().isolationLevel], [true, 'L3']);
    // A pull request that has such a file of its own never starts in a light body.
    const heavy = await world(join(root, 'heavy'), { 42: { branch: BRANCH, file: KEPT } });
    assert.deepEqual([heavy.placed().some(y => y.kind === 'subagent'), heavy.row().isolationLevel], [false, 'L3']);
    return { clean, own, undone };
  }),
  scene('SCENES-ONLY', 'A pull request of scenes alone goes to a light body, also when a scene lies under a protected path; a product file on such a path is handed back', async root => {
    const SCENE = 'src/ux-sim/sim-world/auth/session.ts', OLD = `security, money or a customer's PC: auth:${SCENE}`;
    const run = async (name: string, own?: string, beside?: string, marked?: string) => {
      const w = await world(join(root, name), { 42: { branch: BRANCH, file: SCENE } }); if (beside) w.push(BRANCH, beside, 'its own part\n');
      if (marked) { const path = join(w.d().dir, 'ledger.json'), l = JSON.parse(readFileSync(path, 'utf8')) as Ledger; Object.assign(Object.values(l.goals)[0]!, { isolationLevel: 'L3', notLight: marked }); writeFileSync(path, JSON.stringify(l)); }
      const [x] = w.placed(), before = w.tip(BRANCH), told = x?.goals[0]?.goal?.includes('commit nothing and name that file');
      if (x?.kind !== 'subagent' || !own) return [x?.kind === 'subagent', w.row().notLight];
      w.answer(x, f => { writeFileSync(join(f, SCENE), 'repaired\n'); writeFileSync(join(f, own), 'repaired\n'); git(f, ['add', '-A']); git(f, ['commit', '-qm', 'repair']); }); await w.harvest();
      return [told, w.tip(BRANCH) !== before, w.row().isolationLevel === 'L3', new RegExp(`"why":"the repair touched: [^"]*${KEPT}`, 'u').test(w.log())];
    };
    const seen = { scenes: await run('scenes', SCENE), product: await run('product', KEPT), beside: await run('beside', undefined, PART), kept: await run('kept', undefined, KEPT),
      // The rows a build before this one kept: the one of scenes alone goes now, the other stays with the reason in full.
      old: await run('old', SCENE, undefined, OLD), old_beside: await run('old-beside', undefined, PART, OLD), old_kept: await run('old-kept', SCENE, undefined, `security, money or a customer's PC: auth:${KEPT}`) };
    assert.deepEqual(seen, { scenes: [true, true, false, false], product: [true, false, true, true], beside: [false, `${OLD} beside ${PART}`], kept: [false, seen.kept[1]],
      old: [true, true, false, false], old_beside: [false, `${OLD} beside ${PART}`], old_kept: [false, `security, money or a customer's PC: auth:${KEPT}`] });
    assert.match(String(seen.kept[1]), /^security, money/u);
    return seen;
  }),
  scene('EVERY-ROAD', 'A guarded repair never starts in a light body: not as a subagent, not as the child of a server without a login, not when its files are unread or read otherwise a moment later', async root => {
    type Facts = ReturnType<NonNullable<ConductorPorts['repairFacts']>>;
    const guarded = { files: [KEPT], conflict: false };
    const run = async (name: string, o: { file?: string; child?: boolean; then?: (now: Facts) => Facts; level?: string }) => {
      const w = await world(join(root, name), { 42: { branch: BRANCH, ...(o.file ? { file: o.file } : {}) } }), ports = w.d().ports, ask = ports.repairFacts!, path = join(w.d().dir, 'ledger.json');
      let reads = 0;
      // The line reads it first; what stands at the door a moment later is another answer.
      Object.assign(ports, { repairFacts: (t: Parameters<typeof ask>[0]) => { const now = ask(t); return ++reads > 1 && o.then ? o.then(now) : now; }, ...(o.child ? { githubLogin: () => false } : {}) });
      const l = JSON.parse(readFileSync(path, 'utf8')) as Ledger, g = Object.values(l.goals)[0]!;
      if (o.child) Object.assign(g, { isolationLevel: 'L3', notLight: 'a light body gave it back' }); else if (o.level) Object.assign(g, { isolationLevel: o.level });
      writeFileSync(path, JSON.stringify(l));
      const kinds = w.placed().map(x => x.kind), events = w.log().trim().split('\n').map(x => JSON.parse(x) as Record<string, unknown>), placed = events.find(e => e.kind === 'placed');
      return { kinds, stopped: events.filter(e => e.kind === 'repair-not-light').map(e => [e.head === w.tip(BRANCH), e.why]), stays: w.row().notLight ?? null, status: w.row().status,
        placed: placed ? [placed.lightRepair, placed.repairHead === w.tip(BRANCH), placed.lightWhy] : null };
    };
    const why = `security, money or a customer's PC: auth:${KEPT}`, unread = 'what it changes could not be read';
    const seen = { plain: await run('plain', {}), child: await run('child', { child: true }),
      kept: await run('kept', { file: KEPT }), kept_child: await run('kept-child', { file: KEPT, child: true }), kept_level: await run('kept-level', { file: KEPT, level: 'L2b' }),
      turned: await run('turned', { then: () => guarded }), turned_child: await run('turned-child', { child: true, then: () => guarded }),
      gone: await run('gone', { then: () => null }), gone_child: await run('gone-child', { child: true, then: () => null }) };
    const ok = '1 files, none of sign-in, money or a customer\'s PC';
    assert.deepEqual([seen.plain.kinds, seen.plain.placed, seen.child.kinds, seen.child.placed], [['subagent'], [42, true, ok], ['child-harness'], [42, true, ok]], JSON.stringify(seen).slice(0, 1400));
    for (const [name, x] of Object.entries(seen)) if (/^(?:turned|gone)|_child$/u.test(name)) assert.deepEqual([x.kinds, x.placed, x.status], [[], null, 'verified'], `${name} ${JSON.stringify(x)}`);
    // A server with a login keeps the heavier body for it.
    for (const x of [seen.kept, seen.kept_level]) assert.deepEqual([x.kinds, x.stays?.startsWith('security, money'), x.placed?.[0]], [['child-harness'], true, undefined], JSON.stringify(x));
    for (const x of [seen.turned, seen.turned_child]) assert.deepEqual([x.stopped, x.stays], [[[true, why]], why], JSON.stringify(x));
    // Unread is no finding about it: it is not marked, and the next round asks again.
    for (const x of [seen.gone, seen.gone_child]) assert.deepEqual([x.stopped, x.stays === unread], [[[true, unread]], false], JSON.stringify(x));
    return seen;
  }),
  scene('MAIN-TEST', "A test that main changed, and changed again after the repair merged it, is main's own; the pull request's own test still may not ask for less", async root => {
    const TEST = 'src/both.test.ts', said = (...x: string[]) => x.map(n => `test('${n}', () => { expect(${n}).toBe(0); });\n`).join('');
    const run = async (name: string, own: (folder: string) => void, mine = false, later = true) => {
      const w = await world(join(root, name), { 42: { branch: BRANCH } }); if (mine) w.push(BRANCH, TEST, said('old', 'mine'));
      const [x] = w.placed(), before = w.tip(BRANCH); w.push('main', TEST, said('fresh'));
      w.answer(x!, folder => {
        git(folder, ['fetch', '-q', 'origin']); try { git(folder, ['merge', '-q', '--no-commit', '--no-ff', 'origin/main']); } catch { /* both changed the test: `own` resolves it */ }
        if (later) w.push('main', TEST, said('fresh', 'old'));
        own(folder); git(folder, ['add', '-A']); git(folder, ['commit', '-qm', 'merge main and repair']);
      });
      await w.harvest();
      return [w.tip(BRANCH) !== before, w.row().isolationLevel === 'L3'];
    };
    const seen = { clean: await run('clean', repair), less: await run('less', f => { repair(f); writeFileSync(join(f, TEST), ''); }),
      // The merge takes main's file whole, and the test of the pull request is gone with it.
      whole: await run('whole', f => { repair(f); writeFileSync(join(f, TEST), said('fresh')); }, true), whole_now: await run('whole-now', f => { repair(f); writeFileSync(join(f, TEST), said('fresh')); }, true, false), both: await run('both', f => { repair(f); writeFileSync(join(f, TEST), said('fresh', 'old', 'mine')); }, true) };
    assert.deepEqual(seen, { clean: [true, false], less: [false, true], whole: [false, true], whole_now: [false, true], both: [true, false] });
    return seen;
  }),
  scene('ASKED-AGAIN', 'A finished repair that was refused is asked about once more after an installation, also when its host is gone, and the refusal of today stands', async root => {
    const TEST = 'src/both.test.ts', OLD = '2026-12-22T00:00:00.000Z', NEW = '2026-12-24T00:00:00.000Z';
    const refused = async (name: string) => {
      const w = await world(join(root, name), { 42: { branch: BRANCH } }), [x] = w.placed(), before = w.tip(BRANCH);
      w.answer(x!, f => { repair(f); writeFileSync(join(f, TEST), ''); git(f, ['commit', '-qam', 'repair']); }); await w.harvest();
      return { w, before, seen: () => [w.tip(BRANCH) !== before, w.row().attempts, w.log().split('refused-repairs-asked-again').length - 1] };
    };
    // Main asks for no more either: by the rules of today nothing is lost. The build that refused does not ask itself again.
    const a = await refused('a'), first = a.seen(); a.w.push('main', TEST, '');
    await a.w.reread(OLD); const same = a.seen(); await a.w.reread(NEW, '42|parked'); const line = a.seen(); await a.w.reread(NEW, '', true); const went = a.seen();
    // Still a loss: refused once more, and then left to the heavier body.
    const b = await refused('b'); await b.w.reread(NEW); const still = b.seen(); await b.w.reread(NEW); const once = b.seen();
    // The head went on, or the pull request was closed: nothing is pushed over it.
    const c = await refused('c'); c.w.push(BRANCH, PART, 'somebody else\n'); const moved = c.w.tip(BRANCH); await c.w.reread(NEW);
    assert.deepEqual({ first, same, line, went, still, once, moved: c.w.tip(BRANCH) === moved }, { first: [false, 1, 0], same: [false, 1, 0], line: [false, 1, 0], went: [true, 0, 1], still: [false, 1, 1], once: [false, 1, 1], moved: true });

    // The 25 refusals of 12-23 as the ledger of HQ kept them (a copy, servers renamed): two in a round, each once.
    const l = JSON.parse(readFileSync(join(import.meta.dir, 'refused-repairs-1223.json'), 'utf8')) as Ledger, rounds: string[][] = [];
    for (let n = 0; n < 40; n++) { const now = askRefusedShipsAgain(l, NEW, '51103|green'); rounds.push(now); for (const id of now) { l.goals[id]!.status = 'verified'; l.goals[id]!.toldTest = 'the ship node judged it'; delete l.goals[id]!.ship; } }
    const all = rounds.flat(), prs = all.map(x => Number(x.split('-').at(-1))).sort();
    assert.ok(rounds.every(x => x.length <= 2) && new Set(all).size === all.length, JSON.stringify(rounds));
    assert.deepEqual([[51152, 50744, 52029, 51259, 51565, 51301, 50930, 51270, 51271, 52106, 49282, 50749].filter(x => !prs.includes(x)), [51103, 52156, 51075, 52623, 52425, 52773, 53198].filter(x => prs.includes(x))], [[], []], 'in line, being checked, finished or in work: not asked');
    return went;
  }),
  scene('GOES-ON', 'A repair that dropped a test line is handed on once with its commit and the name of the line, and the second time a heavier body takes it', async root => {
    const TEST = 'src/both.test.ts', policy = loadSpotCheckpointPolicy(spotCheckpointPolicyPath(join(import.meta.dir, '../../../..')));
    const refused = async (name: string, on: boolean) => {
      const w = await world(join(root, name), { 42: { branch: BRANCH } }), seeded: CheckpointRow[] = [];
      Object.assign(w.d().ports, { seedResume: (_h: string, ck: CheckpointRow) => { seeded.push(ck); return { ok: true, ref: 'sim' }; } });
      const at = () => ({ ...w.d(), checkpoint: on ? policy : undefined }), launched = () => { const n = w.launches.length; nodePlace(at()); return w.launches.slice(n); };
      const lose = async (x: ReturnType<typeof launched>[number]) => { w.answer(x, f => { repair(f); writeFileSync(join(f, TEST), ''); git(f, ['commit', '-qam', 'repair']); }); nodeHarvest(at()); await nodeShipRound(at()); };
      return { w, seeded, at, launched, lose, before: w.tip(BRANCH) };
    };
    const a = await refused('a', true), [x] = a.launched(); await a.lose(x!);
    const actualRefusedHead = git(join(root, 'a/stray'), ['rev-parse', 'HEAD']).trim();
    const first = a.w.row(), tip = first.toldTest!, told = [a.w.tip(BRANCH) === a.before, first.status, first.attempts, first.isolationLevel, first.goesOn];
    assert.deepEqual(told, [true, 'verified', 0, undefined, true], JSON.stringify(first).slice(0, 900));
    // An older copy of the same work that the server still has does not take the place of the finished commit.
    const saved = readCheckpointState(a.at()); checkpointPass({ ledger: { goals: { [first.id]: { ...first, host: 'worker-1' } }, batches: { B: { host: 'worker-1', state: 'placed', executionPath: 'subagent', goals: [first.id], at: first.at } } } as never, state: saved, policy: policy!.hq, now: new Date('2026-12-26T00:00:00Z'),
      ports: { goingAway: () => true, fetchCheckpoints: () => ({ ok: true, refs: [{ goal: first.id, head: 'a'.repeat(40), base: null, reason: 'interval' }] }) } });
    assert.equal(saved.goals[first.id]?.head, tip);
    // The next light body gets the commit and hears the line.
    const [y] = a.launched(), text = y?.goals[0]?.goal ?? '';
    assert.deepEqual(a.seeded.map(c => c.head), [actualRefusedHead], `continuation expected actual refused commit ${actualRefusedHead}, observed ${JSON.stringify(a.seeded.map(c => c.head))}`);
    assert.deepEqual([y?.kind, a.seeded.map(c => c.head), text.includes(tip), text.includes(`what a test asks: ${TEST}`) || text.includes(`a test that is gone: ${TEST}`)], ['subagent', [tip], true, true], text.slice(0, 1200) + a.w.log().slice(-900));
    git(join(root, 'a/host'), ['worktree', 'remove', '--force', join(root, 'a/stray')]); await a.lose(y!);
    assert.deepEqual([a.w.row().isolationLevel, a.w.row().attempts, a.w.tip(BRANCH) === a.before], ['L3', 1, true], a.w.log().slice(-900));
    // The 43 of 12-25: refused by a build that told nobody, and asked again since. They are asked once more, and then told.
    const b = await refused('b', false), [z] = b.launched(); await b.lose(z!);
    const path = join(b.w.d().dir, 'ledger.json'), l = JSON.parse(readFileSync(path, 'utf8')) as Ledger, old = l.goals[b.w.row().id]!; old.askedAgain = repairPin(old.summary!, false)!.tip; delete old.toldTest; writeFileSync(path, JSON.stringify(l));
    assert.deepEqual([askRefusedShipsAgain(l, '2026-12-24T00:00:00.000Z', ''), old.status], [[old.id], 'ship']); writeFileSync(path, JSON.stringify(l)); await nodeShipRound({ ...b.at(), checkpoint: policy });
    assert.deepEqual([b.w.row().goesOn, b.w.row().attempts, askRefusedShipsAgain(readLedger(b.at()), '2026-12-27T00:00:00.000Z', '')], [true, 0, []], b.w.log().slice(-900));
    return told;
  }),
  scene('RECEIPT', 'The goal carries what the failed gate said: the names that fail here and not on main, and how the log ends, without secrets and not without end', async root => {
    const seat = join(root, 'seat'), log = `noise\n`.repeat(4000) + `(fail) old > red on main [1.00ms]\nerror: expected 3, got 2\n(fail) list > counts the rows [2.00ms]\ntoken ${KEY}\n`;
    archive(seat, 51570, HEAD, { 'receipt.json': receipt('FOCUSED_NEW_FAILURE', [{ name: 'fetch-head', exit: 0 }, { name: 'focused', exit: 1 }, { name: 'baseline-focused', exit: 1 }]), 'focused.raw': log, 'baseline-focused.raw': '(fail) old > red on main [1.00ms]\n' });
    const text = told(root, seat), part = text.slice(text.indexOf('What the failed gate'), text.indexOf('## CONTRACT'));
    assert.ok(part.includes('- list > counts the rows') && !part.includes('- old > red on main') && part.includes('error: expected 3, got 2'), part.slice(0, 900));
    assert.ok(!text.includes(KEY) && part.length < 13_000 && text.trimEnd().endsWith('c'), `${part.length}`);
    // Another head has another receipt, and a goal whose receipt is nowhere is told not to look for it.
    const none = told(root, seat, goal.replaceAll(HEAD, 'cd34'.repeat(10)));
    assert.ok(none.includes('is not at HQ and not on this server') && !none.includes('counts the rows'), none);
    return part.length;
  }),
  scene('HOST', "A gate whose own server failed is asked again on another server, and no repair goal is made of it", async root => {
    const dir = join(root, 'fleet-conductor'), now = new Date('2026-12-23T00:01:00Z'), at = now.toISOString(), path = '/worker/receipt.json'; mkdirSync(dir, { recursive: true });
    const red: Record<number, string> = { 51570: receipt('fetch-head_RED', [{ name: 'fetch-main', exit: 0 }, { name: 'fetch-head', exit: 128 }]), 51332: receipt('FileNotFoundError', []).replace('51570', '51332'), 51077: receipt('diff-check_RED', [{ name: 'fetch-head', exit: 0 }, { name: 'diff-check', exit: 2 }]).replace('51570', '51077') };
    writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals: {}, batches: {}, pregates: Object.fromEntries(Object.keys(red).map(pr => [pr, { pr: Number(pr), head: HEAD, state: 'running', cell: null, world: null, version: '0.4.14', host: 'gate-a', tried: ['gate-a'], requeues: 0, at, startedAt: at }])) }));
    const d = { dir, now, runId: 'sim', policy: loadFleetConductorPolicy(), ports: { hosts: () => ['gate-a'], boards: () => ['0.4.14'], boardList: () => [], mail: () => true, addPregateRepair: () => undefined,
      pregatePoll: (pr: number) => ({ rc: 1, lastLine: JSON.stringify({ status: 'RED', head: HEAD, receipt: path, receiptSha256: createHash('sha256').update(red[pr]!).digest('hex') }) }), pregateRedEvidence: (pr: number) => ({ receipt: red[pr]!, focused: '' }),
      pregateStart: () => ({ ok: true, detail: 'started' }), prView: () => ({ state: 'OPEN', isDraft: true, head: HEAD, branch: 'fleet/x' }) } as unknown as ConductorPorts } as ConductorDeps;
    nodePregate(d);
    const l = readLedger(d), seen = Object.fromEntries(Object.keys(red).map(pr => [pr, [l.pregates[pr]!.state, l.pregates[pr]!.requeues, !!l.goals[`LAND-REPAIR-${pr}`]]]));
    assert.deepEqual(seen, { 51077: ['red', 0, true], 51332: ['queued', 1, false], 51570: ['queued', 1, false] });
    // One that waits as a repair goal already says so to its body.
    archive(join(root, 'seat'), 51570, HEAD, { 'receipt.json': red[51570]! });
    assert.match(told(root, join(root, 'seat')), /the gate's own server failed \(fetch-head_RED/u);
    return seen;
  }),
];
