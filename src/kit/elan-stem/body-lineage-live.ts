import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parse } from 'yaml';
import { acquireLockSync } from '../../storage/file-lock.js';
import { convergeEvents, readMemory, readQueueTreatmentEvents, readWithdrawnMemory, recordMemory } from '../immune/memory-ledger.js';
import { runQueueImmunePatrol, type QueueImmunePorts, type QueueImmuneResult } from '../immune/queue-patrol.js';
import { planBodyLifecycle, type BodyKind, type BodyObservation, type BodyPolicy, type Demand } from './bodies.js';

const TREG_STOP_REASONS = new Set(['repeat-limit', 'tick-limit', 'antigen-recreated']);

export const HSC_BODIES_POLICY_FILE = resolve(import.meta.dir, '../../../graphs/elans/hsc-bodies.yaml');

export const hscBodyLineageStatePath = (root: string) => join(root, 'immune', 'hsc-body-lineage.json');
export const hscBodyLineageLedgerPath = (root: string) => join(root, 'immune', 'hsc-body-lineage.jsonl');

export function loadBodyPolicy(path: string = HSC_BODIES_POLICY_FILE): BodyPolicy {
  const raw = parse(readFileSync(path, 'utf8')) as Partial<BodyPolicy> & { owner?: unknown };
  if (
    !raw ||
    typeof raw !== 'object' ||
    typeof raw.owner !== 'string' ||
    !raw.owner.trim() ||
    typeof raw.idle_zero_minutes !== 'number' ||
    !Number.isFinite(raw.idle_zero_minutes) ||
    raw.idle_zero_minutes < 0 ||
    typeof raw.immune_min !== 'number' ||
    !Number.isInteger(raw.immune_min) ||
    raw.immune_min < 0 ||
    typeof raw.immune_recipe !== 'string' ||
    !raw.immune_recipe.trim() ||
    typeof raw.general_recipe !== 'string' ||
    !raw.general_recipe.trim() ||
    !raw.weights ||
    typeof raw.weights !== 'object' ||
    !Array.isArray(raw.bodies) ||
    raw.bodies.length === 0
  ) {
    throw new Error(`Invalid hsc-bodies policy: ${path}`);
  }
  return raw as BodyPolicy & { owner: string };
}

function validateDemand(demand: Demand): void {
  const fields: Array<keyof Demand> = ['queue', 'stale', 'review', 'must_fix', 'antigens', 'zero_since'];
  for (const key of fields) {
    const val = demand[key];
    if (typeof val !== 'number' || !Number.isFinite(val) || val < 0) {
      throw new Error(`Invalid cytokine demand.${key}: expected finite number >= 0`);
    }
  }
}

export interface BodyLineageCycleInput {
  readonly stateRoot: string;
  readonly now: Date;
  readonly demand: Demand;
  readonly observed?: readonly BodyObservation[];
  readonly policy?: BodyPolicy & { readonly owner?: string };
  readonly supervisor?: string;
  readonly resetStep?: (body: BodyObservation, step: string) => void;
  readonly warmBody?: (req: {
    readonly kind: BodyKind;
    readonly existingIds: readonly string[];
    readonly createCount: number;
    readonly steps: readonly string[];
  }) => readonly BodyObservation[];
  readonly runGeneral?: (diff: { readonly id: string; readonly kind: BodyKind; readonly recipe: string }) => void;
  readonly queuePatrol?: Omit<QueueImmunePorts, 'stateRoot' | 'now' | 'by'>;
  readonly alert?: (to: string, body: string, key: string) => number | null | void;
}

export interface BodyLineageCycleResult {
  readonly at: string;
  readonly owner: string;
  readonly warm: ReturnType<typeof planBodyLifecycle>['warm'];
  readonly differentiated: ReturnType<typeof planBodyLifecycle>['differentiate'];
  readonly retired: Array<{ readonly id: string; readonly kind: BodyKind; readonly reason: string }>;
  readonly residue: ReturnType<typeof planBodyLifecycle>['residue'];
  readonly bodies: readonly BodyObservation[];
  readonly immune: QueueImmuneResult & { readonly llmCalls: number };
  readonly tregStops: number;
  readonly escalatedTo: readonly string[];
}

interface PersistedLineageState {
  bodies: BodyObservation[];
  /** POST-LAND-CORE-51893: the retire registry — reset-failed · reuse-max ids persist so a census re-injection is dropped, never reused. */
  retiredBodies: Array<{ readonly id: string; readonly kind: BodyKind; readonly reason: string; readonly at: string }>;
}

function readPersistedLineageState(stateRoot: string): PersistedLineageState {
  const path = hscBodyLineageStatePath(stateRoot);
  if (!existsSync(path)) return { bodies: [], retiredBodies: [] };
  try {
    const parsed = JSON.parse(readFileSync(path, 'utf8')) as { bodies?: unknown; retiredBodies?: unknown };
    return {
      bodies: Array.isArray(parsed.bodies) ? (parsed.bodies as BodyObservation[]) : [],
      retiredBodies: Array.isArray(parsed.retiredBodies) ? (parsed.retiredBodies as PersistedLineageState['retiredBodies']) : [],
    };
  } catch {
    return { bodies: [], retiredBodies: [] };
  }
}

/** POST-LAND-CORE-51893: ids in the persisted retire registry — observation producers filter these re-injected corpses out
 *  before the cycle, so a reset-failed / reuse-max body is never observed and reused again. */
export function readRetiredBodyIds(stateRoot: string): Set<string> {
  return new Set(readPersistedLineageState(stateRoot).retiredBodies.map(r => r.id));
}

function writeAtomicJson(path: string, data: unknown): void {
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(data) + '\n');
  renameSync(tmp, path);
}

/**
 * Execute one live hematopoiesis body-lineage cycle:
 * observe cytokine demand + bodies -> planBodyLifecycle -> reset finished bodies (apoptosis on failure) ->
 * differentiate immune bodies to patrol-queue (memory + Treg + OP escalation) -> persist state & ledger.
 */
export function runBodyLineageCycle(input: BodyLineageCycleInput): BodyLineageCycleResult {
  const { stateRoot, now, demand } = input;
  const nowMs = now.getTime();
  if (!Number.isFinite(nowMs)) throw new Error('Invalid cycle timestamp');
  validateDemand(demand);

  const policy = (input.policy ?? loadBodyPolicy()) as BodyPolicy & { owner?: string };
  const owner = policy.owner?.trim() || 'GUARDIAN';
  const supervisor = input.supervisor?.trim() || 'OP';

  const immuneDir = join(stateRoot, 'immune');
  mkdirSync(immuneDir, { recursive: true });
  const unlock = acquireLockSync(join(immuneDir, 'hsc-body-lineage.lock'), { maxTries: 1, breakDeadHolder: true });

  try {
    const persisted = readPersistedLineageState(stateRoot);
    const initialObserved = input.observed ? [...input.observed] : persisted.bodies;
    const plan = planBodyLifecycle({ bodies: policy, demand, observed: initialObserved, now: nowMs });

    const bodyMap = new Map<string, BodyObservation>(initialObserved.map(b => [b.id, { ...b }]));
    const retired: Array<{ readonly id: string; readonly kind: BodyKind; readonly reason: string }> = [...plan.retire];
    const escalatedSet = new Set<string>();
    const escalate = (key: string, message: string) => {
      escalatedSet.add(supervisor);
      input.alert?.(supervisor, message, key);
    };

    for (const r of plan.retire) {
      const target = bodyMap.get(r.id);
      if (target && r.reason === 'reset-failed') {
        escalate(`hsc-reset-failed:${r.id}`, `[${owner} -> ${supervisor}] Body ${r.id} (${r.kind}) retired: reset-failed`);
      }
      bodyMap.delete(r.id);
    }

    // Reset finished bodies before reuse; missing or throwing resetStep fails closed (apoptosis).
    for (const entry of plan.reset) {
      const body = bodyMap.get(entry.id);
      if (!body) continue;
      let failedStep: string | null = null;
      if (!input.resetStep) {
        failedStep = entry.steps[0] ?? 'missing-reset-handler';
      } else {
        for (const step of entry.steps) {
          try {
            input.resetStep(body, step);
          } catch {
            failedStep = step;
            break;
          }
        }
      }
      if (failedStep !== null) {
        const failedBody: BodyObservation = { ...body, status: 'finished', reset: 'failed' };
        bodyMap.set(body.id, failedBody);
        retired.push({ id: body.id, kind: body.kind, reason: 'reset-failed' });
        escalate(
          `hsc-apoptosis:${body.id}:${failedStep}`,
          `[${owner} -> ${supervisor}] Body ${body.id} (${body.kind}) reset failed at ${failedStep}; retired (apoptosis)`,
        );
      } else {
        bodyMap.set(body.id, {
          ...body,
          status: 'idle',
          reset: 'success',
          reuse_count: body.reuse_count + 1,
          orphan_minutes: 0,
          worktree: false,
          credentials: false,
        });
      }
    }

    // Warm new or cold bodies when requested.
    if (input.warmBody) {
      for (const w of plan.warm) {
        const warmed = input.warmBody({
          kind: w.kind,
          existingIds: w.existing_ids,
          createCount: w.create_count,
          steps: w.steps,
        });
        for (const b of warmed) bodyMap.set(b.id, { ...b });
      }
    }

    // Differentiate eligible bodies and execute their assigned lineage recipe.
    let immuneResult: QueueImmuneResult = { recovered: [], refused: [], skipped: null };
    let immuneExecuted = false;
    let tregStops = 0;

    for (const diff of plan.differentiate) {
      const body = bodyMap.get(diff.id);
      const decl = policy.bodies.find(b => b.kind === diff.kind);
      if (!body || !decl || decl.refuse_hosts.includes(body.host) || !decl.hosts.includes(body.host)) continue;

      // POST-LAND-CORE-51893: only a differentiation whose recipe actually executed is engraved —
      // an unexecuted plan row must not claim a lineage it never ran.
      let executed = false;
      if (diff.lineage === 'immune' && diff.recipe === policy.immune_recipe && !immuneExecuted) {
        immuneExecuted = true;
        executed = true;
        try {
          immuneResult = runQueueImmunePatrol({
            stateRoot,
            now,
            by: owner,
            supervisor,
            ...(input.queuePatrol ?? {}),
            alert: (key, to, bodyText) => {
              escalatedSet.add(to);
              return input.alert?.(to, bodyText, key);
            },
          });
          for (const row of convergeEvents(readQueueTreatmentEvents(stateRoot), readMemory(stateRoot), readWithdrawnMemory(stateRoot))) {
            recordMemory(row, stateRoot);
          }
          tregStops = immuneResult.refused.filter(r => TREG_STOP_REASONS.has(r.reason)).length;
          if (immuneResult.refused.some(r => r.reason === 'requeue-unverified')) {
            escalate(
              `hsc-immune-treatment-failed:${now.toISOString()}`,
              `[${owner} -> ${supervisor}] Immune body ${diff.id} (${diff.recipe}) treatment unverified`,
            );
          }
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          immuneResult = { recovered: [], refused: [{ pr: 0, reason: `patrol-error:${msg.slice(0, 120)}` }], skipped: 'patrol-error' };
          escalate(
            `hsc-immune-patrol-error:${now.toISOString()}`,
            `[${owner} -> ${supervisor}] Immune body ${diff.id} (${diff.recipe}) failed: ${msg.slice(0, 160)}`,
          );
        }
      } else if (diff.lineage === 'stem' && diff.recipe === policy.general_recipe && input.runGeneral) {
        input.runGeneral(diff);
        executed = true;
      }

      if (executed) bodyMap.set(diff.id, { ...body, lineage: diff.lineage });
    }

    const bodies = [...bodyMap.values()].sort((a, b) => a.id.localeCompare(b.id));
    const at = now.toISOString();
    const result: BodyLineageCycleResult = {
      at,
      owner,
      warm: plan.warm,
      differentiated: plan.differentiate,
      retired,
      residue: plan.residue,
      bodies,
      immune: { ...immuneResult, llmCalls: 0 },
      tregStops,
      escalatedTo: [...escalatedSet],
    };

    // POST-LAND-CORE-51893: persist the retire registry (capped) — a census re-injection of a retired body is dropped
    // upstream instead of being re-observed and reused.
    const retiredBodies = [...persisted.retiredBodies, ...retired.map(r => ({ ...r, at }))].slice(-200);
    writeAtomicJson(hscBodyLineageStatePath(stateRoot), {
      at,
      owner,
      demand,
      bodies,
      retiredBodies,
      lastCycle: {
        warm: result.warm.length,
        differentiated: result.differentiated.length,
        retired: result.retired.length,
        residue: result.residue.length,
        recovered: result.immune.recovered,
        refused: result.immune.refused,
        tregStops: result.tregStops,
        escalatedTo: result.escalatedTo,
      },
    });
    appendFileSync(hscBodyLineageLedgerPath(stateRoot), JSON.stringify({
      at,
      owner,
      antigens: demand.antigens,
      differentiated: result.differentiated.map(d => ({ id: d.id, lineage: d.lineage, recipe: d.recipe })),
      retired: result.retired,
      recovered: result.immune.recovered,
      refused: result.immune.refused,
      tregStops: result.tregStops,
      escalatedTo: result.escalatedTo,
      llmCalls: 0,
    }) + '\n');

    return result;
  } finally {
    unlock();
  }
}
