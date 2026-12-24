// RTCU-LAYER-ORDER-API-DOM-A11Y-PIXEL — Layer-order decisions (API, DOM, accessibility, pixel) are recorded per step with selection reasons
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createComputerUseProvider } from '../../../graph-runner/capability-providers/computer-use.js';
import {
  createRecipeStore,
  plannerFromProvider,
  recipeKey,
  runWithRecipe,
  type RecipeDriver,
  type ScreenElement,
} from '../../../graph-runner/capability-providers/computer-use-recipe.js';
import { fakeBrain } from '../graph/rtcu-capability-adapter.js';
import { simWorldScenarios as supervisorProof } from '../supervisors/goal-rtcu-layer-order-api-dom-a11y-pixel-proof.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const SELECTION_REASON = 'First available layer in API > DOM > accessibility > pixel order; last painted within that layer';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'RTCU-LAYER-ORDER-API-DOM-A11Y-PIXEL',
    title: 'Layer-order decisions (API, DOM, accessibility, pixel) are recorded per step with selection reasons',
    async run(ctx) {
      // C1 + U1: layer precedence (API > DOM > ax > pixel), per-step decision-ledger rows, 0 LLM calls on replay, reaction bench.
      const proof = supervisorProof.find(s => s.id === 'GOAL-RTCU-LAYER-ORDER-API-DOM-A11Y-PIXEL-PROOF');
      if (!proof) return simWorldFailure('Missing supervisor proof', 'Missing GOAL-RTCU-LAYER-ORDER-API-DOM-A11Y-PIXEL-PROOF');
      const baseResult = await proof.run(ctx);
      if (!baseResult.ok) return baseResult;

      const benchFile = join(ctx.universeRoot, 'api', 'reaction-bench.md');
      const benchText = existsSync(benchFile) ? readFileSync(benchFile, 'utf8') : '';
      if (!benchText.includes(`| ${ctx.scenarioId} | 2 | recipe |`)) {
        return simWorldFailure(benchText, 'Reaction table missing round-2 recipe row');
      }

      // E1.1: Screen changed -> vision hand re-plans only (dry-run).
      const replanDir = join(ctx.universeRoot, 'replan');
      const replanStore = createRecipeStore(replanDir, 'synthetic-recipe-key');
      const { host, session } = fakeBrain();
      const planner = plannerFromProvider(createComputerUseProvider(host), {
        graphId: ctx.scenarioId,
        runId: `${ctx.scenarioId}-${ctx.seed}`,
        nodeId: ctx.scenarioId,
      });
      let screenChanged = false;
      let stepIndex = 0;
      const replanDriver: RecipeDriver = {
        mode: 'dry-run',
        async observe() {
          const title = screenChanged && stepIndex > 0 ? 'Changed Form' : 'Form';
          const elements: ScreenElement[] = screenChanged && stepIndex > 0
            ? [{ layer: 'ax', role: 'button', name: 'Submit', box: { x: 0, y: 20, w: 20, h: 20 } }]
            : [
                { layer: 'dom', role: 'textbox', name: 'Input', box: { x: 0, y: 0, w: 20, h: 20 } },
                { layer: 'ax', role: 'button', name: 'Next', box: { x: 0, y: 20, w: 20, h: 20 } },
              ];
          return { app: 'FixtureApp', title, elements };
        },
        async perform() { stepIndex++; },
      };
      session.commands = async () => {
        const cmds = screenChanged
          ? [{ cmd_id: 'recipe:tail:2', mode: 'dry-run', line: 'click 10 30' }]
          : [
              { cmd_id: 'a', mode: 'dry-run', line: 'click 10 10' },
              { cmd_id: 'b', mode: 'dry-run', line: 'click 10 30' },
            ];
        return [{ type: 'computer.commands', id: 'plan', session: 's', ts: 1, data: { cmds } }];
      };
      const replanReq = { goal: 'Submit form', target_app: 'FixtureApp' };
      const rec = await runWithRecipe(replanReq, { store: replanStore, driver: replanDriver, planner, now: () => 0, scenario: ctx.scenarioId, confirm: async step => step.target.name === 'Submit' });
      if (!rec.recipeSaved || rec.outcome !== 'done') {
        return simWorldFailure(JSON.stringify(rec), 'Initial record for replan edge failed');
      }
      screenChanged = true;
      stepIndex = 0;
      const replanned = await runWithRecipe(replanReq, { store: replanStore, driver: replanDriver, planner, now: () => 0, scenario: ctx.scenarioId, confirm: async step => step.target.name === 'Submit' });
      const replanRow = replanStore.reactions().at(-1);
      if (replanned.outcome !== 'done' || replanned.path !== 'replan' || replanned.modelCalls !== 1
        || replanned.mismatch?.at !== 1
        || replanRow?.repair?.action !== 'replanned'
        || JSON.stringify(replanRow?.layerDecisions) !== JSON.stringify([
          { step: 1, phase: 'replay', selected: 'dom', candidates: ['dom'], reason: SELECTION_REASON },
          { step: 2, phase: 'replay', selected: null, candidates: [], reason: 'screen title differs' },
          { step: 2, phase: 'record', selected: 'ax', candidates: ['ax'], reason: SELECTION_REASON },
        ])) {
        return simWorldFailure(JSON.stringify({ replanned, replanRow }), 'Screen-change dry-run replan ledger mismatch');
      }

      // E1.2: Broken recipe signature -> replay refused.
      const rKey = recipeKey(replanReq.goal, replanReq.target_app);
      const rPath = join(replanDir, `${rKey}.json`);
      const parsed = JSON.parse(readFileSync(rPath, 'utf8')) as { sig: string };
      const badSig = (parsed.sig[0] === 'a' ? 'b' : 'a') + parsed.sig.slice(1);
      writeFileSync(rPath, JSON.stringify({ ...parsed, sig: badSig }, null, 2));
      let tamperedPerforms = 0;
      const tamperedRun = await runWithRecipe(replanReq, {
        store: replanStore,
        driver: {
          mode: 'dry-run',
          async observe() { return { app: 'FixtureApp', title: 'Form', elements: [] }; },
          async perform() { tamperedPerforms++; },
        },
        planner: async () => ({ ok: false as const, reason: 'tampered recipe not replayed' }),
        now: () => 0,
        scenario: ctx.scenarioId,
      });
      if (replanStore.load(rKey) !== null || tamperedRun.outcome !== 'failed' || tamperedRun.path !== 'model'
        || tamperedRun.reason !== 'tampered recipe not replayed' || tamperedPerforms !== 0) {
        return simWorldFailure(JSON.stringify({ tamperedRun, tamperedPerforms }), 'Tampered recipe signature must refuse replay');
      }

      // E1.3: API promotion failure -> screen steps retained with reason row.
      const apiDir = join(ctx.universeRoot, 'api-retain');
      const apiStore = createRecipeStore(apiDir, 'synthetic-recipe-key');
      let savedTitle = false;
      const apiDriver: RecipeDriver = {
        mode: 'dry-run',
        async observe() {
          return {
            app: 'DesktopApp',
            title: savedTitle ? 'Saved' : 'Draft',
            elements: [{ layer: 'ax', role: 'button', name: 'Save', box: { x: 0, y: 0, w: 20, h: 20 } }],
          };
        },
        async perform() { savedTitle = true; },
      };
      const apiReq = { goal: 'Save draft', target_app: 'DesktopApp' };
      const apiRecorded = await runWithRecipe(apiReq, {
        store: apiStore,
        driver: apiDriver,
        planner: async () => ({ ok: true as const, lines: ['click 10 10'] }),
        now: () => 0,
        scenario: ctx.scenarioId,
      });
      if (!apiRecorded.recipeSaved || apiRecorded.outcome !== 'done') {
        return simWorldFailure(JSON.stringify(apiRecorded), 'Initial record for API retain edge failed');
      }
      const apiFailed = await runWithRecipe(apiReq, {
        store: apiStore,
        driver: { ...apiDriver, mode: 'drive' },
        planner: async () => ({ ok: false as const, reason: 'unused' }),
        now: () => 0,
        scenario: ctx.scenarioId,
        windows: {
          runId: `run-${ctx.seed}`,
          host: { supervisor: { budget: { maxCommands: 4 } } } as never,
          runtime: {} as never,
          allowedApps: ['DesktopApp'],
          approve: async () => false,
          signal: new AbortController().signal,
        },
      });
      const apiRetainRow = apiStore.reactions().at(-1);
      if (apiFailed.outcome !== 'needs-human'
        || apiRetainRow?.repair?.action !== 'screen-retained'
        || apiRetainRow?.repair?.reason !== 'API replay was not confirmed; signed screen steps retained'
        || JSON.stringify(apiRetainRow?.layerDecisions) !== JSON.stringify([
          {
            step: 1,
            phase: 'api-replay',
            selected: 'api',
            candidates: ['api'],
            reason: 'Supported API promotion selected; approval and UIA verification still required',
          },
        ])) {
        return simWorldFailure(JSON.stringify({ apiFailed, apiRetainRow }), 'API promotion failure must retain screen steps with reason row');
      }

      // Signed screen recipe still replays cleanly after API promotion failure.
      savedTitle = false;
      const screenStillReplays = await runWithRecipe(apiReq, {
        store: apiStore,
        driver: apiDriver,
        planner: async () => ({ ok: false as const, reason: 'unused' }),
        now: () => 0,
        scenario: ctx.scenarioId,
      });
      if (screenStillReplays.outcome !== 'done' || screenStillReplays.path !== 'recipe' || screenStillReplays.modelCalls !== 0) {
        return simWorldFailure(JSON.stringify(screenStillReplays), 'Retained screen recipe must still replay');
      }

      ctx.recorder.event('simkit.metric', { tasks: 4, completed: 4, hints: 0, calls: 2, costUsd: 0, timeMs: 1 });
      ctx.recorder.event('rtcu.layer-order.edges', {
        replanAction: replanRow.repair.action,
        tamperedRefused: tamperedRun.reason,
        apiRetainAction: apiRetainRow.repair.action,
      });
      return { ok: true };
    },
  },
];
