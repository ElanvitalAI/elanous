// 12-28: 112 yellow cells had a finished green scene run and no turn for up to ten hours. The run for one cell wrote the receipt on the cell and left the
// signature to «the next tick», which it does not have; the full round found those cells between 959 others without a proof.
// Real: the one-cell decision, the judge's round and its memory on disk. Synthetic: the landings, the runs, the reader's words.
import { mkdtempSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { runTick, type ButlerPorts, type ButlerView } from '../../../judge-butler/body.js';
import type { CellIn, PrFacts } from '../../../judge-butler/done-when.js';
import { fileMemory } from '../../../judge-butler/memory.js';
import type { GoalContract } from '../../../kit/goal-contract/index.js';
import { decideReady } from '../../../kit/judge-queue/flow.js';
import { sceneModule } from '../../../kit/requirement-judge/sim-evidence-scenes.js';
import { withPolicies } from '../../../loop-agent/policy-context.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { quotingReader } from './SCENE-READ-WHERE-IT-STANDS.js';

const ID = 'PROOF-IN-HAND-FIRST', SCENE = 'SETTLED-FORMULA-ONE', file = 'src/kit/requirement-judge/contract-evidence.ts';
const proof = { kind: 'sim', ref: `supervisors/${SCENE}`, status: 'exists' } as const;
const THINGS: Record<string, string> = { P1: 'the lamp', P2: 'the kettle', P3: 'the ladder', P4: 'the bridge' };
const IDS = Object.keys(THINGS);
const contract = (id: string): GoalContract => ({ contract: 'goal-contract@1', sim: { device: 'supervisors', status: 'exists' },
  core: [{ id: 'C1', claim: `The colour of ${THINGS[id]} is bound to its head`, security4: 'none', proof }],
  edges: [{ id: 'E1', case: `Another head paints ${THINGS[id]}`, expect: 'pinned', proof }],
  universe: [{ id: 'U1', universe: 'test', event: `Load the ledger about ${THINGS[id]}`, proof }] });

export const simWorldScenarios: readonly SimWorldScenario[] = [{ id: ID, title: 'A cell whose scene receipt just came is judged in the same run, and stands in front in a full round', async run(ctx) {
  const text = readFileSync(join(process.cwd(), sceneModule('supervisors', SCENE)!), 'utf8'), failures: string[] = [];
  const want = (label: string, expected: unknown, actual: unknown) => { if (JSON.stringify(actual) !== JSON.stringify(expected)) failures.push(`${label}: expected ${JSON.stringify(expected)}, observed ${JSON.stringify(actual)}`); };
  const start = Math.floor(Date.now() / 60_000) * 60_000; // a signature is stamped with the real time, so the rounds start there
  const at = (minute: number) => new Date(start + minute * 60_000);
  const judge = () => {
    const root = mkdtempSync(join(ctx.universeRoot, 'in-hand-')), signed: string[] = [], refuse = new Set<string>(), back = new Set<string>(), judged: string[] = [];
    let toLink: Record<string, string[]> = {}, runs = 0;
    const landed = IDS.map((id, i) => ({ id, pr: 301 + i, head: (i + 1).toString(16).repeat(40).slice(0, 40) }));
    const line = (id: string, n = 1): string => { const l = landed.find(x => x.id === id)!; return `E4 sim receipt — sim-scene-${String(n).repeat(16)}/1 · 칸 ${id} · 판 9.9.9 · pr=${l.pr} · head=${l.head} · supervisors/${SCENE} · rc 0`; };
    const cells = new Map<string, CellIn>(landed.map(({ id, pr }) => [id, { id, title: id, status: 'yellow', contract: contract(id), updatedAt: at(-60).toISOString(),
      evidence: `#${pr}\nE4 test 층 — runId ${id} · 칸 ${id} · 명령: bun test src/kit/requirement-judge/contract-review.test.ts · rc 0` }]));
    const facts = new Map<number, PrFacts>(landed.map(({ id, pr, head }) => [pr, { pr, merged: true, landedHead: head, files: [file], securityFindings: [],
      binding: { declared: [id], title: [], branch: [], pipeline: [], selfDeclared: true, evidence: [] }, reviewCoreClear: true, securityClear: true,
      receipt: { head, dir: root, focusedFiles: 1, focused: { pass: 1, fail: 0 }, focusedExit: 0, focusedList: [file], grade: 'L2' } } as PrFacts]));
    const write = (id: string, more: string, minute: number) => { const c = cells.get(id)!; cells.set(id, { ...c, evidence: `${c.evidence}\n${more}`, updatedAt: at(minute).toISOString() }); };
    const ports = { memory: fileMemory(join(root, 'state')), merged: new Set(facts.keys()), readCell: (id: string) => cells.get(id)!, freshFacts: () => facts,
      sign: (id: string, evidence: string, _expected: unknown, _by: unknown, commit: (go: () => void) => void) => { commit(() => { cells.set(id, { ...cells.get(id)!, status: 'green', evidence, updatedBy: 'JUDGE-BUTLER' }); signed.push(id); }); },
      desk: { submit: (kind: string, params: Record<string, string>) => ({ key: `${kind}-${params.cell}`, reused: false, status: 'queued' }), collect: () => [] },
      simLinks: { cells: () => { runs++; return Object.keys(toLink); }, line: (c: CellIn) => (toLink[c.id] ?? []).find(l => !(c.evidence ?? '').split('\n').includes(l)) ?? null, lines: (c: CellIn) => toLink[c.id] ?? [], append: (c: CellIn, l: string) => write(c.id, l, 1) },
      expireHolds: () => [], post: () => 1, answerHand: () => null, escalateHand: () => null, simSourceAt: () => text, doorHoldMs: 0,
      simSummaries: () => landed.filter(l => back.has(l.id)).flatMap(({ pr, head }) => [1, 2, 3, 4, 5].map(seed => ({ runId: `${pr}-${head.slice(0, 12)}-s${seed}-${SCENE}`,
        summary: { scenarios: (['legacy', 'graph'] as const).map(engine => ({ world: 'supervisors', scenario: SCENE, engine, seed, verdict: 'pass', actual: 'pass' })) } }))),
      judgeCriterion: async (input: Parameters<typeof quotingReader>[0]) => {
        if (!judged.includes(input.cellId)) judged.push(input.cellId);
        const answer = await quotingReader(input);
        return refuse.has(input.cellId) ? { ...answer, requirements: answer.requirements.map(q => ({ ...q, fulfilled: false, reason: 'The scene does not measure this' })) } : answer;
      } } as unknown as ButlerPorts;
    const view = (minute: number): ButlerView => ({ now: at(minute), version: '9.9.9', cells: IDS.map(id => cells.get(id)!), prFacts: facts, holds: [], blocks: [], hands: [] });
    const policy = <T>(run: () => Promise<T>): Promise<T> => withPolicies({ refusal_cache_max_age_min: 180 }, run);
    return { signed, refuse, back, judged, write, line, cell: (id: string) => cells.get(id)!, link: (l: Record<string, string[]>) => { toLink = l; }, runs: () => runs,
      one: (id: string, minute: number) => { runs = 0; return policy(() => decideReady({ cell: id, demand: 1, event: { kind: 'evidence', cell: id } }, view(minute), ports)); },
      round: (minute: number) => { judged.length = 0; return policy(() => runTick(view(minute), ports)); },
      leaveOver: (ids: string[]) => { const m = fileMemory(join(root, 'state')); m.writeState({ ...m.readState(), signCarry: ids }); } };
  };

  const came = judge(); came.back.add('P1'); came.link({ P1: [came.line('P1')] });
  await came.one('P1', 2);
  want('the receipt is written and the cell is signed in the same run', ['P1'], came.signed);
  want('the receipt stands on the cell', true, came.cell('P1').evidence!.includes(came.line('P1')));
  const two = judge(); two.back.add('P1'); two.link({ P1: [two.line('P1', 1), two.line('P1', 2)] });
  await two.one('P1', 2);
  want('two receipts, one written per run: signed all the same', ['P1'], two.signed);
  const no = judge(); no.back.add('P1'); no.refuse.add('P1'); no.link({ P1: [no.line('P1')] });
  const answer = await no.one('P1', 2);
  want('a reader who does not see the claim measured refuses, and says so', [[], true], [no.signed, [...answer?.signRefused ?? [], ...answer?.notSigned ?? []].length > 0]);
  want('a judged cell is not judged a second time in the same run', 2, no.runs());
  const plain = judge(); plain.back.add('P1');
  await plain.one('P1', 2);
  want('nothing to write: one run', [['P1'], 1], [plain.signed, plain.runs()]);
  const busy = judge(); busy.link({ P1: Array.from({ length: 30 }, (_, i) => `E4 sim receipt — other ${i}`) });
  await busy.one('P1', 2);
  want('a row that keeps changing ends the run', true, busy.runs() <= 9);

  const line = judge();
  await line.round(0); // nobody has a proof: all are refused and remembered
  for (const id of IDS) line.back.add(id);
  line.write('P4', line.line('P4'), 5); line.leaveOver(['P1', 'P2', 'P3']);
  await line.round(20);
  want('the cell with its proof in hand is judged first, before the left-over ones', 'P4', line.judged[0]);
  want('the others are signed too', IDS, [...line.signed].sort());
  const spent = judge(); await spent.round(0); for (const id of IDS) spent.back.add(id);
  spent.refuse.add('P4'); spent.write('P4', spent.line('P4'), 5); for (const id of ['P1', 'P2', 'P3']) spent.refuse.add(id);
  await spent.round(20); spent.refuse.delete('P1'); spent.write('P1', 'a new word from the owner', 30); spent.leaveOver(['P1']);
  await spent.round(40);
  want('a proof that was judged and refused gives up its place', false, spent.judged[0] === 'P4');
  ctx.recorder.event('judge.proof-in-hand', { one: came.signed, first: line.judged[0] });
  return failures.length ? simWorldFailure(failures.join(' ')) : { ok: true };
} }];
