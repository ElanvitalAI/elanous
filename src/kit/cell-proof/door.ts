// The one door into the store of scene proofs. Whoever measured or read, this door checks what git and the board can say about it,
// writes the edge gaps of a scene beside its reading (one that a person has to see gets a card first), and only then writes a sealed line.
import { isDeepStrictEqual } from 'node:util';
import { bindPlannedScenes } from '../requirement-judge/contract-evidence.js';
import type { GoalContract } from '../goal-contract/index.js';
import { gitAt } from '../../git-fs/smart-run.js';
import { isUndoProductPath } from '../undo-records/product-path.js';
import type { ChecklistAddInput } from '../../release-loop/checklist.js';
import { askHash, contractHash, judgedReaders, promiseRows, promiseScenes, proofHashes, proofHolds, readProofRecords, speakingProofs, weighed, withoutChange, withoutUnstarted, writeProofRecord,
  namedFiles, quoteStands, READERS, type CellProof, type CellReading, type EdgeFindings, type EdgeHole, type EdgeUndone, type GoneFindings, type GoneSaid, type OneReading, type RowReading } from './index.js';
import { validateBreaks } from './prove.js';
import { needsRed, sensitiveContract } from './sensitive.js';
import { sensitiveWords } from '../goal-contract/sensitive-words.js';
import { evidencePrRefs } from '../../release-loop/green-triage.js';
import { markedEdgeCell, markedEdgeId, ordinaryWords } from '../requirement-judge/marked-edge.js';
import { sensitivityPromiseHash, type SensitivityRecord } from './sensitivity-reading.js';

export interface DoorCell { readonly id: string; readonly contract?: GoalContract | null; readonly title?: string; readonly doneCriterion?: string; readonly evidence?: string }
export interface DoorPorts {
  readonly repo: string; readonly root: string; readonly now: () => Date;
  readonly cell: (id: string) => DoorCell | undefined;
  readonly register: (input: ChecklistAddInput) => void;
  /** Reads the board again after a registration: a call that returned is not yet a cell. */
  readonly onBoard: (id: string) => boolean;
  /** The findings that alone keep the review of this landed head open, with the class its reviewer gave them. Without it no edge answer is stored. */
  readonly openFindings?: (pr: number, head: string) => readonly { readonly text: string; readonly class?: string }[];
}
export type ProofIn = Omit<CellProof, 'kind' | 'contractHash' | 'askHash' | 'sceneFiles' | 'productFiles' | 'at'> & { readonly kind: 'proof'; /** the promise that was measured */ readonly contractHash: string };
/** Write the edge gaps of the reading that is stored already beside it, as a new reading does. */
export interface FollowUpIn { readonly kind: 'follow-up'; readonly cell: string }
export type EdgeIn = Omit<EdgeFindings, 'findings' | 'at'> & { readonly findings: readonly Omit<EdgeFindings['findings'][number], 'fu'>[] };
export interface ReadingIn { readonly kind: 'reading'; readonly cell: string; readonly contractHash: string; readonly proofCommit: string; readonly readers: readonly Omit<OneReading, 'verdict'>[]; readonly asked?: CellReading['asked'] }
export type DoorAnswer = { readonly cell: string; readonly kind: string; readonly stored: true; readonly outcome: string; readonly fu?: readonly string[]; /** the line is stored, but its follow-up cell is not on the board: why. The cell is not signed before it is */ readonly followUp?: string } | { readonly cell: string; readonly kind: string; readonly stored: false; readonly why: string };

const FULL = /^[0-9a-f]{40}$/u;
const NEAR = 20; // not-policy: lines around the quoted place that belong to it
export const followUpId = (cell: string): string => `FU-EDGE-${cell}`;

/** A figure the goal wants after an installation or a release: no scene can show it, so it is kept, word for word, as a gap. */
export function laterFigure(cell: DoorCell | undefined): RowReading[] {
  const promised = [cell?.doneCriterion, cell?.title].map(text => text?.replace(/\s+/gu, ' ').trim()).find(text => text && /(설치|발행)\s*(뒤|후)|after (?:the |an )?(?:install\w*|release|publish\w*)/iu.test(text));
  return promised ? [{ row: 'goal', seen: false, line: '', hole: 'edge', text: `Measured after the installation: ${promised}` }] : [];
}

/** Every edge gap that the readers name, once, word for word. */
export function edgeHoles(rows: readonly RowReading[]): EdgeHole[] {
  return [...new Map(rows.filter(r => r.hole === 'edge' || !r.seen).map((r): [string, EdgeHole] => { const text = r.text.trim() || `row ${r.row} is not looked at`; return [text, { row: r.row, text }]; })).values()];
}

/** EDGE-HOLES-STAND-AT-THE-CELL (CEO 12-31 «자동 생성원인을 확인하고 품질을 높이거나 제거»): an edge gap is a line of the reading, `eln release checklist holes` shows them all, and no
 *  cell is made of it. Only a gap about money, secrets, permissions, deletion or customers becomes a card for a person at once. */
export function holeCard(cell: string, scenes: readonly string[], holes: readonly EdgeHole[]): ChecklistAddInput {
  return { id: followUpId(cell), origin: { by: 'generator', generator: 'judge-hole-card', purpose: 'work' }, title: `${cell}: its scene does not look at a case about money, secrets, permissions, deletion or customers`, dispatchKind: 'decision', priority: 'P1',
    body: `${scenes.join(', ')} passed for ${cell}, and its readers name what the scene does not look at:\n${holes.map(h => `- ${h.row}: ${h.text}`).join('\n')}`,
    doneCriterion: 'A person has read these cases and said for each: build it, or it is not needed', doneProof: { universe: 'test', command: `eln release checklist holes ${cell}` }, source: `green-verify@1 · ${cell}` };
}

export function recordCellProofs(lines: readonly unknown[], ports: DoorPorts): DoorAnswer[] {
  const git = gitAt(ports.repo);
  const out = (args: string[]): string => { const r = git(args); if (r.status !== 0) throw new Error(r.stderr.trim() || `git ${args[0]} failed`); return r.stdout.trim(); };
  const contractOf = (id: string): GoalContract => {
    const contract = ports.cell(id)?.contract;
    if (!contract) throw new Error('the cell has no promise on the board');
    return bindPlannedScenes(contract, id);
  };
  const proof = (p: ProofIn): DoorAnswer => {
    const contract = contractOf(p.cell);
    if (p.contractHash !== contractHash(contract)) throw new Error('the promise changed after it was measured');
    if (p.breaks?.length && sensitiveContract(contract)) throw new Error('sensitive promises keep the trace or person road');
    for (const commit of [p.commit, p.parent, p.main, ...(p.change ? [p.change.commit, p.change.parent] : [])]) if (!FULL.test(commit)) throw new Error('a full commit is required');
    const landing = p.change ?? p;
    if (!new RegExp(`(?:\\(#${p.pr}\\)|^Merge pull request #${p.pr}\\b)`, 'u').test(out(['show', '-s', '--format=%s', landing.commit]))) throw new Error(`${landing.commit.slice(0, 12)} is not the landing of #${p.pr}`); // not-policy: length of a short commit name
    if (out(['rev-parse', `${landing.commit}^1`]) !== landing.parent) throw new Error('the old text is not that of the commit before the landing');
    out(['merge-base', '--is-ancestor', landing.commit, p.commit]); out(['merge-base', '--is-ancestor', p.commit, p.main]); out(['merge-base', '--is-ancestor', p.main, 'refs/remotes/origin/main']);
    const changed = new Set(out(['diff', '--name-only', '--no-renames', landing.parent, landing.commit]).split('\n')), named = [...p.reverted, ...p.kept];
    const strange = named.find(f => !changed.has(f) || !isUndoProductPath(f));
    if (strange) throw new Error(`${strange} is not a product file of this landing`);
    const breakWhy = validateBreaks(ports.repo, p); if (breakWhy) throw new Error(breakWhy);
    const missing = promiseScenes(contract).filter(ref => !p.scenes.includes(ref));
    if (missing.length || !p.scenes.length) throw new Error(`the scene ${missing.join(', ') || 'of the promise'} was not run`);
    const breakFiles = p.breaks?.map(b => b.file) ?? [], { kind: _kind, ...rest } = p, record: CellProof = withoutUnstarted({ ...rest, kind: 'proof', askHash: askHash(p), ...proofHashes(ports.repo, p.main, p.scenes, [...named, ...breakFiles]), at: ports.now().toISOString() });
    if (record.outcome === 'proved' && !proofHolds(record)) throw new Error('it is called proved but its runs do not show red without the change and green with it and on main');
    if (record.outcome === 'scene-does-not-measure') {
      const green = (runs: typeof record.with) => record.scenes.every(scene => runs.some(r => r.scene === scene && r.green && !r.crash));
      if ((!p.reverted.length && !p.breaks?.length) || !green(record.with) || !green(record.without) || !green(record.onmain)) throw new Error('the runs do not show a scene that stays green without the product change');
      // No cell is made of it: the stored line says it, and the grid counts the cell under «fix-scene».
    }
    writeProofRecord(ports.root, record);
    return { cell: p.cell, kind: 'proof', stored: true, outcome: record.outcome };
  };
  const holesOf = (contract: GoalContract, last: CellProof, readers: readonly OneReading[]): EdgeHole[] => edgeHoles([...laterFigure(ports.cell(last.cell)), ...readers.map(x => weighed(x, !sensitiveContract(contract))).flatMap(x => [...x.rows,
    ...(x.goal?.covers === 'detail' ? [{ row: 'goal', seen: false, line: '', hole: 'edge' as const, text: x.goal.text }] : [])])]);
  /** The card of the holes that a person has to read. Null = it is on the board. */
  const carded = (last: CellProof, holes: readonly EdgeHole[]): string | null => {
    const id = followUpId(last.cell);
    try {
      if (!ports.onBoard(id)) ports.register(holeCard(last.cell, last.scenes, holes));
      return ports.onBoard(id) ? null : `the card ${id} is not on the board after its registration`;
    } catch (e) { return `the card ${id} was refused: ${e instanceof Error ? e.message.split('\n')[0] : String(e)}`; }
  };
  const reading = (r: ReadingIn): DoorAnswer => {
    const contract = contractOf(r.cell), hash = contractHash(contract), records = readProofRecords(ports.root), last = speakingProofs(records).get(r.cell);
    if (r.contractHash !== hash) throw new Error('the promise changed after it was read');
    if (!last || last.contractHash !== hash || last.commit !== r.proofCommit || !proofHolds(last, contract)) throw new Error('no proof stands behind this reading');
    if (withoutChange(last) !== 'red' && !needsRed(contract) && r.asked !== 'without-red') throw new Error('the scene was not red without the change and the readers were not told');
    const ids = promiseRows(contract).map(row => row.id), ordinary = !sensitiveContract(contract), { readers, verdict: joint } = judgedReaders(r.readers, ids, ordinary);
    const later = laterFigure(ports.cell(r.cell)), verdict = joint === 'enough' && later.length ? 'edge-hole' : joint;
    if (verdict === 'no-answer') throw new Error('two finished readings of different conversations are required, and a second word on a critical gap that one of them sees alone');
    // The card comes first. When it cannot be made the reading is kept all the same, with its number: the cell stays unsigned until that number is on the board
    // (index.ts `standing`), and the reason goes out beside the answer. 12-27 to 12-30 every reading with a small gap was thrown away here, for one word in the new cell.
    const holes = verdict === 'edge-hole' ? holesOf(contract, last, readers) : [], forPerson = holes.filter(h => sensitiveWords(h.text));
    const fu = forPerson.length ? [followUpId(r.cell)] : [], followUp = fu.length ? carded(last, forPerson) : null;
    // The same reading given twice is one line in the store.
    const before = records.filter((x): x is CellReading => x.kind === 'reading' && x.cell === r.cell).at(-1);
    if (before && before.contractHash === hash && before.proofCommit === r.proofCommit && before.verdict === verdict && before.asked === r.asked && before.fu.join() === fu.join() && isDeepStrictEqual(before.holes ?? [], holes) && isDeepStrictEqual(before.sceneFiles, last.sceneFiles ?? {}) && isDeepStrictEqual(before.readers, JSON.parse(JSON.stringify(readers))))
      return { cell: r.cell, kind: 'reading', stored: true, outcome: verdict, fu, ...(followUp ? { followUp } : {}) };
    const record: CellReading = { v: 1, kind: 'reading', cell: r.cell, contractHash: hash, proofCommit: r.proofCommit, sceneFiles: last.sceneFiles ?? {}, readers, verdict, fu, ...(holes.length ? { holes } : {}), at: ports.now().toISOString(), ...(r.asked ? { asked: r.asked } : {}) };
    writeProofRecord(ports.root, record);
    return { cell: r.cell, kind: 'reading', stored: true, outcome: verdict, fu, ...(followUp ? { followUp } : {}) };
  };
  const followUp = (cell: string): DoorAnswer => {
    const contract = contractOf(cell), of = readProofRecords(ports.root).filter((x): x is CellProof | CellReading => (x.kind === 'proof' || x.kind === 'reading') && x.cell === cell);
    const read = of.filter((x): x is CellReading => x.kind === 'reading').at(-1), last = speakingProofs(of).get(cell);
    if (!read || !last || read.contractHash !== contractHash(contract) || read.verdict !== 'edge-hole') throw new Error('no reading waits for a follow-up cell');
    const holes = holesOf(contract, last, read.readers), forPerson = holes.filter(h => sensitiveWords(h.text)), fu = forPerson.length ? [followUpId(cell)] : [];
    const why = fu.length ? carded(last, forPerson) : null; if (why) throw new Error(why);
    // Written once more, so that a judge that remembers its no looks again.
    writeProofRecord(ports.root, { ...read, fu, ...(holes.length ? { holes } : {}), at: ports.now().toISOString() });
    return { cell, kind: 'follow-up', stored: true, outcome: read.verdict, fu };
  };
  const landingOf = (pr: number, main: string): string | undefined => out(['log', '--first-parent', '--format=%H %s', main]).split('\n').find(l => new RegExp(`(?:\\(#${pr}\\)$|^\\w+ Merge pull request #${pr}\\b)`, 'u').test(l))?.split(' ')[0];
  const textAt = (commit: string, file: string): string | null => { const r = git(['show', `${commit}:${file}`]); return r.status === 0 ? r.stdout : null; };
  /** The later landing that brought the quoted line into the product file the finding speaks of. Undefined when the line was there all along. */
  const broughtBy = (text: string, said: GoneSaid, landing: string | undefined, main: string): GoneSaid['brought'] => {
    const named = namedFiles(text);
    if (!landing || !isUndoProductPath(said.file) || named.length && !named.some(n => said.file === n || said.file.endsWith(`/${n}`)) || quoteStands(said.line, textAt(landing, said.file))) return undefined;
    const added = git(['log', '--first-parent', '--format=%H %s', `-S${said.line.trim()}`, `${landing}..${main}`, '--', said.file]);
    for (const l of added.status === 0 ? added.stdout.split('\n').filter(Boolean).reverse() : []) {
      const pr = Number(/\(#(\d+)\)$/u.exec(l)?.[1] ?? /^\w+ Merge pull request #(\d+)\b/u.exec(l)?.[1]);
      if (pr) return { pr, commit: l.split(' ')[0]! };
    }
    return undefined;
  };
  /** FINDING-ASKED-AGAIN-ONLY-AFTER-CHANGE: did product code change near the place where a conversation still saw the finding? */
  const changedNear = (from: string, to: string, text: string, said: GoneSaid): boolean => {
    const before = said.file && isUndoProductPath(said.file) ? textAt(from, said.file) : null, first = said.line.trim().split('\n')[0]!.trim();
    const at = before !== null && first ? before.split('\n').findIndex(l => l.includes(first)) + 1 : 0;
    const moved = out(['diff', '--name-only', '--no-renames', from, to]).split('\n').filter(isUndoProductPath);
    if (!at) return moved.some(f => f === said.file || namedFiles(text).some(n => f === n || f.endsWith(`/${n}`)));
    return moved.includes(said.file) && [...out(['diff', '-U0', '--no-renames', from, to, '--', said.file]).matchAll(/^@@ -(\d+)(?:,(\d+))? /gmu)].some(h => Number(h[1]) <= at + NEAR && Number(h[1]) + Number(h[2] ?? 1) >= at - NEAR);
  };
  const gone = (r: GoneFindings): DoorAnswer => {
    if (!Number.isInteger(r.pr) || ![r.head, r.main].every(c => FULL.test(c))) throw new Error('a pull request and full commits are required');
    out(['merge-base', '--is-ancestor', r.main, 'refs/remotes/origin/main']);
    if (!r.findings.length || r.findings.some(f => !f.text.trim() || new Set(f.readers.map(x => x.conversation.trim()).filter(Boolean)).size < READERS)) throw new Error('every finding needs answers of two different conversations');
    for (const f of r.findings) for (const x of f.readers) {
      if (!['gone', 'alive', 'unknown'].includes(x.now)) throw new Error('an answer is gone, alive or unknown');
      if (x.now === 'gone' && !quoteStands(x.line, out(['show', `${r.main}:${x.file}`]))) throw new Error(`the line quoted from ${x.file} is not on main`);
    }
    const before = readProofRecords(ports.root).filter((x): x is GoneFindings => x.kind === 'gone' && x.pr === r.pr && x.head === r.head), one = (t: string): string => t.replace(/\s+/gu, ' ').trim();
    for (const f of r.findings) {
      const last = before.filter(b => b.findings.some(x => one(x.text) === one(f.text))).at(-1), alive = last?.findings.find(x => one(x.text) === one(f.text))?.readers.filter(x => x.now === 'alive') ?? [];
      if (alive.length && !alive.some(x => changedNear(last!.main, r.main, f.text, x))) throw new Error(`this finding is still there and the code near it has not changed since ${last!.main.slice(0, 12)}: repair it first`); // not-policy: length of a short commit name
    }
    const landing = landingOf(r.pr, r.main);
    const findings = r.findings.map(f => ({ text: f.text, readers: f.readers.map(({ brought: _said, ...x }) => { const brought = x.now === 'gone' ? broughtBy(f.text, x, landing, r.main) : undefined; return brought ? { ...x, brought } : x; }) }));
    writeProofRecord(ports.root, { v: 1, kind: 'gone', pr: r.pr, head: r.head, main: r.main, findings, at: ports.now().toISOString() });
    return { cell: `#${r.pr}`, kind: 'gone', stored: true, outcome: r.findings.every(f => f.readers.every(x => x.now === 'gone')) ? 'gone' : 'open' };
  };
  /** EDGE-FINDING-READ-BY-TWO: a finding that its reviewer called an edge stops an ordinary cell no longer, once two conversations each say that it is
   *  real, that it does not happen in everyday life, and in which situation it does. It stays open and visible: its own cell stands on the board first. */
  const edge = (r: EdgeIn): DoorAnswer => {
    const one = (t: string): string => t.replace(/\s+/gu, ' ').trim(), contract = contractOf(r.cell);
    if (!Number.isInteger(r.pr) || ![r.head, r.main].every(c => FULL.test(c)) || !r.findings.length) throw new Error('a pull request, full commits and a finding are required');
    out(['merge-base', '--is-ancestor', r.main, 'refs/remotes/origin/main']);
    if (!evidencePrRefs(ports.cell(r.cell)?.evidence ?? '').includes(r.pr)) throw new Error(`#${r.pr} is no landing of ${r.cell}`);
    if (sensitiveContract(contract) || !ordinaryWords([r.cell, ports.cell(r.cell)?.title, ports.cell(r.cell)?.doneCriterion, ...promiseRows(contract).map(row => row.text)].join('\n'))) throw new Error('a cell about money, secrets, permissions, deletion or customers keeps every finding');
    const open = ports.openFindings?.(r.pr, r.head) ?? [];
    for (const f of r.findings) {
      const marked = open.find(x => one(x.text) === one(f.text));
      if (!marked) throw new Error('the review of this landed head does not hold this finding open');
      if (marked.class !== 'edge') throw new Error('its reviewer did not call this finding an edge');
      if (![f.text, ...f.readers.map(x => x.situation)].every(ordinaryWords)) throw new Error('a finding about money, secrets, permissions, deletion or customers stays');
      if (new Set(f.readers.map(x => x.conversation.trim()).filter(Boolean)).size < READERS) throw new Error('every finding needs answers of two different conversations');
      for (const x of f.readers) {
        if (x.now !== 'alive' || x.everyday !== false) throw new Error('both conversations have to say: real, but not in everyday life');
        if (!x.situation.trim()) throw new Error('an answer does not name the situation in which it happens');
        if (!quoteStands(x.line, textAt(r.main, x.file))) throw new Error(`the line quoted from ${x.file} is not on main`);
      }
    }
    const at = ports.now().toISOString(), findings = r.findings.map(f => {
      const fu = markedEdgeId(r.pr, f.text);
      if (!ports.onBoard(fu)) ports.register(markedEdgeCell({ id: fu, pr: r.pr, head: r.head, at, finding: f.text }, contract, `Two conversations call it real, but not of everyday life: ${f.readers.map(x => one(x.situation)).join(' · ')}`));
      if (!ports.onBoard(fu)) throw new Error(`the follow-up cell ${fu} is not on the board after its registration`);
      return { text: f.text, fu, readers: f.readers };
    });
    writeProofRecord(ports.root, { v: 1, kind: 'edge', cell: r.cell, pr: r.pr, head: r.head, main: r.main, findings, at });
    return { cell: r.cell, kind: 'edge', stored: true, outcome: 'edge', fu: findings.map(f => f.fu) };
  };
  const edgeUndone = (r: EdgeUndone): DoorAnswer => {
    if (!r.by?.trim() || !r.why?.trim()) throw new Error('who takes it back, and why?');
    if (!readProofRecords(ports.root).some(x => x.kind === 'edge' && x.pr === r.pr && x.head === r.head)) throw new Error('no edge answer about this landed head is stored');
    writeProofRecord(ports.root, { v: 1, kind: 'edge-undone', pr: r.pr, head: r.head, by: r.by.trim(), why: r.why.trim(), at: ports.now().toISOString() });
    return { cell: `#${r.pr}`, kind: 'edge-undone', stored: true, outcome: 'undone' };
  };
  return lines.map((line): DoorAnswer => {
    const row = (line ?? {}) as { kind?: string; cell?: string; pr?: number }, cell = String(row.cell ?? (row.pr ? `#${row.pr}` : '')), kind = String(row.kind ?? '');
    try {
      if (row.kind === 'sensitivity-reading') {
        const r = line as SensitivityRecord, contract = contractOf(cell);
        if (r.v !== 1 || r.cell !== cell || r.contractHash !== contractHash(contract) || r.promiseHash !== sensitivityPromiseHash(ports.cell(cell)!, contract) || !Array.isArray(r.landings) || !r.landings.length || !r.landings.every(c => FULL.test(c)) || !Array.isArray(r.readers) || !r.readers.length || !r.readers.every(x => x && typeof x.brain === 'string' && !!x.brain.trim() && typeof x.conversation === 'string' && !!x.conversation.trim() && ['not-sensitive', 'sensitive', 'cannot-say'].includes(x.verdict) && typeof x.commit === 'string' && typeof x.file === 'string' && typeof x.line === 'string')) throw new Error('invalid sensitivity reading');
        writeProofRecord(ports.root, { v: 1, kind: 'sensitivity-reading', cell, contractHash: r.contractHash, promiseHash: r.promiseHash, landings: r.landings, readers: r.readers });
        return { cell, kind, stored: true, outcome: 'recorded' };
      }
      if (row.kind === 'proof') return proof(line as ProofIn);
      if (row.kind === 'reading') return reading(line as ReadingIn);
      if (row.kind === 'follow-up') return followUp((line as FollowUpIn).cell);
      if (row.kind === 'gone') return gone(line as GoneFindings);
      if (row.kind === 'edge') return edge(line as EdgeIn);
      if (row.kind === 'edge-undone') return edgeUndone(line as EdgeUndone);
      throw new Error('neither a proof nor a reading');
    } catch (error) { return { cell, kind, stored: false, why: (error instanceof Error ? error.message : String(error)).split('\n')[0]! }; }
  });
}
