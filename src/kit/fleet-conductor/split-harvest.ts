// SPLIT-CARRIED-TO-HQ — a body that splits its goal on a host with no way to the board hands the rows back, and HQ writes them.
//
// S: 12-22 five cloud hosts know no HQ (no federation file, no key: by design). 23 kept goals ended «needs a person · board rows not
//    written», their finished split thrown away with the folder.
// A: the rows travel in the goal's envelope. HQ writes them into the cell itself, as steps in their order (STEPS-IN-THE-FIRST-CELL below).
// 세 얼굴: 관측 = event split-registered / 판단 근거 = the rows and the board's answer / 수복과 인계 = a refused split → autopsy, reason kept.
import { cellContractOf, splitOf, type Candidate } from './index.js';
import type { GoalContract } from '../goal-contract/index.js';
import type { EdgeCell } from './core-edge-split.js';
import { sceneKey } from '../cell-busy/main-scenes.js';
import { SENSITIVE_TOPIC_RE } from '../../release-loop/fault-gone.js';

/** One sub-cell as its body would have written it on the board. */
export interface CarriedCell {
  readonly id: string; readonly title: string; readonly done: string; readonly source: string; readonly body: string;
  readonly predecessors: readonly string[]; readonly contract: unknown;
}

/** One condition that is still open: what must be true, and what its body said about it. */
export interface OpenPiece { readonly claim: string; readonly said?: string; readonly security4?: GoalContract['core'][number]['security4'];
  /** the edges and the events that the contract of a split piece names; they stand on its first condition */ readonly edges?: GoalContract['edges']; readonly universe?: NonNullable<GoalContract['universe']> }

/** STEPS-IN-THE-FIRST-CELL. S: what a body left open, and the pieces of a goal it split, were cells of their own. C (12-31): 870 of 9,400 open cells
 *  had such a name, and most were never signed. Q: how does the work go on without a cell for each piece?
 *  A: a piece is a step of the first cell. Its conditions are rows of that cell's contract, each with a scene of its own, so the judge asks for every one.
 *  The first cell's goal keeps the list, and the fleet sends one body for one step, when the step before is on main.
 *  세 얼굴: 관측 = events rest-registered · split-registered · step-goal · step-landed / 판단 근거 = the rows on the board and the landing of each step /
 *           수복과 인계 = a letter when the cell takes no rows, one question when the same thing stays open. */
export interface Step { readonly id: string; readonly title: string; readonly pieces: readonly OpenPiece[]; /** what a delivered body left open */ readonly open?: true
  readonly scenesOnly?: true; readonly split?: Candidate['split']; readonly after?: readonly string[]; /** its pull request on main · true = it ended without one */ readonly landed?: number | true }

const text = (v: unknown): v is string => typeof v === 'string' && v.trim() !== '';

/** The rows a goal's envelope carries, checked: every id is the parent's own child, and names this parent, its files and a complete
 *  contract. null = none carried · `{ error }` = not a split of this goal, nothing is written. */
export function carriedSplit(envelope: unknown, goal: { readonly id: string }, maxCells: number): readonly Step[] | { readonly error: string } | null {
  const rows = envelope && typeof envelope === 'object' ? (envelope as { split?: unknown }).split : undefined;
  if (!Array.isArray(rows) || rows.length === 0) return null;
  if (rows.length > maxCells) return { error: `${rows.length} cells, at most ${maxCells}` };
  const ids = new Set(rows.map(r => (r as CarriedCell | null)?.id));
  if (ids.size !== rows.length) return { error: 'two cells share an id' };
  const steps: Step[] = [];
  for (const row of rows as readonly CarriedCell[]) {
    if (!text(row?.id) || !row.id.startsWith(`${goal.id}-`) || !/^[\w.-]+$/u.test(row.id)) return { error: `${String(row?.id)} is not a child of ${goal.id}` };
    const split = splitOf(row);
    if (![row.title, row.done, row.body, row.source].every(text) || split?.parent !== goal.id) return { error: `${row.id} does not name its parent and files` };
    const contract = cellContractOf({ contract: row.contract as never });
    if (!contract) return { error: `${row.id} has no complete contract` };
    const predecessors = Array.isArray(row.predecessors) ? row.predecessors : [];
    if (!predecessors.every(p => ids.has(p) && p !== row.id)) return { error: `${row.id} waits for a cell outside this split` };
    steps.push({ id: row.id, title: row.title, pieces: contract.core.map((r, i) => ({ claim: r.claim, security4: r.security4, ...(i ? {} : { edges: contract.edges, universe: contract.universe ?? [] }) })), split, ...(predecessors.length ? { after: predecessors } : {}) });
  }
  // One body at a time, so a step stands behind every step it waits for.
  const order: Step[] = [];
  for (let left = steps; left.length;) {
    const free = left.filter(s => (s.after ?? []).every(p => order.some(o => o.id === p)));
    if (!free.length) return { error: 'the pieces wait for each other' };
    order.push(...free); left = left.filter(s => !free.includes(s));
  }
  return order;
}

/** Write the cells in the order given (a predecessor before the cell that names it). Stops at the first refusal. */
export function registerSplit(cells: readonly EdgeCell[], add: (cell: EdgeCell) => 'added' | 'exists' | false): { added: string[]; exists: string[]; refused: string | null } {
  const added: string[] = [], exists: string[] = [];
  for (const cell of cells) {
    let r: 'added' | 'exists' | false = false;
    try { r = add(cell); } catch { r = false; }
    if (!r) return { added, exists, refused: cell.id };
    (r === 'added' ? added : exists).push(cell.id);
  }
  return { added, exists, refused: null };
}

const REST = /(?:^|\s)REST: ([A-Z][A-Z0-9-]*) [—–-]+ (.+?)(?=\s+(?:REST: |MAIN_FAIL: |CHILD_RESULT |CAPSULE_SHIP )|\n|$)/gu;

/** The pieces a finished body left over, as it wrote them, or null. */
export const restLines = (summary: string): string | null =>
  [...summary.replaceAll('\\n', '\n').matchAll(REST)].map(([, name, done]) => `REST: ${name} — ${done!.trim()}`).join('\n') || null;

/** Only an exact, scene-only board edge/event is evidence of provenance; free-form REST text cannot authorize this scope. */
const asksForScene = (claim: string, parent: GoalContract): boolean =>
  /^(?:the checks of (?:the )?(?:named )?scene \S+ (?:stay|remain)(?: as they are)?|(?:a|the) case is sent through the shipped entry)[.!]?$/iu.test(claim)
  && (parent.edges.some(row => row.case === claim) || !!parent.universe?.some(row => row.event === claim));

/** A body that split its goal and delivered nothing names the pieces: `REST: <NAME> — <done-when>` lines before its last line (a reply on one line too).
 *  They are the steps of the goal, in the order it wrote them. */
export function restSteps(summary: string, goal: { readonly id: string; readonly contract: GoalContract | null }, maxCells: number): readonly Omit<Step, 'id'>[] | { readonly error: string } | null {
  const rows = [...summary.replaceAll('\\n', '\n').matchAll(REST)];
  if (!rows.length) return null;
  if (rows.length > maxCells) return { error: `${rows.length} remaining pieces, at most ${maxCells}` };
  if (!goal.contract) return { error: 'the goal has no contract to give its remaining pieces' };
  if (new Set(rows.map(([, name]) => name)).size !== rows.length) return { error: 'two remaining pieces share a name' };
  return rows.map(([, name, done]) => ({ title: `${name}: a step of ${goal.id}`, pieces: [{ claim: done!.trim() }], ...(asksForScene(done!.trim(), goal.contract!) ? { scenesOnly: true as const } : {}) }));
}

/** What a body left open after it delivered, as one step. */
export const openStep = (first: string, open: readonly OpenPiece[], contract: GoalContract): Omit<Step, 'id'> =>
  ({ title: `${first}: the open conditions, as one list`, pieces: open, open: true, ...(open.every(p => asksForScene(p.claim, contract)) ? { scenesOnly: true as const } : {}) });

// REST-ONCE. S: a finished body names what it left over, and that became a cell of its own. C: such a cell may leave pieces too, and «not measured»
//    was enough. 12-23~12-30: 137 cells with two or more REST in the name took 305 bodies; 35 of them brought a product line. HOST-ROLES-ONE-SOURCE
//    alone had 24 cells for one done-when. Q: how does the rest come to an end without anything being called done?
// A: the pieces go back to the first cell as ONE list, and one body gets it. What main proves already leaves the list with its scene. When that body leaves
//    something open again, no body is sent: a person or a captain is asked for the cause. Nothing about money, secrets or customers leaves the list.
// 세 얼굴: 관측 = events rest-on-main · rest-registered · rest-asks-why / 판단 근거 = the claims, the scene on main, the first cell /
//          수복과 인계 = one step, then one question; the first cell is not green before each of its rows is proven

/** The cell a remaining piece came from in the first place: the shortest beginning that is a cell. A cell may have REST in its own name
 *  (GH-SECOND-REST-BUCKET), so a beginning that nobody knows is none. */
export function firstCellOf(id: string, known: (id: string) => boolean): string {
  for (let at = id.indexOf('-REST-'); at > 0; at = id.indexOf('-REST-', at + 1)) if (known(id.slice(0, at))) return id.slice(0, at);
  return id;
}
export const openPieceId = (first: string): string => `${first}-REST-OPEN`;

const CONDITION = /^([A-Z]+\d+): (.+?) \((not-measured|not-done): (.*)\)$/su;
/** «C1: C1: x» is x: every round put its own number in front. */
const plain = (claim: string): string => claim.trim().replace(/^(?:[A-Z]+\d+: )+/u, '');

const sameWords = (a: string, b: string): boolean => a.replace(/\s+/gu, ' ').trim() === b.replace(/\s+/gu, ' ').trim();

/** The pieces of a rest, without those that main proves. A piece leaves the list only when the body did not call it undone, the very scene its
 *  contract asks for is green on main, and it is about nothing that a person must keep. Null = the text names no piece. */
export function openPieces(rest: string, contract: GoalContract | null, scenes: ReadonlyMap<string, string> | null): { readonly open: readonly OpenPiece[]; readonly onMain: readonly { readonly claim: string; readonly scene: string }[] } | null {
  const rows = [...rest.replaceAll('\\n', '\n').matchAll(REST)];
  if (!rows.length) return null;
  const open = new Map<string, OpenPiece>(), onMain: { claim: string; scene: string }[] = [];
  for (const [, , text] of rows) for (const part of text!.trim().split(/(?<=\)); (?=[A-Z]+\d+: )/u)) {
    const [, id, words, state, said] = CONDITION.exec(part) ?? [];
    const claim = plain(words ?? part), row = state === 'not-measured' ? contract?.core.find(c => c.id === id) : undefined, proof = row && sameWords(plain(row.claim), claim) ? row.proof : undefined;   // other words under the same number are another condition
    const scene = proof && 'ref' in proof && proof.kind === 'sim' && !SENSITIVE_TOPIC_RE.test(claim) ? scenes?.get(sceneKey(proof.ref)) : undefined;
    if (scene) onMain.push({ claim, scene });
    else open.set(claim, { claim, ...(state ? { said: `${state}: ${said}` } : {}) });
  }
  return { open: [...open.values()], onMain };
}

/** What the first cell says of its steps. The question is for a person or a captain: a body worked on what was open and left something open again. */
const oneLine = (s: string): string => s.replace(/\s+/gu, ' ').trim();
export const openNote = (goal: string, open: readonly OpenPiece[]): string => oneLine(`Open after ${goal}, for the next body: ${open.map(p => `${p.claim}${p.said ? ` (${p.said})` : ''}`).join(' · ')}`);
export const stepsNote = (goal: string, steps: readonly Omit<Step, 'id'>[]): string => [`Steps after ${goal}, one body for each, in this order:`, ...steps.map((s, i) => `${i + 1}. ${stepLine(s)}`)].join('\n');
export const whyNote = (goal: string, open: readonly OpenPiece[]): string => oneLine(`Question after ${goal}: why does the work leave the same thing open again? ${open.map(p => `${p.claim}${p.said ? ` (${p.said})` : ''}`).join(' · ')}`)
  + '. No body is sent until this is answered: the condition is written so that it can be proven, the missing work has a cell of its own with the cause, or the proof is on main. Then this line goes, and the next body starts.';
const stepLine = (s: Omit<Step, 'id'>): string => oneLine(`${s.pieces.map(p => p.claim).join(' · ')}${s.split?.files.length ? ` · files: ${s.split.files.join(', ')}` : ''}${s.after?.length ? ` · after ${s.after.join(', ')}` : ''}`);

/** Is this scene of a cell one that its next step brings? Nobody else is sent to write it. */
export const stepWrites = (cell: { readonly id: string; readonly body?: string }, ref: string): boolean =>
  /^(?:Open|Steps|Question) after \S/mu.test(cell.body ?? '') && ref.slice(ref.indexOf('/') + 1).startsWith(`${cell.id}-`) && /^[A-Z]+\d+(?:-\d+)?$/u.test(ref.slice(ref.indexOf('/') + cell.id.length + 2));

/** What the body of one step reads before the work itself: all steps, which one is its own, and what stays. */
export function stepText(first: string, steps: readonly Step[], at: number, landed: number | null): string {
  const now = steps[at]!, on = [...(landed ? [`#${landed}`] : []), ...steps.flatMap(s => typeof s.landed === 'number' ? [`#${s.landed}`] : [])];
  return [`${first} is one cell that is done in steps. This goal is step ${at + 1} of ${steps.length}: do this step only.`, 'Steps:',
    ...steps.map((s, i) => `${i + 1}. ${stepLine(s)}${s.landed ? ` — done${typeof s.landed === 'number' ? `, #${s.landed} on main` : ''}` : i === at ? ' — NOW' : ' — later, another body'}`),
    ...(now.open ? now.pieces.filter(p => p.said).map(p => `The body before you said of «${p.claim}»: ${p.said}`) : []),
    `${on.length ? `What ${first} has on main already stays as it is (${on.join(', ')}). ` : ''}Start from main alone: a step before yours is there, not on a branch. What main has already ends with its scene.`].join('\n');
}

type Edge = GoalContract['edges'][number];
type Event = NonNullable<GoalContract['universe']>[number];
const sameEdge = (a: Edge, b: Edge): boolean => a.expect === b.expect && sameWords(a.case, b.case);
const sameEvent = (a: Event, b: Event): boolean => a.universe === b.universe && sameWords(a.event, b.event);
/** `E1`, or the next number that no row has. */
const freeId = (letter: string, rows: readonly { readonly id: string }[]): string => `${letter}${Math.max(0, ...rows.map(r => r.id.startsWith(letter) && Number(r.id.slice(letter.length)) || 0)) + 1}`;
const rewriteProofRef = (s: string, oldProof: Edge['proof'], nextProof: Edge['proof']): string =>
  'ref' in oldProof && 'ref' in nextProof && oldProof.ref !== nextProof.ref ? s.replaceAll(oldProof.ref, nextProof.ref) : s;
/** The contract with the edges and events of this piece that it does not name yet. The scene of the piece shows them. */
function withBounds(contract: GoalContract, piece: OpenPiece, proof: Edge['proof']): GoalContract {
  const edges = [...contract.edges], universe = [...contract.universe ?? []];
  for (const e of piece.edges ?? []) {
    const next = { ...e, case: rewriteProofRef(e.case, e.proof, proof), id: freeId('E', edges), proof };
    if (!edges.some(x => sameEdge(x, next))) edges.push(next);
  }
  for (const u of piece.universe ?? []) {
    const next = { ...u, event: rewriteProofRef(u.event, u.proof, proof), id: freeId('U', universe), proof };
    if (!universe.some(x => sameEvent(x, next))) universe.push(next);
  }
  return piece.edges?.length || piece.universe?.length ? { ...contract, edges, universe } : contract;
}

/** The contract of one step: its own rows as they stand on the first cell, with the edges and events that its piece named. The last step of a split takes every row that no step before it had, so the
 *  whole is proven and not only its pieces. */
export function stepContract(first: string, steps: readonly Step[], at: number, contract: GoalContract, whole: boolean): GoalContract {
  const now = steps[at]!, has = (s: Step, claim: string): boolean => s.pieces.some(p => sameWords(plain(claim), p.claim));
  // A condition that has no row on the cell (its words were changed there, or the goal is on no board) is asked for beside those that have one.
  const before = steps.slice(0, at), lost = withConditions(first, contract, now.pieces.filter(p => !contract.core.some(r => sameWords(plain(r.claim), p.claim))));
  const rows = [...contract.core.filter(r => has(now, r.claim) || whole && !before.some(s => has(s, r.claim))), ...lost.rows], proof = rows[0]!.proof;
  const pieceProof = (p: OpenPiece): Edge['proof'] => rows.find(r => sameWords(plain(r.claim), p.claim))?.proof ?? proof;
  const all = now.pieces.reduce((c, p) => withBounds(c, p, pieceProof(p)), lost.contract);
  const edgeOf = (s: Step, e: Edge): boolean => s.pieces.some(p => p.edges?.some(x => sameEdge(x, e) || sameEdge({ ...x, case: rewriteProofRef(x.case, x.proof, pieceProof(p)) }, e)));
  const eventOf = (s: Step, e: Event): boolean => s.pieces.some(p => p.universe?.some(x => sameEvent(x, e) || sameEvent({ ...x, event: rewriteProofRef(x.event, x.proof, pieceProof(p)) }, e)));
  const edges = all.edges.filter(e => edgeOf(now, e) || whole && !before.some(s => edgeOf(s, e))), universe = (all.universe ?? []).filter(u => eventOf(now, u) || whole && !before.some(s => eventOf(s, u)));
  return { ...contract, goal: now.id, core: rows,
    edges: whole && edges.length ? edges : [{ id: freeId('E', edges), case: `what ${first} has on main already stays as it is`, expect: 'pinned', proof }, ...edges],
    universe: whole && universe.length ? universe : [{ id: freeId('U', universe), universe: 'test', event: `each condition of this step of ${first} through the shipped entry`, proof }, ...universe] };
}

/** How a line starts that adds the open conditions of one more goal to an older question cell. */
export const ALSO_OPEN = 'Also open after ';
/** The goals a question is about: the one that asked first, and those that were added. A sibling of theirs has its own conditions and waits for none. */
export const askedAbout = (cell: { readonly source?: string; readonly body?: string }): readonly string[] =>
  [/^rest of (\S+)$/u.exec(cell.source ?? '')?.[1], ...(cell.body ?? '').split('\n').map(line => line.startsWith(ALSO_OPEN) ? line.slice(ALSO_OPEN.length).split(': ')[0] : undefined)].filter((id): id is string => !!id);

/** A contract with these conditions as rows. Each has a scene of its own that nobody has written yet, so a scene that is green already cannot pass for
 *  it: not that of the cell, and not one that a body showed before it said that this is still open. A row never gets less strict than its piece. */
export function withConditions(id: string, contract: GoalContract, open: readonly OpenPiece[]): { readonly contract: GoalContract; /** the rows of these conditions */ readonly rows: GoalContract['core']; /** of them, those that are new */ readonly added: GoalContract['core'] } {
  const device = contract.sim?.device ?? 'supervisors', core = [...contract.core], rows: GoalContract['core'][number][] = [], added: typeof rows = [];
  const strict = contract.core.find(c => c.security4 !== 'none')?.security4 ?? 'none';
  for (const p of open) {
    const at = core.findIndex(r => sameWords(plain(r.claim), p.claim)), old = core[at], of = p.security4 && p.security4 !== 'none' ? p.security4 : strict;
    const name = old?.id ?? `C${Math.max(0, ...core.map(r => Number(/^C(\d+)$/u.exec(r.id)?.[1] ?? 0))) + 1}`, base = `${device}/${id}-${name}`, had = old && 'ref' in old.proof ? old.proof.ref : '';
    const again = had === base ? 1 : had.startsWith(`${base}-`) ? Number(had.slice(base.length + 1)) : 0;
    const row = { ...old, id: name, claim: old?.claim ?? p.claim, security4: old && old.security4 !== 'none' ? old.security4 : of, proof: { kind: 'sim' as const, ref: again ? `${base}-${again + 1}` : base, status: 'new' as const } };
    if (old) core[at] = row; else { core.push(row); added.push(row); }
    rows.push(row);
  }
  return { contract: open.reduce((c, p, i) => withBounds(c, p, rows[i]!.proof), { ...contract, core }), rows, added };
}

/** What a body that stopped for a person asked, and of whom. */
export const decisionAsked = (summary: string): string | null =>
  /needs-decision:?\s+(.+?)(?=\s+(?:CAPSULE_SHIP|CHILD_RESULT) |\\n|\n|$)/iu.exec(summary)?.[1]?.trim() ?? null;
