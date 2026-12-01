// NEXUS · world converge — 각 행위자의 상태 수렴 + 영수 (ACTOR-DESIRED-STATE-CONTROL)
//
// 수렴 = 메시지가 아니라 상태: 각 런타임이 턴 경계·틱마다 desired 를 읽어
// 자기 런타임 구성(파일)에 반영하고 observed 로 원장에 보고한다.
// FileApplier 는 그 구성 표면(<stateRoot>/nexus/world/runtime/<actor>.json)을
// 만들고 되읽는다 — 실제 좌석·루프 에이전트가 같은 표면을 읽는다(롤아웃 후속).
// 영수(receipt) = 같은 셀렉터의 desired 전부가 창 안에 observed 일치로 닫혔는지.

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parse } from 'yaml';
import { formatSelector, type WorldSelector } from './selector.js';
import type { DesiredFields, ObservedFields, WorldActor } from './types.js';
import type { WorldStore } from './store.js';

/** 행위자에 desired 를 반영해 관측 사실을 돌려주는 적용기. */
export interface WorldApplier {
  apply(actor: WorldActor, desired: DesiredFields): ObservedFields | Promise<ObservedFields>;
}

export function worldRuntimeFilePath(stateRoot: string, actorId: string): string {
  return join(stateRoot, 'nexus', 'world', 'runtime', `${actorId}.json`);
}

/** 파일 적용기 — 런타임 구성 파일에 desired 를 반영하고 되읽어 관측을 만든다. */
export class FileApplier implements WorldApplier {
  constructor(private readonly stateRoot: string) {}

  apply(actor: WorldActor, desired: DesiredFields): ObservedFields {
    const path = worldRuntimeFilePath(this.stateRoot, actor.id);
    mkdirSync(join(this.stateRoot, 'nexus', 'world', 'runtime'), { recursive: true });
    const desiredDoc: Record<string, unknown> = {};
    for (const key of Object.keys(desired) as (keyof DesiredFields)[]) {
      const value = desired[key];
      if (value !== undefined) desiredDoc[key] = value;
    }
    const doc = {
      actorId: actor.id,
      kind: actor.kind,
      role: actor.role,
      appliedAt: new Date().toISOString(),
      desired: desiredDoc,
    };
    writeFileSync(path, JSON.stringify(doc, null, 2) + '\n');
    const readBack = JSON.parse(readFileSync(path, 'utf8')) as { desired: Record<string, unknown> };
    const applied = readBack.desired;
    const text = (key: string): string | undefined => (typeof applied[key] === 'string' ? (applied[key] as string) : undefined);
    const pausedRaw = applied.paused;
    const runRaw = applied.run;
    const observed: ObservedFields = {
      model: text('model'),
      provider: text('provider'),
      run: runRaw === 'run' || runRaw === 'stop' ? runRaw : undefined,
      paused: pausedRaw === true ? true : pausedRaw === false ? false : undefined,
      space: text('space'),
      turnBudget: text('turnBudget'),
      policyPhase: text('policyPhase'),
      build: process.env.ELANOUS_BUILD_ID ?? 'local',
    };
    return observed;
  }
}

export interface ConvergeActorResult {
  readonly actorId: string;
  /** desired 가 없으면 스킵(오류 아님). */
  readonly skipped: boolean;
  readonly converged: boolean;
  readonly mismatches: readonly { readonly field: string; readonly desired: string; readonly observed: string }[];
}

/** 한 행위자 수렴 — desired 를 읽어 적용하고 observed 로 보고한다. */
export async function convergeActor(
  store: WorldStore,
  actorId: string,
  applier: WorldApplier,
): Promise<ConvergeActorResult> {
  const actor = store.getActor(actorId);
  if (!actor) return { actorId, skipped: true, converged: false, mismatches: [] };
  const desired = store.getDesired(actorId);
  if (!desired) return { actorId, skipped: true, converged: false, mismatches: [] };
  const desiredFields: DesiredFields = {
    model: desired.model,
    provider: desired.provider,
    run: desired.run,
    paused: desired.paused,
    space: desired.space,
    turnBudget: desired.turnBudget,
    policyPhase: desired.policyPhase,
  };
  const observed = await Promise.resolve(applier.apply(actor, desiredFields));
  const { diff } = store.setObserved(actorId, observed, actorId);
  return { actorId, skipped: false, converged: diff.mismatches.length === 0, mismatches: [...diff.mismatches] };
}

/** 셀렉터 일괄 수렴 — 짝이 맞아야 한다(0개는 caller 가 먼저 거절). */
export async function convergeSelector(
  store: WorldStore,
  selector: WorldSelector,
  applier: WorldApplier,
): Promise<readonly ConvergeActorResult[]> {
  const actors = store.listActors(selector);
  const results: ConvergeActorResult[] = [];
  for (const actor of actors) {
    results.push(await convergeActor(store, actor.id, applier));
  }
  return results;
}

/** WORLD-PACK — 기본 수렴 창은 정책 팩에(YAML-first): graphs/policies/world.yaml 을 이름으로 읽는다. */
export const worldPolicyPath = (root: string = resolve(import.meta.dir, '..', '..', '..')): string =>
  join(root, 'graphs', 'policies', 'world.yaml');

export interface WorldConvergencePolicy { readonly windowMs: number }

/** Parse + validate (pure) — 그릇된·빠진 팩은 크게 실패(조용한 기본값 없음). */
export function parseWorldConvergencePolicy(text: string): WorldConvergencePolicy {
  const y = (parse(text) ?? {}) as { convergence?: { window_min?: unknown } };
  const windowMin = y.convergence?.window_min;
  if (typeof windowMin !== 'number' || !Number.isFinite(windowMin) || windowMin <= 0) {
    throw new Error('world policy: convergence.window_min must be a positive number (minutes)');
  }
  return { windowMs: windowMin * 60_000 };
}

let worldPolicyCache: { path: string; policy: WorldConvergencePolicy } | null = null;
export function loadWorldConvergencePolicy(path: string = worldPolicyPath()): WorldConvergencePolicy {
  if (worldPolicyCache?.path === path) return worldPolicyCache.policy;
  if (!existsSync(path)) throw new Error(`world policy missing: ${path}`);
  const policy = parseWorldConvergencePolicy(readFileSync(path, 'utf8'));
  worldPolicyCache = { path, policy };
  return policy;
}

export interface ConvergenceReceipt {
  readonly selector: string;
  readonly withinMs: number;
  readonly total: number;
  readonly converged: number;
  readonly pending: readonly string[];
  readonly late: readonly string[];
  readonly ok: boolean;
  readonly at: string;
}

/** 같은 셀렉터의 desired 전부가 창 안에 observed 일치로 닫혔는지 — 영수는 사건으로도 남는다. */
export function convergenceReceipt(
  store: WorldStore,
  selector: WorldSelector,
  opts: { readonly withinMs?: number; readonly now?: () => Date } = {},
): ConvergenceReceipt {
  const withinMs = opts.withinMs ?? loadWorldConvergencePolicy().windowMs;
  const now = opts.now ? opts.now() : new Date();
  const actors = store.listActors(selector);
  const pending: string[] = [];
  const late: string[] = [];
  let converged = 0;
  let total = 0;
  for (const actor of actors) {
    const desired = store.getDesired(actor.id);
    if (!desired) continue;
    total += 1;
    const observed = store.getObserved(actor.id);
    if (!observed) {
      pending.push(actor.id);
      continue;
    }
    const observedAt = Date.parse(observed.updatedAt);
    const desiredAt = Date.parse(desired.updatedAt);
    const diff = store.diff(actor.id);
    if (diff.mismatches.length > 0 || observedAt < desiredAt) {
      pending.push(actor.id);
      continue;
    }
    if (observedAt - desiredAt > withinMs) {
      late.push(actor.id);
      continue;
    }
    converged += 1;
  }
  const receipt: ConvergenceReceipt = {
    selector: formatSelector(selector),
    withinMs,
    total,
    converged,
    pending,
    late,
    ok: total > 0 && converged === total && late.length === 0 && pending.length === 0,
    at: now.toISOString(),
  };
  // 영수도 원장에(감사) — 0칸 셀렉터면 사건조차 남기지 않는다.
  if (total > 0) {
    store.recordReceipt({ ...receipt });
  }
  return receipt;
}