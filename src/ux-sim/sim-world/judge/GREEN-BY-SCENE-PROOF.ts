import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { gitAt, SMART_MERGE_IDENTITY } from '../../../git-fs/smart-run.js';
import { runTick, type ButlerPorts, type ButlerView } from '../../../judge-butler/body.js';
import type { CellIn, PrFacts } from '../../../judge-butler/done-when.js';
import { fileMemory } from '../../../judge-butler/memory.js';
import { contractHash, openHoles, proofsFile, readProofRecords, type CellProof, type GoneFindings, type RowReading, type SceneResult } from '../../../kit/cell-proof/index.js';
import { recordCellProofs, type DoorAnswer, type ProofIn, type ReadingIn } from '../../../kit/cell-proof/door.js';
import { sensitivityPromiseHash } from '../../../kit/cell-proof/sensitivity-reading.js';
import { verifyCell } from '../../../kit/cell-proof/read.js';
import { openFindingsAt } from '../../../kit/requirement-judge/contract-review.js';
import { decideReady, decisionFlow } from '../../../kit/judge-queue/flow.js';
import { subscribe } from '../../../kit/judge-queue/events.js';
import { refuseCopiedRowsAt } from '../../../kit/goal-contract/copied-rows.js';
import type { GoalContract } from '../../../kit/goal-contract/index.js';
import { withPolicies } from '../../../loop-agent/policy-context.js';
import { gitSceneSourceAt } from '../../../kit/requirement-judge/sim-evidence-scenes.js';
import type { SimSummaryIn } from '../../../kit/requirement-judge/sim-evidence.js';
import type { SimWorldScenario } from '../types.js';
import { quotingReader } from './SCENE-READ-WHERE-IT-STANDS.js';

const ID = 'GREEN-BY-SCENE-PROOF', SCENE = 'SETTLED-FORMULA-ONE', REF = `supervisors/${SCENE}`;
export const KEEPER = 'src/kit/keeper.ts';
const keeper = (kept: string, other = 'one'): string => `export function keep(all) {\n${kept}}\nexport function other() {\n  return '${other} other way';\n}\n`;
const KEPT = '  const evidence = all.map(one => one.evidence);\n  return evidence;\n', HELPER = 'src/ux-sim/sim-world/supervisors/settled-helper.ts', SHARED = 'src/ux-sim/sim-world/world-registry.ts';
const PRODUCT = 'src/kit/approval.ts', SOURCE = 'src/ux-sim/sim-world/supervisors/settled-formula-one.ts', PACK = 'src/ux-sim/worlds/packs/supervisors/settled-formula-one.yaml';
const now = '2026-12-25T06:00:00.000Z', PR = 101, SECOND = 102;
const proof = { kind: 'sim', ref: REF, status: 'exists' } as const;
const promise = (claim: string): GoalContract => ({ contract: 'goal-contract@1', sim: { device: 'supervisors', status: 'exists' },
  core: [{ id: 'C1', claim, security4: 'none', proof }], edges: [{ id: 'E1', case: 'A missing item stops the approval', expect: 'pinned', proof }],
  universe: [{ id: 'U1', universe: 'test', event: 'An approval arrives at the shipped entry', proof }] });

interface Case { title?: string; claim?: string; proof?: Partial<ProofIn>; readers?: RowReading[][]; sameConversation?: boolean; /** the row (or `goal`) that another conversation calls critical too */ alsoCritical?: string; registerFails?: boolean; /** the follow-up goes through the board's own door, on a board of this scene */ realBoard?: boolean; followUpLost?: boolean; laterClaim?: string; at?: string; forge?: boolean; goal?: 'detail' | 'less' | null;
  /** findings that alone keep the review open: of the earlier landing · of the last one · what the store says of them */
  earlier?: readonly string[]; last?: readonly string[]; gone?: readonly GoneFindings[]; held?: boolean; reviewOpen?: boolean; finding?: boolean; second?: boolean; twice?: boolean; then?: Partial<ProofIn>; person?: boolean; done?: string; /** no judge round runs: the resident listener hears the store */ heard?: boolean; onlyProof?: boolean; /** a standing rule of the contract */ stop?: string; /** what the contract holds instead of its edge row */ instead?: Partial<GoalContract>; /** the readers were told that no run was red */ asked?: ReadingIn['asked'];
  /** the reading is made by the product's own reader: this answers each of its questions */ says?: (question: string) => string;
  /** the hour of the round · what the store holds before it · further rounds on the same cell */ now?: string; prepare?: (root: string) => void; failSign?: boolean; version?: string; observe?: (root: string, round: number) => void; later?: readonly { now: string; version?: string; then?: Partial<ProofIn> }[] }
/** A receipt of the pull request stands behind the cell, and the reader of its lines sees none of the rows. */
interface Case { rowsUnseen?: boolean }
interface Seen { rounds: string[]; posts: string[]; status: string; signed: number; asked: number; boardReads: number; evidence?: string; added: string[]; gaps: string[]; stored: string[]; /** what `eln release checklist holes` says */ holes: string[]; why: string[]; errors: string[]; /** what the first round says of the list of uncalled files */ reach?: string }
interface Kit { example(name: string, o?: Case): Promise<Seen>; green(name: string, o?: Case): Promise<Seen>; yellow(name: string, why: RegExp, o: Case): Promise<Seen>; want(label: string, yes: boolean, seen: unknown): void;
  rows(hole?: Partial<Record<string, RowReading['hole']>>, unseen?: string): RowReading[]; ran(green: boolean, line?: string): SceneResult; at: { /** main before the landing */ before: string; sceneMoved: string; productMoved: string; elsewhere: string; main: string; landing: string; /** the clock of the commits · what moved after the proof beside a landing inside a function */ born: number; otherFunction: string; sameFunction: string; textGone: string; helper: string; /** only a type and a comment came · it no longer compiles */ helperTypes: string; helperBroken: string; shared: string; noFunction: string } }
/** No proof is stored: the cell has only the receipt of its pull request, and every row is seen · what a repair was opened for is in `repairs`. */
interface Case { onlyReceipt?: boolean; repairs?: string[]; sensitivity?: 'yes' | 'doubt' | 'same' | 'unread' | 'changed'; unreadFiles?: boolean; payment?: boolean }
/** Other cells of the same board, by the words of their rows · follow-ups the judge itself asked for are in `added`. */
interface Case { neighbours?: readonly Partial<Record<'claim' | 'edge' | 'event', string>>[] }
/** The findings the reviewer called an edge, the others are core; both stand in a saved review of the landed head · what is sent to the door about them. */
interface Case { marked?: readonly string[]; edge?: (cell: string) => readonly unknown[] }
/** A person reads the proof at this hour. */
interface Case { personAt?: string }
/** The board's own door in its own process and folder: what headquarters calls to make a cell, with all its checks. */
export function ontoRealBoard(dir: string, input: unknown): void {
  const src = resolve(import.meta.dir, '../../..'); mkdirSync(dir, { recursive: true });
  const r = Bun.spawnSync([process.execPath, '-e', `const { setElanousConfigDir } = await import(${JSON.stringify(join(src, 'elanous-config-dir.ts'))}); setElanousConfigDir(${JSON.stringify(dir)});
const { addItem, listChecklist } = await import(${JSON.stringify(join(src, 'release-loop/checklist.ts'))}); const input = JSON.parse(process.argv.at(-1));
try { addItem('9.9.9', { ...input, origin: { by: 'generator', generator: 'green-verify', purpose: 'work' } }); if (!listChecklist('9.9.9').items.some(c => c.id === input.id)) throw new Error('the board does not hold it'); } catch (e) { console.log('REFUSED ' + e.message); process.exit(3); }`, '--', JSON.stringify(input)], { env: process.env });
  if (r.exitCode !== 0) throw new Error(r.stdout.toString().split('REFUSED ')[1]?.trim() ?? `the board did not answer: ${r.stderr.toString().slice(-300)}`); // not-policy: length of one cause
}
export const withSceneProofs = (cases: (kit: Kit) => Promise<void>): SimWorldScenario['run'] => async ctx => {
  const root = mkdtempSync(join(ctx.universeRoot, 'scene-proof-')), repo = join(root, 'repo'); mkdirSync(repo, { recursive: true });
  const git = (...args: string[]): string => { const r = gitAt(repo)([...SMART_MERGE_IDENTITY, ...args]); if (r.status !== 0) throw new Error(r.stderr); return r.stdout.trim(); };
  const put = (path: string, text: string): void => { mkdirSync(dirname(join(repo, path)), { recursive: true }); writeFileSync(join(repo, path), text); };
  const commit = (subject: string): string => { git('add', '.'); git('commit', '-qm', subject); return git('rev-parse', 'HEAD'); };
  git('init', '-q');
  put(PACK, `schema: 1\nworld: supervisors\nscenarios:\n  - id: ${SCENE}\n    module: ${SOURCE}\n`);
  put(HELPER, 'export const helper = 1;\n'); put(SHARED, 'export const worlds = 1;\n'); put(KEEPER, keeper('  return [];\n'));
  put(PRODUCT, 'export const approval = false;\n'); put('src/kit/other.ts', 'export const other = 1;\n');
  put('src/kit/entry.ts', "export { approval } from './approval.js';\n"); put('src/kit/early.ts', 'export const early = 1;\n'); commit('An earlier landing (#102)');
  put('src/kit/next.ts', 'export const next = 1;\n'); const parent = commit('before');
  put(KEEPER, keeper(KEPT)); put(PRODUCT, 'export const approval = true;\n'); put(SOURCE, "import './settled-helper.js';\nimport '../world-registry.js';\nimport { approval } from '../../../kit/approval.js';\nif (!approval) throw new Error('C1 the approval keeps the evidence');\n");
  const landing = commit('The approval keeps its evidence (#101)');
  put('src/kit/payment.ts', 'export const payment = true;\n'); const paymentLanding = commit('Payment change (#104)');
  put('src/kit/other.ts', 'export const other = 1;\nexport const repaired = true;\n// before: export const other = 1;\n'); commit('A later landing repairs it (#103)');
  put('README.txt', 'later\n'); const main = commit('later main'); git('update-ref', 'refs/remotes/origin/main', main);
  put(SOURCE, `${readFileSync(join(repo, SOURCE), 'utf8')}export const changed = true;\n`); const sceneMoved = commit('the scene changes');
  git('checkout', '-q', main); put(PRODUCT, 'export const approval = 1 > 0;\n'); const productMoved = commit('the product changes');
  git('checkout', '-q', main); put('src/kit/other.ts', 'export const other = 2;\n'); const elsewhere = commit('another file changes');
  const after = (subject: string, path: string, text: string): string => { git('checkout', '-q', main); put(path, text); return commit(subject); };
  const otherFunction = after('another function changes', KEEPER, keeper(KEPT, 'a new')), sameFunction = after('the same function changes', KEEPER, keeper(`  if (!all) return [];\n${KEPT}`)),
    textGone = after('the text of the landing goes', KEEPER, keeper('  return all.map(one => one.evidence);\n')), helper = after('a helper of the scene changes', HELPER, 'export const helper = 2;\n'), helperTypes = after('a field that nobody must give', HELPER, '/** what a scene may need, a type-check place among it */\nexport interface Needs { readonly needs?: readonly string[] }\nexport const helper = 1;\n'), helperBroken = after('a helper that does not compile', HELPER, 'export const helper = 1;\nexport interface {\n'), noFunction = after('a line beside the landing', PRODUCT, 'export const approval = true;\nexport const beside = 1;\n'), shared = after('another scene is added', SHARED, 'export const worlds = 2;\n');
  const born = Number(git('show', '-s', '--format=%ct', main)) * 1000;

  const failures: string[] = [];
  const want = (label: string, yes: boolean, seen: unknown): void => { if (!yes) failures.push(`${label}: expected true, observed ${JSON.stringify(seen)}`); };
  const ran = (green: boolean, line = ''): SceneResult => ({ scene: REF, green, crash: false, line, seconds: 1 });
  const rows = (hole: Partial<Record<string, RowReading['hole']>> = {}, unseen = ''): RowReading[] => ['C1', 'E1', 'U1'].map(row => ({ row, seen: row !== unseen, line: 'if (!approval) throw', hole: hole[row] ?? 'none', text: hole[row] ? `${row} is not checked when two approvals arrive` : '' }));

  const example = async (name: string, o: Case = {}): Promise<Seen> => {
    let clock = o.now ?? now;
    const posts: string[] = [], rounds: string[] = [];
    const state = join(root, name), id = `CELL-${name.toUpperCase()}`, memory = fileMemory(state), contract: GoalContract = { ...promise(o.claim ?? 'The approval keeps the evidence'), ...(o.stop ? { stop: [o.stop] } : {}), ...(o.instead ? { edges: [], ...o.instead } : {}) }, hash = contractHash(contract);
    const board = new Set<string>(), added: string[] = [], gaps: string[] = [], errors: string[] = [];
    const door = (lines: unknown[]): DoorAnswer[] => recordCellProofs(lines, { repo, root: state, now: () => new Date(clock), cell: which => which === id ? { id, contract, doneCriterion: o.done, title: o.title ?? id, evidence: o.second ? `#${PR} #${SECOND}` : `#${PR}` } : undefined, openFindings: (pr, head) => openFindingsAt(state, pr, head),
      register: input => { if (o.registerFails) return; if (o.realBoard) ontoRealBoard(join(state, 'config'), input); added.push(input.id); gaps.push(input.body ?? ''); board.add(input.id); }, onBoard: which => board.has(which) });
    const measured: ProofIn = { v: 1, kind: 'proof', cell: id, version: o.version ?? '9.9.9', contractHash: hash, pr: PR, commit: landing, parent, main, scenes: [REF], reverted: [PRODUCT], kept: [],
      with: [ran(true)], without: [ran(false, 'C1 the approval keeps the evidence')], onmain: [ran(true)], outcome: 'proved', cause: '', seconds: 3, ...o.proof };
    const read: ReadingIn = { kind: 'reading', cell: id, contractHash: hash, proofCommit: landing, ...(o.asked ? { asked: o.asked } : {}), readers: (o.readers ?? [rows(), rows()]).map((r, i) => ({ brain: 'reader', conversation: o.sameConversation ? 'one' : `talk-${i}`, rows: r, ...(o.alsoCritical ? { checked: { brain: 'reader', conversation: 'second-word', points: [{ row: o.alsoCritical, critical: true, line: '', text: 'nothing looks at it' }] } } : {}), ...(o.goal === null ? {} : { goal: { covers: i === 0 ? 'whole' as const : o.goal ?? 'whole' as const, text: o.goal && i ? 'the goal asks for three approvals, the promise speaks of one' : '' } }) })) };
    o.prepare?.(state);
    const lines = o.onlyProof || o.says ? [measured] : [measured, read], stored = o.heard || o.onlyReceipt ? [] : door(lines);
    if (o.says) {
      let turn = 0; const kept = readProofRecords(state).find((r): r is CellProof => r.kind === 'proof');
      try { stored.push(...door([await verifyCell(repo, { id, contract, doneCriterion: o.done }, kept!, async question => ({ text: o.says!(question), brain: 'reader', conversation: `turn-${++turn}` }))])); }
      catch (e) { errors.push(e instanceof Error ? e.message : String(e)); }
    }
    if (o.sensitivity) {
      const boardCell = { id, title: o.title ?? id, doneCriterion: o.done };
      const reader = { brain: 'reader-a', conversation: 'talk-a', verdict: 'not-sensitive', commit: landing, file: KEEPER, line: '  const evidence = all.map(one => one.evidence);' };
      stored.push(...door([{ v: 1, kind: 'sensitivity-reading', cell: id, contractHash: hash, promiseHash: sensitivityPromiseHash(boardCell, contract), landings: o.payment ? [landing, paymentLanding] : [landing], readers: [reader, { ...reader, brain: 'reader-b', conversation: o.sensitivity === 'same' ? 'talk-a' : 'talk-b', verdict: o.sensitivity === 'doubt' ? 'cannot-say' : 'not-sensitive' }] }]));
      if (o.sensitivity === 'unread') writeFileSync(proofsFile(state), readFileSync(proofsFile(state), 'utf8') + '{broken\n');
    }
    if (o.gone) stored.push(...door([...o.gone]));
    if (o.edge) {
      mkdirSync(join(state, 'review-results'), { recursive: true });
      for (const [pr, texts] of [[PR, o.last], [SECOND, o.earlier]] as const) if (texts) {
        const findings = texts.map(text => ({ text, class: o.marked?.includes(text) ? 'edge' : 'core' })), must = findings.filter(f => f.class === 'core').map(f => f.text);
        writeFileSync(join(state, 'review-results', `pr-${pr}-${landing.slice(0, 12)}.json`), JSON.stringify({ pr, reviewed: true, headCommit: landing, at: now, verdict: must.length ? 'fail' : 'warn', mustFix: must, securityFindings: [], findings }));
      }
      stored.push(...door([...o.edge(id)]));
    }
    if (o.twice) stored.push(...door([measured, read]));
    if (o.then) stored.push(...door([{ ...measured, ...o.then }]));
    if (o.followUpLost) board.clear();
    if (o.forge) { const file = join(state, 'undo-records', 'cell-proofs.jsonl'); writeFileSync(file, readFileSync(file, 'utf8').replace('"hole":"critical"', '"hole":"none"')); }
    let cell: CellIn = { id, title: o.title ?? id, ...(o.done ? { doneCriterion: o.done } : {}), status: 'yellow', contract: o.laterClaim ? promise(o.laterClaim) : contract, evidence: `${o.second ? `#${PR} #${SECOND}` : `#${PR}`}${o.onlyReceipt ? `\nE4 test 층 — runId ${id} · 칸 ${id} · 명령: bun test src/kit/requirement-judge/contract-review.test.ts · rc 0` : ''}` };
    const others = (o.neighbours ?? []).map((n, i): CellIn => { const base = promise(n.claim ?? `Neighbour ${i} keeps its own promise`); return { id: `NEIGHBOUR-${i}`, title: `NEIGHBOUR-${i}`, status: 'yellow', evidence: '',
      contract: { ...base, edges: [{ ...base.edges[0]!, case: n.edge ?? `Neighbour ${i} has an edge` }], universe: [{ ...base.universe![0]!, event: n.event ?? `Neighbour ${i} gets an event` }] } }; });
    // No receipt of the pull request bundle stands behind any of these cells.
    const fact = (pr: number): PrFacts => ({ pr, merged: true, landedHead: o.payment && pr === SECOND ? paymentLanding : landing, ...(o.unreadFiles ? { landingFilesUnread: true } : {}), files: o.payment && pr === SECOND ? ['src/kit/payment.ts'] : [PRODUCT, ...(o.onlyReceipt ? ['src/kit/requirement-judge/contract-evidence.ts'] : [])], securityFindings: o.finding ? ['a secret is printed'] : [], receipt: o.rowsUnseen || o.onlyReceipt ? { head: landing, dir: `PREGATE-GREEN/${pr}-${landing.slice(0, 12)}-simhost`, focusedFiles: 1, focused: { pass: 1, fail: 0 }, focusedExit: 0, focusedList: [PRODUCT], grade: 'L2' } : null,
      binding: { declared: [id], title: [], branch: [], pipeline: [], selfDeclared: true, evidence: [] }, reviewCoreClear: !o.reviewOpen && !(pr === PR ? o.last : o.earlier), ...((pr === PR ? o.last : o.earlier) ? { reviewOpenCore: pr === PR ? o.last : o.earlier } : {}), securityClear: !o.finding } as unknown as PrFacts);
    const facts = new Map<number, PrFacts>([[PR, fact(PR)], ...(o.second ? [[SECOND, fact(SECOND)] as const] : [])]);
    let asked = 0, signed = 0, boardReads = 0;
    const receipts = [1, 2, 3, 4, 5].map(seed => ({ runId: `${PR}-${landing.slice(0, 12)}-s${seed}-${SCENE}`, summary: { scenarios: ['legacy', 'graph'].map(engine => ({ world: 'supervisors', scenario: SCENE, engine, seed, expected: 'green', actual: 'pass', verdict: 'pass', diffFirstLine: null, observedReason: null, dir: 'd', wallMs: 1 })) } }) as unknown as SimSummaryIn);
    const holds = o.held ? [{ id: 'H-1', owner: 'OP', createdBy: 'OP', createdAt: now, cells: [id], reason: 'wait', stops: 'signature', unlock: 'OP', expiresAt: '2026-12-26T06:00:00.000Z', state: 'active', narrowed: 0 }] : [];
    const ports = { memory, cellReviewContext: { stateRoot: state, repo, main: o.at ?? main, undoRoot: () => state }, merged: new Set(facts.keys()), freshFacts: () => facts,
      ...(o.failSign ? { statusOn: () => undefined } : {}),
      readCell: (which: string) => which === id ? cell : (boardReads++, board.has(which)) ? { id: which, status: 'yellow' } : null,
      sign: (_which: string, evidence: string, _expected: unknown, _by: unknown, write: (save: () => void) => void, read?: boolean) => { refuseCopiedRowsAt(id, [cell, ...others], read); if (o.failSign && clock === (o.now ?? now)) throw new Error('synthetic board write failure'); write(() => { signed++; cell = { ...cell, status: 'green', evidence, updatedBy: 'JUDGE-BUTLER' } as CellIn; }); },
      setBack: (_which: string, line: string) => { cell = { ...cell, status: 'yellow', evidence: `${cell.evidence}\n${line}` }; },
      ensureFollowUp: (input: { id: string; body?: string }) => { if (board.has(input.id)) return; board.add(input.id); added.push(input.id); gaps.push(input.body ?? ''); },
      expireHolds: () => [], post: (_key: string, _to: string, body: string) => { posts.push(body); return posts.length; }, answerHand: () => null, escalateHand: () => null, simSummaries: () => [], prSimSummaries: () => [], simSourceAt: () => null, doorHoldMs: 0,
      proofReadByPerson: () => o.personAt ? clock >= o.personAt : !!o.person, judgeCriterion: async () => { asked++; throw new Error('no reader is needed'); },
      ...(o.repairs ? { openMainRed: (red: { scene: string }) => { o.repairs!.push(red.scene); return `MAIN-RED-${red.scene}`; } } : {}),
      ...(o.rowsUnseen || o.onlyReceipt ? { simSummaries: () => receipts, simSourceAt: gitSceneSourceAt(repo), judgeCriterion: async (input: Parameters<typeof quotingReader>[0]) => { asked++; const read = await quotingReader(input); return read.trusted && !o.onlyReceipt ? { ...read, requirements: read.requirements.map(q => ({ ...q, fulfilled: false })) } : read; } } : {}) } as unknown as ButlerPorts;
    const view = { now: new Date(clock), version: o.version ?? '9.9.9', cells: [cell, ...others], prFacts: facts, holds, blocks: [], hands: [] } as unknown as ButlerView;
    let answer: { signRefused: readonly { why: string }[]; notSigned: readonly { why: string }[] } | null = null;
    if (o.heard) {
      mkdirSync(state, { recursive: true });
      const heard: string[] = [];
      const flow = decisionFlow(event => event.cell ? [event.cell] : [], request => { heard.push(request.cell); return withPolicies({ refusal_cache_max_age_min: 60 }, () => decideReady(request, view, ports)).then(said => { answer = said ?? answer; return said; }); }, e => errors.push(String(e)));
      const stop = subscribe({ root: state, green: state, snapshot: join(state, 'snapshot'), interval: 20, proofs: proofsFile(state), heads: () => null, job: () => null }, flow.push, e => errors.push(String(e)));
      try { stored.push(...door(lines)); for (let i = 0; i < 100 && !heard.length && !o.onlyProof; i++) await new Promise(done => setTimeout(done, 20)); if (o.onlyProof) await new Promise(done => setTimeout(done, 200)); await flow.idle(); } finally { stop(); }
    }
    const first = o.heard ? answer ?? { signRefused: [], notSigned: [] } : await withPolicies({ refusal_cache_max_age_min: 60 }, () => runTick(view, ports));
    if (o.twice) await withPolicies({ refusal_cache_max_age_min: 60 }, () => runTick({ ...view, cells: [cell] }, ports));
    rounds.push(cell.status); o.observe?.(state, 0);
    let version = view.version;
    for (const step of o.later ?? []) {
      clock = step.now; version = step.version ?? version;
      if (step.then?.main) git('update-ref', 'refs/remotes/origin/main', step.then.main);
      if (step.then) stored.push(...door([{ ...measured, ...step.then }]));
      await withPolicies({ refusal_cache_max_age_min: 60 }, () => runTick({ ...view, version, now: new Date(clock), cells: [cell] }, ports));
      rounds.push(cell.status); o.observe?.(state, rounds.length - 1);
    }
    const seen: Seen = { rounds, posts, boardReads, gaps, errors, status: cell.status, evidence: cell.evidence, asked, signed, added, stored: stored.map(s => s.stored ? s.outcome : s.why), holes: openHoles(readProofRecords(state)).flatMap(r => r.holes.map(h => `${h.row}: ${h.text}`)), why: [...first.signRefused, ...first.notSigned].map(r => r.why), reach: (first as { reach?: string }).reach };
    ctx.recorder.event('scene-proof', { name, ...seen });
    return seen;
  };
  const green = async (name: string, o: Case = {}) => { const r = await example(name, o); want(`${name} is signed`, r.status === 'green' && r.signed === 1 && r.asked === 0, r); return r; };
  const yellow = async (name: string, why: RegExp, o: Case) => { const r = await example(name, o); want(`${name} is not signed and says why`, r.status === 'yellow' && r.signed === 0 && [...r.why, ...r.stored].some(w => why.test(w)), r); return r; };

  await cases({ example, green, yellow, want, rows, ran, at: { before: parent, sceneMoved, productMoved, elsewhere, main, landing, born, otherFunction, sameFunction, textGone, helper, helperTypes, helperBroken, shared, noFunction } });
  return failures.length ? { ok: false, diff: failures.join('\u2028') } : { ok: true };
};

const run = withSceneProofs(async ({ example, green, yellow, want, rows, ran, at: { sceneMoved, productMoved, elsewhere } }) => {
  await green('complete');
  await green('elsewhere', { at: elsewhere });
  await green('two-landings', { second: true });
  const gap = await green('edge-gap', { readers: [rows({ E1: 'edge' }), rows()] });
  want('the gap stands at the cell and is named in the signature, and no cell is made of it', !gap.added.length && gap.holes.length === 1 && !!gap.evidence?.includes('1 open edge(s)'), gap);
  const twice = await green('twice', { readers: [rows({ E1: 'edge' }), rows({ E1: 'edge' })], twice: true });
  want('two readers with the same gap write it once', twice.holes.length === 1, twice);
  await yellow('one-critical', /critical gap/u, { readers: [rows(), rows({ C1: 'critical' })], alsoCritical: 'C1' });
  await yellow('core-not-seen', /critical gap/u, { readers: [rows({}, 'C1'), rows()], alsoCritical: 'C1' });
  await yellow('one-critical-alone', /a second word on a critical gap/u, { readers: [rows(), rows({ C1: 'critical' })] });
  const detail = await green('goal-detail', { goal: 'detail' });
  want('a further point of the goal stands at the cell', !detail.added.length && detail.holes.length === 1, detail);
  await yellow('smaller-than-its-goal', /the goal asks for three/u, { goal: 'less', alsoCritical: 'goal' });
  await yellow('goal-not-read', /two finished readings/u, { goal: null });
  await yellow('one-reading', /two finished readings/u, { readers: [rows()] });
  await yellow('one-conversation', /two finished readings/u, { sameConversation: true });
  await yellow('main-red', /red on main/u, { then: { outcome: 'main-red', onmain: [ran(false, 'C1 the approval keeps the evidence')] } });
  await yellow('stays-green', /stays green without the product change/u, { proof: { outcome: 'scene-does-not-measure', without: [ran(true)] }, instead: { repairs_red: 'the approval lost its evidence on 12-24' } });
  await yellow('broken-build', /do not show red/u, { proof: { without: [{ ...ran(false, 'SyntaxError'), crash: true }] } });
  await yellow('foreign-file', /not a product file of this landing/u, { proof: { reverted: ['src/kit/other.ts'] } });
  await yellow('foreign-landing', /not the landing of/u, { proof: { pr: SECOND } });
  await yellow('scene-moved', /the scene changed after the scene proof/u, { at: sceneMoved });
  await yellow('product-moved', /the product changed after the scene proof/u, { at: productMoved });
  await yellow('promise-moved', /the promise changed after the scene proof/u, { laterClaim: 'The approval keeps the evidence for a year' });
  await yellow('forged', /not read yet|critical gap/u, { readers: [rows(), rows({ C1: 'critical' })], alsoCritical: 'C1', forge: true });
  await yellow('review-open', /review_core/u, { reviewOpen: true });
  await yellow('customer', /waits for DIRECTOR's reading/u, { claim: 'The approval of a customer keeps the evidence' });
  await green('customer-read', { claim: 'The approval of a customer keeps the evidence', person: true });
  const finding = await example('finding', { finding: true }), held = await example('held', { held: true });
  want('a security finding still stops the signature', finding.status === 'yellow' && finding.signed === 0, finding);
  want('a hold still stops the signature', held.status === 'yellow' && held.signed === 0, held);
});

export const simWorldScenarios: readonly SimWorldScenario[] = [
  { id: ID, title: 'A cell is signed by one scene proof and two readings', run },
];
