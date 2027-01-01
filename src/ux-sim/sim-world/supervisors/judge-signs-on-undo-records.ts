import { Command } from 'commander';
import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { registerSimCommands } from '../../../cli/sim-cli.js';
import { sceneRunner } from '../../../kit/undo-records/measure.js';
import { runTick, type ButlerPorts, type ButlerView } from '../../../judge-butler/body.js';
import type { CellIn, PrFacts } from '../../../judge-butler/done-when.js';
import { fileMemory } from '../../../judge-butler/memory.js';
import { assessRow } from '../../../kit/undo-records/assessment.js';
import { currentHashes, readUndoStore, rowTextHash } from '../../../kit/undo-records/store.js';
import { sealedOnly } from '../../../kit/undo-records/seal.js';
import { undoRowRound } from '../../../kit/requirement-judge/undo-row-review.js';
import type { GoalContract } from '../../../kit/goal-contract/index.js';
import { gitSceneSourceAt } from '../../../kit/requirement-judge/sim-evidence-scenes.js';
import { releaseSteps } from '../../../release-loop/release-graph-exec.js';
import type { SimWorldScenario, SimWorldScenarioOutcome } from '../types.js';

const ID = 'JUDGE-SIGNS-ON-UNDO-RECORDS';
const CELL = 'REVIEW-HEAD-READ-ONCE';
const OTHER = 'OTHER-CELL';
const SCENE = 'supervisors/SETTLED-FORMULA-ONE';
const NONCOUNTING_SCENE = 'supervisors/UNDO-MEASURE-WRITES-THE-RECORD';
const PRODUCT = 'src/kit/requirement-judge/contract-evidence.ts';
const SCENE_FILE = 'src/ux-sim/sim-world/supervisors/settled-formula-one.ts';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: ID,
  title: 'The judge signs only after every completion row part has a measured undo record',
  async run(ctx) {
    // Run the measuring door in a private process: tmpdir() is process-global and
    // changing TMPDIR in this process would race other concurrently running scenes.
    if (process.env.JUDGE_UNDO_SCENE_WORKER !== '1') {
      mkdirSync(ctx.universeRoot, { recursive: true });
      const worker = mkdtempSync(join(ctx.universeRoot, 'judge-undo-worker-'));
      const resultFile = join(worker, 'result.json');
      try {
        const script = `import { writeFileSync } from 'node:fs'; const { simWorldScenarios } = await import(${JSON.stringify(import.meta.path)}); const events = []; const result = await simWorldScenarios[0].run({ universeRoot: ${JSON.stringify(ctx.universeRoot)}, seed: ${JSON.stringify(ctx.seed)}, recorder: { event: (...args) => events.push(args) } }); writeFileSync(${JSON.stringify(resultFile)}, JSON.stringify({ result, events }));`;
        execFileSync('bun', ['-e', script], { cwd: process.cwd(), timeout: 300_000, stdio: ['ignore', 'pipe', 'pipe'], env: { NODE_ENV: process.env.NODE_ENV ?? 'test', PATH: process.env.PATH, HOME: worker, TMPDIR: worker, BUN_INSTALL_CACHE_DIR: join(worker, 'bun-cache'), ELANOUS_TEST_FAKE_LLM: '1', JUDGE_UNDO_SCENE_WORKER: '1' } });
        const output = JSON.parse(readFileSync(resultFile, 'utf8')) as { result: SimWorldScenarioOutcome; events: [string, Record<string, unknown>][] };
        for (const [name, data] of output.events) ctx.recorder.event(name, data);
        return output.result;
      } catch (err) {
        const e = err as { message?: string; stderr?: Buffer; stdout?: Buffer };
        return { ok: false, reason: 'worker failed', diff: `${e.message ?? String(err)} :: stderr=${e.stderr?.toString().slice(-1000) ?? ''} :: stdout=${e.stdout?.toString().slice(-500) ?? ''}` };
      } finally {
        rmSync(worker, { recursive: true, force: true });
      }
    }
    const root = join(ctx.universeRoot, `judge-signs-undo-${ctx.seed}`);
    const origin = join(root, 'origin');
    const installedHome = join(root, 'installed-home');
    const repo = join(installedHome, 'source', 'elanous-agent');
    const runtimeDir = join(root, 'runtime');
    const state = join(root, 'state');
    const calls: string[] = [];
    const measurementPaths: string[] = [];
    const failures: string[] = [];
    const gitAt = (dir: string, ...args: string[]) => execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
    const git = (...args: string[]) => gitAt(repo, ...args);
    const putAt = (dir: string, path: string, text: string) => {
      const file = join(dir, path);
      mkdirSync(file.slice(0, file.lastIndexOf('/')), { recursive: true });
      writeFileSync(file, text);
    };
    const put = (path: string, text: string) => putAt(repo, path, text);
    const check = (name: string, value: unknown) => { if (!value) failures.push(name); };
    const productSource = readFileSync(join(process.cwd(), PRODUCT), 'utf8').replace(/\s*$/u, '\n');
    const productLine = productSource.split('\n').length;
    const patch = (from: string, to: string) => `diff --git a/${PRODUCT} b/${PRODUCT}\n--- a/${PRODUCT}\n+++ b/${PRODUCT}\n@@ -${productLine} +${productLine} @@\n-${from}\n+${to}\n`;
    const commit = (message: string) => { git('add', '.'); git('commit', '-qm', message); return git('rev-parse', 'HEAD'); };

    try {
      mkdirSync(origin, { recursive: true });
      mkdirSync(join(installedHome, 'source'), { recursive: true });
      mkdirSync(runtimeDir, { recursive: true });
      execFileSync('bash', ['-c', 'set -o pipefail; git -C "$1" archive HEAD -- . ":!docs" ":!test" ":!apps/pwa" ":!src/ux-sim/worlds/packs" ":!src/ux-sim/worlds/expect" ":!src/ux-sim/sim-world/desktop" ":!src/ux-sim/sim-world/browser" ":!src/ux-sim/sim-world/elan-organ" ":!src/ux-sim/sim-world/elan" ":!src/ux-sim/sim-world/els" ":!src/ux-sim/sim-world/enterprise" | tar -xf - -C "$2"', 'runtime', process.cwd(), runtimeDir], { stdio: 'ignore', timeout: 180_000 });
      mkdirSync(join(runtimeDir, 'src/ux-sim/sim-world/desktop'), { recursive: true });
      cpSync(join(process.cwd(), 'src/ux-sim/sim-world/desktop/pavilion-three.ts'), join(runtimeDir, 'src/ux-sim/sim-world/desktop/pavilion-three.ts'));
      writeFileSync(join(runtimeDir, 'src/ux-sim/worlds/sim-world-expect.json'), JSON.stringify({ schema: 1, entries: {} }));
      gitAt(origin, 'init', '-q', '-b', 'main');
      gitAt(origin, 'config', 'user.name', 'Sim');
      gitAt(origin, 'config', 'user.email', 'sim@example.invalid');
      putAt(origin, PRODUCT, `${productSource}export const gitProcesses = 1;\n`);
      putAt(origin, SCENE_FILE, `import { gitProcesses } from '../../../kit/requirement-judge/contract-evidence.js';
export const simWorldScenarios = [{ id: 'SETTLED-FORMULA-ONE', async run(ctx) {
  ctx.recorder.event('undo.number', { part: 'the number of git processes', value: gitProcesses });
  if (gitProcesses >= 2) return { ok: false, diff: 'the number of git processes must stay below 2' };
  return { ok: true };
} }];\n`);
      putAt(origin, 'src/ux-sim/worlds/sim-world-expect.json', JSON.stringify({ schema: 1, entries: {} }));
      putAt(origin, 'src/ux-sim/worlds/packs/supervisors/SETTLED-FORMULA-ONE.yaml', `schema: 1\nworld: supervisors\nscenarios:\n  - { id: SETTLED-FORMULA-ONE, module: ${SCENE_FILE} }\n`);
      const nonCountingFile = 'src/ux-sim/sim-world/supervisors/UNDO-MEASURE-WRITES-THE-RECORD.ts';
      putAt(origin, nonCountingFile, `export const simWorldScenarios = [{ id: 'UNDO-MEASURE-WRITES-THE-RECORD', async run() { return { ok: true }; } }];\n`);
      putAt(origin, 'src/ux-sim/worlds/packs/supervisors/UNDO-MEASURE-WRITES-THE-RECORD.yaml', `schema: 1\nworld: supervisors\nscenarios:\n  - { id: UNDO-MEASURE-WRITES-THE-RECORD, module: ${nonCountingFile} }\n`);
      gitAt(origin, 'add', '.');
      gitAt(origin, 'commit', '-qm', 'fixture main (#53113)');
      execFileSync('git', ['clone', '-q', origin, repo], { stdio: 'ignore' });
      git('config', 'user.name', 'Sim');
      git('config', 'user.email', 'sim@example.invalid');
      const main = git('rev-parse', 'HEAD');

      const undoPatch = patch('export const gitProcesses = 1;', 'export const gitProcesses = 2;');
      const proof = { kind: 'sim', ref: SCENE, status: 'exists' } as const;
      const texts = { C1: 'The git process count is kept below two', E1: 'The git process count does not increase', U1: 'The number of git processes is counted by REVIEW-HEAD-READ-ONCE' };
      const contract: GoalContract = { contract: 'goal-contract@1', sim: { device: 'supervisors', status: 'exists' },
        core: [{ id: 'C1', claim: texts.C1, security4: 'none', proof }],
        edges: [{ id: 'E1', case: texts.E1, expect: 'pinned', proof }],
        universe: [{ id: 'U1', universe: 'test', event: texts.U1, proof }] };
      const rows = Object.entries(texts).map(([row, text]) => ({
        cell: CELL, row, text: row === 'U1' ? `test: ${text}` : text, scene: SCENE,
        parts: [{ text: 'the number of git processes', number: { op: 'lt' as const, value: 2 }, patch: undoPatch }],
      }));
      const proposals = join(root, 'proposals.json');
      writeFileSync(proposals, JSON.stringify({ rows: [...rows, { cell: 'UNLANDED-CELL', row: 'C1', text: texts.C1, scene: SCENE, parts: [{ text: 'the number of git processes', number: { op: 'lt' as const, value: 2 }, patch: undoPatch }] }] }));
      const makeCli = (stateRoot: string, failAfterBaseline = false, useInstalledCheckout = false, fastRecovery = false) => {
      let runs = 0;
      const cli = new Command().exitOverride();
      registerSimCommands(cli, {
        undoMeasure: {
          ...(useInstalledCheckout ? { start: join(root, 'not-a-git-dir'), home: installedHome } : { repo }),
          stateRoot,
          onHq: false,
          evidenceOf: cell => cell === 'UNLANDED-CELL' ? '#99999' : '#53113 #53212 #53324 #53350',
          ports: {
            run(checkout, _scene, seeds) {
              measurementPaths.push(checkout);
              if (failAfterBaseline && ++runs === 1) throw new Error('injected measurement interruption');
              if (fastRecovery) {
                if (_scene === NONCOUNTING_SCENE) {
                  const res = { status: 'green' as const, firstRedLine: '', runId: `fast-noncount-${++runs}`, numbers: {} };
                  calls.push(`${seeds.join(',')}:undefined:green:`);
                  return res;
                }
                const value = Number(/export const gitProcesses = (\d+)/u.exec(readFileSync(join(checkout, PRODUCT), 'utf8'))?.[1]);
                return value >= 2
                  ? { status: 'red', firstRedLine: 'the number of git processes must stay below 2', runId: `fast-red-${runs}`, numbers: { 'the number of git processes': value } }
                  : { status: 'green', firstRedLine: '', runId: `fast-green-${runs}`, numbers: { 'the number of git processes': value } };
              }
              try {
                cpSync(runtimeDir, checkout, { recursive: true, force: false, errorOnExist: false });
                const dependencies = join(process.cwd(), 'node_modules');
                if (!existsSync(join(checkout, 'node_modules'))) symlinkSync(dependencies, join(checkout, 'node_modules'), 'dir');
                const scenePath = join(checkout, SCENE_FILE);
                const launch = ((args: readonly string[], opts: { stateDir: string; cwd: string }) => {
                  const runSeeds = args[args.indexOf('--seeds') + 1]!.split(',').map(Number);
                  const runner = `import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { simWorldScenarios } from ${JSON.stringify(scenePath)};
const runs = [];
for (const seed of ${JSON.stringify(runSeeds)}) {
  const runId = 'inline-s' + seed;
  const dir = join(${JSON.stringify(opts.stateDir)}, 'sim-world', runId, 'SETTLED-FORMULA-ONE');
  mkdirSync(dir, { recursive: true });
  const events = [];
  const res = await simWorldScenarios[0].run({ universeRoot: dir, seed, recorder: { event: (kind, data) => events.push({ kind, data }) } });
  if (!res.ok && res.diff) events.push({ kind: 'kernel.failure-text', data: { text: res.diff } });
  writeFileSync(join(dir, 'events.jsonl'), events.map(e => JSON.stringify(e)).join('\\n') + '\\n');
  const summaryPath = join(${JSON.stringify(opts.stateDir)}, 'sim-world', runId, 'summary.json');
  writeFileSync(summaryPath, JSON.stringify({ scenarios: [{ dir, actual: res.ok ? 'pass' : 'fail', diffFirstLine: res.diff ?? null }] }));
  runs.push({ seed, runId, status: res.ok ? 'pass' : 'fail', firstDiff: res.diff ?? null, summaryPath });
}
console.log(JSON.stringify({ schema: 'simkit-receipt@1', verdict: runs.every(r => r.status === 'pass') ? 'green' : 'red', runs }));`;
                  try {
                    return execFileSync('bun', ['-e', runner], { cwd: opts.cwd, encoding: 'utf8', timeout: 180_000, maxBuffer: 32 * 1024 * 1024, env: { NODE_ENV: process.env.NODE_ENV ?? 'test', PATH: process.env.PATH, HOME: root, TMPDIR: root, BUN_INSTALL_CACHE_DIR: join(root, 'bun-cache'), ELANOUS_TEST_FAKE_LLM: '1' }, stdio: ['ignore', 'pipe', 'pipe'] });
                  } catch (e) {
                    const err = e as { stderr?: Buffer; message?: string };
                    throw new Error(`inline runner failed: ${err.stderr?.toString().slice(-600) ?? err.message}`);
                  }
                });
                const observed = sceneRunner(dependencies, 400_000, ((args: readonly string[], opts: { stateDir: string; cwd: string }) => ({ status: 0, stdout: launch(args, opts), stderr: '' })) as never)(checkout, _scene, seeds);
                calls.push(`${seeds.join(',')}:${observed.numbers['the number of git processes']}:${observed.status}:${observed.firstRedLine}`);
                return observed;
              } catch (error) {
                return { status: 'error', firstRedLine: String(error), runId: '', numbers: {} };
              }
            },
          },
        },
      });
      return cli;
      };

      // The shipped measuring door is the only writer of the records (resolving the host checkout when started from a non-git dir).
      await makeCli(state, false, true).parseAsync(['sim', 'undo-measure', '--file', proposals], { from: 'user' });
      if (!existsSync(state)) throw new Error(`state not created after undo-measure; calls=${calls.join('|')}`);
      const stored = readUndoStore(state), sealed = sealedOnly(state, stored.records);
      const record = sealed.records[0];
      check('C1: one measured record for each completion row and none for an unlanded PR', stored.records.length === 3 && stored.rows.length === 3 && !stored.records.some(r => r.cell === 'UNLANDED-CELL'));
      check('C1: the measuring door proves green with the fix and red without it', record?.without === 'red' && record.firstRedLine === 'the number of git processes must stay below 2' && record.greenSeeds.join(',') === '1,2,3,4,5');
      check('C1: the record is sealed', sealed.unsealed === 0);
      check('C1: the number promise is recorded independently', record?.number?.withFix === 1 && record.number.withoutFix === 2);
      const hashes = currentHashes(repo, main, SCENE, [PRODUCT]);
      const descriptor = { cell: CELL, id: 'U1', textHash: rowTextHash(`test: ${texts.U1}`), scene: SCENE, parts: [{ text: rows[2]!.parts[0]!.text, number: rows[2]!.parts[0]!.number }] };
      check('C1: every part is accepted by the row assessor', assessRow(descriptor, hashes, sealed.records).proven);

      const emptyState = join(root, 'empty-state');
      mkdirSync(emptyState);
      const emptyRound = undoRowRound(emptyState, repo, main, () => emptyState);
      check('E1: no record leaves the row unproven', emptyRound(CELL, 'U1', `test: ${texts.U1}`, SCENE, new Set()) === undefined);
      check('E1: a known row names the waiting scene', undoRowRound(state, repo, main, () => state).missingScene(CELL, 'U1', new Set()) === SCENE);
      check('E1: missing record has no fingerprint', emptyRound.fingerprint(CELL) === '');

      const staleText = 'The number of git processes is a changed row';
      check('E1: old row text is refused', undoRowRound(state, repo, main, () => state)(CELL, 'U1', staleText, SCENE, new Set()) === undefined);
      const staleScene = undoRowRound(state, repo, main, () => state);
      check('E1: a scene not counted by the receipt is refused', staleScene(CELL, 'U1', `test: ${texts.U1}`, 'supervisors/OTHER-SCENE', new Set()) === undefined);
      const unreadable = join(root, 'unreadable-state');
      writeFileSync(unreadable, 'not a directory');
      const unreadRound = undoRowRound(unreadable, repo, main, () => unreadable);
      check('E1: an unreadable store fails closed', unreadRound.error !== undefined && unreadRound(CELL, 'U1', `test: ${texts.U1}`, SCENE, new Set()) === undefined);

      const head = main;
      const summaries = ['SETTLED-FORMULA-ONE', 'UNDO-MEASURE-WRITES-THE-RECORD'].flatMap(scenario => [1, 2, 3, 4, 5].map(seed => ({ runId: `53113-${main.slice(0, 12)}-s${seed}-${scenario}`, summary: { scenarios: ['legacy', 'graph'].map(engine => ({ world: 'supervisors', scenario, engine, seed, expected: 'green', actual: 'pass', verdict: 'pass', diffFirstLine: null, observedReason: null, dir: 'd', wallMs: 1 })) } })));

      const fact = (cell: string, pr: number): PrFacts => ({
        pr, merged: true, landedHead: head, files: [PRODUCT, 'src/cli/sim-cli.ts'], securityFindings: [],
        binding: { declared: [cell], title: [], branch: [], pipeline: [], selfDeclared: true, evidence: [] },
        reviewCoreClear: true, securityClear: true,
        receipt: { head, dir: root, focusedFiles: 1, focused: { pass: 1, fail: 0 }, focusedExit: 0, focusedList: [PRODUCT], grade: 'L2' },
      });
      const facts = new Map<number, PrFacts>([[53113, fact(CELL, 53113)], [53114, fact(OTHER, 53114)]]);
      const makePorts = (memoryRoot: string, cells: Map<string, CellIn>, reviewState: string, reviewMain: string): ButlerPorts => ({
        memory: fileMemory(memoryRoot), merged: new Set(facts.keys()), freshFacts: () => facts, readCell: id => cells.get(id) ?? null,
        simSourceAt: gitSceneSourceAt(repo), simSummaries: () => summaries as never,
        sign(id, evidence, expected, _attribution, commitSign) {
          if (cells.get(id)?.status !== expected.status) throw new Error(`stale sign ${id}`);
          commitSign(() => cells.set(id, { ...cells.get(id)!, status: 'green', evidence, updatedBy: 'JUDGE-BUTLER' }));
        },
        judgeCriterion: async input => ({ trusted: true, policyVersion: 'sim', requirements: input.requirements.map(q => ({ id: q.id, classification: 'must' as const, fulfilled: !input.sceneReview, evidenceIds: [input.evidence[0]?.id ?? 'fixture'], reason: input.sceneReview ? 'not measured' : 'fixture' })) }),
        expireHolds: () => [], post: () => null, answerHand: () => null, escalateHand: () => null,
        cellReviewContext: { stateRoot: reviewState, repo, main: reviewMain, undoRoot: () => reviewState },
      });
      const tick = async (cells: Map<string, CellIn>, reviewState: string, memoryName: string, reviewMain = main, now = '2026-12-23T11:47:00Z') => {
        const view: ButlerView = { now: new Date(now), version: '0.4.28', cells: [...cells.values()], prFacts: facts, holds: [], blocks: [], hands: [] };
        return runTick(view, makePorts(join(root, memoryName), cells, reviewState, reviewMain));
      };
      const nonCountingProof = { ...proof, ref: NONCOUNTING_SCENE };
      const nonCountingContract: GoalContract = { ...contract,
        core: contract.core.map(row => ({ ...row, proof: nonCountingProof })),
        edges: contract.edges.map(row => ({ ...row, proof: nonCountingProof })),
        universe: (contract.universe ?? []).map(row => ({ ...row, proof: nonCountingProof })) };
      const firstCells = new Map<string, CellIn>([
        [CELL, { id: CELL, title: CELL, status: 'yellow', owner: 'OP', contract: nonCountingContract, evidence: '#53113 merged', doneCriterion: texts.C1 }],
        [OTHER, { id: OTHER, title: OTHER, status: 'yellow', owner: 'OP', evidence: '#53114 merged', doneCriterion: 'other cell is independently signable' }],
      ]);
      check('U1: both ticks must use actual completion rows, not a noRows refusal', firstCells.get(CELL)?.noRows !== true && !!firstCells.get(CELL)?.contract);
      const greenState = join(root, 'still-green-state');
      const greenProposals = join(root, 'still-green-proposals.json');
      writeFileSync(greenProposals, JSON.stringify({ rows: rows.map(row => ({ ...row, scene: NONCOUNTING_SCENE })) }));
      await makeCli(greenState, false, false, true).parseAsync(['sim', 'undo-measure', '--file', greenProposals], { from: 'user' });
      const greenRecords = readUndoStore(greenState).records;
      check('U1: the measuring door observes the scene staying green without the fix', greenRecords.length === 3 && greenRecords.every(r => r.without === 'green' && r.number === undefined && r.scene === NONCOUNTING_SCENE));
      const greenRound = undoRowRound(greenState, repo, main, () => greenState);
      check('U1: the undo reader refuses the non-counting still-green record', greenRound(CELL, 'C1', texts.C1, NONCOUNTING_SCENE, new Set([NONCOUNTING_SCENE])) === undefined);
      const first = await tick(firstCells, greenState, 'tick-before-record');
      check('E1: only the affected cell waits and the other cell signs in the same tick', !first.signed.includes(CELL) && first.signed.includes(OTHER));
      check('U1: the still-green record is read and refused with a reason', first.undoRecords?.includes('3 rows read') === true && first.signRefused.some(r => r.cell === CELL && r.why.includes('reader does not see it measured')));

      // Retain the first tick's board and durable memory for the next tick.
      firstCells.set(CELL, { ...firstCells.get(CELL)!, contract });
      const second = await tick(firstCells, state, 'tick-before-record', main, '2026-12-23T11:48:00Z');
      check('U1: the measured record is visible through the shipped tick', second.undoRecords?.includes('3 rows read') === true);
      check('U1: the next tick signs REVIEW-HEAD-READ-ONCE', second.signed.includes(CELL));
      const recoveryState = join(root, 'interrupted-state');
      const pathStart = measurementPaths.length;
      try { await makeCli(recoveryState, true, false, true).parseAsync(['sim', 'undo-measure', '--file', proposals], { from: 'user' }); } catch { /* the injected failure must leave no evidence */ }
      const interrupted = readUndoStore(recoveryState);
      check('E1: an interrupted measurement writes no accepted records', sealedOnly(recoveryState, interrupted.records).records.length === 0);
      check('E1: an interrupted measurement removes its worktree', measurementPaths.length > pathStart && measurementPaths.slice(pathStart).every(path => !existsSync(path)));
      await makeCli(recoveryState, false, false, true).parseAsync(['sim', 'undo-measure', '--file', proposals], { from: 'user' });
      const recovered = readUndoStore(recoveryState);
      check('E1: retry in the same process measures every row after interruption', recovered.rows.length === 3 && sealedOnly(recoveryState, recovered.records).records.length === 3 && recovered.records.every(r => r.without === 'red'));
      const expectWait = async (name: string, reviewState: string, nextContract: GoalContract = contract, reviewMain = main) => {
        const cells = new Map<string, CellIn>([
          [CELL, { id: CELL, title: CELL, status: 'yellow', owner: 'OP', contract: nextContract, evidence: '#53113 merged', doneCriterion: texts.C1 }],
          [OTHER, { id: OTHER, title: OTHER, status: 'yellow', owner: 'OP', evidence: '#53114 merged', doneCriterion: 'other cell is independently signable' }],
        ]);
        const result = await tick(cells, reviewState, `tick-${name}`, reviewMain);
        check(`E1: ${name} waits with a reason and the other cell signs`, !result.signed.includes(CELL) && result.signed.includes(OTHER) && result.signRefused.some(r => r.cell === CELL && !!r.why));
      };
      await expectWait('missing', emptyState);
      await expectWait('unreadable', unreadable);
      const forgedState = join(root, 'forged-state');
      cpSync(state, forgedState, { recursive: true });
      const forgedFile = join(forgedState, 'undo-records', 'records.jsonl');
      const forged = readFileSync(forgedFile, 'utf8').replace('the number of git processes', 'a forged part of the record');
      writeFileSync(forgedFile, forged);
      await expectWait('forged-record', forgedState);
      const unsealedState = join(root, 'unsealed-state');
      cpSync(state, unsealedState, { recursive: true });
      const unsealedFile = join(unsealedState, 'undo-records', 'records.jsonl');
      const unsealedLines = readFileSync(unsealedFile, 'utf8').trim().split('\n').map(line => {
        const record = JSON.parse(line); delete record.seal; return JSON.stringify(record);
      });
      writeFileSync(unsealedFile, `${unsealedLines.join('\n')}\n`);
      await expectWait('unmeasured-record', unsealedState);
      await expectWait('still-green-uncounted', greenState, nonCountingContract);
      const originalScene = readFileSync(join(repo, SCENE_FILE), 'utf8');
      put(SCENE_FILE, `${originalScene}\n// scene changed after measurement\n`);
      const staleSceneMain = commit('change scene after measuring');
      await expectWait('stale-scene-file', state, contract, staleSceneMain);
      put(SCENE_FILE, originalScene);
      put(PRODUCT, `${productSource}export const gitProcesses = 1;\n// product changed after measurement\n`);
      const staleProductMain = commit('change product after measuring');
      await expectWait('stale-product-file', state, contract, staleProductMain);
      const staleContract: GoalContract = { ...contract, core: contract.core.map(row => ({ ...row, claim: `${row.claim} changed` })) };
      await expectWait('stale-row', state, staleContract);
      const changedSceneContract: GoalContract = { ...contract, core: contract.core.map(row => ({ ...row, proof: { ...row.proof, ref: 'supervisors/OTHER-SCENE' } })) };
      await expectWait('stale-scene', state, changedSceneContract);
      const steps = releaseSteps('0.4.28', { rehearsalAt: '2026-12-23T11:30:00Z', cutAt: '2026-12-23T11:47:00Z', publishAt: '2026-12-23T12:47:00Z' }, { notesFile: join(root, 'notes.md'), prepDir: join(root, 'prep') });
      const landingCells = new Map<string, CellIn>([
        [CELL, { id: CELL, title: CELL, status: 'yellow', owner: 'OP', contract, evidence: '#53113 merged', doneCriterion: texts.C1 }],
        [OTHER, { id: OTHER, title: OTHER, status: 'yellow', owner: 'OP', evidence: '#53114 merged', doneCriterion: 'other cell is independently signable' }],
      ]);
      const landingTick = await runTick({ now: new Date('2026-12-23T11:47:00Z'), version: '0.4.28', cells: [...landingCells.values()], prFacts: facts, landingPrs: new Set([53113, 53114]), holds: [], blocks: [], hands: [] }, makePorts(join(root, 'tick-landing'), landingCells, unreadable, main));
      check('E1: landing/release is not part of the undo gate', !second.undoRecords?.includes('landing') && !second.undoRecords?.includes('release') && steps.length > 0 && !steps.some(s => s.id.includes('undo')) && landingTick.signed.includes(OTHER));
      check('U1: the real CLI exercised baseline seeds, red removal, and still-green removal', calls.slice(0, 4).join('|') === '1,2,3,4,5:1:green:|1:2:red:the number of git processes must stay below 2|1,2,3,4,5:undefined:green:|1:undefined:green:');
      check('C1: the shipped SimKit entry counted and rejected the removal', calls.some(call => call === '1:2:red:the number of git processes must stay below 2'));
      check('E1: all measurement worktrees must be confined to the scene universe', measurementPaths.length >= 4 && measurementPaths.every(path => path.startsWith(`${ctx.universeRoot}/`) && !existsSync(path)));

      ctx.recorder.event('judge-signs-on-undo-records', { rows: stored.rows.length, records: stored.records.length, calls, first: { signed: first.signed, undo: first.undoRecords }, second: { signed: second.signed, undo: second.undoRecords }, failures });
      return failures.length ? { ok: false, reason: 'undo-record judge invariant failed', diff: `${failures.join(' | ')} :: records=${JSON.stringify(stored.records)} rows=${JSON.stringify(stored.rows)} calls=${calls.join('|')} first=${JSON.stringify({ signed: first.signed, refused: first.signRefused, undo: first.undoRecords })} second=${JSON.stringify({ signed: second.signed, refused: second.signRefused, undo: second.undoRecords })}` } : { ok: true };
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  },
}];
