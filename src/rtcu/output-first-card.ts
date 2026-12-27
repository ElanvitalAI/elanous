// RTCU-OUTPUT-FIRST-CARD (0.4.19 · SKYDIVE-RESPONSE §0a ① · REALTIME-COMPUTER-USE §f).
//
// One spoken instruction → a background computer-use run that never touches the user's focused window → one
// result card. The chat shows a single «생각 중» line while the run goes; tool calls and intermediate output never
// reach the chat. A failure or a needs-human stop is also exactly one card: what was blocked and the one thing a
// person does next. No silent failure: a throw, an unknown outcome or a focus change all end in a card.
//
// This module does not execute anything itself. It consumes the landed computer-use capability provider
// (src/graph-runner/capability-providers/computer-use.ts · #46951) from outside. Real screen operation stays closed
// until RTCU-NATIVE-SCREEN-LEDGER: the request carries no `mode`, so the provider runs its dry-run path.
//
// Three faces —
//   observe:  the provider outcome, its evidence (frame hashes, stop reason, step count) and the focused window
//             before and after the run.
//   judge:    the outcome decides the card status; a focus change overrides «done» (the background promise broke).
//   repair:   failed / needs-human cards carry the blocked step and one human action — the hand-off.
import { deliverTelegramResultCard, type TelegramResultTarget } from './telegram-result-card.js';
import { readPresence } from '../away/presence.js';
import type { ScreenFrame } from '../../apps/desktop/src/computer-use-ledger.js';
import { desktopOnly } from '../platform/desktop-only.js';
import type { RecipeDriver, RecipeStore, RecipeRunResult } from '../graph-runner/capability-providers/computer-use-recipe.js';
import type { ScreenRecording } from '../graph-v2/play/screen-recording.js';
import { acquireLockAsync, type AsyncLockHandle } from '../storage/file-lock.js';
import { Database } from 'bun:sqlite';
import { existsSync, rmSync, statSync, truncateSync } from 'node:fs';
import { join } from 'node:path';
import { playDir } from '../graph-v2/play/play.js';
import component from '../../graphs/ui/components/result-card.yaml';
import { policy, type Shotlist } from '../kit/atelier-storyboard/shotlist.js';
import { redactSecretText } from '../debug/secret-redaction.js';
import { createComputerUseProvider, type ComputerUseHost } from '../graph-runner/capability-providers/computer-use.js';
import type { GraphCapabilityProvider } from '../graph-runner/capabilities.js';
import { OUTPUT_CARD_KIND, REPLAY_LABEL, outputCardLayerRow, type LayerCounts, type CardButton, type OutputCard, type OutputCardStatus, type OutputRunRef } from './output-card-types.js';

export { OUTPUT_CARD_KIND, REPLAY_LABEL, type OutputCard, type OutputCardStatus, type OutputRunRef } from './output-card-types.js';
/** The only progress line the chat ever shows for a run (사용자 브레인 보호 · 대표 12-09). */
export const THINKING_LINE = 'Thinking…';

/** What the chat layer hands over after addressee/app resolution. */
export interface SpokenInstruction {
  readonly say: string;
  readonly app: string;
  /** Name of an already host-approved recipe composition, when requested. */
  readonly recipe?: string;
  readonly irreversible?: readonly string[];
}

/** Reads the user's focused window. The run must leave it unchanged. */
export interface FocusProbe {
  current(): string | Promise<string>;
}

export interface OutputFirstDeps {
  /** Explicit per-run destination for an away result. Omit to keep the card local. */
  readonly telegram?: TelegramResultTarget;
  /** The computer-use provider. Default = the landed adapter bound to `host`. */
  readonly provider?: GraphCapabilityProvider;
  readonly host?: ComputerUseHost;
  readonly focus: FocusProbe;
  /** Receives progress. Only THINKING_LINE is ever sent — never a tool line. */
  readonly onProgress?: (line: string) => void;
  /** «과정 보기» link for the run's recording. */
  readonly replayLink?: (ref: OutputRunRef, frames: readonly string[]) => string;
  readonly signal?: AbortSignal;
}

const { rtcuButtons } = component as { rtcuButtons: readonly Pick<CardButton, 'door' | 'label'>[] };
/** The card's three doors for one run: enabled only on a done card. */
export function outputCardButtons(run: string, status: OutputCardStatus): readonly CardButton[] {
  return rtcuButtons.map(button => ({ ...button, runId: run, disabled: status !== 'done' }));
}

interface HumanStep { readonly what: string; readonly humanAction: string }

// Stop reasons the adapter emits → the one human action. Unknown reasons fall back to RETRY_STEP.
const HUMAN_STEP_FOR_STOP: Readonly<Record<string, HumanStep>> = {
  'supervisor: repeat-frame': {
    what: 'The screen stopped changing while the same action repeated.',
    humanAction: 'Choose a different approach for this task.',
  },
  'supervisor: time-limit': {
    what: 'The screen task exceeded its time limit.',
    humanAction: 'Ask for a smaller part of this task.',
  },
  'supervisor: out-of-target': {
    what: 'The next action would leave the requested app.',
    humanAction: 'Name the app this task should use.',
  },
  'supervisor: unconfirmed-irreversible': {
    what: 'An irreversible action needs your confirmation.',
    humanAction: 'Review the pending action in View process.',
  },
  'supervisor: unclassifiable': {
    what: 'The next screen action could not be verified.',
    humanAction: 'Describe the intended next step in plain language.',
  },
  'supervisor: immune-preblock': {
    what: 'This task previously stopped on the same app.',
    humanAction: 'Choose a different approach for this task.',
  },
  'guardian gateway key required': {
    what: 'The screen gateway credential is missing.',
    humanAction: 'Register the gateway credential with eln secret.',
  },
  'local guardian gateway required': {
    what: 'The local screen gateway is unavailable.',
    humanAction: 'Start the screen gateway on this device.',
  },
  'execution modes open after RTCU-NATIVE-SCREEN-LEDGER': {
    what: 'Screen execution is not available yet.',
    humanAction: 'Review the preview before requesting screen execution.',
  },
  'goal, target app or irreversible list invalid': {
    what: 'The task or target app was not understood.',
    humanAction: 'Name the task and target app in one instruction.',
  },
  'Freefall unavailable': {
    what: 'The screen runner is unavailable.',
    humanAction: 'Start the screen runner and try again.',
  },
  'cancelled or timed out': {
    what: 'The run stopped before finishing.',
    humanAction: 'Open View process to review the stopped step before retrying.',
  },
};
const RETRY_STEP: HumanStep = { what: 'The screen task could not finish.', humanAction: 'Open View process to review the blocked step before retrying.' };
const FOCUS_STEP: HumanStep = {
  what: 'The background run changed your focused window.',
  humanAction: 'Return to your original window and report this run.',
};

function clean(text: string): string {
  return redactSecretText(text).replace(/\s+/g, ' ').trim();
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

function layerCounts(value: unknown): LayerCounts | undefined {
  const counts = asRecord(value);
  if (!counts) return undefined;
  const { api, dom, a11y, screen } = counts;
  if (![api, dom, a11y, screen].every(n => typeof n === 'number' && Number.isSafeInteger(n) && n >= 0)) return undefined;
  return { api, dom, a11y, screen } as LayerCounts;
}

function strings(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : [];
}

export function defaultReplayLink(ref: OutputRunRef, frames: readonly string[]): string {
  const query = new URLSearchParams({ graph: ref.graph, run: ref.run, node: ref.node, frames: String(frames.length) });
  return `elanous://rtcu-replay?${query.toString()}`;
}

function statusOf(outcome: unknown): OutputCardStatus {
  if (outcome === 'done') return 'done';
  if (outcome === 'needs-human') return 'needs-human';
  return 'failed';
}

/**
 * Run one spoken instruction in the background and return exactly one card. Never throws for a run failure.
 */
export async function runOutputFirstCard(
  instruction: SpokenInstruction, ref: OutputRunRef, deps: OutputFirstDeps,
): Promise<OutputCard> {
  const provider = deps.provider ?? createComputerUseProvider(deps.host);
  const before = await deps.focus.current();
  deps.onProgress?.(THINKING_LINE);
  let outcome: unknown = 'failed';
  let evidence: Record<string, unknown> = {};
  let thrown = false;
  let recipeResult: RecipeRunResult | undefined;
  try {
    if (!clean(instruction.say) || !clean(instruction.app)) {
      outcome = 'needs-human';
      evidence = { stopReason: 'goal, target app or irreversible list invalid' };
    } else if (deps.host?.recipeStore && deps.host.recipeDriver) {
      // This entry is a preview: never accept a driver that can inject real input.
      if (deps.host.recipeDriver.mode !== 'dry-run') throw new Error('Recipe preview requires a dry-run driver');
      const { runWithRecipe, plannerFromProvider } = await import('../graph-runner/capability-providers/computer-use-recipe.js');
      recipeResult = await runWithRecipe({ goal: instruction.say, target_app: instruction.app, irreversible: instruction.irreversible }, {
        store: deps.host.recipeStore, driver: deps.host.recipeDriver,
        planner: plannerFromProvider(provider, { graphId: ref.graph, runId: ref.run, nodeId: ref.node, signal: deps.signal }),
        now: Date.now, scenario: ref.graph,
      });
      outcome = recipeResult.outcome;
      evidence = { mode: 'dry-run', lines: recipeResult.lines, stopReason: recipeResult.reason };
    } else {
      const reply = await provider({
        graphId: ref.graph, runId: ref.run, nodeId: ref.node, outputs: {},
        input: instruction.recipe
          ? { type: 'computer-use', recipe: instruction.recipe }
          : { goal: instruction.say, target_app: instruction.app, irreversible: [...(instruction.irreversible ?? [])] },
        signal: deps.signal,
      } as Parameters<GraphCapabilityProvider>[0]);
      outcome = reply.outcome;
      evidence = asRecord(reply.evidence) ?? asRecord(asRecord(reply.result)) ?? {};
    }
  } catch {
    thrown = true;
  }
  const after = await deps.focus.current();
  const focusChanged = before !== after;
  const frames = strings(evidence.frameHashes);
  // Keep tool arguments (including typed text) out of serialized chat cards.
  const stepLines = strings(evidence.lines).filter(line => !line.startsWith('cleanup:')).map(line => {
    const action = line.trim().split(/\s+/)[0];
    return action === 'click' ? 'Pointer action' : action === 'type' ? 'Text entry' : 'Recorded action';
  });
  const steps = stepLines.length;
  const stopReason = thrown ? 'Freefall unavailable' : clean(typeof evidence.stopReason === 'string' ? evidence.stopReason : 'no stop reason');
  let status = thrown ? 'failed' as OutputCardStatus : statusOf(outcome);
  let step: HumanStep | undefined;
  if (focusChanged) {
    status = 'failed';
    step = FOCUS_STEP;
  } else if (status !== 'done') {
    step = HUMAN_STEP_FOR_STOP[stopReason] ?? RETRY_STEP;
  }
  const app = clean(instruction.app);
  const title = clean(instruction.say) || '(Empty instruction)';
  const mode = typeof evidence.mode === 'string' && evidence.mode.trim() ? evidence.mode.trim() : 'dry-run';
  const result = status === 'done'
    ? (mode === 'dry-run'
      ? `Planned ${steps} steps in ${app} (preview; no screen input).`
      : `Completed ${steps} steps in ${app} (${mode}).`)
    : `${status === 'needs-human' ? 'Needs your help' : 'Failed'} — ${step!.what}`;
  const card: OutputCard = {
    kind: OUTPUT_CARD_KIND,
    ref: { ...ref },
    buttons: outputCardButtons(ref.run, status),
    irreversible: (instruction.irreversible ?? []).map(clean),
    status,
    title,
    app,
    result,
    evidence: {
      mode,
      steps,
      stepLines,
      layerCounts: layerCounts(evidence.layerCounts),
      frameHashes: frames,
      stopReason,
      startedAt: typeof evidence.startedAt === 'string' ? evidence.startedAt : null,
      endedAt: typeof evidence.endedAt === 'string' ? evidence.endedAt : null,
    },
    replay: { label: REPLAY_LABEL, href: (deps.replayLink ?? defaultReplayLink)(ref, frames) },
    ...(step ? { blocked: { what: step.what, humanAction: step.humanAction } } : {}),
    focus: { before, after, changed: focusChanged },
  };
  const recipeEvidence = asRecord(evidence.recipeResult);
  const output = recipeResult
    ? cardWithRecipeResult(card, recipeResult)
    : recipeEvidence && Array.isArray(recipeEvidence.layerDecisions)
      ? cardWithRecipeResult(card, recipeEvidence as Pick<RecipeRunResult, 'layerDecisions' | 'screenWarning'>)
      : card;
  return deps.telegram && readPresence().away
    ? { ...output, telegram: await deliverTelegramResultCard(output, deps.telegram) }
    : output;
}

/** Attach measured recipe evidence without exposing screen contents or command arguments. */
export function cardWithRecipeResult<T extends Pick<RecipeRunResult, 'layerDecisions' | 'screenWarning'>>(card: OutputCard, run: T): OutputCard {
  const layerDetails = (run.layerDecisions ?? []).filter(d => d.selected !== null)
    .map(d => `Step ${d.step}: ${d.selected} — ${clean(d.reason)}`);
  return { ...card, evidence: { ...card.evidence, layerDetails,
    screenWarning: run.screenWarning ? clean(run.screenWarning) : undefined } };
}

/** The chat text for a card. Tool lines and intermediate output are never part of it. */
export function renderOutputCard(card: OutputCard): string {
  const head = card.status === 'done' ? '✓ Done' : card.status === 'needs-human' ? '✋ Needs your help' : '✗ Failed';
  const rows = [`${head} · ${card.title}`, card.result];
  if (card.placeLines) rows.push(`Run: ${card.ref.run}`, ...card.placeLines);
  rows.push(outputCardLayerRow(card.evidence.layerCounts));
  rows.push(...(card.evidence.layerDetails ?? []));
  if (card.evidence.screenWarning) rows.push(card.evidence.screenWarning);
  if (card.evidence.surfaces) rows.push(`Took part: ${card.evidence.surfaces}`);
  if (card.blocked) rows.push(`Blocked: ${card.blocked.what}`, `Next step: ${card.blocked.humanAction}`);
  if (card.telegram === 'failed') rows.push('Telegram delivery failed. Your result remains available here.');
  rows.push(`Evidence: ${card.evidence.frameHashes.length} frames · ${card.evidence.mode}`, `${card.replay.label}: ${card.replay.href}`);
  rows.push(card.buttons.map(b => b.disabled ? `[${b.label} (disabled)]` : `[${b.label}]`).join(' '));
  return rows.join('\n');
}

/** Build drafts only. Opening a door never executes the graph or orders a video. */
function draft(card: OutputCard, door: CardButton['door']) {
  const { title: goal, app: target_app, irreversible } = card;
  const input = { goal, target_app, irreversible };
  switch (door) {
    case 'recipe': return { ...input, source: card.ref, replay: card.replay.href };
    case 'weave': return {
      apiVersion: 'elanous.dev/graph/v2',
      graph: { id: 'screen-recipe', version: '1.0.0', layer: 'flow', purpose: goal },
      entry: 'preview', terminal: ['done', 'failed', 'needs-human'],
      nodes: [{ id: 'preview', type: 'computer-use', requires: 'computer-use.run@1', with: input }],
      edges: [{ from: 'preview', on: 'outcome', map: { done: 'done', failed: 'failed', 'needs-human': 'needs-human', rejected: 'failed' } }],
    };
    case 'video': return {
      shotlist: 1,
      brief: { goal, seconds: policy.default_seconds, aspect: '16:9', photo: null, brand: null, locale: 'en' },
      elements: [{ id: 'prod', kind: 'product', refs: [] }],
      scenes: [{ id: 'preview', shots: [{
        id: 'screen', dur_s: policy.default_seconds, action: `${target_app} — ${goal}`,
        camera: { move: 'locked', lens: '35mm', framing: 'wide' }, refs: ['prod'], takes: [],
        pick: { capability: 'video.shot', provider: Object.keys(policy.dialects)[0]!, source: policy.shot_sources[0]!, model: null, est_usd: null },
      }] }],
    } satisfies Shotlist;
  }
}

/** The host supplies the universe and originating card. Only the first selection promotes a run. */
export function handleOutputCard(root: string, card: OutputCard, event: Pick<CardButton, 'door' | 'runId'> | { correction: string }) {
  const { graph, run, node } = card.ref;
  const correction = 'correction' in event ? clean(event.correction) : '';
  if ('door' in event) {
    if (card.status !== 'done' || event.runId !== run || !card.buttons.some(b => b.door === event.door && !b.disabled)) return null;
  } else if (!correction || card.status !== 'done') return null; // a correction repairs a finished run, not a blocked one

  const db = openCardLedger(root);
  try {
    return db.transaction(() => {
      const put = (kind: string, payload: unknown, detail = '') => {
        db.run('INSERT INTO recipe_ledger VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT DO NOTHING',
          [graph, run, node, kind, detail, JSON.stringify(payload)]);
      };
      if ('door' in event) {
        put(event.door, draft(card, event.door));
        put('promotion', { door: event.door });
      } else {
        put('repair', { correction }, correction);
      }
      const kind = 'door' in event ? event.door : 'repair';
      const row = db.query<{ payload: string }, string[]>(
        'SELECT payload FROM recipe_ledger WHERE graph=? AND run_id=? AND node=? AND kind=? AND detail=?',
      ).get(graph, run, node, kind, correction)!;
      return { runId: run, kind, payload: JSON.parse(row.payload) as unknown };
    })();
  } finally {
    db.close();
  }
}

function openCardLedger(root: string) {
  const db = new Database(join(root, 'recipe-ledger.sqlite'));
  try {
    db.run(`CREATE TABLE IF NOT EXISTS recipe_ledger (
      graph TEXT, run_id TEXT, node TEXT, kind TEXT, detail TEXT, payload TEXT NOT NULL,
      PRIMARY KEY (graph, run_id, node, kind, detail))`);
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}

/** Explicit, offline continuation of a finished card. Never fall back to planning or drive a device.
 * Publish the four results and their feedback together only after replay and Play both finish. */
export interface ReplayInput {
  /** Explicit project root, supplied by the trusted replay host. */
  project?: string;
  storeDir: string;
  store: RecipeStore;
  driver: RecipeDriver;
  recording: ScreenRecording;
  motionFrame: ScreenFrame;
  seed: number;
}

export interface RecaptureInput {
  storeDir: string;
  motionFrame: ScreenFrame;
}

function validateMotionFrame(motionFrame: ScreenFrame, app: string) {
  if (motionFrame.app !== app) throw new Error('Check the card and recording before replay.');
  const { width, height, pixels } = motionFrame;
  if (![width, height].every(n => Number.isSafeInteger(n) && n > 0) || pixels.length !== width * height * 4)
    throw new Error('Provide a complete motion frame.');
}

/** The screen ledger is private desktop code: this is the one place in src/rtcu/ that opens it for a caller. */
export async function openScreenLedger(options: { dir: string; runId?: string; allowedApps: string[] }) {
  return (await desktopOnly(() => import('../../apps/desktop/src/computer-use-ledger.js'))).createScreenLedger(options);
}

async function missedMaskAreas(storeDir: string, run: string, app: string, motionFrame: ScreenFrame) {
  const ledger = await openScreenLedger({ dir: storeDir, runId: run, allowedApps: [app] });
  const safe = ledger.redact(motionFrame);
  if (safe.blocked) throw new Error('Remove the blocked app before capture.');
  // Compare the proposed motion frame with the ledger mask. Never persist pixels or field values.
  return safe.masked.filter(({ rect: [left, top, right, bottom] }) => {
    for (let y = top; y < bottom; y++) {
      const start = (y * motionFrame.width + left) * 4;
      if (motionFrame.pixels.subarray(start, start + (right - left) * 4).some(Boolean)) return true;
    }
    return false;
  });
}

export async function replayOutputCard(root: string, card: OutputCard, input: ReplayInput) {
  const lock = await acquireLockAsync(join(root, 'card-replay.lock'), { breakDeadHolder: true });
  try {
    const db = openCardLedger(root);
    try {
      if (db.query("SELECT 1 FROM recipe_ledger WHERE run_id=? AND detail='replay'").get(card.ref.run))
        throw new Error('This run has already been replayed.');
    } finally { db.close(); }
    return await replayLocked(root, card, input, lock);
  } finally { lock.release(); }
}

/** Separate re-capture after mask reinforcement on a run whose initial replay was capture-blocked. */
export async function recaptureOutputCard(root: string, card: OutputCard, input: RecaptureInput) {
  const lock = await acquireLockAsync(join(root, 'card-replay.lock'), { breakDeadHolder: true });
  try {
    const { graph, run, node } = card.ref;
    if (card.status !== 'done') throw new Error('Check the card and recording before replay.');
    validateMotionFrame(input.motionFrame, card.app);
    const db = openCardLedger(root);
    let recipeId = '';
    try {
      if (!db.query("SELECT 1 FROM recipe_ledger WHERE run_id=? AND detail='replay'").get(run))
        throw new Error('Replay this run before recapturing.');
      if (!db.query("SELECT 1 FROM recipe_ledger WHERE run_id=? AND kind='motion-mask' AND detail='replay'").get(run))
        throw new Error('This run has already been replayed.');
      if (db.query("SELECT 1 FROM recipe_ledger WHERE run_id=? AND detail='recapture'").get(run))
        throw new Error('This run has already been recaptured.');
      const recipeRow = db.query<{ payload: string }, [string]>(
        "SELECT payload FROM recipe_ledger WHERE run_id=? AND kind='recipe' AND detail='replay'",
      ).get(run);
      recipeId = recipeRow ? (JSON.parse(recipeRow.payload) as { recipeId?: string }).recipeId ?? '' : '';
    } finally { db.close(); }
    const missed = await missedMaskAreas(input.storeDir, run, card.app, input.motionFrame);
    const video = draft(card, 'video');
    if (missed.length) return { runId: run, video, captureBlocked: true };
    if (!lock.stillHeld()) throw new Error('Replay lock lost. Review this run before retrying.');
    const writeDb = openCardLedger(root);
    try {
      writeDb.transaction(() => {
        const put = (kind: string, payload: unknown) => writeDb.run(
          'INSERT INTO recipe_ledger VALUES (?, ?, ?, ?, ?, ?)',
          [graph, run, node, kind, 'recapture', JSON.stringify(payload)]);
        put('motion-mask', { recipeId, reasons: [], cleared: true });
        put('video', video);
      })();
    } finally { writeDb.close(); }
    return { runId: run, video, captureBlocked: false };
  } finally { lock.release(); }
}

async function replayLocked(root: string, card: OutputCard, input: ReplayInput, lock: AsyncLockHandle) {
  const { graph, run, node } = card.ref;
  const { recording, motionFrame, driver, storeDir, store } = input;
  if (card.status !== 'done' || driver.mode !== 'dry-run' || recording.targetApp !== card.app ||
      recording.id !== run) throw new Error('Check the card and recording before replay.');
  validateMotionFrame(motionFrame, card.app);
  const { recordingProblem } = await import('../graph-v2/play/screen-recording.js');
  if (recordingProblem(recording)) throw new Error('Provide a dry-run recording with no injected input.');
  const { runWithRecipe } = await import('../graph-runner/capability-providers/computer-use-recipe.js');
  const replay = await runWithRecipe({ goal: card.title, target_app: card.app, irreversible: card.irreversible }, {
    store, driver, project: input.project, scenario: run, now: Date.now,
    planner: async () => ({ ok: false, reason: 'Review the saved recipe before replay.' }),
  });
  const recipe = replay.recipe;
  if (!recipe || replay.outcome !== 'done' || replay.path !== 'recipe' || replay.modelCalls)
    throw new Error('Review the signed recipe and retry.');
  const missed = await missedMaskAreas(storeDir, run, card.app, motionFrame);
  const { RECIPE_REPAIRS_FILE, temperRecipe } = await import('./recipe-weave.js');
  const { loadWeavePlayPolicy } = await import('../graph-v2/play/policy.js');
  const repairsFile = join(storeDir, RECIPE_REPAIRS_FILE);
  const priorRepairsSize = existsSync(repairsFile) ? statSync(repairsFile).size : null;
  const mainPlayId = `${run}-play`;
  const mainPlayExisted = existsSync(playDir(root, mainPlayId));
  const recoveryPlays: string[] = [];
  try {
    const { play, repairs } = await temperRecipe({
      root, storeDir, runId: run, recipe, screenRecordings: [recording], count: loadWeavePlayPolicy().edges.ledgerCount, seed: input.seed,
    });
    for (const row of repairs) if (row.recovery?.playId) recoveryPlays.push(row.recovery.playId);
    if (!play.ok || play.play.status !== 'done' || play.detail.screenInputs !== 0 || play.play.playId !== mainPlayId)
      throw new Error('Review the Weave Play result before preparing video.');
    const video = draft(card, 'video');
    const { proposeRecipeApi } = await import('../decide/recipe.js');
    const promotion = proposeRecipeApi(recipe, run);
    if (!lock.stillHeld()) throw new Error('Replay lock lost. Review this run before retrying.');
    const db = openCardLedger(root);
    try {
      db.transaction(() => {
        const put = (kind: string, payload: unknown) => db.run(
          'INSERT INTO recipe_ledger VALUES (?, ?, ?, ?, ?, ?)',
          [graph, run, node, kind, 'replay', JSON.stringify(payload)]);
        put('card', { title: card.title, app: card.app, replay: card.replay.href });
        put('recipe', { recipeId: recipe.id, path: replay.path, modelCalls: replay.modelCalls });
        put('weave', { recipeId: recipe.id, playId: play.play.playId, status: play.play.status });
        put('video', video);
        if (repairs.length) put('edge-repair', repairs);
        if (missed.length) put('motion-mask', { recipeId: recipe.id, reasons: missed.map(area => area.reason),
          suggestion: 'Extend the screen mask before recording again.' });
        if (promotion) put('layer-badge', { recipeId: promotion.recipeId, badge: promotion.title });
      })();
    } finally {
      db.close();
    }
    return { runId: run, playId: play.play.playId, video, captureBlocked: missed.length > 0, promotion,
      card: cardWithRecipeResult(card, replay) };
  } catch (error) {
    if (!mainPlayExisted) rmSync(playDir(root, mainPlayId), { recursive: true, force: true });
    for (const playId of recoveryPlays) rmSync(playDir(root, playId), { recursive: true, force: true });
    if (priorRepairsSize === null) rmSync(repairsFile, { force: true });
    else if (existsSync(repairsFile)) truncateSync(repairsFile, priorRepairsSize);
    throw error;
  }
}
