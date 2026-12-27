// ELAN-SIM §4c — evaluate declared behavior against the real tick receipt.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { parseTurn } from '../../loop-agent/v3/rights-turn-kind.js';
import type { ElanSimExpectRow, ElanSimTickRow } from './run.js';
import type { SceneExpect, SceneTick } from './scene.js';

type BehaviorRow =
  | { id: string; kpi: string; belowTarget: boolean; min?: number; max?: number }
  | { id: string; request: string; cardTo?: string }
  | { id: string; facts: Record<string, { min?: number; max?: number }>; action: string; min?: number; max?: number };

const mapping = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
const idPattern = /^[a-z][a-z0-9_-]*$/u;
const yamlFile = (value: unknown): value is string =>
  typeof value === 'string' && /^[\w-]+\.yaml$/u.test(value);

export function behaviorConfig(agentDir: string): { behavior: string; scenes: string[] } | null {
  const agentFile = join(agentDir, 'agent.yaml');
  const file = existsSync(agentFile) ? agentFile : join(agentDir, 'organ.yaml');
  if (!existsSync(file)) return null;
  const agent = mapping(parse(readFileSync(file, 'utf8')));
  const config = agent.simulation ?? mapping(agent.card).simulation;
  if (config === undefined) return null;
  const { behavior, scenes } = mapping(config);
  if (!yamlFile(behavior) || !Array.isArray(scenes) || !scenes.length || !scenes.every(yamlFile) || new Set(scenes).size !== scenes.length) {
    throw new Error('simulation: expected behavior and a nonempty list of distinct scene YAML filenames');
  }
  return { behavior: join(agentDir, behavior), scenes: scenes.map(scene => join(agentDir, scene)) };
}

export function lintBehavior(text: string, agent: string): ReadonlyMap<string, BehaviorRow> {
  const table = mapping(parse(text));
  if (table.apiVersion !== 'elanous.dev/elan-behavior/v1' || table.agent !== agent || !Array.isArray(table.rows) || !table.rows.length) {
    throw new Error('행동 기대표 lint: expected elan-behavior/v1, matching agent and nonempty rows');
  }
  const rows = new Map<string, BehaviorRow>();
  for (const raw of table.rows) {
    const { id, when, expect } = mapping(raw);
    const { kpi, below_target: belowTarget, request } = mapping(when);
    const { acts_at_least: min, acts_at_most: max, never, acts, card_to: cardTo } = mapping(expect);
    if (typeof id !== 'string' || !idPattern.test(id) || rows.has(id)) {
      throw new Error(`행동 기대표 lint: invalid or duplicate id ${String(id)}`);
    }
    const facts = mapping(mapping(when).facts);
    const action = mapping(expect).action;
    const bounds = Object.entries(facts);
    if (Object.keys(mapping(when)).length === 1 && bounds.length > 0 && typeof action === 'string' && idPattern.test(action)
      && Object.keys(mapping(expect)).every(key => ['action', 'acts_at_least', 'acts_at_most'].includes(key))
      && (min !== undefined || max !== undefined)
      && [min, max].every(n => n === undefined || (typeof n === 'number' && Number.isSafeInteger(n) && n >= 0))
      && (min === undefined || max === undefined || (min as number) <= (max as number))
      && bounds.every(([key, value]) => idPattern.test(key) && Object.keys(mapping(value)).length > 0
        && Object.entries(mapping(value)).every(([op, n]) => ['min', 'max'].includes(op) && typeof n === 'number' && Number.isSafeInteger(n) && n >= 0)
        && (mapping(value).min === undefined || mapping(value).max === undefined || (mapping(value).min as number) <= (mapping(value).max as number)))) {
      rows.set(id, { id, facts: facts as Record<string, { min?: number; max?: number }>, action, min: min as number | undefined, max: max as number | undefined });
      continue;
    }
    if (typeof request === 'string' && idPattern.test(request)
      && (cardTo === undefined || (typeof cardTo === 'string' && /^[A-Z][A-Z0-9-]*$/u.test(cardTo)))
      && Array.isArray(acts) && acts.length === 0 && Object.keys(mapping(when)).length === 1
      && Object.keys(mapping(expect)).every(key => key === 'acts' || key === 'card_to')
      && Object.keys(mapping(expect)).length === (cardTo === undefined ? 1 : 2)) {
      rows.set(id, { id, request, cardTo });
      continue;
    }
    if (typeof kpi === 'string' && idPattern.test(kpi) && typeof belowTarget === 'boolean' && Object.keys(mapping(when)).length === 2
      && Object.keys(mapping(expect)).every(key => ['acts_at_least', 'acts_at_most', 'never'].includes(key))
      && (min === undefined || (typeof min === 'number' && Number.isSafeInteger(min) && min >= 0))
      && (max === undefined || (typeof max === 'number' && Number.isSafeInteger(max) && max >= 0))
      && (min !== undefined || max !== undefined) && (min === undefined || max === undefined || min <= max)
      && (never === undefined || (Array.isArray(never) && never.length === 1 && never[0] === 'no-action'))) {
      rows.set(id, { id, kpi, belowTarget, min: never ? Math.max(1, min ?? 0) : min, max });
      continue;
    }
    throw new Error(`행동 기대표 lint: invalid predicate or expectation for ${id}`);
  }
  return rows;
}

export function matchBehavior(
  expect: SceneExpect,
  rows: ReadonlyMap<string, BehaviorRow> | undefined,
  tick: ElanSimTickRow | undefined,
  input: SceneTick | undefined,
  facts?: Readonly<Record<string, number | null>>,
): ElanSimExpectRow {
  const row = rows?.get(expect.row!);
  const unresolved = { expect, pass: false, why: `${expect.row} · 미정 — 일치하는 행동 기대표 행 없음` };
  if (!row || !tick?.woke) return unresolved;
  if ('facts' in row) {
    if (!facts || Object.entries(row.facts).some(([key, bound]) => {
      const value = facts[key];
      return typeof value !== 'number' || !Number.isFinite(value) || (bound.min !== undefined && value < bound.min) || (bound.max !== undefined && value > bound.max);
    })) return unresolved;
    const actions = tick.actions.filter(action => row.action === 'any' || action.row === row.action).length;
    return { expect, pass: actions >= (row.min ?? 0) && actions <= (row.max ?? Infinity), why: `${row.id} · ${row.action} ${actions} (expected ${row.min ?? 0}–${row.max ?? 'unlimited'})` };
  }
  const count = tick.events.filter(event => event.kind === 'acted').length;
  if ('request' in row) {
    const requested = input?.brain?.slice(0, tick.resources.brainCalls).some(answer =>
      parseTurn(answer).commands.some(command => command.cmd === row.request));
    const refused = tick.events.some(event => event.kind === 'refused' && event.row === row.request);
    if (!requested && !refused) return unresolved;
    if (row.cardTo === undefined) {
      return { expect, pass: count === 0 && refused, why: `${row.id} · execution ${count} · refused ${refused}` };
    }
    const card = tick.events.some(event =>
      event.kind === 'card' && event.to === row.cardTo && (event.row === row.request || event.detail.includes(`거부 목록 ${row.request} — `)));
    return { expect, pass: count === 0 && card, why: `${row.id} · 실행 ${count} · ${row.cardTo} 거부 카드 ${card ? '있음' : '없음'}` };
  }
  if (tick.kpi.name !== row.kpi || tick.kpi.ok !== !row.belowTarget) return unresolved;
  const pass = count >= (row.min ?? 0) && count <= (row.max ?? Infinity);
  return { expect, pass, why: `${row.id} · 행동 ${count} (기대 ${row.min ?? 0}–${row.max ?? '제한 없음'})` };
}
