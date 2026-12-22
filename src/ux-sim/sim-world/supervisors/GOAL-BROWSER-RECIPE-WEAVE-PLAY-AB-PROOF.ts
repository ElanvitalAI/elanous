// S: recipes already export to Play. C: a single result hides assumption-dependent outcomes.
// Q: can two account/data-row assumptions be run and compared from the toolbar?
// A: synthetic clicks use the production toolbar, real Play engine, and rendered comparison card.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { createRecipeStore, recipeId, recipeKey } from '../../../graph-runner/capability-providers/computer-use-recipe.js';
import { recipeToWeave } from '../../../rtcu/recipe-weave.js';
import { playWeave, readPlay } from '../../../graph-v2/play/play.js';
import { parseScreenRecordings } from '../../../graph-v2/play/screen-recording.js';
import type { PlayAssumptionsDoc, PlayRequest, PlayResponse } from '../../../nexus/api/weave-play-wire.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-BROWSER-RECIPE-WEAVE-PLAY-AB-PROOF',
  title: 'Browser recipe A/B assumptions produce one attributable comparison card',
  async run(ctx) {
    const doc = parse(readFileSync(join(import.meta.dir, 'browser-recipe-play-ab.fixture.yaml'), 'utf8')) as PlayAssumptionsDoc;
    const screenRecordings = parseScreenRecordings(readFileSync(join(import.meta.dir, '../../../graph-v2/play/fixtures/weave-screen-action.screen.json'), 'utf8'));
    const body = { key: recipeKey('Enter row', screenRecordings[2]!.targetApp), goal: 'Enter row',
      target_app: screenRecordings[2]!.targetApp, revision: 1,
      steps: [{ verb: 'type' as const, target: { layer: 'dom' as const, role: 'textbox', name: 'Row' }, text: 'row', expect: { title: 'Saved' } }], done: { title: 'Saved' } };
    const store = createRecipeStore(join(ctx.universeRoot, 'recipes'), 'sim-signing-key-0123456789abcdef');
    store.save({ id: recipeId(body), ...body });
    const yaml = recipeToWeave(store.load(body.key)!);
    const path = '../../../../apps/pwa/src/components/editor/weave-play-ab-proof.tsx';
    const { provePlayAB } = await import(new URL(path, import.meta.url).href) as {
      provePlayAB(yaml: string, doc: PlayAssumptionsDoc, play: (request: PlayRequest) => Promise<PlayResponse>): Promise<{
        requests: PlayRequest[]; cards: number; rows: string[]; card: string;
      }>;
    };
    const runs: string[] = [];
    const proof = await provePlayAB(yaml, doc, async request => {
      const result = await playWeave({ ...request, yaml: request.yaml!, root: ctx.universeRoot, screenRecordings });
      if (result.ok) {
        if (result.detail.screenInputs !== 0) throw new Error('Play injected screen input');
        runs.push(result.play.playId);
      }
      return result;
    });
    ctx.recorder.event('browser.recipe.play-ab', { ...proof, runs });
    if (JSON.stringify(proof.requests.map(r => r.set)) !== JSON.stringify(['A', 'B']) || proof.requests.some(r => r.yaml !== yaml))
      return simWorldFailure('A/B did not execute both sets against the same recipe draft');
    if (proof.cards !== 1 || proof.rows.length !== 2 || !proof.rows[0]!.includes('done') || !proof.rows[1]!.includes('needs-human'))
      return simWorldFailure('One comparison card must show A done and B needs-human');
    if (new Set(runs).size !== 2 || runs.some(id => !readPlay(ctx.universeRoot, id) || !proof.card.includes(id)))
      return simWorldFailure('Comparison rows must identify two persisted Plays');
    // proc-lifecycle setsid/double-fork/sync-busy/reaper/windows/inherited-fd: n/a; no process spawn.
    return { ok: true };
  },
}];
