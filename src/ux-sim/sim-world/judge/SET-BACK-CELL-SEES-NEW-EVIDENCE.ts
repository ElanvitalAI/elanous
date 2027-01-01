import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { gitAt, SMART_MERGE_IDENTITY } from '../../../git-fs/smart-run.js';
import { runTick, type ButlerPorts } from '../../../judge-butler/body.js';
import type { CellIn, PrFacts } from '../../../judge-butler/done-when.js';
import { fileMemory } from '../../../judge-butler/memory.js';
import type { Measurement } from '../../../kit/undo-records/assessment.js';
import { currentHashes, rowTextHash, writeUndoStore, type RowParts } from '../../../kit/undo-records/store.js';
import type { SimWorldScenario } from '../types.js';

/** Source: 12-25, the full review of the change that let a new sealed undo record reopen a set-back cell. That change stopped looking at
 *  the pull request head and the receipt, so a set-back cell with a new receipt waited for ever.
 *  The world is real judge ticks over the judge's saved state: a cell is signed, set back, and then its evidence changes or does not. */
export const simWorldScenarios: SimWorldScenario[] = [{
  id: 'SET-BACK-CELL-SEES-NEW-EVIDENCE', title: 'A cell that was set back is judged again when its pull request head or receipt changes',
  async run(ctx) {
    const fails: string[] = [], check = (what: string, expected: unknown, observed: unknown) => {
      if (JSON.stringify(expected) !== JSON.stringify(observed)) fails.push(`${what}: expected ${JSON.stringify(expected)}, observed ${JSON.stringify(observed)}`);
    };
    const day = Date.parse('2026-12-25T00:00:00Z'), pr = 61000 + ctx.seed, sha = (c: string) => c.repeat(40);
    const factsOf = (head: string, host: string, of = pr): Map<number, PrFacts> => new Map([[of, { pr: of, merged: true, landedHead: head, files: ['src/a.ts', 'src/a.test.ts'], securityFindings: [],
      binding: { declared: [`C-${pr}`], title: [], branch: [], pipeline: [], selfDeclared: true, evidence: [] }, reviewCoreClear: true, securityClear: true,
      receipt: { head, dir: `PREGATE-GREEN/${of}-${head.slice(0, 12)}-${host}`, focusedFiles: 1, focused: { pass: 3, fail: 0 }, grade: 'L2', focusedExit: 0 } } as unknown as PrFacts]]);
    const portsOf = (memory: ReturnType<typeof fileMemory>, cell: () => CellIn, put: (cell: CellIn) => void, facts: () => Map<number, PrFacts>, cellReviewContext?: { stateRoot: string; repo: string; main: string }) => () => ({
      memory, merged: new Set(facts().keys()), readCell: cell, freshFacts: facts, post: () => null, expireHolds: () => [], answerHand: () => null, escalateHand: () => null, ...(cellReviewContext ? { cellReviewContext } : {}),
      sign: (_id: string, evidence: string) => put({ ...cell(), status: 'green', evidence, updatedBy: 'JUDGE-BUTLER' }),
      decomposeCriterion: async (_id: string, text: string) => ({ trusted: true, requirements: [{ id: 'R1', text, classification: 'must' }] }),
      judgeCriterion: async (input: { requirements: readonly { id: string }[]; evidence: readonly { id: string }[] }) => ({ trusted: true, policyVersion: 'sim',
        requirements: input.requirements.map(r => ({ id: r.id, classification: 'must', fulfilled: true, evidenceIds: [input.evidence[0]!.id], reason: 'simulated receipt' })) }) } as unknown as ButlerPorts);
    for (const form of ['saved now', 'saved before undo records counted', 'saved without its evidence'] as const) for (const change of ['receipt', 'head', 'nothing'] as const) {
      const home = join(ctx.universeRoot, `${form}-${change}`.replaceAll(' ', '-')); mkdirSync(home, { recursive: true });
      const memory = fileMemory(home), id = `C-${pr}`; memory.setLevel('live', 'OP', 'simulated round', new Date(day));
      let facts = factsOf(sha('a'), 'one'), minute = 0;
      let cell: CellIn = { id, title: id, status: 'yellow', owner: 'SIM', evidence: `#${pr} merged`, doneCriterion: 'focused tests pass on the landed head', updatedAt: new Date(day).toISOString(), updatedBy: 'SIM' };
      const ports = portsOf(memory, () => cell, next => { cell = next; }, () => facts);
      const tick = async () => { minute += 200; return (await runTick({ now: new Date(day + minute * 60_000), version: 'sim', cells: [cell], prFacts: facts, holds: [], blocks: [], hands: [] }, ports())).signed.length; };
      check(`${form}, ${change}: signatures before the cell is set back`, 1, await tick());
      cell = { ...cell, status: 'yellow', evidence: `#${pr} merged`, updatedBy: 'OWNER', updatedAt: new Date(day + minute * 60_000).toISOString() };
      check(`${form}, ${change}: signatures in the round that sees it set back`, 0, await tick());
      const state = memory.readState();
      if (form === 'saved before undo records counted') state.vetoFp = { [id]: (JSON.parse(state.vetoFp![id]!.slice('undo:'.length)) as string[])[0]! };
      if (form === 'saved without its evidence') delete state.vetoFp;
      memory.writeState(state);
      check(`${form}, ${change}: signatures while its evidence is the same`, 0, await tick());
      if (change === 'receipt') facts = factsOf(sha('a'), 'two');
      if (change === 'head') facts = factsOf(sha('b'), 'one');
      check(`${form}, signatures after a change of ${change}`, change === 'nothing' || form === 'saved without its evidence' ? 0 : 1, await tick());
    }
    // A sealed undo baseline does not hide a new receipt or other new evidence.
    const repo = join(ctx.universeRoot, 'repo'), scene = 'judge/SIM-PROOF', product = 'src/a.ts';
    const git = (...args: string[]) => { const r = gitAt(repo)([...SMART_MERGE_IDENTITY, ...args]); if (r.status !== 0) throw new Error(r.stderr); return r.stdout.trim(); };
    const files = { [product]: 'export const kept = true;\n', 'src/ux-sim/sim-world/judge/SIM-PROOF.ts': 'export const seen = 1;\n',
      'src/ux-sim/worlds/packs/judge/SIM-PROOF.yaml': 'schema: 1\nworld: judge\nscenarios:\n  - id: SIM-PROOF\n    module: src/ux-sim/sim-world/judge/SIM-PROOF.ts\n' };
    for (const [file, text] of Object.entries(files)) { mkdirSync(dirname(join(repo, file)), { recursive: true }); writeFileSync(join(repo, file), text); }
    git('init', '-q'); git('add', '.'); git('commit', '-qm', 'landed'); const main = git('rev-parse', 'HEAD'), hashes = currentHashes(repo, main, scene, [product]);
    for (const change of ['only a new receipt', 'a new repair pull request', 'only a new sealed record', 'nothing'] as const) {
      const home = join(ctx.universeRoot, `sealed-${change}`.replaceAll(' ', '-')); mkdirSync(home, { recursive: true });
      const memory = fileMemory(home), id = `C-${pr}`; memory.setLevel('live', 'OP', 'simulated round', new Date(day));
      const seal = (parts: string[]) => {
        const row: RowParts = { cell: id, row: 'C1', textHash: rowTextHash('The value is kept'), scene, parts: parts.map(text => ({ text })), at: new Date(day).toISOString() };
        writeUndoStore(home, [row], parts.map((part): Measurement => ({ cell: id, row: 'C1', part, rowHash: row.textHash, ...hashes, scene, commit: main,
          patch: `--- a/${product}\n+++ b/${product}\n@@ -1 +1 @@\n-export const kept = true;\n+export const kept = false;\n`,
          firstRedLine: `C1 ${part} failed`, greenSeeds: [1, 2, 3, 4, 5], without: 'red', server: 'sim', time: new Date(day).toISOString() })));
      };
      seal(['kept']);
      let facts = factsOf(sha('a'), 'one'), minute = 0;
      let cell: CellIn = { id, title: id, status: 'yellow', owner: 'SIM', evidence: `#${pr} merged`, doneCriterion: 'focused tests pass on the landed head', updatedAt: new Date(day).toISOString(), updatedBy: 'SIM' };
      const ports = portsOf(memory, () => cell, next => { cell = next; }, () => facts, { stateRoot: home, repo, main });
      const tick = async () => { minute += 200; return (await runTick({ now: new Date(day + minute * 60_000), version: 'sim', cells: [cell], prFacts: facts, holds: [], blocks: [], hands: [] }, ports())).signed.length; };
      check(`sealed, ${change}: signatures before the cell is set back`, 1, await tick());
      cell = { ...cell, status: 'yellow', evidence: `#${pr} merged`, updatedBy: 'OWNER', updatedAt: new Date(day + minute * 60_000).toISOString() };
      check(`sealed, ${change}: signatures in the round that sees it set back`, 0, await tick());
      check(`sealed, ${change}: the state holds what was sealed`, true, !!memory.readState().vetoContentFp?.[id]);
      if (change === 'only a new receipt') facts = factsOf(sha('a'), 'two');
      if (change === 'only a new sealed record') seal(['kept', 'kept after a restart']);
      if (change === 'a new repair pull request') {
        const repair = factsOf(sha('c'), 'one', pr + 1); facts = new Map([...facts, ...repair]);
        cell = { ...cell, evidence: `#${pr} merged\n#${pr + 1} merged` };
      }
      check(`sealed, signatures after ${change}`, change === 'only a new receipt' || change === 'a new repair pull request' || change === 'only a new sealed record' ? 1 : 0, await tick());
    }
    ctx.recorder.event('judge.setback.reopened', { failures: fails.length });
    return fails.length ? { ok: false, diff: fails.join('. ') } : { ok: true };
  },
}];
