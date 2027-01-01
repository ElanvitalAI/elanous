// SCENE-ANSWER-PRODUCT-BECOMES-A-REPAIR: a worker that finds the product does not keep its promise starts the repair instead of being retried.
// Real: nodeHarvest, harvestOutcomes, runGreenHands, liveHands, runHandDoor, submitAskFleet, fleet-conductor ledger, run-ledger.
// Synthetic: clock, board/git repo fixture, worker batch envelopes, and door CLI spawn.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { contractHash } from '../../../kit/cell-proof/index.js';
import { conductorOverflowFleet } from '../../../kit/fleet-conductor/external-goal.js';
import { ledgerPath, loadFleetConductorPolicy, nodeHarvest, readLedger, type ConductorPorts, type GoalRow } from '../../../kit/fleet-conductor/graph-nodes.js';
import type { GoalContract } from '../../../kit/goal-contract/index.js';
import { readHandsBook, runGreenHands, type HandCard, type HandsPolicy } from '../../../kit/grid/green-hands.js';
import { liveHands, runHandDoor, type HandAsk } from '../../../kit/grid/green-hands-live.js';
import type { PrepareCell } from '../../../kit/grid/green-prepare.js';
import type { NamedCell } from '../../../kit/grid/green-triage-live.js';
import { submitAskFleet } from '../../../self-dev/harness-ask-fleet.js';
import type { SimWorldScenario } from '../types.js';

const MIN = 60_000, HOUR = 60 * MIN, FILE = 'src/kit/widget.ts';
const POLICY: HandsPolicy = { goals: 24, round: 6, cells: 10, shared: 5, readFirst: 2, read: 0, doorMs: 45 * MIN, landMs: 48 * HOUR };
const contractOf = (cell: string, claim: string): GoalContract => {
  const proof = { kind: 'sim' as const, ref: `fleet/${cell}`, status: 'exists' as const };
  return {
    contract: 'goal-contract@1',
    sim: { device: 'fleet', status: 'exists' },
    core: [{ id: 'C1', claim, security4: 'none', proof }],
    edges: [{ id: 'E1', case: `When ${cell} has no input it stays unchanged`, expect: 'pinned', proof }],
    universe: [{ id: 'U1', universe: 'test', event: `An order for ${cell} arrives`, proof }],
  };
};

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SCENE-ANSWER-PRODUCT-BECOMES-A-REPAIR',
  title: 'A worker that finds the product does not keep its promise starts the repair instead of being retried',
  async run(ctx) {
    const root = mkdtempSync(join(ctx.universeRoot, 'sapbr-'));
    const repo = join(root, 'repo'), fleetDir = join(root, 'loop-agents/fleet-conductor');
    mkdirSync(repo, { recursive: true });
    mkdirSync(fleetDir, { recursive: true });
    writeFileSync(join(fleetDir, 'ledger.json'), JSON.stringify({ goals: {}, batches: {}, pregates: {} }));

    const git = (...args: string[]): string => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', '-C', repo, ...args], { encoding: 'utf8' }).trim();
    const put = (file: string, text: string): void => { mkdirSync(dirname(join(repo, file)), { recursive: true }); writeFileSync(join(repo, file), text); };
    git('init', '-q', '-b', 'main');
    put(FILE, 'export function checkWidget(x: number): boolean {\n  return x > 0;\n}\n');
    git('add', '-A');
    git('commit', '-qm', 'widget (#41)');
    const main = git('rev-parse', 'HEAD');

    let now = Date.parse('2026-12-28T04:15:00Z');
    const board: NamedCell[] = [];
    const cards: HandCard[] = [];
    const landed = new Set<number>();
    const doorCalls: string[][] = [];
    const brainReports: Array<{ host: string; ok: boolean; error?: string }> = [];
    const brainWorkeds: Array<{ host: string; ok: boolean; error?: string }> = [];
    let asks = 0;

    const addCell = (id: string, claim: string, sensitive = false, verdict = 'scene') => {
      const contract = contractOf(id, claim);
      board.push({ id, title: `Cell ${id}`, status: 'yellow', evidence: '#41', contract });
      cards.push({ cell: id, promise: '', organ: 'src/kit', sensitive, verdict, depth: 'D3', at: [`${FILE}:2`], why: `scene check for ${id}`, next: `verify ${id}`, when: now });
    };
    addCell('CELL-A', 'Widget rejects negative numbers and returns false', false);
    addCell('CELL-SENS', 'Payment token is never logged in plain text', true);
    addCell('CELL-FAIL', 'Widget formats zero cleanly', false);
    addCell('CELL-OLD', 'Legacy widget flag is still emitted', false);

    const needs = (): PrepareCell[] => board.filter(c => c.status === 'yellow').map(c => ({
      cell: c.id, promise: contractHash(c.contract as GoalContract), organ: 'src/kit', need: 'rescene', why: 'x', mark: 'x',
    }));

    const queue: Array<() => Promise<void>> = [];
    const command = async (args: readonly string[]): Promise<{ status: number; out: string; err: string }> => {
      doorCalls.push([...args]);
      if (args[0] !== 'harness') return { status: 0, out: '', err: '' };
      const runId = `run-${++asks}`;
      const fleet = conductorOverflowFleet({ dir: fleetDir, staleMin: 10, policy: {} as never, world: 'ops', version: 'ask', runId, now: () => new Date(now) });
      const goalText = readFileSync(args[2]!, 'utf8');
      const got = await submitAskFleet({ fleet, runId, goal: goalText, host: 'host-1', why: 'sim', seat: 'OP', terms: args.includes('--commit-only') ? { commitOnly: true } : null, append: () => {} });
      return got.ok ? { status: 0, out: JSON.stringify({ runId, substrate: 'fleet' }), err: '' } : { status: 1, out: '', err: got.refused };
    };

    const round = async () => {
      const list = needs();
      const roundCards = cards.map(c => ({ ...c, promise: list.find(n => n.cell === c.cell)?.promise ?? '' }));
      const ports = liveHands({
        root, repo, stampRoot: root, main, board,
        view: { of: () => ({ prs: [41] }) as never, named: new Map() },
        minutes: 120, now: () => now, needs: list, cards: roundCards,
        elsewhere: () => [], landed: pr => landed.has(pr),
        fleet: { dir: fleetDir, goals: () => readLedger({ dir: fleetDir }).goals },
        spawn: (from, to) => {
          queue.push(async () => {
            const ask = JSON.parse(readFileSync(from, 'utf8')) as HandAsk;
            const done: { status: number; out: string; err: string }[] = [];
            let missing: readonly string[] | undefined;
            for (;;) {
              let n = 0;
              missing = undefined;
              const said = await runHandDoor(ask, {
                run: args => { if (n < done.length) return done[n++]!; missing ??= args; return { status: 0, out: '', err: '' }; },
                reader: async () => ({ state: 'done', summary: '', reply: '{"less":false,"why":"ok"}', sessionId: 's-1', answeredBy: [{ provider: 'openai', model: 'gpt-5' }] }),
              });
              if (!missing) { writeFileSync(to, JSON.stringify(said)); break; }
              done.push(await command(missing));
            }
          });
          return 90_000 + queue.length;
        },
      });
      const res = await runGreenHands(root, ports, POLICY);
      while (queue.length) await queue.shift()!();
      return res;
    };

    const harvestBatch = (batchId: string, envelopes: Array<{ id: string; state: string; summary: string; reply?: string; brainRan?: string }>) => {
      now += 2 * MIN;
      const l = readLedger({ dir: fleetDir });
      const resolvedEnvelopes = envelopes.map(e => {
        const g = l.goals[e.id] ?? Object.values(l.goals).find(x => x.contract?.goal === e.id || x.goal?.includes(`"${e.id}"`) || x.goal?.includes(`goal: ${e.id}`));
        const goalId = g ? g.id : e.id;
        if (g) {
          g.status = 'placed';
          g.batch = batchId;
          g.host = 'host-1';
        }
        return {
          ...e,
          id: goalId,
          summary: e.summary.replaceAll(`CAPSULE_NO_CHANGE ${e.id} `, `CAPSULE_NO_CHANGE ${goalId} `),
        };
      });
      l.batches[batchId] = {
        id: batchId, host: 'host-1', goals: resolvedEnvelopes.map(e => e.id), at: new Date(now - MIN).toISOString(),
        state: 'placed', account: null, executionPath: 'capsule', hostClass: 'local', goalKinds: {},
        brain: { route: 'codex', payer: 'codex', account: 'acct-1' },
      };
      writeFileSync(ledgerPath({ dir: fleetDir }), JSON.stringify(l));
      const ports = {
        hosts: () => ['host-1'],
        readBatch: () => JSON.stringify({ envelopes: resolvedEnvelopes }),
        prView: () => null,
        crossStatus: () => new Map(),
        mainSubjectsRead: () => [],
        boardList: () => [],
        brainReport: (host: string, _brain: unknown, res: { ok: boolean; error?: string }) => { brainReports.push({ host, ...res }); },
        brainWorked: (host: string, _brain: unknown, res: { ok: boolean; error?: string }) => { brainWorkeds.push({ host, ...res }); },
      } as unknown as ConductorPorts;
      nodeHarvest({ dir: fleetDir, now: new Date(now), ports, policy: loadFleetConductorPolicy(), runId: 'sim' });
      return readLedger({ dir: fleetDir });
    };
    const goalByContract = (l: ReturnType<typeof readLedger>, name: string) => l.goals[name] ?? Object.values(l.goals).find(g => g.contract?.goal === name || g.goal?.includes(`"${name}"`) || g.goal?.includes(`goal: ${name}`));

    // Round 1: green-hands opens scene goals for CELL-A, CELL-SENS, CELL-FAIL, CELL-OLD.
    await round();
    await round();
    const book1 = readHandsBook(root);
    assert.deepEqual(book1.goals.map(g => g.kind), ['scene', 'scene', 'scene', 'scene']);

    // Harvest batch b1:
    // - GREEN-SCENE-CELL-A: long finding (>600 chars) in bold **PRODUCT:** in the middle of a longer answer, no commit (C1, E2)
    // - GREEN-SCENE-CELL-SENS: PRODUCT: finding on sensitive cell, no commit (C1)
    // - GREEN-SCENE-CELL-FAIL: mentions word "product" in prose, no PRODUCT: line, no commit (E1, E2)
    const longDetail = 'x'.repeat(1100);
    const findingA = `src/self-implement/orchestrator.ts:5833 skips negative check — ${longDetail}`;
    const findingSens = `src/kit/grid/review-wave.ts:314 logs token in error path`;
    const l1 = harvestBatch('b1', [
      {
        id: 'GREEN-SCENE-CELL-A',
        state: 'failed',
        summary: `agent exited with code 1: no-commit-after-2-nudges\nCAPSULE_NO_CHANGE GREEN-SCENE-CELL-A base=${main}`,
        reply: `I inspected the widget code and ran the scene.\n**PRODUCT:** ${findingA}\nI made no commits as instructed.`,
        brainRan: 'gpt-5',
      },
      {
        id: 'GREEN-SCENE-CELL-SENS',
        state: 'failed',
        summary: `agent exited with code 1: no-commit-after-2-nudges\nCAPSULE_NO_CHANGE GREEN-SCENE-CELL-SENS base=${main}`,
        reply: `PRODUCT: ${findingSens}`,
        brainRan: 'gpt-5',
      },
      {
        id: 'GREEN-SCENE-CELL-FAIL',
        state: 'failed',
        summary: `agent exited with code 1: no-commit-after-2-nudges\nCAPSULE_NO_CHANGE GREEN-SCENE-CELL-FAIL base=${main}`,
        reply: `I checked the product and it did not work as expected.`,
        brainRan: 'gpt-5',
      },
    ]);

    // C1 / E2 assertions on harvest:
    const gSceneA = goalByContract(l1, 'GREEN-SCENE-CELL-A')!;
    const gSceneSens = goalByContract(l1, 'GREEN-SCENE-CELL-SENS')!;
    const gSceneFail = goalByContract(l1, 'GREEN-SCENE-CELL-FAIL')!;
    const outA = l1.batches.b1!.outcomes!.find(o => o.goal === gSceneA.id);
    const outSens = l1.batches.b1!.outcomes!.find(o => o.goal === gSceneSens.id);
    const outFail = l1.batches.b1!.outcomes!.find(o => o.goal === gSceneFail.id);
    assert.equal(outA?.class, 'product-finding', `expected product-finding, got ${outA?.class}`);
    assert.ok(outA!.reason.includes(findingA), 'PRODUCT: finding text (>1100 chars) must be kept whole');
    assert.equal(outSens?.class, 'product-finding');
    assert.notEqual(outFail?.class, 'product-finding', 'mere mention of word product must stay a failure');
    assert.equal(gSceneA.status, 'done', 'scene goal with PRODUCT: must not be retried');
    assert.equal(gSceneSens.status, 'done');
    assert.equal(gSceneFail.status, 'autopsy', 'goal without PRODUCT: line must go to autopsy for retry');
    // Host / brain must not be penalized for PRODUCT: outcomes, only for CELL-FAIL:
    assert.equal(brainReports.filter(r => !r.ok).length, 1, 'only CELL-FAIL should count against brain');
    assert.ok(brainWorkeds.filter(r => !r.ok).length <= 1, 'PRODUCT: findings must not count against brainWorked');

    // Round 2: green-hands reads the results -> opens ONE product goal for CELL-A and ONE for CELL-SENS (sensitive).
    await round();
    await round();
    const book2 = readHandsBook(root);
    const prodA = book2.goals.find(g => g.kind === 'product' && g.cells.includes('CELL-A'));
    const prodSens = book2.goals.find(g => g.kind === 'product' && g.cells.includes('CELL-SENS'));
    assert.ok(prodA, 'green-hands must open a product goal for CELL-A');
    assert.ok(prodSens, 'green-hands must open a product goal for CELL-SENS');
    assert.equal(prodSens!.sensitive, true, 'sensitive cell must stay marked sensitive');
    const l2 = readLedger({ dir: fleetDir });
    const fleetProdA = Object.values(l2.goals).find(g => g.askRunId === prodA!.run);
    const fleetProdSens = Object.values(l2.goals).find(g => g.askRunId === prodSens!.run);
    assert.ok(fleetProdA?.goal?.includes(findingA), 'product goal text must include the PRODUCT: finding');
    assert.ok(fleetProdA?.goal?.includes('Widget rejects negative numbers and returns false'), 'product goal text must include the cell promise');
    assert.ok(fleetProdSens?.goal?.startsWith('Read first: DIRECTOR'), 'sensitive product goal must keep Read first: DIRECTOR');

    // Sensitive cell product goal opens a PR -> green-hands opens a hold goal for DIRECTOR.
    const l2b = readLedger({ dir: fleetDir });
    l2b.goals[fleetProdSens!.id]!.pr = 91;
    writeFileSync(ledgerPath({ dir: fleetDir }), JSON.stringify(l2b));
    await round();
    await round();
    assert.ok(doorCalls.some(c => c[0] === 'land' && c[1] === 'hold' && c[2] === '91'), 'sensitive product PR must be held for DIRECTOR');

    // C2: A second scene goal of CELL-A ends with another PRODUCT: finding while prodA is open -> added to prodA, opens nothing.
    const l2c = readLedger({ dir: fleetDir });
    const secondSceneId = 'GREEN-SCENE-CELL-A-SECOND';
    l2c.goals[secondSceneId] = {
      ...goalByContract(l2c, 'GREEN-SCENE-CELL-A')!,
      id: secondSceneId,
      askRunId: 'run-second-a',
      status: 'placed',
    } as GoalRow;
    writeFileSync(ledgerPath({ dir: fleetDir }), JSON.stringify(l2c));
    harvestBatch('b2', [{
      id: secondSceneId,
      state: 'failed',
      summary: `agent exited with code 1: no-commit-after-2-nudges\nCAPSULE_NO_CHANGE ${secondSceneId} base=${main}`,
      reply: 'PRODUCT: src/kit/widget.ts:2 also misses NaN',
      brainRan: 'gpt-5',
    }]);
    // Simulate a second scene goal in book with that runId, then run green-hands round:
    const bookBeforeDup = readHandsBook(root);
    bookBeforeDup.goals.push({
      id: 'green-hands-dup-a', kind: 'scene', cells: ['CELL-A'],
      promises: { 'CELL-A': prodA!.promises['CELL-A']! }, at: now, run: 'run-second-a',
    });
    writeFileSync(join(root, 'loop-agents/grid/green-hands.json'), JSON.stringify(bookBeforeDup));
    await round();
    const bookAfterDup = readHandsBook(root);
    const openProdA = bookAfterDup.goals.filter(g => g.kind === 'product' && g.cells.includes('CELL-A'));
    assert.equal(openProdA.length, 1, 'second finding for a cell with an open product goal must open nothing');
    assert.ok(openProdA[0]!.findings?.some(f => f.includes('also misses NaN')), 'second finding must be added to the open product goal');

    // C2: When prodA lands, the scene goal of CELL-A is asked again once.
    const l3 = readLedger({ dir: fleetDir });
    l3.goals[fleetProdA!.id]!.status = 'done';
    l3.goals[fleetProdA!.id]!.pr = 92;
    writeFileSync(ledgerPath({ dir: fleetDir }), JSON.stringify(l3));
    landed.add(92);
    const asksBeforeReask = asks;
    await round();
    await round();
    const bookAfterLand = readHandsBook(root);
    const reasked = bookAfterLand.goals.filter(g => g.kind === 'scene' && g.cells.includes('CELL-A'));
    assert.equal(reasked.length, 1, 'after product goal lands, scene goal of that cell is asked again once');
    assert.equal(asks, asksBeforeReask + 1, 'scene goal should be asked exactly once');
    // Running another round does not ask a second scene goal:
    await round();
    assert.equal(asks, asksBeforeReask + 1, 'subsequent round must not re-ask again');

    // E1/PAST: A product goal for CELL-OLD ends with PAST: and no commit -> goes to text road, not retry.
    const l4 = readLedger({ dir: fleetDir });
    const prodOldId = 'PROMISE-KEPT-CELL-OLD';
    l4.goals[prodOldId] = {
      ...goalByContract(l4, 'GREEN-SCENE-CELL-A')!,
      id: prodOldId,
      askRunId: 'run-past-old',
      status: 'placed',
    } as GoalRow;
    writeFileSync(ledgerPath({ dir: fleetDir }), JSON.stringify(l4));
    const l4After = harvestBatch('b3', [{
      id: prodOldId,
      state: 'failed',
      summary: `agent exited with code 1: no-commit-after-2-nudges\nCAPSULE_NO_CHANGE ${prodOldId} base=${main}`,
      reply: '**PAST:** replaced by new-widget.ts flag',
      brainRan: 'gpt-5',
    }]);
    assert.equal(l4After.batches.b3!.outcomes!.find(o => o.goal === prodOldId)?.class, 'past-promise');
    assert.equal(l4After.goals[prodOldId]!.status, 'done');

    const bookBeforePast = readHandsBook(root);
    bookBeforePast.goals.push({
      id: 'green-hands-past-old', kind: 'product', cells: ['CELL-OLD'],
      promises: { 'CELL-OLD': needs().find(n => n.cell === 'CELL-OLD')!.promise }, at: now, run: 'run-past-old',
    });
    writeFileSync(join(root, 'loop-agents/grid/green-hands.json'), JSON.stringify(bookBeforePast));
    await round();
    await round();
    const bookAfterPast = readHandsBook(root);
    const textOld = bookAfterPast.goals.find(g => g.kind === 'text' && g.cells.includes('CELL-OLD'));
    assert.ok(textOld, 'PAST: on a product goal must send the cell to the text road');

    // Also verify 2,000-character policy cap on PRODUCT: finding text:
    const overLimitFinding = `src/kit/widget.ts:1 ${'z'.repeat(2400)}`;
    const l5 = harvestBatch('b4', [{
      id: secondSceneId,
      state: 'failed',
      summary: `agent exited with code 1: no-commit-after-2-nudges\nCAPSULE_NO_CHANGE ${secondSceneId} base=${main}`,
      reply: `PRODUCT: ${overLimitFinding}`,
      brainRan: 'gpt-5',
    }]);
    const cappedOut = l5.batches.b4!.outcomes!.find(o => o.goal === secondSceneId);
    assert.equal(cappedOut?.class, 'product-finding');
    assert.equal(cappedOut!.reason.length, 2000, 'PRODUCT: finding text must be capped at 2,000 characters');

    ctx.recorder.event('passed', { asks, productFindings: 2, pastPromise: 1 });
    return { ok: true as const };
  },
}];
