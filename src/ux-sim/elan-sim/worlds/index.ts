// ELAN-SIM world scenes (12-12 대표 15:2x «엘란 시뮬 고도화» · 정본 내부 문서 `ELAN-SIM` §4c · §8).
// S: some of today's incidents are not one Elan's turn — they are the shared machinery every Elan stands on: the trigger
//    registry's start shares (#45212 · #45324 · #45493 → 55 triggers 17 h without a start · fleet-conductor 13 of 17 windows late),
//    the supervisor audit's verdict (TC «정상» with 58 unanswered mails), the COS calibration rollback (a confounded window).
// C: the M0 runner only ticks one loop agent through a binder (rights-turn) or reads a federation trace — none of the three runs there.
// Q: how does a scene pin «this policy keeps every supervisor tick on time» and fail in pregate when a policy change breaks it?
// A: a world runner per scene directory id: it reads the checkout's own policy file (repoRoot — the PR head in pregate) and drives
//    the REAL code (tickTriggers · judgeFleet · the COS rollback judge) on a synthetic world from the scene's `world:` mapping, then
//    emits the same events the expect table already matches (acted · tick-stop · incident · refused …). No new execution path:
//    each runner only builds the world and calls the shipped function.
//
// 세 얼굴: 관측 = the receipt rows (one per scene tick / audit pass) ⊕ events / 판단 근거 = the policy file the runner reads ⊕ the
//          scene's expect table / 수복과 인계 = a RED scene names the failed rows · `known_defect` names the fixing cell and owner.
import type { ElanSimScene } from '../scene.js';
import type { ElanSimEvent, ElanSimTickRow } from '../run.js';

export interface WorldContext {
  /** the checkout whose policies the world reads (pregate: the PR head) */
  readonly repoRoot: string;
  readonly universeRoot?: string;
  /** minutes between two world ticks (scene tick_min · else the elan-sim policy default) */
  readonly tickMin: number;
  readonly maxTicks: number;
}
export interface WorldResult {
  /** what the world ran (shown as the receipt's kind) */
  readonly kind: string;
  readonly events: readonly ElanSimEvent[];
  readonly ticks: readonly ElanSimTickRow[];
  readonly warnings: readonly string[];
  readonly behaviorFacts?: readonly Readonly<Record<string, number | null>>[];
}
export type WorldRunner = (scene: ElanSimScene, ctx: WorldContext) => Promise<WorldResult>;

/** Thrown by a runner for a bad `world:` mapping — the scene is refused (error · exit 2), never a pass. */
export class WorldSpecError extends Error {}

const LOADERS: Readonly<Record<string, () => Promise<WorldRunner>>> = {
  'trigger-registry': async () => (await import('./trigger-share.js')).runTriggerShareWorld,
  'fleet-audit': async () => (await import('./fleet-audit.js')).runFleetAuditWorld,
  'cos-revert': async () => (await import('./cos-revert.js')).runCosRevertWorld,
  'pipeline-council': async () => (await import('./pipeline-council.js')).runPipelineCouncilWorld,
  'steward-mail': async () => (await import('./steward-mail.js')).runStewardMailWorld,
  'live-patrol': async () => (await import('./live-patrol.js')).runLivePatrolWorld,
};

/** The world runner for a scene directory id (= the scene's `agent:`) · null = not a world (a loop agent or the federation id). */
export async function worldRunner(id: string): Promise<WorldRunner | null> {
  if (/^organ:[a-z][a-z0-9-]{0,62}$/u.test(id)) return (await import('./organ.js')).runOrganWorld;
  const load = LOADERS[id];
  return load ? load() : null;
}
export const worldIds = (): string[] => Object.keys(LOADERS).sort();

/** Small readers for `world:` mappings (a typo is an error, not a default). */
export const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
export function onlyKeys(o: Record<string, unknown>, keys: readonly string[], at: string): void {
  for (const k of Object.keys(o)) if (!keys.includes(k)) throw new WorldSpecError(`${at}: unknown key ${k}`);
}
export function posInt(v: unknown, at: string): number {
  if (typeof v !== 'number' || !Number.isInteger(v) || v <= 0) throw new WorldSpecError(`${at} must be a positive integer`);
  return v;
}
export function nonNegInt(v: unknown, at: string): number {
  if (typeof v !== 'number' || !Number.isInteger(v) || v < 0) throw new WorldSpecError(`${at} must be an integer ≥ 0`);
  return v;
}
