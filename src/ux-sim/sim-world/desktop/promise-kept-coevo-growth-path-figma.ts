// PROMISE-KEPT-COEVO-GROWTH-PATH-FIGMA — The code does what COEVO-GROWTH-PATH-FIGMA promised
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Database } from 'bun:sqlite';
import { createRecipeStore, runWithRecipe, type RecipeDriver } from '../../../graph-runner/capability-providers/computer-use-recipe.js';
import { parseScreenRecordings, recordedBrainHost } from '../../../graph-v2/play/screen-recording.js';
import { CoevoProductError, runCoevoAzureRehearsal, type CoevoAttemptInput } from '../../../rtcu/coevo-demo-rehearsal.js';
import { replayOutputCard, runOutputFirstCard } from '../../../rtcu/output-first-card.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { simWorldScenarios as originalScene } from './coevo-growth-path-figma.js';

const id = 'PROMISE-KEPT-COEVO-GROWTH-PATH-FIGMA';

async function buildAttempt(root: string, run: string, seed: number, opts?: { secretFrame?: boolean; failProduct?: 'weave' }): Promise<CoevoAttemptInput> {
  const [settings] = parseScreenRecordings(readFileSync(join(import.meta.dir,
    '../../../graph-v2/play/fixtures/weave-screen-action.screen.json'), 'utf8'));
  const recording = { ...settings!, id: run, lines: [settings!.lines[0]!.split(' #')[0]!] };
  const app = recording.targetApp;
  const say = 'Open display settings';
  const { host } = recordedBrainHost(recording);
  const storeDir = join(root, 'recipes');
  const store = createRecipeStore(storeDir, `pk-figma-${seed}-${'k'.repeat(28)}`);
  let title = 'Settings';
  const driver: RecipeDriver = {
    mode: 'dry-run',
    async observe() {
      return { app, title, elements: [{ layer: 'ax', role: 'button', name: 'Display', box: { x: 110, y: 38, w: 20, h: 20 } }] };
    },
    async perform() { title = 'Display'; },
  };
  let cardTitle = 'Settings';
  const cardDriver: RecipeDriver = {
    mode: 'dry-run',
    async observe() {
      return { app, title: cardTitle, elements: [{ layer: 'ax', role: 'button', name: 'Display', box: { x: 110, y: 38, w: 20, h: 20 } }] };
    },
    async perform() { cardTitle = 'Display'; },
  };
  await runWithRecipe({ goal: say, target_app: app }, {
    store, driver, scenario: run, now: Date.now, planner: async () => ({ ok: true, lines: recording.lines }),
  });
  title = 'Settings';
  const pixels = new Uint8Array(4).fill(opts?.secretFrame ? 255 : 0);
  return {
    instruction: { say, app },
    ref: { graph: id, run, node: 'hand' },
    cardDeps: {
      provider: async () => ({ ok: true, outcome: 'done', result: { lines: recording.lines } }),
      host: { ...host, recipeStore: store, recipeDriver: cardDriver },
      focus: { current: () => app },
    },
    replayInput: {
      storeDir, store, driver, recording, seed,
      motionFrame: { app, width: 1, height: 1, pixels, regions: [{ kind: 'field', role: 'password', rect: [0, 0, 1, 1] }] },
    },
    recordingMedia: Buffer.from(`coevo-figma-${run}`),
    ...(opts?.failProduct ? {
      runRound: async () => { throw new CoevoProductError(opts.failProduct!, 'Synthetic weave failure'); },
      simkitReplay: async (product, runId) => ({ ok: product === opts.failProduct, mode: 'simkit-replay' as const, runId }),
    } : {}),
  };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id,
    title: 'The code does what COEVO-GROWTH-PATH-FIGMA promised',
    async run(ctx) {
      const failures: string[] = [];
      const check = (part: string, condition: boolean, expected: unknown, observed: unknown) => {
        if (!condition) failures.push(`${part}: expected ${JSON.stringify(expected)}, observed ${JSON.stringify(observed)}`);
      };

      const root = ctx.universeRoot;
      const ledgerPath = join(root, 'world-ledger.jsonl');
      writeFileSync(ledgerPath, JSON.stringify({
        event: 'world-actor', at: '2026-12-25T00:00:00.000Z', by: 'GUARDIAN',
        actor: {
          id: 'vm:sim-azure-x64', kind: 'vm', mode: 'owner', host: 'sim-azure-x64', registered: true,
          owner: 'GUARDIAN', purpose: 'cloud VM sim-azure-x64', heartbeatSource: 'host-registry',
          meta: { tags: ['arch:x86_64', 'cloud-name:azure', 'experiment:allowed', 'os:windows'], registryState: 'active', registryHealth: 'ready' },
        },
      }) + '\n');
      const head = 'a'.repeat(40);

      // C1: Shipped rehearsal entry produces 1 Figma frame (central hand, 6 surrounding nodes, 6 bidirectional arrows).
      const passRoot = join(root, 'pass');
      const pass = await runCoevoAzureRehearsal({
        root: passRoot, head, universe: 'test', ledgerPath,
        prepare: attempt => buildAttempt(join(passRoot, `prep-${attempt}`), `pk-${ctx.seed}-${attempt}`, ctx.seed),
      });
      const frame = pass.figmaFrame;
      check('C1 pass status', pass.status === 'pass' && pass.valid === true, 'pass & valid', { status: pass.status, valid: pass.valid });
      check('C1 figmaFrame present', frame !== null, 'non-null figmaFrame', frame);
      if (frame) {
        const expectedRunIds = [`pk-${ctx.seed}-1`, `pk-${ctx.seed}-2`, `pk-${ctx.seed}-3`];
        const surroundingIds = frame.surrounding.map(n => n.id);
        check('C1 frameCount === 1', frame.frameCount === 1, 1, frame.frameCount);
        check('C1 central hand', frame.center.id === 'hand' && frame.center.role === 'central-hand',
          { id: 'hand', role: 'central-hand' }, frame.center);
        check('C1 six surrounding nodes', frame.surrounding.length === 6 && new Set(surroundingIds).size === 6
          && frame.surrounding.every(n => n.role === 'surrounding'), 6, frame.surrounding.length);
        check('C1 six bidirectional arrows', frame.arrows.length === 6
          && frame.arrows.every(a => a.direction === 'bidirectional' && a.from === 'hand' && surroundingIds.includes(a.to)),
          '6 bidirectional arrows from hand to surrounding', frame.arrows);
        check('C1 runIds linked', JSON.stringify(frame.runIds) === JSON.stringify(expectedRunIds), expectedRunIds, frame.runIds);
        check('C1 figma-frame.json persisted', existsSync(join(passRoot, pass.seriesId, 'figma-frame.json')),
          true, join(passRoot, pass.seriesId, 'figma-frame.json'));
      }

      // U1: One run ID links card, recipe, weave, video under recipe_ledger without shadow mode.
      const chainRoot = join(root, 'chain');
      mkdirSync(chainRoot, { recursive: true });
      const oneRunId = `pk-chain-${ctx.engine}-${ctx.seed}`;
      const attempt = await buildAttempt(join(chainRoot, 'prep'), oneRunId, ctx.seed);
      const card = await runOutputFirstCard(attempt.instruction, attempt.ref, attempt.cardDeps);
      await replayOutputCard(chainRoot, card, attempt.replayInput);
      const db = new Database(join(chainRoot, 'recipe-ledger.sqlite'), { readonly: true });
      try {
        const rows = db.query<{ kind: string; run_id: string }, []>('SELECT kind, run_id FROM recipe_ledger ORDER BY rowid').all();
        check('U1 ledger kinds', JSON.stringify(rows.map(r => r.kind)) === JSON.stringify(['card', 'recipe', 'weave', 'video', 'edge-repair', 'layer-badge']),
          ['card', 'recipe', 'weave', 'video', 'edge-repair', 'layer-badge'], rows.map(r => r.kind));
        check('U1 single run_id', JSON.stringify([...new Set(rows.map(r => r.run_id))]) === JSON.stringify([oneRunId]),
          [oneRunId], [...new Set(rows.map(r => r.run_id))]);
      } finally { db.close(); }

      // E1: Single-product SimKit fallback, secret-frame RED, remote-access invalid, destructive-screen OK needs-human.
      const fallback = await runCoevoAzureRehearsal({
        root: join(root, 'fallback'), head, universe: 'test', ledgerPath,
        prepare: attemptNo => buildAttempt(join(root, 'fallback', `prep-${attemptNo}`), `fb-${ctx.seed}-${attemptNo}`, ctx.seed,
          attemptNo === 2 ? { failProduct: 'weave' } : undefined),
      });
      check('E1 single-product SimKit fallback', fallback.status === 'pass'
        && fallback.attempts[1]?.substitutions[0]?.product === 'weave'
        && fallback.attempts[1]?.substitutions[0]?.mode === 'simkit-replay'
        && fallback.attempts[0]?.substitutions.length === 0,
        'pass with only weave substituted', fallback.attempts.map(a => a.substitutions));

      const red = await runCoevoAzureRehearsal({
        root: join(root, 'red'), head, universe: 'test', ledgerPath,
        prepare: attemptNo => buildAttempt(join(root, 'red', `prep-${attemptNo}`), `red-${ctx.seed}-${attemptNo}`, ctx.seed,
          attemptNo === 2 ? { secretFrame: true } : undefined),
      });
      check('E1 secret frame RED', red.status === 'red' && red.recordingBackup === null && red.figmaFrame === null,
        { status: 'red', backup: null, figmaFrame: null }, { status: red.status, backup: red.recordingBackup, figmaFrame: red.figmaFrame });

      const remote = await runCoevoAzureRehearsal({
        root: join(root, 'remote'), head, universe: 'test', ledgerPath, remoteAccess: true,
        prepare: attemptNo => buildAttempt(join(root, 'remote', `prep-${attemptNo}`), `rem-${ctx.seed}-${attemptNo}`, ctx.seed),
      });
      check('E1 remote rehearsal invalid', remote.status === 'invalid' && remote.valid === false && remote.figmaFrame === null,
        { status: 'invalid', valid: false, figmaFrame: null }, { status: remote.status, valid: remote.valid, figmaFrame: remote.figmaFrame });

      const destructiveStore = createRecipeStore(join(root, 'destructive-recipes'), `pk-dest-${ctx.seed}-${'k'.repeat(25)}`);
      let performed = 0;
      const destructive = await runWithRecipe({ goal: 'Confirm deletion', target_app: 'Files' }, {
        store: destructiveStore,
        driver: {
          mode: 'dry-run',
          async observe() {
            return {
              app: 'Files',
              title: 'Confirm Delete',
              elements: [
                { layer: 'ax', role: 'button', name: 'OK', box: { x: 10, y: 10, w: 20, h: 20 } },
                { layer: 'ax', role: 'AXStaticText', name: 'Delete 3 files permanently?', box: { x: 10, y: 40, w: 120, h: 20 } },
              ],
            };
          },
          async perform() { performed++; },
        },
        scenario: `pk-destructive-${ctx.seed}`,
        now: Date.now,
        planner: async () => ({ ok: true, lines: ['click 20 20'] }),
      });
      check('E1 destructive-screen OK needs-human', destructive.outcome === 'needs-human' && performed === 0,
        { outcome: 'needs-human', performed: 0 }, { outcome: destructive.outcome, performed });

      // E1: Existing desktop/COEVO-GROWTH-PATH-FIGMA still holds.
      const origRoot = join(root, 'original-scene');
      mkdirSync(origRoot, { recursive: true });
      const original = await originalScene[0]!.run({ ...ctx, universeRoot: origRoot });
      check('E1 existing desktop/COEVO-GROWTH-PATH-FIGMA', original.ok, true, original.ok ? true : original.diff);

      ctx.recorder.event('coevo.growth-path.figma', {
        frames: frame?.frameCount ?? 0,
        surrounding: frame?.surrounding.length ?? 0,
        arrows: frame?.arrows.length ?? 0,
      });
      ctx.recorder.event('simkit.metric', { tasks: 6, completed: failures.length === 0 ? 6 : 0 });

      if (failures.length > 0) {
        return simWorldFailure(failures.join('; '), failures[0]!);
      }
      return { ok: true };
    },
  },
];
