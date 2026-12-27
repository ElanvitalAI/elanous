// DESIGN-COMPARE-ON-ALTERNATIVES (ELANOUS-DESIGN §9 · review of #45707) — design comparison proof scene.
//
// S: #45707 added `designComparisonCard` / `pickDesignAlternative` but proved them only with a function test. The review
//    (POST-LAND-CORE-45707) asked for an isolated scene that runs the actual comparison → selection → save path on 3 seeds.
// C: the board screen loads a board (GET /v1/design/boards/<id> · revision), shows two generated drafts on ONE card with
//    the SimKit A/B badge, and saving the picked draft goes through `saveDesignBoard` → PUT → the desktop design store
//    (`<project>/.elanous/design/boards/<id>.json`). Draft generation itself is not on this path yet.
// A: real driver, no copies of product logic:
//      board      — created and loaded through the nexus route `handleDesignBoards` against a throw-away project root,
//                   via the PWA client (`createDesignBoard` · `getDesignBoard` · `saveDesignBoard`) with an in-process fetch.
//      verdict    — SimKit's own `compareSides` + the policy decision node (`graphs/policies/simkit.yaml` ab.decision) on two
//                   synthetic side receipts whose design metrics the seed picks (B fixes contrast → b-better).
//      card/pick  — the actual board screen (`DesignBoardScreen` → `DesignComparison` → `designComparisonCard` ·
//                   `pickDesignAlternative`) rendered in linkedom by apps/pwa/src/components/design/sim-comparison-driver.ts:
//                   the comparison JSON goes in through the screen's file import, the pick is a click on its button.
//    `importDrafts` · `selectAndSave` mirror that screen path (validateDesignBoard · same id/projectId · saved on the loaded
//    revision) only for the land scene's refusal edges (foreign board · stale revision); they must follow the screen
//    (DesignComparison.tsx · DesignBoardScreen.tsx) if its import or pick changes.
//
//   C1 — two drafts → one card, side by side in A,B order · one badge `b-better`.
//   U1 — pick B → the store holds B only: 1 board file · B's marker on disk · 0 bytes of A anywhere under .elanous/design.
//   E1 — no verdict (null) or a failed measurement (`error`) → badge «Not measured» · picking B still saves B.
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { pickDesignAlternative } from '../../../../apps/pwa/src/components/workflows/alternatives.js';
import {
  createDesignBoard as createBoardViaClient,
  getDesignBoard,
  saveDesignBoard,
  type DesignBoard,
} from '../../../../apps/pwa/src/lib/design/design-boards-client.js';
import { validateDesignBoard } from '../../../../apps/desktop/src/design/design-model.js';
import { createDesignStore } from '../../../../apps/desktop/src/design/design-store.js';
import type { DraftAlternative } from '../../../graph-v2/author/alternatives.js';
import { evaluateDecisionNode } from '../../../graph-runner/decision-node.js';
import { handleDesignBoards } from '../../../nexus/api/design-boards.js';
import { compareSides, type SimKitAbReceipt } from '../../simkit/ab.js';
import { loadSimKitPolicy } from '../../simkit/policy.js';
import type { SimKitReceipt } from '../../simkit/receipt.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

export const CELL = 'DESIGN-COMPARE-ON-ALTERNATIVES';
const AT = '2026-12-13T00:00:00.000Z';
const BOARD_ID = 'sim-compare-board';
const THEMES = [['Calm', 'Bold'], ['차분한', '선명한'], ['Paper', 'Neon']] as const;
const SCREENS = [['Landing', 'Sign up', 'Payment'], ['랜딩', '가입', '결제'], ['Search', 'Detail', 'Checkout']] as const;

type Ctx = Pick<SimWorldScenarioContext, 'seed' | 'random' | 'recorder' | 'universeRoot'>;
type Client = Parameters<typeof saveDesignBoard>[0];
type Verdict = Pick<SimKitAbReceipt, 'verdict'> | null;

/** A throw-away project whose design boards are served by the real nexus route through the PWA client. */
export function designProject(root: string): { root: string; client: Client; boardsDir: string; designDir: string } {
  mkdirSync(root, { recursive: true });
  let n = 0;
  const deps = {
    resolveRepository: () => ({ repoRoot: root, repoSource: 'config' as const }),
    store: (projectRoot: string) => createDesignStore({ projectRoot, now: () => AT }),
    now: () => AT,
    newId: () => `sim-board-${++n}`,
  };
  const client: Client = {
    fetchResponse: async (path: string, init?: RequestInit) => {
      const url = new URL(path, 'http://design.sim');
      return handleDesignBoards(new Request(url, init), url.pathname, deps);
    },
  } as Client;
  const designDir = join(root, '.elanous', 'design');
  return { root, client, boardsDir: join(designDir, 'boards'), designDir };
}

/** Every file under a directory (sorted) — «nothing else was written» is checked against all of them. */
export function filesUnder(dir: string): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? filesUnder(path) : [path];
  }).sort();
}

/** Stored board with 3 linked screens; the seed picks the screen titles. Returns the board as the screen loads it. */
export async function storedBoard(client: Client, random: () => number): Promise<DesignBoard> {
  const titles = SCREENS[Math.floor(random() * SCREENS.length)]!;
  const steps = titles.map((title, i) => ({ id: `s${i + 1}`, title, kind: 'screen' as const, frameId: `f${i + 1}`, nextStepIds: i < titles.length - 1 ? [`s${i + 2}`] : [] }));
  const frames = titles.map((title, i) => ({ id: `f${i + 1}`, title: `${title} screen`, stepId: `s${i + 1}`, device: 'mobile' as const, width: 390, height: 844, layers: [] }));
  const created = await createBoardViaClient(client, { id: BOARD_ID, projectId: 'sim-project', title: 'Sim compare', activeDevice: 'mobile', steps, frames });
  if (!created.ok) throw new Error(`create board refused: ${created.reason} ${(created.errors ?? []).join('; ')}`);
  const loaded = await getDesignBoard(client, BOARD_ID);
  if (!loaded.ok) throw new Error(`load board refused: ${loaded.reason}`);
  return loaded.board;
}

/** Two generated drafts of the loaded board (same id · projectId · revision); each carries a unique marker in its texts. */
export function twoDrafts(board: DesignBoard, random: () => number, seed: number): readonly [DraftAlternative<DesignBoard>, DraftAlternative<DesignBoard>] {
  const [themeA, themeB] = THEMES[Math.floor(random() * THEMES.length)]!;
  const draft = (label: 'A' | 'B', theme: string): DraftAlternative<DesignBoard> => {
    const marker = `draft-${label}-${seed}-${Math.floor(random() * 1e6)}`;
    return { label, design: { ...board, title: `${theme} ${marker}`, frames: board.frames.map((f) => ({ ...f, title: `${f.title} · ${theme} ${marker}` })) } };
  };
  return [draft('A', themeA), draft('B', themeB)];
}

export const draftMarker = (d: DraftAlternative<DesignBoard>): string => /draft-[AB]-\d+-\d+/u.exec(d.design.title)![0];

const sideReceipt = (metrics: Record<string, number>): SimKitReceipt => ({
  runs: [{ scene: CELL, seed: 1, ok: true, metrics: { hints: 0 } }],
  totals: { runs: 1, pass: 1, failures: 0, wallMs: 100, metrics },
} as unknown as SimKitReceipt);

/** SimKit's own verdict for «B fixes contrast, everything else equal» — the seed picks the counts. */
export async function measuredVerdict(random: () => number): Promise<Pick<SimKitAbReceipt, 'verdict'> & { input: Record<string, number> }> {
  const policy = loadSimKitPolicy();
  const shared = { touchTargetFailures: Math.floor(random() * 3), overflowCount: Math.floor(random() * 2), clickCount: 3 + Math.floor(random() * 4) };
  const contrastA = 1 + Math.floor(random() * 4);
  const contrastB = Math.floor(random() * contrastA);
  const axes = compareSides(sideReceipt({ ...shared, contrastFailures: contrastA }), sideReceipt({ ...shared, contrastFailures: contrastB }), policy.ab);
  const decided = await evaluateDecisionNode({ spec: policy.ab.decision, input: axes.input });
  const choice = decided.choice;
  const verdict: SimKitAbReceipt['verdict'] = choice === 'b-better' || choice === 'a-better' || choice === 'tie' || choice === 'b-regressed' ? choice : 'error';
  return { verdict, input: axes.input };
}

/** The screen's comparison import: each draft is a valid board of the loaded board's id/projectId (revision dropped). */
export function importDrafts(loaded: DesignBoard, drafts: readonly DraftAlternative<DesignBoard>[]): DraftAlternative<DesignBoard>[] {
  return drafts.map(({ label, design }) => {
    const checked = validateDesignBoard(JSON.parse(JSON.stringify(design)));
    if (!checked.ok) throw new Error(`${label} · ${checked.errors.join(' · ')}`);
    if (checked.board.id !== loaded.id || checked.board.projectId !== loaded.projectId) throw new Error(`${label} · other board`);
    return { label, design: checked.board };
  });
}

/** The screen's pick: one label → that draft only → saved on the loaded board's revision (assumption, see header). */
export async function selectAndSave(client: Client, loaded: DesignBoard, drafts: readonly DraftAlternative<DesignBoard>[], label: string) {
  let imported: DraftAlternative<DesignBoard>[];
  try { imported = importDrafts(loaded, drafts); } catch (error) { return { ok: false as const, reason: String(error), status: 0 }; }
  const chosen = pickDesignAlternative(imported, label);
  const revision = (loaded as DesignBoard & { revision?: string }).revision;
  return saveDesignBoard(client, { ...chosen, updatedAt: AT, ...(revision ? { revision } : {}) } as DesignBoard);
}

export interface CompareObservation {
  readonly labels: readonly string[];
  readonly badge: string;
  readonly writesBeforePick: number;
  readonly saved: boolean;
  readonly boardFiles: number;
  readonly pickedOnDisk: boolean;
  readonly otherOnDisk: number;
  readonly reopenedTitle: string | null;
}

/** One comparison on a fresh project: load → two drafts → card → pick `label` → what is on disk afterwards. */
export async function compareAndPick(root: string, ctx: Pick<Ctx, 'random' | 'seed'>, measurement: Verdict, label: 'A' | 'B'): Promise<CompareObservation> {
  const project = designProject(root);
  const loaded = await storedBoard(project.client, ctx.random);
  const drafts = twoDrafts(loaded, ctx.random, ctx.seed);
  const { driveComparisonScreen } = await import('../../../../apps/pwa/src/components/design/sim-comparison-driver.js');
  const screen = await driveComparisonScreen(project.client, loaded, drafts, measurement, label);
  const picked = drafts.find((d) => d.label === label)!;
  const other = drafts.find((d) => d.label !== label)!;
  const files = filesUnder(project.designDir);
  const texts = files.map((f) => readFileSync(f, 'utf8'));
  const reopened = createDesignStore({ projectRoot: root, now: () => AT }).loadBoard(loaded.id);
  return {
    labels: screen.labels,
    badge: screen.badge,
    writesBeforePick: screen.writesBeforePick,
    saved: screen.saved,
    boardFiles: filesUnder(project.boardsDir).length,
    pickedOnDisk: texts.some((t) => t.includes(draftMarker(picked))),
    otherOnDisk: texts.filter((t) => t.includes(draftMarker(other))).length,
    reopenedTitle: reopened?.title ?? null,
  };
}

/** Mismatch lines for a pick of `label` that must have saved exactly that draft. */
export function pickMismatches(name: string, o: CompareObservation, badge: string, label: string): string[] {
  const out: string[] = [];
  if (JSON.stringify(o.labels) !== '["A","B"]') out.push(`${name}: card alternatives ${JSON.stringify(o.labels)} ≠ ["A","B"]`);
  if (o.badge !== badge) out.push(`${name}: badge ${o.badge} ≠ ${badge}`);
  if (o.writesBeforePick !== 0) out.push(`${name}: showing the card wrote to .elanous/design`);
  if (!o.saved) out.push(`${name}: saving ${label} was refused`);
  if (o.boardFiles !== 1) out.push(`${name}: ${o.boardFiles} board files ≠ 1`);
  if (!o.pickedOnDisk) out.push(`${name}: draft ${label} is not on disk`);
  if (o.otherOnDisk !== 0) out.push(`${name}: the unpicked draft is on disk in ${o.otherOnDisk} file(s)`);
  if (!o.reopenedTitle?.includes(`draft-${label}-`)) out.push(`${name}: reopened board title ${o.reopenedTitle}`);
  return out;
}

export async function runDesignCompareScene(ctx: Ctx): Promise<SimWorldScenarioOutcome> {
  const mismatches: string[] = [];
  const measured = await measuredVerdict(ctx.random);
  ctx.recorder.event('design.compare.verdict', { verdict: measured.verdict, input: measured.input });
  ctx.recorder.event('simkit.metric', { contrastFailuresDelta: measured.input.contrast_failures_delta ?? 0 });
  if (measured.verdict !== 'b-better') mismatches.push(`SimKit verdict ${measured.verdict} ≠ b-better (${JSON.stringify(measured.input)})`);
  const cases: readonly { name: string; measurement: Verdict; badge: string }[] = [
    { name: 'C1/U1 measured', measurement: { verdict: measured.verdict }, badge: 'b-better' },
    { name: 'E1 no-verdict', measurement: null, badge: 'Not measured' },
    { name: 'E1 measurement-error', measurement: { verdict: 'error' }, badge: 'Not measured' },
  ];
  for (const c of cases) {
    const o = await compareAndPick(join(ctx.universeRoot, c.name.replace(/[^a-z0-9]+/giu, '-')), ctx, c.measurement, 'B');
    ctx.recorder.event('design.compare.pick', { case: c.name, ...o });
    mismatches.push(...pickMismatches(c.name, o, c.badge, 'B'));
  }
  return mismatches.length ? { ok: false, reason: 'design comparison contract differs', diff: mismatches.join('\n') } : { ok: true };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: CELL,
  title: 'Two design drafts on one card with the SimKit badge; only the picked draft is saved',
  run: (ctx) => runDesignCompareScene(ctx),
}];
