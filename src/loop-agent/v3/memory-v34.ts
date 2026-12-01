/**
 * LOOP-AGENT-MEMORY v3.4 — shared 5-layer memory contract for all loop agents (0 agent-specific TS).
 *
 * Five layers under `<stateRoot>/loop-agents/<agentId>/memory-v34/`:
 *   1. working    — current tick state (`working.json`: tick, breachKind, activeSubject, lastKpi)
 *   2. episodic   — append-only tick/action journal (`journal.jsonl`)
 *   3. semantic   — knowhow + KPI history + repeating lessons (`semantic.json`) -> auto policy YAML candidate cell at `lesson_to_policy_after`
 *   4. procedural — ladder action effect memory (`effect-memory.jsonl`, bounded by `effect_window`)
 *   5. directive  — role-subscribed crown directive cards (`directives.json`, filtered by `subscribe_roles`, checked immediately before act)
 *
 * Fail-closed guarantees:
 *   - Memory read failure is never silently swallowed; returns explicit `readError` and records it.
 *   - Policy candidate write failure is never silently swallowed; returns explicit `writeError` and records it.
 *   - Pre-act directive check refuses any action forbidden by a subscribed role's directive card.
 *   - Ineffective actions remembered in procedural memory are skipped on subsequent matching breaches.
 */
import { createHash } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { AgentMemoryConfig } from './agent-yaml.js';

export interface WorkingMemory {
  readonly schema: 'loop-memory-working/v1';
  readonly tick: number;
  readonly updatedAt: string;
  readonly activeBreachKind: string | null;
  readonly activeSubject: string | null;
  readonly lastKpi: number | null;
}

export interface EpisodicJournalEntry {
  readonly at: string;
  readonly tick: number;
  readonly kind: 'observe' | 'select' | 'skip-ineffective' | 'directive-refuse' | 'act' | 'lesson' | 'policy-candidate' | 'error';
  readonly breachKind: string;
  readonly detail: string;
}

export interface SemanticMemory {
  readonly schema: 'loop-memory-semantic/v1';
  readonly knowhow: readonly string[];
  readonly kpiHistory: readonly { readonly at: string; readonly value: number }[];
  /** Repeating lesson pattern -> occurrence count. */
  readonly lessonCounts: Readonly<Record<string, number>>;
  /** Patterns that already generated a policy YAML candidate cell. */
  readonly promotedPatterns: readonly string[];
}

export interface EffectRecord {
  readonly at: string;
  readonly breachKind: string;
  readonly actionId: string;
  readonly effective: boolean;
  readonly kpiBefore: number;
  readonly kpiAfter: number;
}

export interface RoleDirectiveCard {
  readonly id: string;
  readonly roles: readonly string[];
  readonly title: string;
  readonly forbidActions: readonly string[];
  readonly active: boolean;
  readonly issuedAt: string;
}

export interface PolicyYamlCandidate {
  readonly schema: 'policy-yaml-candidate/v1';
  readonly candidateId: string;
  readonly agentId: string;
  readonly pattern: string;
  readonly lessonCount: number;
  readonly suggestedPolicyYaml: string;
  readonly createdAt: string;
}

export interface FiveLayerSnapshot {
  readonly working: WorkingMemory;
  readonly episodic: readonly EpisodicJournalEntry[];
  readonly semantic: SemanticMemory;
  readonly procedural: readonly EffectRecord[];
  readonly directive: readonly RoleDirectiveCard[];
}

export interface LadderSelectionResult {
  readonly chosenAction: string | null;
  readonly chosenBy: 'effect-memory' | 'ladder-default' | 'none';
  readonly skippedIneffective: readonly { readonly actionId: string; readonly reason: string }[];
  readonly rejectedByDirective: readonly { readonly actionId: string; readonly directiveId: string; readonly reason: string }[];
  readonly directiveCheckedBeforeAct: boolean;
}

export interface MemoryIoDeps {
  readonly readText?: (path: string) => string;
  readonly writeText?: (path: string, text: string) => void;
  readonly appendText?: (path: string, text: string) => void;
  readonly exists?: (path: string) => boolean;
}

export function memoryV34Paths(stateRoot: string, agentId: string): {
  readonly dir: string;
  readonly workingPath: string;
  readonly journalPath: string;
  readonly semanticPath: string;
  readonly effectPath: string;
  readonly directivesPath: string;
  readonly candidatesDir: string;
  readonly candidatesLedgerPath: string;
} {
  const dir = join(stateRoot, 'loop-agents', agentId, 'memory-v34');
  return {
    dir,
    workingPath: join(dir, 'working.json'),
    journalPath: join(dir, 'journal.jsonl'),
    semanticPath: join(dir, 'semantic.json'),
    effectPath: join(dir, 'effect-memory.jsonl'),
    directivesPath: join(dir, 'directives.json'),
    candidatesDir: join(dir, 'policy-candidates'),
    candidatesLedgerPath: join(dir, 'policy-candidates.jsonl'),
  };
}

export function emptyFiveLayerSnapshot(now: Date): FiveLayerSnapshot {
  return {
    working: {
      schema: 'loop-memory-working/v1',
      tick: 0,
      updatedAt: now.toISOString(),
      activeBreachKind: null,
      activeSubject: null,
      lastKpi: null,
    },
    episodic: [],
    semantic: {
      schema: 'loop-memory-semantic/v1',
      knowhow: [],
      kpiHistory: [],
      lessonCounts: {},
      promotedPatterns: [],
    },
    procedural: [],
    directive: [],
  };
}

function defaultWriteAtomic(path: string, text: string): void {
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, text, 'utf8');
  renameSync(tmp, path);
}

/** Load all 5 memory layers from disk (fail-closed on any read/parse failure; empty disk returns clean initial layers). */
export function loadFiveLayerMemory(
  stateRoot: string,
  agentId: string,
  config: AgentMemoryConfig,
  now: Date,
  io: MemoryIoDeps = {},
): { readonly ok: true; readonly memory: FiveLayerSnapshot } | { readonly ok: false; readonly readError: string } {
  const paths = memoryV34Paths(stateRoot, agentId);
  const exists = io.exists ?? existsSync;
  const readText = io.readText ?? ((p: string) => readFileSync(p, 'utf8'));
  const base = emptyFiveLayerSnapshot(now);

  try {
    const working: WorkingMemory = exists(paths.workingPath)
      ? (JSON.parse(readText(paths.workingPath)) as WorkingMemory)
      : base.working;
    if (working.schema !== 'loop-memory-working/v1') {
      return { ok: false, readError: `invalid working memory schema: ${String((working as { schema?: unknown }).schema)}` };
    }

    const semantic: SemanticMemory = exists(paths.semanticPath)
      ? (JSON.parse(readText(paths.semanticPath)) as SemanticMemory)
      : base.semantic;
    if (semantic.schema !== 'loop-memory-semantic/v1') {
      return { ok: false, readError: `invalid semantic memory schema: ${String((semantic as { schema?: unknown }).schema)}` };
    }

    const episodic: EpisodicJournalEntry[] = exists(paths.journalPath)
      ? readText(paths.journalPath)
          .split('\n')
          .filter(Boolean)
          .map((line) => JSON.parse(line) as EpisodicJournalEntry)
      : [];

    const allProcedural: EffectRecord[] = exists(paths.effectPath)
      ? readText(paths.effectPath)
          .split('\n')
          .filter(Boolean)
          .map((line) => JSON.parse(line) as EffectRecord)
      : [];
    // Bound procedural memory strictly to config.effectWindow (handles both empty & very large inputs)
    const procedural = allProcedural.slice(-config.effectWindow);

    const allDirectives: RoleDirectiveCard[] = exists(paths.directivesPath)
      ? (JSON.parse(readText(paths.directivesPath)) as RoleDirectiveCard[])
      : [];
    if (!Array.isArray(allDirectives)) return { ok: false, readError: 'directives.json must be an array' };
    // Filter directives strictly by agent.yaml memory.subscribe_roles
    const subscribed = new Set(config.subscribeRoles.map((r) => r.trim().toLowerCase()));
    const directive = allDirectives.filter(
      (card) =>
        card.active &&
        card.roles.some((role) => role === '*' || subscribed.has(role.trim().toLowerCase())),
    );

    return { ok: true, memory: { working, episodic, semantic, procedural, directive } };
  } catch (error) {
    return {
      ok: false,
      readError: `memory read failed: ${error instanceof Error ? error.message : String(error)}`,
    };
  }
}

/** Persist working, semantic, procedural, and directive layers atomically, plus append new journal entries. */
export function saveFiveLayerMemory(
  stateRoot: string,
  agentId: string,
  memory: FiveLayerSnapshot,
  config: AgentMemoryConfig,
  newJournalEntries: readonly EpisodicJournalEntry[] = [],
  io: MemoryIoDeps = {},
): { readonly ok: true } | { readonly ok: false; readonly writeError: string } {
  const paths = memoryV34Paths(stateRoot, agentId);
  const writeText = io.writeText ?? defaultWriteAtomic;
  const appendText = io.appendText ?? ((p: string, t: string) => appendFileSync(p, t, 'utf8'));

  try {
    mkdirSync(paths.dir, { recursive: true });
    writeText(paths.workingPath, `${JSON.stringify(memory.working, null, 2)}\n`);
    writeText(paths.semanticPath, `${JSON.stringify(memory.semantic, null, 2)}\n`);
    const boundedProcedural = memory.procedural.slice(-config.effectWindow);
    writeText(
      paths.effectPath,
      boundedProcedural.length > 0 ? `${boundedProcedural.map((r) => JSON.stringify(r)).join('\n')}\n` : '',
    );
    writeText(paths.directivesPath, `${JSON.stringify(memory.directive, null, 2)}\n`);
    if (newJournalEntries.length > 0) {
      appendText(paths.journalPath, `${newJournalEntries.map((e) => JSON.stringify(e)).join('\n')}\n`);
    }
    return { ok: true };
  } catch (error) {
    return {
      ok: false,
      writeError: `memory write failed: ${error instanceof Error ? error.message : String(error)}`,
    };
  }
}

/**
 * Layer 4 + Layer 5 decision:
 *  1. Rank candidate ladder actions using procedural effect memory within `effect_window`:
 *     - Actions with recorded ineffective outcomes and 0 effective outcomes for `breachKind` are SKIPPED.
 *     - Actions with proven effective outcomes for `breachKind` are prioritized FIRST.
 *  2. Immediately BEFORE returning the action, check every subscribed role directive card (Layer 5):
 *     - Any action listed in `card.forbidActions` is REFUSED with the directive ID recorded.
 */
export function selectLadderActionWithMemory(
  ladder: readonly string[],
  breachKind: string,
  procedural: readonly EffectRecord[],
  directives: readonly RoleDirectiveCard[],
  config: AgentMemoryConfig,
): LadderSelectionResult {
  const windowRecords = procedural.slice(-config.effectWindow).filter((r) => r.breachKind === breachKind);
  const stats = new Map<string, { effective: number; ineffective: number }>();
  for (const r of windowRecords) {
    const cur = stats.get(r.actionId) ?? { effective: 0, ineffective: 0 };
    if (r.effective) cur.effective += 1;
    else cur.ineffective += 1;
    stats.set(r.actionId, cur);
  }

  const skippedIneffective: Array<{ actionId: string; reason: string }> = [];
  const rejectedByDirective: Array<{ actionId: string; directiveId: string; reason: string }> = [];

  // Partition ladder into proven-effective (sorted by effective count desc), untried, and proven-ineffective (skipped)
  const effectiveCandidates: Array<{ actionId: string; score: number; idx: number }> = [];
  const untriedCandidates: Array<{ actionId: string; idx: number }> = [];

  for (let idx = 0; idx < ladder.length; idx += 1) {
    const actionId = ladder[idx]!;
    const st = stats.get(actionId);
    if (st && st.ineffective > 0 && st.effective === 0) {
      skippedIneffective.push({
        actionId,
        reason: `remembered ineffective for ${breachKind} (${st.ineffective} fail / 0 effective in window ${config.effectWindow})`,
      });
      continue;
    }
    if (st && st.effective > 0) {
      effectiveCandidates.push({ actionId, score: st.effective - st.ineffective, idx });
    } else {
      untriedCandidates.push({ actionId, idx });
    }
  }

  effectiveCandidates.sort((a, b) => b.score - a.score || a.idx - b.idx);
  const ordered: Array<{ actionId: string; source: 'effect-memory' | 'ladder-default' }> = [
    ...effectiveCandidates.map((x) => ({ actionId: x.actionId, source: 'effect-memory' as const })),
    ...untriedCandidates.map((x) => ({ actionId: x.actionId, source: 'ladder-default' as const })),
  ];

  // Pre-act Layer 5 directive check across subscribed roles
  const subscribed = new Set(config.subscribeRoles.map((r) => r.trim().toLowerCase()));
  const activeDirectives = directives.filter(
    (d) => d.active && d.roles.some((r) => r === '*' || subscribed.has(r.trim().toLowerCase())),
  );

  for (const cand of ordered) {
    const blocking = activeDirectives.find((d) => d.forbidActions.includes(cand.actionId));
    if (blocking) {
      rejectedByDirective.push({
        actionId: cand.actionId,
        directiveId: blocking.id,
        reason: `refused by role directive ${blocking.id} (${blocking.title})`,
      });
      continue;
    }
    return {
      chosenAction: cand.actionId,
      chosenBy: cand.source,
      skippedIneffective,
      rejectedByDirective,
      directiveCheckedBeforeAct: true,
    };
  }

  return {
    chosenAction: null,
    chosenBy: 'none',
    skippedIneffective,
    rejectedByDirective,
    directiveCheckedBeforeAct: true,
  };
}

/**
 * Layer 3 semantic promotion: record a lesson occurrence; once count reaches `config.lessonToPolicyAfter` (default 3),
 * automatically create a Policy YAML candidate cell (fail-closed if writing the candidate fails).
 */
export function recordLessonAndPromotePolicy(
  stateRoot: string,
  agentId: string,
  semantic: SemanticMemory,
  lesson: { readonly pattern: string; readonly summary: string; readonly policyKey: string; readonly suggestedValue: number | string },
  config: AgentMemoryConfig,
  now: Date,
  io: MemoryIoDeps = {},
): {
  readonly ok: true;
  readonly semantic: SemanticMemory;
  readonly candidate: PolicyYamlCandidate | null;
} | {
  readonly ok: false;
  readonly semantic: SemanticMemory;
  readonly writeError: string;
} {
  const prevCount = semantic.lessonCounts[lesson.pattern] ?? 0;
  const nextCount = prevCount + 1;
  const nextCounts = { ...semantic.lessonCounts, [lesson.pattern]: nextCount };
  const nextKnowhow = semantic.knowhow.includes(lesson.summary) ? semantic.knowhow : [...semantic.knowhow, lesson.summary];
  const alreadyPromoted = semantic.promotedPatterns.includes(lesson.pattern);

  if (alreadyPromoted || nextCount < config.lessonToPolicyAfter) {
    return {
      ok: true,
      semantic: { ...semantic, knowhow: nextKnowhow, lessonCounts: nextCounts },
      candidate: null,
    };
  }

  const hash = createHash('sha256').update(`${agentId}:${lesson.pattern}`).digest('hex').slice(0, 12);
  const candidateId = `POLICY-CAND-${agentId.toUpperCase()}-${hash.toUpperCase()}`;
  const candidate: PolicyYamlCandidate = {
    schema: 'policy-yaml-candidate/v1',
    candidateId,
    agentId,
    pattern: lesson.pattern,
    lessonCount: nextCount,
    suggestedPolicyYaml: `policies:\n  ${lesson.policyKey}: ${String(lesson.suggestedValue)}\n`,
    createdAt: now.toISOString(),
  };

  const paths = memoryV34Paths(stateRoot, agentId);
  const writeText = io.writeText ?? defaultWriteAtomic;
  const appendText = io.appendText ?? ((p: string, t: string) => appendFileSync(p, t, 'utf8'));
  try {
    mkdirSync(paths.candidatesDir, { recursive: true });
    writeText(join(paths.candidatesDir, `${candidateId}.json`), `${JSON.stringify(candidate, null, 2)}\n`);
    appendText(paths.candidatesLedgerPath, `${JSON.stringify(candidate)}\n`);
  } catch (error) {
    return {
      ok: false,
      semantic: { ...semantic, knowhow: nextKnowhow, lessonCounts: nextCounts },
      writeError: `policy candidate write failed: ${error instanceof Error ? error.message : String(error)}`,
    };
  }

  return {
    ok: true,
    semantic: {
      ...semantic,
      knowhow: nextKnowhow,
      lessonCounts: nextCounts,
      promotedPatterns: [...semantic.promotedPatterns, lesson.pattern],
    },
    candidate,
  };
}
