// COEVO-CHAT-CARD-THREE-DOORS — the chat result card's doors and correction reach the recipe ledger here.
// POST /v1/rtcu/output-card/action { card, event, from?: 'watch' } → handleOutputCard (drafts only: nothing runs, nothing is ordered).
// The card comes back from the client, so its buttons are re-derived from status and run (a client cannot enable a door).
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { ScreenFrame } from '../../rtcu/screen-ledger-policy.js';
import { openRecipeStore, recipeKey, type Recipe, type RecipeDriver, type ScreenElement } from '../../graph-runner/capability-providers/computer-use-recipe.js';
import { parseScreenRecordings, type ScreenRecording } from '../../graph-v2/play/screen-recording.js';
import { effectiveInstanceRoot } from '../../instance/resolve.js';
import { OUTPUT_CARD_KIND, handleOutputCard, outputCardButtons, recaptureOutputCard, replayOutputCard, type OutputCard, type RecaptureInput, type ReplayInput } from '../../rtcu/output-first-card.js';
import { noteRun, surfaceRows } from '../../rtcu/run-surfaces.js';
import { jsonResponse } from './json-response.js';
import { runUndoRows, undoRun } from '../../rtcu/run-undo.js';
import { runUndoPorts } from './run-undo-ports.js';
import { readStoredScreenRecordings } from './weave-play-api.js';
import { Database } from 'bun:sqlite';
import { parse as parseYaml } from 'yaml';
import { readLedgerWeave } from '../../rtcu/screen-ledger-weave.js';
import { debug } from '../../debug/log.js';
import { keepWeavePreview } from '../../rtcu/screen-ledger-preview.js';
import { keepWeaveDraft } from '../../graph-v2/author/chat-weave.js';
import { screenRunRecipeDraft } from '../../rtcu/recipe-weave.js';
import { readLiveComputerUseScenario } from '../../graph-runner/capability-providers/computer-use-scenario.js';

export const OUTPUT_CARD_ACTION_PATH = '/v1/rtcu/output-card/action';
const STATUSES = new Set(['done', 'failed', 'needs-human']);
const DOORS = new Set(['recipe', 'weave', 'video']);
const str = (value: unknown): value is string => typeof value === 'string' && value.length > 0;

export type ReplayActionEvent = { replay: true; runId: string } | { recapture: true; runId: string };
export interface OutputCardActionDeps {
  readonly replay?: (card: OutputCard, event: ReplayActionEvent) => ReplayInput | Promise<ReplayInput>;
  readonly recapture?: (card: OutputCard, event: { recapture: true; runId: string }) => RecaptureInput | Promise<RecaptureInput>;
}

function cardFrom(value: unknown): OutputCard | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const card = value as Record<string, unknown>;
  const ref = card.ref as Record<string, unknown> | undefined;
  const replay = card.replay as Record<string, unknown> | undefined;
  if (card.kind !== OUTPUT_CARD_KIND || !STATUSES.has(card.status as string) || !str(card.title) || !str(card.app)) return null;
  if (!ref || !str(ref.graph) || !str(ref.run) || !str(ref.node) || !replay || typeof replay.href !== 'string') return null;
  if (!Array.isArray(card.irreversible) || !card.irreversible.every(item => typeof item === 'string')) return null;
  const status = card.status as OutputCard['status'];
  return { ...(card as unknown as OutputCard), buttons: outputCardButtons(ref.run, status) };
}

type CardEvent = Parameters<typeof handleOutputCard>[2] | ReplayActionEvent | { undo: true; runId: string };
function eventFrom(value: unknown): CardEvent | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const event = value as Record<string, unknown>;
  if (DOORS.has(event.door as string) && str(event.runId)) return { door: event.door as 'recipe', runId: event.runId };
  if (event.undo === true && str(event.runId)) return { undo: true, runId: event.runId };
  if (event.replay === true && str(event.runId)) return { replay: true, runId: event.runId };
  if (event.recapture === true && str(event.runId)) return { recapture: true, runId: event.runId };
  if (str(event.correction)) return { correction: event.correction };
  return null;
}

function readMotionFrame(root: string, runId: string): ScreenFrame {
  const file = join(root, 'motion-frames', `${runId}.json`);
  if (!existsSync(file)) throw new Error('Provide a complete motion frame.');
  let raw: unknown;
  try { raw = JSON.parse(readFileSync(file, 'utf8')); } catch { throw new Error('Provide a complete motion frame.'); }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('Provide a complete motion frame.');
  const rec = raw as Record<string, unknown>;
  const pixels = Array.isArray(rec.pixels)
    ? Uint8Array.from(rec.pixels.map(n => Number(n)))
    : typeof rec.pixels === 'string'
      ? new Uint8Array(Buffer.from(rec.pixels, 'base64'))
      : new Uint8Array(0);
  return {
    app: typeof rec.app === 'string' ? rec.app : '',
    width: typeof rec.width === 'number' ? rec.width : 0,
    height: typeof rec.height === 'number' ? rec.height : 0,
    pixels,
    regions: Array.isArray(rec.regions) ? rec.regions as ScreenFrame['regions'] : [],
  };
}

function readRecording(root: string, card: OutputCard): ScreenRecording {
  const file = join(root, 'recordings', `${card.ref.run}.json`);
  if (existsSync(file)) {
    const text = readFileSync(file, 'utf8');
    const parsed = JSON.parse(text) as unknown;
    const list = Array.isArray(parsed)
      ? parseScreenRecordings(text)
      : parseScreenRecordings(JSON.stringify([parsed]));
    const found = list.find(item => item.id === card.ref.run);
    if (found) return found;
  }
  const stored = readStoredScreenRecordings(card.ref.graph, { root: dirname(root) });
  const match = stored?.find(item => item.id === card.ref.run);
  if (!match) throw new Error('Check the card and recording before replay.');
  return match;
}

function dryRunRecipeDriver(recipe: Recipe | null, app: string): RecipeDriver {
  let stepIndex = 0;
  return {
    mode: 'dry-run',
    async observe() {
      if (!recipe) return { app, title: '', elements: [] };
      if (stepIndex >= recipe.steps.length) return { app: recipe.target_app, title: recipe.done.title, elements: [] };
      const step = recipe.steps[stepIndex]!;
      const elements: ScreenElement[] = [
        { layer: step.target.layer, role: step.target.role, name: step.target.name, box: { x: 100, y: 100, w: 20, h: 20 } },
      ];
      if (step.target.anchor) {
        const { reference, side } = step.target.anchor;
        const box = side === 'left'
          ? { x: 130, y: 100, w: 20, h: 20 }
          : side === 'right'
            ? { x: 70, y: 100, w: 20, h: 20 }
            : side === 'above'
              ? { x: 100, y: 130, w: 20, h: 20 }
              : { x: 100, y: 70, w: 20, h: 20 };
        elements.push({ ...reference, box });
      }
      return { app: recipe.target_app, title: step.expect.title, elements };
    },
    async perform() {
      stepIndex += 1;
    },
  };
}

/** Production runner wiring for POST /v1/rtcu/output-card/action replay and recapture. */
export function createOutputCardActionDeps(root = join(effectiveInstanceRoot(), 'rtcu'), project?: string | (() => string | null)): OutputCardActionDeps {
  return {
    replay: async (card) => {
      const storeDir = join(root, 'recipes');
      const store = await openRecipeStore(storeDir);
      const recording = readRecording(root, card);
      const motionFrame = readMotionFrame(root, card.ref.run);
      const recipe = store.load(recipeKey(card.title, card.app));
      return {
        storeDir,
        store,
        project: typeof project === 'function' ? project() ?? undefined : project,
        driver: dryRunRecipeDriver(recipe, card.app),
        recording,
        motionFrame,
        seed: 1,
      };
    },
    recapture: (card) => ({
      storeDir: join(root, 'recipes'),
      motionFrame: readMotionFrame(root, card.ref.run),
    }),
  };
}

/** The ledger root: the instance's rtcu folder unless the host names one. */
export async function handleOutputCardActionPost(
  req: Request,
  root = join(effectiveInstanceRoot(), 'rtcu'),
  deps?: OutputCardActionDeps,
): Promise<Response> {
  let body: unknown;
  try { body = await req.json(); } catch { return jsonResponse({ error: 'bad_request', reason: 'json body required' }, 400); }
  const input = (body && typeof body === 'object' ? body : {}) as Record<string, unknown>;
  const card = cardFrom(input.card);
  const event = eventFrom(input.event);
  if (!card || !event) return jsonResponse({ error: 'bad_request', reason: 'card and event required' }, 400);
  mkdirSync(root, { recursive: true });
  if ('undo' in event) {
    if (card.status !== 'done' || event.runId !== card.ref.run) return jsonResponse({ error: 'refused', reason: 'undo closed for this card' }, 409);
    try {
      if (!runUndoRows(root, event.runId).length) return jsonResponse({ error: 'undo_unavailable', reason: 'No undo steps were recorded for this run' }, 409);
      return jsonResponse(await undoRun(root, event.runId, runUndoPorts));
    } catch (error) {
      return jsonResponse({ error: 'undo_failed', reason: error instanceof Error ? error.message : String(error) }, 409);
    }
  }
  if ('replay' in event || 'recapture' in event) {
    if (card.status !== 'done' || event.runId !== card.ref.run) {
      return jsonResponse({ error: 'refused', reason: 'replay closed for this card' }, 409);
    }
    if ('replay' in event) {
      if (!deps?.replay) return jsonResponse({ error: 'replay_not_wired', reason: 'replay runner not configured' }, 503);
      try {
        const replayInput = await deps.replay(card, event);
        return jsonResponse(await replayOutputCard(root, card, replayInput));
      } catch (error) {
        return jsonResponse({ error: 'replay_rejected', reason: error instanceof Error ? error.message : String(error) }, 409);
      }
    }
    const recaptureRunner = deps?.recapture ?? deps?.replay;
    if (!recaptureRunner) return jsonResponse({ error: 'replay_not_wired', reason: 'replay runner not configured' }, 503);
    try {
      const recaptureInput = await recaptureRunner(card, event);
      return jsonResponse(await recaptureOutputCard(root, card, recaptureInput));
    } catch (error) {
      return jsonResponse({ error: 'replay_rejected', reason: error instanceof Error ? error.message : String(error) }, 409);
    }
  }
  if ('door' in event && event.door === 'weave' && card.ref.graph !== 'browser') {
    if (card.status !== 'done' || event.runId !== card.ref.run) return jsonResponse({ error: 'refused', reason: 'door closed for this card' }, 409);
    try {
      const storeDir = join(root, 'recipes');
      let recipeId: string | undefined;
      const dbFile = join(root, 'recipe-ledger.sqlite');
      if (existsSync(dbFile)) {
        const db = new Database(dbFile, { readonly: true });
        try {
          const row = db.query<{ payload: string }, [string, string, string]>(
            "SELECT payload FROM recipe_ledger WHERE graph=? AND run_id=? AND node=? AND kind='recipe' AND detail='replay'",
          ).get(card.ref.graph, card.ref.run, card.ref.node);
          if (row) recipeId = (JSON.parse(row.payload) as { recipeId?: string }).recipeId;
        } finally { db.close(); }
      }
      let yaml = readLiveComputerUseScenario(dirname(root), { graphId: card.ref.graph, runId: card.ref.run, nodeId: card.ref.node });
      if (!yaml && recipeId) {
        const store = await openRecipeStore(storeDir);
        const recipe = store.load(recipeKey(card.title, card.app));
        if (!recipe || recipe.id !== recipeId) return jsonResponse({ error: 'refused', reason: 'The recipe for this run is unavailable.' }, 409);
        const safe = screenRunRecipeDraft(recipe);
        if ('error' in safe) return jsonResponse({ error: 'refused', reason: safe.error }, 409);
        yaml = safe.yaml;
      } else if (!yaml) {
        if (!/^[A-Za-z0-9][A-Za-z0-9_-]*$/.test(card.ref.run)) return jsonResponse({ error: 'refused', reason: 'Invalid screen run.' }, 409);
        const directHand = join(dirname(root), 'computer-use', 'hand-runs', card.ref.run);
        const partRun = existsSync(join(directHand, 'ledger.jsonl'))
          ? card.ref.run
          : surfaceRows(dirname(root), card.ref.run).find(row => row.surface === 'screen' && row.part)?.part;
        const ledgerRun = partRun ?? card.ref.run;
        const handDir = join(dirname(root), 'computer-use', 'hand-runs', ledgerRun);
        const ledgerDir = existsSync(join(handDir, 'ledger.jsonl')) ? handDir : storeDir;
        if (existsSync(join(ledgerDir, 'ledger.jsonl'))) {
          yaml = readLedgerWeave(ledgerDir, ledgerRun);
          // The draft opens without the picture when it cannot be made.
          if (yaml) await keepWeavePreview(root, ledgerDir, ledgerRun, card.ref.run).catch(() => debug.log('nexus.output-card', 'preview-unavailable', { run: card.ref.run }));
        }
      }
      if (yaml) {
        const draftId = keepWeaveDraft(`Recorded screen task ${card.ref.run}`, yaml, dirname(root), { run: card.ref.run, graph: card.ref.graph });
        return jsonResponse({ runId: card.ref.run, kind: 'weave', payload: { ...(parseYaml(yaml) as object), draftId } });
      }
    } catch {
      return jsonResponse({ error: 'refused', reason: 'The screen draft could not be opened.' }, 409);
    }
  }
  const saved = handleOutputCard(root, card, event);
  // The watch answers under the number of the card it shows.
  if (saved && input.from === 'watch') noteRun(dirname(root), { run: card.ref.run, surface: 'watch', what: 'door' in event ? event.door : 'correction' });
  return saved ? jsonResponse(saved) : jsonResponse({ error: 'refused', reason: 'door closed for this card' }, 409);
}
