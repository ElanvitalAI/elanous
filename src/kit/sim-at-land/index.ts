// SIM-AT-LAND-NOT-RAIL (대표 11-29 23:3x) — landing-stage changed-scene sim receipt gate & daily main-red attribution.
//
// S: pre-rail sim gates blocked good main builds on unrelated reds and re-ran simulation already run on the PR.
// C: simulation must happen once at landing (land-global-checks) — only for PRs touching supervisors, graphs, or
//    sim-world registry — requiring same-head seed 1..5 both-engine receipts for changed scenes; daily main reds
//    attribute to the last PR author without holding the rail.
// A: pure YAML-backed policy (`graphs/policies/sim-at-land.yaml`) + pinned base/head scene selector + strict PR-head
//    receipt verifier (reusing existing receipts, zero duplicate run) + daily main-red last-PR attribution.
//
// 세 얼굴: 관측 = `land-global-checks` verbatim sim receipt line ⊕ `scripts/sim-daily-attribution.ts` ·
//          판단 근거 = `loadSimAtLandPolicy` ⊕ `selectChangedLandSimScenes` ⊕ `assessLandSimEvidence` ·
//          수복과 인계 = missing receipt names exact `eln --test sim world run` command; daily main reds emit incident rows with `railHold: false`.
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse } from 'yaml';
import { SIM_WORLD_RED_VERDICTS } from '../../ux-sim/sim-world/expect.js';
import type { SimWorldEngine, SimWorldPack, SimWorldSummary, SimWorldVerdict } from '../../ux-sim/sim-world/types.js';

export interface SimAtLandPolicy {
  readonly seeds: readonly number[];
  readonly engines: readonly SimWorldEngine[];
  readonly passVerdicts: readonly SimWorldVerdict[];
  readonly triggerPrefixes: readonly string[];
  readonly noDuplicateRun: boolean;
  readonly dailyHoldRail: boolean;
  readonly error: string | null;
}

export const simAtLandPolicyPath = (): string => fileURLToPath(new URL('../../../graphs/policies/sim-at-land.yaml', import.meta.url));

const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const nonEmptyStrings = (v: unknown): string[] | null => (
  Array.isArray(v) && v.length > 0 && v.every((x): x is string => typeof x === 'string' && x.trim().length > 0)
    ? v.map(x => x.trim())
    : null
);

/** Load `graphs/policies/sim-at-land.yaml`; fail-closed when unreadable or malformed. */
export function loadSimAtLandPolicy(path: string = simAtLandPolicyPath()): SimAtLandPolicy {
  const invalid = (error: string): SimAtLandPolicy => ({
    seeds: [], engines: [], passVerdicts: [], triggerPrefixes: [], noDuplicateRun: true, dailyHoldRail: false, error,
  });
  let raw: unknown;
  try { raw = parse(readFileSync(path, 'utf8')); }
  catch (e) { return invalid(`sim-at-land policy unreadable: ${String(e).slice(0, 120)}`); }
  if (!isRecord(raw)) return invalid('sim-at-land policy: not a mapping');
  const seeds = Array.isArray(raw.seeds) && raw.seeds.length > 0 && raw.seeds.every((s): s is number => typeof s === 'number' && Number.isInteger(s) && s > 0)
    ? raw.seeds
    : null;
  const engines = nonEmptyStrings(raw.engines)?.filter((e): e is SimWorldEngine => e === 'legacy' || e === 'graph') ?? null;
  const passVerdicts = nonEmptyStrings(raw.pass_verdicts) as SimWorldVerdict[] | null;
  const triggerPrefixes = nonEmptyStrings(raw.trigger_prefixes);
  if (!seeds || !engines || engines.length === 0 || !passVerdicts || !triggerPrefixes) {
    return invalid('sim-at-land policy: seeds, engines, pass_verdicts, and trigger_prefixes are required');
  }
  const daily = isRecord(raw.daily_main_red) ? raw.daily_main_red : {};
  return {
    seeds,
    engines,
    passVerdicts,
    triggerPrefixes,
    noDuplicateRun: raw.no_duplicate_run !== false,
    dailyHoldRail: daily.hold_rail === true,
    error: null,
  };
}

const normPath = (p: string): string => p.replace(/\\/g, '/');

/** True iff any changed file falls under supervisor, graph, or sim-world registry trigger prefixes. */
export function touchesSimAtLandPaths(changedFiles: readonly string[], policy: Pick<SimAtLandPolicy, 'triggerPrefixes'>): boolean {
  return changedFiles.some(file => {
    const normalized = normPath(file);
    return policy.triggerPrefixes.some(prefix => normalized.startsWith(prefix));
  });
}

export interface LandSimScene {
  readonly world: string;
  readonly scenario: string;
  readonly module?: string;
}

export interface ChangedLandSimSelection {
  readonly triggered: boolean;
  readonly scenes: readonly LandSimScene[];
  readonly removed: readonly LandSimScene[];
}

/**
 * Select only changed/added registered scenes between pinned base and PR-head packs.
 * Non-trigger PRs (outside supervisor/graph/sim-registry prefixes) return `triggered: false` and zero scenes.
 */
export function selectChangedLandSimScenes(
  changedFiles: readonly string[],
  basePacks: readonly SimWorldPack[],
  headPacks: readonly SimWorldPack[],
  policy: Pick<SimAtLandPolicy, 'triggerPrefixes'>,
): ChangedLandSimSelection {
  if (!touchesSimAtLandPaths(changedFiles, policy)) {
    return { triggered: false, scenes: [], removed: [] };
  }
  const changed = new Set(changedFiles.map(normPath));
  const key = (world: string, scenario: string) => `${world}/${scenario}`;
  const previous = new Map<string, string>();
  for (const pack of basePacks) {
    for (const row of pack.scenarios) previous.set(key(pack.world, row.id), JSON.stringify(row));
  }
  const current = new Set<string>();
  const scenes: LandSimScene[] = [];
  for (const pack of headPacks) {
    for (const row of pack.scenarios) {
      const id = key(pack.world, row.id);
      if (current.has(id)) throw new Error(`duplicate registered scene: ${id}`);
      current.add(id);
      if (changed.has(normPath(row.module)) || previous.get(id) !== JSON.stringify(row)) {
        scenes.push({ world: pack.world, scenario: row.id, module: row.module });
      }
    }
  }
  const removed: LandSimScene[] = [];
  for (const pack of basePacks) {
    for (const row of pack.scenarios) {
      if (!current.has(key(pack.world, row.id))) removed.push({ world: pack.world, scenario: row.id, module: row.module });
    }
  }
  return { triggered: true, scenes, removed };
}

export interface MatchedSimReceipt {
  readonly world: string;
  readonly scenario: string;
  readonly seed: number;
  readonly engine: SimWorldEngine;
  readonly runId: string;
  readonly verdict: SimWorldVerdict;
  readonly sourceHead: string;
}

export interface LandSimEvidenceResult {
  readonly ok: boolean;
  readonly triggered: boolean;
  readonly reusedExisting: boolean;
  readonly scenes: readonly LandSimScene[];
  readonly missing: readonly string[];
  readonly matchedReceipts: readonly MatchedSimReceipt[];
}

const FULL_SHA = /^[a-f0-9]{40}$/i;

/**
 * Strictly validate same-head PR sim receipts (every changed scene × seeds × engines).
 * Reuses existing trusted receipts without re-running simulation; fails closed on any gap or removed scene.
 */
export function assessLandSimEvidence(input: {
  readonly pr: number;
  readonly head: string;
  readonly selection: ChangedLandSimSelection;
  readonly summaries: readonly SimWorldSummary[];
  readonly policy: Pick<SimAtLandPolicy, 'seeds' | 'engines' | 'passVerdicts'>;
}): LandSimEvidenceResult {
  if (!Number.isSafeInteger(input.pr) || input.pr <= 0 || !FULL_SHA.test(input.head)) {
    throw new Error('land sim evidence requires a positive PR number and full 40-char head SHA');
  }
  if (!input.selection.triggered) {
    return { ok: true, triggered: false, reusedExisting: false, scenes: [], missing: [], matchedReceipts: [] };
  }
  const headLower = input.head.toLowerCase();
  const prefix = `${input.pr}-${headLower.slice(0, 12)}-`;
  const missing: string[] = [];
  const matchedReceipts: MatchedSimReceipt[] = [];

  for (const scene of input.selection.scenes) {
    for (const seed of input.policy.seeds) {
      for (const engine of input.policy.engines) {
        let matched: MatchedSimReceipt | null = null;
        for (const summary of input.summaries) {
          if (
            summary.schema !== 'sim-world.summary/1' ||
            !summary.runId.toLowerCase().startsWith(prefix) ||
            summary.sourceHead?.toLowerCase() !== headLower ||
            summary.seed !== seed ||
            summary.ok !== true
          ) continue;
          const row = summary.scenarios.find(r =>
            r.world === scene.world &&
            r.scenario === scene.scenario &&
            r.seed === seed &&
            r.engine === engine &&
            input.policy.passVerdicts.includes(r.verdict),
          );
          if (row) {
            matched = {
              world: scene.world,
              scenario: scene.scenario,
              seed,
              engine,
              runId: summary.runId,
              verdict: row.verdict,
              sourceHead: summary.sourceHead,
            };
            break;
          }
        }
        if (matched) matchedReceipts.push(matched);
        else missing.push(`${scene.world}/${scene.scenario} seed=${seed} engine=${engine}`);
      }
    }
  }
  for (const rem of input.selection.removed) {
    missing.push(`${rem.world}/${rem.scenario} removed scene requires explicit disposition`);
  }
  const ok = missing.length === 0;
  return {
    ok,
    triggered: true,
    reusedExisting: ok && matchedReceipts.length > 0,
    scenes: input.selection.scenes,
    missing,
    matchedReceipts,
  };
}

/** Collect `sim-world.summary/1` receipts from one or more receipt root directories (fail-soft per unreadable file). */
export function collectSimSummariesFromDirs(dirs: readonly string[]): SimWorldSummary[] {
  const out: SimWorldSummary[] = [];
  const expand = (p: string): string => (p.startsWith('~/') ? join(homedir(), p.slice(2)) : p);
  const walk = (dir: string): void => {
    let entries: string[];
    try { entries = readdirSync(dir); } catch { return; }
    for (const name of entries) {
      const full = join(dir, name);
      let isDir = false;
      try { isDir = statSync(full).isDirectory(); } catch { continue; }
      if (isDir) walk(full);
      else if (name === 'summary.json' || name.endsWith('.summary.json')) {
        try {
          const parsed = JSON.parse(readFileSync(full, 'utf8')) as Partial<SimWorldSummary>;
          if (parsed.schema === 'sim-world.summary/1' && typeof parsed.runId === 'string' && Array.isArray(parsed.scenarios)) {
            out.push(parsed as SimWorldSummary);
          }
        } catch { /* ignore malformed receipt file */ }
      }
    }
  };
  for (const rawDir of dirs) {
    const dir = expand(rawDir);
    if (!existsSync(dir)) continue;
    const simSub = join(dir, 'sim-world');
    walk(existsSync(simSub) ? simSub : dir);
  }
  return out;
}

/** Verbatim single-line receipt summary emitted into landing gate output (감독 PR 착지 영수에 시뮬 원문). */
export function formatLandSimReceiptLine(pr: number, head: string, result: LandSimEvidenceResult): string {
  const head12 = head.slice(0, 12).toLowerCase();
  if (!result.triggered) return `[sim-at-land] skip pr=#${pr} head=${head12} reason=no-supervisor-graph-sim-changes`;
  if (result.scenes.length === 0 && result.ok) return `[sim-at-land] pass pr=#${pr} head=${head12} changedScenes=0 reused=0`;
  if (!result.ok) {
    return `[sim-at-land] FAIL pr=#${pr} head=${head12} missing=${result.missing.length} (${result.missing.slice(0, 5).join('; ')})`;
  }
  const runIds = [...new Set(result.matchedReceipts.map(r => r.runId))].sort();
  const sceneIds = result.scenes.map(s => `${s.world}/${s.scenario}`).sort();
  return `[sim-at-land] PASS pr=#${pr} head=${head12} reusedExisting=${result.reusedExisting} scenes=[${sceneIds.join(',')}] receipts=${result.matchedReceipts.length} runIds=[${runIds.slice(0, 10).join(',')}${runIds.length > 10 ? `,+${runIds.length - 10}` : ''}]`;
}

// ── Daily main-red sweep attribution (매일 1회 전수 · 마지막 변경 PR 작성자에게 사건 · 레일 보류 아님) ──

export interface SceneCommitInfo {
  readonly sha: string;
  readonly author: string;
  readonly subject: string;
}

export interface MainRedIncidentRow {
  readonly date: string;
  readonly world: string;
  readonly scenario: string;
  readonly seed: number;
  readonly engine: SimWorldEngine;
  readonly verdict: SimWorldVerdict;
  readonly reason: string;
  readonly pr: number | null;
  readonly commitSha: string | null;
  readonly author: string | null;
  readonly subject: string | null;
  /** SIM-AT-LAND-NOT-RAIL: daily main-red attribution NEVER holds the rail. */
  readonly railHold: false;
}

export interface MainRedAttributionReport {
  readonly date: string;
  readonly railHold: false;
  readonly incidents: readonly MainRedIncidentRow[];
}

/** Extract trailing squash PR number `(#12345)` from a commit subject. */
export function parseLastPrFromSubject(subject: string): number | null {
  const match = /\(#(\d{1,7})\)\s*$/u.exec(subject.trim());
  if (!match) return null;
  const n = Number(match[1]);
  return Number.isSafeInteger(n) && n > 0 ? n : null;
}

/**
 * Attribute daily main-sweep red scenes to the last PR author who modified each scene.
 * Registered `xfail` and passing verdicts are skipped. Never sets `railHold: true`.
 */
export function attributeMainRedScenes(input: {
  readonly summaries: readonly SimWorldSummary[];
  readonly packs: readonly SimWorldPack[];
  readonly resolveLastChange: (paths: readonly string[]) => SceneCommitInfo | null;
  readonly date: string;
  readonly policy?: Pick<SimAtLandPolicy, 'dailyHoldRail'>;
}): MainRedAttributionReport {
  if (input.policy?.dailyHoldRail === true) {
    throw new Error('SIM-AT-LAND-NOT-RAIL forbids holding the rail on daily main-red attribution');
  }
  const moduleByScene = new Map<string, string>();
  for (const pack of input.packs) {
    for (const row of pack.scenarios) moduleByScene.set(`${pack.world}/${row.id}`, normPath(row.module));
  }
  const seen = new Set<string>();
  const incidents: MainRedIncidentRow[] = [];
  for (const summary of input.summaries) {
    if (summary.schema !== 'sim-world.summary/1') continue;
    for (const row of summary.scenarios) {
      if (!SIM_WORLD_RED_VERDICTS.includes(row.verdict)) continue;
      const key = `${row.world}/${row.scenario}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const modulePath = moduleByScene.get(key);
      const packPath = `src/ux-sim/worlds/sim-world-${row.world}.yaml`;
      const lookupPaths = modulePath ? [modulePath, packPath] : [packPath];
      const commit = input.resolveLastChange(lookupPaths);
      incidents.push({
        date: input.date,
        world: row.world,
        scenario: row.scenario,
        seed: row.seed,
        engine: row.engine,
        verdict: row.verdict,
        reason: row.observedReason ?? row.diffFirstLine ?? row.verdict,
        pr: commit ? parseLastPrFromSubject(commit.subject) : null,
        commitSha: commit?.sha ?? null,
        author: commit?.author ?? null,
        subject: commit?.subject ?? null,
        railHold: false,
      });
    }
  }
  return { date: input.date, railHold: false, incidents };
}
