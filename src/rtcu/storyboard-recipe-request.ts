// COEVO-STORYBOARD-RECIPE-REQUEST — a storyboard capture shot without a signed recipe opens one board cell.
// Three faces: observe (shot.capture + store + checklist), judge (deterministic cell ID), repair (idempotent add).
import { createHash } from 'node:crypto';
import policy from '../../graphs/policies/computer-use.yaml';
import {
  getElanousConfigDirOverride, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir,
} from '../elanous-config-dir.js';
import type { RecipeStore } from '../graph-runner/capability-providers/computer-use-recipe.js';
import { shots, type Shot, type Shotlist } from '../kit/atelier-storyboard/shotlist.js';
import { CliUserError } from '../cli/cli-user-error.js';
import { addItem, checklistDevVersion, listChecklist, type ChecklistAddInput } from '../release-loop/checklist.js';

const clampInt = (v: unknown, min: number, max: number, fallback: number) =>
  Math.max(min, Math.min(max, typeof v === 'number' && Number.isFinite(v) ? Math.floor(v) : fallback));

function readRequestPolicy() {
  const raw = (policy as { recipe_shoot?: { storyboard_request?: Record<string, unknown> } }).recipe_shoot?.storyboard_request ?? {};
  return {
    cellPrefix: typeof raw.cell_prefix === 'string' && /^[A-Z0-9_-]+$/i.test(raw.cell_prefix)
      ? raw.cell_prefix.toUpperCase() : 'STORYBOARD-RECIPE-',
    kind: (raw.kind === 'postpub' ? 'postpub' : 'screen') as 'screen' | 'postpub',
    dispatchKind: (raw.dispatch_kind === 'code' || raw.dispatch_kind === 'measure' || raw.dispatch_kind === 'decision' || raw.dispatch_kind === 'umbrella'
      ? raw.dispatch_kind : 'ops') as 'ops' | 'code' | 'measure' | 'decision' | 'umbrella',
    priority: (raw.priority === 'P0' || raw.priority === 'P1' ? raw.priority : 'P2') as 'P0' | 'P1' | 'P2',
    maxTitleLen: clampInt(raw.max_title_len, 24, 240, 120),
    maxReasons: clampInt(raw.max_reasons, 1, 100, 32),
    maxReasonLen: clampInt(raw.max_reason_len, 24, 500, 160),
  };
}

export interface StoryboardRecipeRequestOptions {
  readonly boardVersion?: string;
  readonly configRoot?: string;
  readonly briefGoal?: string;
  readonly openCell?: (input: ChecklistAddInput) => { readonly created: boolean };
}

export type ShotRecipeRequestResult =
  | { readonly status: 'not-capture' }
  | { readonly status: 'has-recipe'; readonly recipeKey: string }
  | { readonly status: 'requested'; readonly cellId: string; readonly created: boolean; readonly recipeKey?: string }
  | { readonly status: 'already-requested'; readonly cellId: string; readonly created: boolean; readonly recipeKey?: string };

function withConfigRoot<T>(configRoot: string | undefined, fn: () => T): T {
  if (!configRoot) return fn();
  const prevDir = getElanousConfigDirOverride();
  const prevSource = getElanousConfigDirOverrideSource();
  setElanousConfigDir(configRoot, 'programmatic');
  try { return fn(); } finally {
    if (prevDir !== undefined) setElanousConfigDir(prevDir, prevSource ?? 'programmatic');
    else resetElanousConfigDir();
  }
}

function cleanLine(text: string, maxLen: number): string {
  const s = text.replace(/\s+/g, ' ').trim();
  return s.length <= maxLen ? s : `${s.slice(0, Math.max(1, maxLen - 1)).trimEnd()}…`;
}

export function storyboardRecipeCellId(shot: Shot, briefGoal?: string): string {
  const cfg = readRequestPolicy();
  const seed = shot.capture?.recipeKey?.trim() || `${briefGoal ?? ''}\0${shot.id}\0${shot.action}`;
  return `${cfg.cellPrefix}${createHash('sha256').update(seed).digest('hex').slice(0, 8).toUpperCase()}`;
}

function buildCellInput(shot: Shot, cellId: string, briefGoal?: string): ChecklistAddInput {
  const cfg = readRequestPolicy();
  const capture = shot.capture!;
  const subject = cleanLine(briefGoal?.trim() || shot.action || shot.id, cfg.maxTitleLen);
  const reasons = capture.reasons.slice(0, cfg.maxReasons).map((r, i) => `${i + 1}. ${cleanLine(r, cfg.maxReasonLen)}`);
  const truncated = capture.reasons.length > cfg.maxReasons ? `\n(+${capture.reasons.length - cfg.maxReasons} more reasons truncated)` : '';
  const claim = `Signed recipe saved in store for shot ${shot.id}${capture.recipeKey ? ` (${capture.recipeKey})` : ''}`;
  // This scene is work for the assignee, not evidence that the recipe already exists.
  const sceneId = createHash('sha256').update(cellId).digest('hex').slice(0, 16).toUpperCase();
  const proof = { kind: 'sim', ref: `desktop/GOAL-STORYBOARD-RECIPE-${sceneId}-PROOF`, status: 'new' } as const;
  return {
    id: cellId,
    title: cleanLine(`Record recipe for storyboard shot ${shot.id}: ${subject}`, cfg.maxTitleLen),
    kind: cfg.kind,
    dispatchKind: cfg.dispatchKind,
    origin: { by: 'generator', generator: 'storyboard-recipe-request', purpose: 'work' },
    priority: cfg.priority,
    doneCriterion: claim,
    contract: {
      contract: 'goal-contract@1', goal: cellId, sim: { device: 'desktop', status: 'exists' },
      core: [{ id: 'C1', claim, security4: 'unknown', proof }],
      edges: [{ id: 'E1', case: 'A missing, invalid or unsigned recipe is not accepted as a saved signed recipe', expect: 'pinned', proof }],
      universe: [{ id: 'U1', universe: 'test', event: `Exercise the signed recipe store for shot ${shot.id}`, proof }],
      live_proof: [{ kind: 'server', what: `Verify the signed recipe for shot ${shot.id} in its actual store` }],
    },
    body: [
      briefGoal?.trim() ? `Storyboard brief: ${cleanLine(briefGoal, cfg.maxReasonLen)}` : null,
      `Shot: ${shot.id} (${shot.dur_s}s)`,
      `Action: ${cleanLine(shot.action, cfg.maxReasonLen)}`,
      `Recipe key: ${capture.recipeKey ?? 'unassigned'}`,
      reasons.length ? `Capture reasons:\n${reasons.join('\n')}${truncated}` : null,
    ].filter(Boolean).join('\n'),
    source: 'storyboard-recipe-request',
  };
}

function cellResult(created: boolean, cellId: string, recipeKey?: string): ShotRecipeRequestResult {
  const base = { cellId, created, ...(recipeKey ? { recipeKey } : {}) };
  return created ? { status: 'requested', ...base } : { status: 'already-requested', ...base };
}

/** Request one board cell when a storyboard capture shot has no signed recipe in the store. */
export function requestRecipeCellForShot(
  shot: Shot, store: RecipeStore, options: StoryboardRecipeRequestOptions = {},
): ShotRecipeRequestResult {
  const capture = shot.capture;
  if (!capture) return { status: 'not-capture' };
  if (capture.recipeKey && store.load(capture.recipeKey)) return { status: 'has-recipe', recipeKey: capture.recipeKey };
  const cellId = storyboardRecipeCellId(shot, options.briefGoal);
  const input = buildCellInput(shot, cellId, options.briefGoal);
  if (options.openCell) {
    return cellResult(options.openCell(input).created, cellId, capture.recipeKey);
  }
  const version = options.boardVersion ?? checklistDevVersion();
  const created = withConfigRoot(options.configRoot, () => {
    if (listChecklist(version).items.some(item => item.id === cellId)) return false;
    try { addItem(version, { ...input, origin: { by: 'generator', generator: 'storyboard-recipe-request', purpose: 'work' } }); return true; }
    catch (error) {
      if (error instanceof CliUserError && (error.message.includes('이미 있는 칸') || error.message.includes('다른 판에 이미 있는 칸'))) return false;
      throw error;
    }
  });
  return cellResult(created, cellId, capture.recipeKey);
}

/** Scan a storyboard (shotlist@1) and open one board cell per missing capture recipe, idempotently. */
export function requestStoryboardRecipes(
  board: Shotlist, store: RecipeStore, options: Omit<StoryboardRecipeRequestOptions, 'briefGoal'> = {},
) {
  const requested: Extract<ShotRecipeRequestResult, { status: 'requested' }>[] = [];
  const existing: Extract<ShotRecipeRequestResult, { status: 'already-requested' }>[] = [];
  const seen = new Set<string>();
  let skipped = 0;
  for (const shot of shots(board)) {
    const res = requestRecipeCellForShot(shot, store, { ...options, briefGoal: board.brief.goal });
    if (res.status === 'not-capture' || res.status === 'has-recipe' || seen.has(res.cellId)) { skipped++; continue; }
    seen.add(res.cellId);
    if (res.status === 'requested') requested.push(res); else existing.push(res);
  }
  return { requested, existing, skipped };
}
