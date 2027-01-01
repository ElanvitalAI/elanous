import { execFileSync, spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { makeGreenChunk, storedParts } from '../../../kit/grid/green-chunk.js';
import { lockedHash, type LockedCell } from '../../../kit/grid/green-measure.js';
import { currentHashes, rowTextHash, writeUndoStore } from '../../../kit/undo-records/store.js';
import { tickLand, type PrInfo, type Receipt } from '../../../land-graph/land-graph.js';
import { proofOnly, type ProofFacts } from '../../../land-graph/train/proof-only.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { simWorldScenarios as existingScenarios } from './LAND-REPAIR-54903-REST-REMAINING.js';

const PRODUCT = 'src/kit/grid/green-chunk.ts';
const CHECKOUT = join(dirname(fileURLToPath(import.meta.url)), '../../../../');
const PRODUCT_MODULE = pathToFileURL(join(CHECKOUT, PRODUCT.replace(/\.ts$/u, '.js'))).href;
const PRODUCT_LINE = "if (!record.patch || !record.scene || !record.commit || !record.server || !record.time || !record.firstRedLine.trim() || record.greenSeeds.length !== 5 || ![1, 2, 3, 4, 5].every(seed => record.greenSeeds.includes(seed))) return false;";

/** Execute the shipped green-chunk entry, optionally from a whole source checkout with one product line removed. */
function runProduct(repo: string, stateRoot: string, base: string, cells: readonly LockedCell[], mutation = false) {
  let module = PRODUCT_MODULE;
  if (mutation) {
    const productRoot = join(repo, 'counterfactual-product');
    cpSync(join(CHECKOUT, 'src'), join(productRoot, 'src'), { recursive: true });
    symlinkSync(join(CHECKOUT, 'graphs'), join(productRoot, 'graphs'), 'junction');
    symlinkSync(join(CHECKOUT, 'scripts'), join(productRoot, 'scripts'), 'junction');
    symlinkSync(join(CHECKOUT, 'apps'), join(productRoot, 'apps'), 'junction');
    symlinkSync(join(CHECKOUT, 'node_modules'), join(productRoot, 'node_modules'), 'junction');
    const path = join(productRoot, PRODUCT);
    const source = readFileSync(path, 'utf8');
    const changed = source.replace(PRODUCT_LINE, PRODUCT_LINE.replace('record.greenSeeds.length !== 5 || ', ''));
    if (changed === source) throw new Error('product line for the counterfactual was not found');
    writeFileSync(path, changed);
    module = pathToFileURL(path).href;
  }
  const result = spawnSync(process.execPath, ['-e', `import(${JSON.stringify(module)}).then(({storedParts}) => { const x = JSON.parse(process.env.PAYLOAD); console.log(JSON.stringify(storedParts(x.repo, x.stateRoot, x.base, x.cells))); }).catch(error => { console.error(error); process.exitCode = 1; });`], {
    encoding: 'utf8',
    env: { ...process.env, PAYLOAD: JSON.stringify({ repo, stateRoot, base, cells }) },
  });
  if (result.status !== 0) throw new Error(result.stderr || 'shipped product entry failed');
  return JSON.parse(result.stdout.trim()) as ReturnType<typeof storedParts>;
}

export function repairProofRefusal(body: string) {
  const files = [
    'src/ux-sim/sim-world/supervisors/PROMISE-KEPT-LAND-REPAIR-54903-REST-REMAINING.sim.test.ts',
    'src/ux-sim/sim-world/supervisors/PROMISE-KEPT-LAND-REPAIR-54903-REST-REMAINING.ts',
    'src/ux-sim/worlds/expect/supervisors/promise-kept-land-repair-54903-rest-remaining.json',
    'src/ux-sim/worlds/packs/supervisors/promise-kept-land-repair-54903-rest-remaining.yaml',
  ].map(path => ({ path, removed: '0' }));
  const facts: ProofFacts = {
    kinds: [['tests', /^src\/ux-sim\//]], extra: /^tests?\//,
    exemptKinds: ['measure'], exemptIds: /^MAIN-RED-/,
    body, names: ['LAND-REPAIR-54903-REST-REMAINING'],
    cells: [{ id: 'LAND-REPAIR-54903-REST-REMAINING', kind: 'code', owner: 'OP' }],
  };
  return proofOnly(files, facts);
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'PROMISE-KEPT-LAND-REPAIR-54903-REST-REMAINING',
  title: 'Preserve LAND-REPAIR-54903-REST-REMAINING and verify green-chunk storedParts + same-head green receipt',
  async run(ctx) {
    const prior = await existingScenarios[0]!.run(ctx);
    if (!prior.ok) return prior;

    const refused = repairProofRefusal('');
    const emptyReason = repairProofRefusal('Changes: tests only — ');
    const explained = repairProofRefusal('Changes: tests only — PR #56262 changed green-chunk on main; this PR adds proof coverage.');
    if (refused?.cell !== 'LAND-REPAIR-54903-REST-REMAINING' || !emptyReason || explained !== null) {
      return simWorldFailure(JSON.stringify({ refused, emptyReason, explained }), 'Proof-only refusal must require a nonempty explanation');
    }

    const root = mkdtempSync(join(tmpdir(), `promise-kept-54903-${ctx.seed}-`));
    const repo = join(root, 'repo');
    const state = join(root, 'state');
    const invalidState = join(root, 'invalid-state');
    const git = (...args: string[]) => execFileSync('git', ['-C', repo, '-c', 'user.name=Test', '-c', 'user.email=test@invalid', ...args], { encoding: 'utf8' }).trim();
    const put = (path: string, body: string) => {
      const file = join(repo, path);
      mkdirSync(file.slice(0, file.lastIndexOf('/')), { recursive: true });
      writeFileSync(file, body);
    };

    try {
      mkdirSync(repo);
      git('init', '-q');
      put('src/a.ts', `export const seed = ${ctx.seed};\n`);
      put('src/ux-sim/scenes/a.ts', 'export const scene = 1;\n');
      put('src/ux-sim/worlds/packs/demo/a.yaml', 'scenarios:\n  - id: a\n    module: src/ux-sim/scenes/a.ts\n');
      git('add', '.');
      git('commit', '-qm', 'base');
      put('src/a.ts', `export const seed = ${ctx.seed + 100};\n`);
      git('add', '.');
      git('commit', '-qm', 'change (#54903)');
      const base = git('rev-parse', 'HEAD');

      const cell: LockedCell = {
        cell: 'LAND-REPAIR-54903-REST-REMAINING',
        rows: [['C1', 'Fix the sealed pregate failure on PR #54903']],
        parts: [{ row: 'C1', part: 'P1', kind: 'promise', event: 'event', expect: 'expect' }],
        written_by: 'writer',
        second_reader: 'reader',
        at: '2026-12-25T00:00:00Z',
        sha256: '',
      };
      cell.sha256 = lockedHash(cell);

      const record = {
        cell: cell.cell,
        row: 'C1',
        part: 'P1',
        rowHash: rowTextHash('Fix the sealed pregate failure on PR #54903'),
        scene: 'demo/a',
        ...currentHashes(repo, base, 'demo/a', ['src/a.ts']),
        commit: base,
        patch: 'patch',
        firstRedLine: 'expected same-head green receipt; observed missing',
        greenSeeds: [1, 2, 3, 4, 5],
        without: 'red' as const,
        server: 'worker',
        time: '2026-12-25T00:00:00Z',
      };

      writeUndoStore(invalidState, [], [
        { ...record, firstRedLine: '   \t ' },
        { ...record, greenSeeds: [1, 2, 3, 4, 5, 6] },
      ]);
      const rejected = storedParts(repo, invalidState, base, [cell]);
      if (rejected.length !== 0) {
        return simWorldFailure(
          `expected []; observed ${JSON.stringify(rejected)}`,
          'storedParts must reject whitespace firstRedLine and non-5 greenSeeds',
        );
      }
      const shippedRejected = runProduct(repo, invalidState, base, [cell]);
      if (shippedRejected.length !== 0) {
        return simWorldFailure(
          `expected shipped entry []; observed ${JSON.stringify(shippedRejected)}`,
          'the shipped green-chunk entry must reject invalid sealed records',
        );
      }

      writeUndoStore(state, [], [record]);
      const accepted = storedParts(repo, state, base, [cell]);
      if (accepted.length !== 1 || accepted[0]!.without !== 'red') {
        return simWorldFailure(
          `expected 1 red stored part; observed ${JSON.stringify(accepted)}`,
          'storedParts must accept valid sealed 5-seed record',
        );
      }
      const shippedAccepted = runProduct(repo, state, base, [cell]);
      if (shippedAccepted.length !== 1 || shippedAccepted[0]!.without !== 'red') {
        return simWorldFailure(
          `expected shipped entry 1 red part; observed ${JSON.stringify(shippedAccepted)}`,
          'the shipped green-chunk entry must accept valid sealed records',
        );
      }
      const counterfactual = runProduct(repo, invalidState, base, [cell], true);
      if (counterfactual.length !== 1) {
        return simWorldFailure(
          `expected counterfactual 1 invalid record; observed ${JSON.stringify(counterfactual)}`,
          'COUNTERFACTUAL BREAK: removing greenSeeds.length !== 5 must make the scene red',
        );
      }
      const restored = runProduct(repo, invalidState, base, [cell]);
      if (restored.length !== 0) {
        return simWorldFailure(
          `expected restored shipped entry []; observed ${JSON.stringify(restored)}`,
          'putting the product line back must restore the red rejection',
        );
      }

      const chunk = makeGreenChunk({
        repo,
        stateRoot: state,
        base,
        batch: `batch-${ctx.seed}`,
        captain: 'captain',
        places: 1,
        names: [cell.cell],
        busy: [],
        locked: [cell],
        evidenceOf: () => 'landed #54903',
      });
      if (chunk.chunk.envelopes.length !== 0 || chunk.omitted[0]?.reason !== 'already measured: 1 red, 0 not red') {
        return simWorldFailure(
          `expected omitted already measured; observed ${JSON.stringify(chunk)}`,
          'makeGreenChunk must omit cell already measured with valid sealed record',
        );
      }

      const head = String((ctx.seed % 9) + 1).repeat(40);
      const pr: PrInfo = {
        number: 54903,
        head,
        base: 'main',
        draft: false,
        state: 'OPEN',
        title: `Synthetic pregate repair seed ${ctx.seed}`,
        author: 'fixture',
        files: ['src/kit/grid/green-chunk.ts'],
      };
      const green: Receipt = {
        dir: ctx.universeRoot,
        rawDir: ctx.universeRoot,
        head,
        host: 'fixture',
        focused: ['src/kit/grid/green-chunk.test.ts'],
        focusedExit: 0,
      };
      const attempts: string[] = [];
      for (const [name, receipt] of [
        ['missing', null],
        ['stale', { ...green, head: '0'.repeat(40) }],
        ['failed', { ...green, focusedExit: 1 }],
        ['green', green],
      ] as const) {
        const landState = join(root, 'land', name);
        mkdirSync(landState, { recursive: true });
        const result = await tickLand({
          stateRoot: landState,
          now: () => new Date('2026-12-25T00:00:00Z'),
          mode: 'live',
          synthetic: true,
          slots: 1,
          listPrs: async () => [pr],
          prNow: async () => pr,
          receipt: () => receipt,
          olderReceiptHead: () => null,
          focused: r => r.focusedExit === 0 ? { pass: 1, fail: 0 } : { pass: 0, fail: 1 },
          security: () => [],
          land: async () => { attempts.push(name); return { rc: 0, text: '' }; },
          post: () => {},
          record: () => {},
        });
        if (result.error) return simWorldFailure(result.error, `${name} tick failed`);
      }
      if (attempts.join(',') !== 'green') {
        return simWorldFailure(
          `expected green; observed ${JSON.stringify(attempts)}`,
          'Only a same-head green receipt may land PR #54903',
        );
      }

      ctx.recorder.event('promise.kept.land.repair.54903', { seed: ctx.seed, attempts, omitted: chunk.omitted });
      return { ok: true };
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  },
}];
