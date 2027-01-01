// 12-30: 140 of 172 refusals of one kind stood on one reader alone, and the same proof was passed by two readers at 07:51 and refused by one at 07:58. A critical gap of an ordinary
// cell now needs a second word. Real: the question, the answer's checks, the store's door, the judge's view of the store, git. Synthetic: the repository and what the readers say.
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { gitAt, SMART_MERGE_IDENTITY } from '../../../git-fs/smart-run.js';
import { recordCellProofs } from '../../../kit/cell-proof/door.js';
import { askHash, cellProofRound, contractHash, openHoles, proofHashes, readProofRecords, writeProofRecord, type CellProof, type CellReading, type SceneResult } from '../../../kit/cell-proof/index.js';
import { verifyCell } from '../../../kit/cell-proof/read.js';
import type { GoalContract } from '../../../kit/goal-contract/index.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const ID = 'TWO-READERS-REFUSE-TOGETHER', REF = 'judge/KEEP-ITEM', SOURCE = 'src/ux-sim/sim-world/judge/keep-item.ts', PRODUCT = 'src/kit/keep-item.ts';
const CHECK = "if (keep('item') !== 'item') throw Error('item lost');", GAP = 'Check that a second item is kept as well';
type Hole = 'none' | 'edge' | 'critical';
const reading = (c1: Hole, e1: Hole = 'none', text = GAP): string => JSON.stringify({ goal: { covers: 'whole', text: '' }, rows: [['C1', c1], ['E1', e1], ['U1', 'none']].map(([row, hole]) => ({ row, seen: true, line: CHECK, hole, text: hole === 'none' ? '' : text })) });
const word = (hole: Hole, line = CHECK): string => JSON.stringify({ points: [{ point: 1, line, hole, text: 'the scene keeps an item' }] });

export const simWorldScenarios: readonly SimWorldScenario[] = [{ id: ID, title: 'A critical gap of an ordinary cell refuses when a second reader calls it critical too', async run(ctx) {
  const repo = mkdtempSync(join(ctx.universeRoot, 'two-readers-')), git = gitAt(repo), g = (...args: string[]) => { const r = git([...SMART_MERGE_IDENTITY, ...args]); if (r.status !== 0) throw new Error(r.stderr); return r.stdout.trim(); };
  const put = (file: string, body: string) => { mkdirSync(dirname(join(repo, file)), { recursive: true }); writeFileSync(join(repo, file), `${body}\n`); }, commit = (subject: string) => { g('add', '.'); g('commit', '-qm', subject); return g('rev-parse', 'HEAD'); };
  g('init', '-q'); put(PRODUCT, "export const keep = value => '';"); put('src/entry.ts', "export { keep } from './kit/keep-item.js';"); const parent = commit('before');
  put(PRODUCT, 'export const keep = value => value;'); put('src/ux-sim/worlds/packs/judge/keep.yaml', `schema: 1\nworld: judge\nscenarios:\n  - id: KEEP-ITEM\n    module: ${SOURCE}`); put(SOURCE, `import { keep } from '../../../kit/keep-item.js';\n${CHECK}`);
  const main = commit('Keep the item (#101)'); g('update-ref', 'refs/remotes/origin/main', main);
  const method = { kind: 'sim', ref: REF, status: 'exists' } as const, runs = (green: boolean): SceneResult[] => [{ scene: REF, green, crash: false, seconds: 1, line: green ? '' : 'item lost' }];
  const wrong: string[] = [];
  const example = async (name: string, answers: readonly string[], o: { claim?: string; old?: string } = {}) => {
    const contract: GoalContract = { contract: 'goal-contract@1', sim: { device: 'judge', status: 'exists' }, core: [{ id: 'C1', claim: o.claim ?? 'Keep the item', security4: 'none', proof: method }],
      edges: [{ id: 'E1', case: 'Keep an empty item', expect: 'pinned', proof: method }], universe: [{ id: 'U1', universe: 'test', event: 'Send the item through keep', proof: method }] };
    const root = mkdtempSync(join(ctx.universeRoot, `${name}-`)), cell = { id: `KEEP-${name.toUpperCase()}`, title: 'Keep what arrived', doneCriterion: 'Return the same item', contract }, board = new Set<string>(), asked: string[] = [];
    const ask = { v: 1, cell: cell.id, contractHash: contractHash(contract), version: 'one', pr: 101, parent, commit: main, main, scenes: [REF], reverted: [PRODUCT], kept: [] } as const;
    const proof: CellProof = { ...ask, kind: 'proof', askHash: askHash(ask), outcome: 'proved', cause: '', with: runs(true), without: runs(false), onmain: runs(true), seconds: 3, at: '2026-12-30T00:00:00.000Z', ...proofHashes(repo, main, [REF], [PRODUCT]) };
    writeProofRecord(root, proof);
    const judge = () => { const s = cellProofRound(repo, main, () => root)(cell.id, contract, [101], id => board.has(id)); return s.state === 'waits' ? `waits:${s.next}` : s.state; };
    if (o.old) writeProofRecord(root, { v: 1, kind: 'reading', cell: cell.id, contractHash: ask.contractHash, proofCommit: main, sceneFiles: proof.sceneFiles!, verdict: 'critical', fu: [], at: '2026-12-30T00:01:00.000Z', readers: [{ brain: 'old', conversation: 'old-one', verdict: 'critical', ...JSON.parse(o.old) }] });
    const before = judge(), last = readProofRecords(root).filter((r): r is CellReading => r.kind === 'reading').at(-1); let stored = '';
    try {
      const line = await verifyCell(repo, cell, proof, async prompt => { asked.push(prompt); return { text: answers[asked.length - 1] ?? '', brain: 'reader', conversation: `talk-${asked.length}` }; }, last);
      const a = recordCellProofs([line], { repo, root, now: () => new Date('2026-12-30T00:02:00.000Z'), cell: () => cell, onBoard: id => board.has(id), register: c => { board.add(c.id); } })[0]!; stored = a.stored ? a.outcome : a.why;
    } catch (e) { stored = 'no reading: ' + (e as Error).message; }
    const kept = readProofRecords(root).filter((r): r is CellReading => r.kind === 'reading').at(-1)?.readers.some(r => r.checked) ?? false;
    const seen = { before, stored, judge: judge(), turns: asked.map(p => p.includes('POINTS that a check list') ? 'point' : 'whole').join(), gap: openHoles(readProofRecords(root)).some(c => c.holes.some(h => h.text.includes(GAP))), kept };
    ctx.recorder.event('judge.two-readers', { name, ...seen });
    if (asked.some(p => p.includes('POINTS that') && /(?:another|second|other|first) reader|\btie\b|disagree/iu.test(p.slice(p.indexOf('POINTS that'))))) wrong.push(`${name}: the question tells who asked`);
    return seen;
  };
  const want = (name: string, seen: Awaited<ReturnType<typeof example>>, expected: Partial<typeof seen>) => { for (const [k, v] of Object.entries(expected)) { const got = seen[k as keyof typeof seen]; if (got !== v) wrong.push(`${name}: ${k} is «${got}», expected «${v}»`); } };
  want('both critical', await example('both', [reading('critical'), word('critical')]), { stored: 'critical', judge: 'refused', turns: 'whole,point' });
  want('the second one shows the check', await example('one', [reading('critical'), word('edge'), reading('none')]), { stored: 'edge-hole', judge: 'accepted', turns: 'whole,point,whole', gap: true, kept: true });
  want('a small word without a line of the scene', await example('unquoted', [reading('critical'), word('edge', 'if (nobody) wrote(this);'), word('edge', '')]), { stored: 'no reading: the second word on a critical gap came without an answer or without a line of the scene', judge: 'waits:read' });
  want('an edge row alone', await example('edge', [reading('none', 'critical'), reading('none')]), { stored: 'edge-hole', judge: 'accepted', turns: 'whole,whole', gap: true });
  want('a promise about money', await example('money', [reading('critical')], { claim: 'Keep the money' }), { stored: 'critical', judge: 'refused', turns: 'whole' });
  want('an edge row of a promise about money', await example('money-edge', [reading('none', 'critical')], { claim: 'Keep the money' }), { stored: 'critical', judge: 'refused', turns: 'whole' });
  want('a gap about a key in an ordinary cell', await example('key', [reading('none', 'critical', 'Check that the provider key is absent from the answer')]), { stored: 'critical', judge: 'refused', turns: 'whole' });
  want('an old refusal of one reader', await example('old', [word('critical')], { old: reading('critical') }), { before: 'waits:read', stored: 'critical', judge: 'refused', turns: 'point' });
  want('an old refusal another one does not share', await example('old-one', [word('none'), reading('none')], { old: reading('critical') }), { before: 'waits:read', stored: 'edge-hole', judge: 'accepted', turns: 'point,whole', gap: true });
  want('an old refusal of a cell about money', await example('old-money', [], { old: reading('critical'), claim: 'Keep the money' }), { before: 'refused' });
  return wrong.length ? simWorldFailure(wrong.join(' · ')) : { ok: true };
} }];
