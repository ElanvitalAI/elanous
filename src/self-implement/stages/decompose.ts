import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { parse as parseYaml } from 'yaml';
import {
  decomposeSelfDevGoal,
  type SelfDevDecomposeOptions,
  type SelfDevDecomposition,
} from '../../self-dev/decompose.js';
import type { SelfDevGoal } from '../../self-dev/orchestrate.js';
import type { Stage, StageInput, StageOutput } from './envelope.js';

export interface GoalDecomposeStagePolicy {
  readonly version: number;
  readonly maxPieces: number;
  readonly minPiecesForFanout: number;
}

export interface DecomposeStageAsk {
  readonly feature: string;
  readonly decomposeOptions?: SelfDevDecomposeOptions;
}

export interface DecomposedChildRecord {
  readonly index: number;
  readonly launchKey: string;
  readonly childRunId: string;
  readonly goalId: string;
  readonly title: string;
  readonly reused: boolean;
}

export interface DecomposeStageResult {
  readonly stage: 'decompose';
  readonly parentRunId: string;
  readonly pieceCount: number;
  readonly launchedCount: number;
  readonly reusedCount: number;
  readonly totalChildren: number;
  readonly children: readonly DecomposedChildRecord[];
}

export interface DecomposeLaunchLedger {
  get(launchKey: string): string | undefined;
  record(launchKey: string, childRunId: string): void;
  size(): number;
}

export interface DecomposeStageDeps {
  readonly decompose?: (
    feature: string,
    options?: SelfDevDecomposeOptions,
  ) => Promise<SelfDevDecomposition>;
  readonly launchChild?: (request: {
    readonly parentRunId: string;
    readonly index: number;
    readonly launchKey: string;
    readonly goal: SelfDevGoal;
  }) => Promise<{ readonly childRunId: string }> | { readonly childRunId: string };
  readonly ledger?: DecomposeLaunchLedger;
  readonly policy?: GoalDecomposeStagePolicy;
}

const DEFAULT_POLICY_PATH = resolve(
  import.meta.dir,
  '../../../graphs/policies/goal-decompose-stage.yaml',
);

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

export function parseGoalDecomposeStagePolicy(raw: unknown): GoalDecomposeStagePolicy {
  const doc = asRecord(raw);
  if (
    !doc
    || typeof doc.version !== 'number'
    || !Number.isInteger(doc.version)
    || doc.version <= 0
    || typeof doc.max_pieces !== 'number'
    || !Number.isInteger(doc.max_pieces)
    || doc.max_pieces <= 0
    || typeof doc.min_pieces_for_fanout !== 'number'
    || !Number.isInteger(doc.min_pieces_for_fanout)
    || doc.min_pieces_for_fanout <= 0
  ) {
    throw new Error('goal-decompose-stage policy invalid');
  }
  return Object.freeze({
    version: doc.version,
    maxPieces: doc.max_pieces,
    minPiecesForFanout: doc.min_pieces_for_fanout,
  });
}

let cachedPolicy: GoalDecomposeStagePolicy | undefined;

export function loadGoalDecomposeStagePolicy(
  policyPath: string = DEFAULT_POLICY_PATH,
): GoalDecomposeStagePolicy {
  if (policyPath === DEFAULT_POLICY_PATH && cachedPolicy) return cachedPolicy;
  const parsed = parseGoalDecomposeStagePolicy(parseYaml(readFileSync(policyPath, 'utf8')));
  if (policyPath === DEFAULT_POLICY_PATH) cachedPolicy = parsed;
  return parsed;
}

/** Deterministic idempotency key for a decomposed child piece under one parent run. */
export function computeDecomposeLaunchKey(params: {
  readonly parentRunId: string;
  readonly index: number;
  readonly goal: Pick<SelfDevGoal, 'id' | 'feature'>;
}): string {
  const canonical = JSON.stringify({
    parentRunId: params.parentRunId,
    index: params.index,
    id: params.goal.id ?? '',
    feature: params.goal.feature,
  });
  const digest = createHash('sha256').update(canonical).digest('hex').slice(0, 24);
  return `decompose:${params.parentRunId}:${params.index}:${digest}`;
}

export function createMemoryDecomposeLaunchLedger(): DecomposeLaunchLedger {
  const entries = new Map<string, string>();
  return {
    get: (key) => entries.get(key),
    record: (key, childRunId) => {
      if (!entries.has(key)) entries.set(key, childRunId);
    },
    size: () => entries.size,
  };
}

export function createFileDecomposeLaunchLedger(filePath: string): DecomposeLaunchLedger {
  const readMap = (): Record<string, string> => {
    if (!existsSync(filePath)) return {};
    try {
      const parsed: unknown = JSON.parse(readFileSync(filePath, 'utf8'));
      return asRecord(parsed) as Record<string, string> ?? {};
    } catch {
      return {};
    }
  };
  return {
    get: (key) => readMap()[key],
    record: (key, childRunId) => {
      const current = readMap();
      if (Object.hasOwn(current, key)) return;
      current[key] = childRunId;
      mkdirSync(dirname(filePath), { recursive: true });
      writeFileSync(filePath, JSON.stringify(current, null, 2), 'utf8');
    },
    size: () => Object.keys(readMap()).length,
  };
}

/** W1 1c decompose stage: splits a goal into pieces and launches children idempotently by launchKey. */
export async function runDecomposeStage(
  input: StageInput<DecomposeStageAsk>,
  deps: DecomposeStageDeps = {},
): Promise<StageOutput<DecomposeStageResult>> {
  const policy = deps.policy ?? loadGoalDecomposeStagePolicy();
  const parentRunId = input.context?.identity?.runId ?? 'unknown-parent';
  const feature = typeof input.ask?.feature === 'string' ? input.ask.feature.trim() : '';

  if (!feature) {
    return {
      exit: 'failed',
      outcome: 'invalid-feature',
      result: {
        stage: 'decompose',
        parentRunId,
        pieceCount: 0,
        launchedCount: 0,
        reusedCount: 0,
        totalChildren: 0,
        children: [],
      },
      evidence: { stage: 'decompose', parentRunId, reason: 'empty-feature' },
      patch: [],
    };
  }

  const decompose = deps.decompose ?? decomposeSelfDevGoal;
  let decomposed: SelfDevDecomposition;
  try {
    decomposed = await decompose(feature, input.ask.decomposeOptions);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return {
      exit: 'failed',
      outcome: 'decompose-failed',
      result: {
        stage: 'decompose',
        parentRunId,
        pieceCount: 0,
        launchedCount: 0,
        reusedCount: 0,
        totalChildren: 0,
        children: [],
      },
      evidence: { stage: 'decompose', parentRunId, error: message },
      patch: [],
    };
  }

  const pieces = decomposed.goals.slice(0, policy.maxPieces);
  if (pieces.length < policy.minPiecesForFanout) {
    return {
      exit: 'needs-human',
      outcome: 'no-pieces',
      result: {
        stage: 'decompose',
        parentRunId,
        pieceCount: 0,
        launchedCount: 0,
        reusedCount: 0,
        totalChildren: 0,
        children: [],
      },
      evidence: { stage: 'decompose', parentRunId, decompositionOutcome: decomposed.decomposition.outcome },
      patch: [],
    };
  }

  const ledger = deps.ledger ?? createMemoryDecomposeLaunchLedger();
  const launchChild =
    deps.launchChild
    ?? (({ launchKey }) => ({ childRunId: `child-${launchKey.split(':').pop()}` }));

  const children: DecomposedChildRecord[] = [];
  let launchedCount = 0;
  let reusedCount = 0;

  for (const [index, goal] of pieces.entries()) {
    const launchKey = computeDecomposeLaunchKey({ parentRunId, index, goal });
    const existingChildId = ledger.get(launchKey);
    if (existingChildId !== undefined) {
      reusedCount += 1;
      children.push({
        index,
        launchKey,
        childRunId: existingChildId,
        goalId: goal.id ?? `piece-${index + 1}`,
        title: goal.feature,
        reused: true,
      });
      continue;
    }

    const launched = await launchChild({ parentRunId, index, launchKey, goal });
    ledger.record(launchKey, launched.childRunId);
    launchedCount += 1;
    children.push({
      index,
      launchKey,
      childRunId: launched.childRunId,
      goalId: goal.id ?? `piece-${index + 1}`,
      title: goal.feature,
      reused: false,
    });
  }

  return {
    exit: 'done',
    outcome: 'done',
    result: {
      stage: 'decompose',
      parentRunId,
      pieceCount: pieces.length,
      launchedCount,
      reusedCount,
      totalChildren: ledger.size(),
      children,
    },
    evidence: {
      stage: 'decompose',
      parentRunId,
      pieceCount: pieces.length,
      launchedCount,
      reusedCount,
      totalChildren: ledger.size(),
      launchKeys: children.map((c) => c.launchKey),
    },
    patch: [],
  };
}

/** Factory returning a Stage<DecomposeStageAsk, DecomposeStageResult> bound to explicit decompose & ledger deps. */
export function createDecomposeStage(
  deps: DecomposeStageDeps = {},
): Stage<DecomposeStageAsk, DecomposeStageResult> {
  return (input) => runDecomposeStage(input, deps);
}
