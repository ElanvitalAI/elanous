// The one door into the store of scene proofs. Whoever measured or read, this door checks what git and the board can say about it,
// registers the follow-up cell of an edge gap and reads its number back, and only then writes a sealed line.
import { bindPlannedScenes } from '../requirement-judge/contract-evidence.js';
import { sceneAuthorId } from '../elan-organ/scene-author-id.js';
import { workItem } from '../elan-organ/judge-scene-author.js';
import { SIM_WORLD_IDS } from '../../ux-sim/sim-world/types.js';
import type { GoalContract } from '../goal-contract/index.js';
import { gitAt } from '../../git-fs/smart-run.js';
import { isUndoProductPath } from '../undo-records/product-path.js';
import type { ChecklistAddInput } from '../../release-loop/checklist.js';
import { askHash, contractHash, jointVerdict, promiseRows, promiseScenes, proofHashes, proofHolds, readingVerdict, readProofRecords, writeProofRecord,
  namedFiles, quoteStands, READERS, type CellProof, type CellReading, type GoneFindings, type GoneSaid, type OneReading, type RowReading } from './index.js';
import { sensitiveContract, validateBreaks } from './prove.js';

export interface DoorCell { readonly id: string; readonly contract?: GoalContract | null; readonly title?: string; readonly doneCriterion?: string }
export interface DoorPorts {
  readonly repo: string; readonly root: string; readonly now: () => Date;
  readonly cell: (id: string) => DoorCell | undefined;
  readonly register: (input: ChecklistAddInput) => void;
  /** Reads the board again after a registration: a call that returned is not yet a cell. */
  readonly onBoard: (id: string) => boolean;
}
export type ProofIn = Omit<CellProof, 'kind' | 'contractHash' | 'askHash' | 'sceneFiles' | 'productFiles' | 'at'> & { readonly kind: 'proof'; /** the promise that was measured */ readonly contractHash: string };
export interface ReadingIn { readonly kind: 'reading'; readonly cell: string; readonly contractHash: string; readonly proofCommit: string; readonly readers: readonly Omit<OneReading, 'verdict'>[] }
export type DoorAnswer = { readonly cell: string; readonly kind: string; readonly stored: true; readonly outcome: string; readonly fu?: readonly string[] } | { readonly cell: string; readonly kind: string; readonly stored: false; readonly why: string };

const FULL = /^[0-9a-f]{40}$/u;
const NEAR = 20; // not-policy: lines around the quoted place that belong to it
export const followUpId = (cell: string): string => `FU-EDGE-${cell}`;

/** A figure the goal wants after an installation or a release: no scene can show it, so it moves, word for word, into the follow-up cell. */
export function laterFigure(cell: DoorCell | undefined): RowReading[] {
  const promised = [cell?.doneCriterion, cell?.title].map(text => text?.replace(/\s+/gu, ' ').trim()).find(text => text && /(설치|발행)\s*(뒤|후)|after (?:the |an )?(?:install\w*|release|publish\w*)/iu.test(text));
  return promised ? [{ row: 'goal', seen: false, line: '', hole: 'edge', text: `Measured after the installation: ${promised}` }] : [];
}

/** One cell for all edge gaps of a cell's scene: the same cell always gets the same number. */
export function followUpCell(cell: string, contract: GoalContract, scenes: readonly string[], rows: readonly RowReading[]): ChecklistAddInput {
  const id = followUpId(cell), scene = scenes[0]!, device = scene.split('/')[0]!, proof = { kind: 'sim' as const, ref: `${device}/${id}`, status: 'new' as const };
  const gaps = [...new Map(rows.filter(r => r.hole === 'edge' || !r.seen).map(r => [r.text.trim() || `row ${r.row} is not looked at`, r.row])).entries()];
  const kept = rows.find(r => r.seen && r.line.trim())?.line ?? promiseRows(contract)[0]?.text ?? '';
  const core = gaps.map(([text, row], i) => ({ id: `C${i + 1}`, claim: `${cell} ${row}: ${text}`, security4: 'none' as const, proof }));
  return { id, title: `${cell} 의 장면이 아직 보지 않는 엣지`, kind: 'code', priority: 'P2', doneCriterion: core[0]?.claim, source: `green-verify@1 · ${cell}`,
    contract: { contract: 'goal-contract@1', sim: { device, status: 'exists' }, core,
      edges: [{ id: 'E1', case: `What ${scene} already checks keeps its result: ${kept.replace(/\s+/gu, ' ').trim()}`, expect: 'pinned', proof }],
      universe: [{ id: 'U1', universe: 'test', event: `The missing case of ${cell} is sent through the same product entry that ${scene} uses: ${gaps[0]?.[0] ?? ''}`, proof }] },
  } as unknown as ChecklistAddInput;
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
    const breakFiles = p.breaks?.map(b => b.file) ?? [], { kind: _kind, ...rest } = p, record: CellProof = { ...rest, kind: 'proof', askHash: askHash(p), ...proofHashes(ports.repo, p.main, p.scenes, [...named, ...breakFiles]), at: ports.now().toISOString() };
    if (record.outcome === 'proved' && !proofHolds(record)) throw new Error('it is called proved but its runs do not show red without the change and green with it and on main');
    if (record.outcome === 'scene-does-not-measure') {
      const green = (runs: typeof record.with) => record.scenes.every(scene => runs.some(r => r.scene === scene && r.green && !r.crash));
      if ((!p.reverted.length && !p.breaks?.length) || !green(record.with) || !green(record.without) || !green(record.onmain)) throw new Error('the runs do not show a scene that stays green without the product change');
      for (const ref of promiseScenes(contract)) {
        const [world, scene, extra] = ref.split('/');
        if (extra || !SIM_WORLD_IDS.some(w => w === world) || !/^[A-Z][A-Z0-9]*(?:-[A-Z0-9]+)*$/u.test(scene ?? '') || scene === 'BUILD-SIM-DEVICE') throw new Error(`invalid scene ${ref}`);
        const id = sceneAuthorId(p.cell, ref);
        if (!ports.onBoard(id)) ports.register(workItem(p.cell, contract, id, ref, `#${p.pr} @${landing.commit}\n${out(['diff', '--no-ext-diff', '--numstat', landing.parent, landing.commit])}`, true));
        if (!ports.onBoard(id)) throw new Error(`the scene goal ${id} is not on the board after registration`);
      }
    }
    writeProofRecord(ports.root, record);
    return { cell: p.cell, kind: 'proof', stored: true, outcome: p.outcome };
  };
  const reading = (r: ReadingIn): DoorAnswer => {
    const contract = contractOf(r.cell), hash = contractHash(contract), last = readProofRecords(ports.root).filter((x): x is CellProof => x.kind === 'proof' && x.cell === r.cell).at(-1);
    if (r.contractHash !== hash) throw new Error('the promise changed after it was read');
    if (!last || last.contractHash !== hash || last.commit !== r.proofCommit || !proofHolds(last)) throw new Error('no proof stands behind this reading');
    const ids = promiseRows(contract).map(row => row.id), readers: OneReading[] = r.readers.map(x => ({ ...x, verdict: readingVerdict(x.rows, ids, x.goal) }));
    const later = laterFigure(ports.cell(r.cell)), joint = jointVerdict(readers), verdict = joint === 'enough' && later.length ? 'edge-hole' : joint;
    if (verdict === 'no-answer') throw new Error('two finished readings of different conversations are required');
    let fu: string[] = [];
    if (verdict === 'edge-hole') {
      const id = followUpId(r.cell);
      // The follow-up comes first: without its number no line is written, and the cell stays unsigned.
      if (!ports.onBoard(id)) ports.register(followUpCell(r.cell, contract, last.scenes, [...later, ...readers.flatMap(x => [...x.rows, ...(x.goal?.covers === 'detail' ? [{ row: 'goal', seen: false, line: '', hole: 'edge' as const, text: x.goal.text }] : [])])]));
      if (!ports.onBoard(id)) throw new Error(`the follow-up cell ${id} is not on the board after its registration`);
      fu = [id];
    }
    const record: CellReading = { v: 1, kind: 'reading', cell: r.cell, contractHash: hash, proofCommit: r.proofCommit, sceneFiles: last.sceneFiles ?? {}, readers, verdict, fu, at: ports.now().toISOString() };
    writeProofRecord(ports.root, record);
    return { cell: r.cell, kind: 'reading', stored: true, outcome: verdict, fu };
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
    if (!r.findings.length || r.findings.some(f => !f.text.trim() || new Set(f.readers.map(x => x.conversation).filter(Boolean)).size < READERS)) throw new Error('every finding needs answers of two different conversations');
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
  return lines.map((line): DoorAnswer => {
    const row = (line ?? {}) as { kind?: string; cell?: string; pr?: number }, cell = String(row.cell ?? (row.pr ? `#${row.pr}` : '')), kind = String(row.kind ?? '');
    try {
      if (row.kind === 'proof') return proof(line as ProofIn);
      if (row.kind === 'reading') return reading(line as ReadingIn);
      if (row.kind === 'gone') return gone(line as GoneFindings);
      throw new Error('neither a proof nor a reading');
    } catch (error) { return { cell, kind, stored: false, why: (error instanceof Error ? error.message : String(error)).split('\n')[0]! }; }
  });
}
