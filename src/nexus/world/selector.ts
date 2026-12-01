// NEXUS · world selector — 일괄 적용 대상 고르기 (ACTOR-DESIRED-STATE-CONTROL)
//
// 일괄 = 셀렉터(역할·공간·호스트·등급·종류·id)로 한 번에. 값은 원장 표기 그대로
// (role=hand / kind=els-tab). 파싱은 엄격: 모르는 키·값은 거절한다(fail-closed).

import { ACTOR_KINDS, ACTOR_ROLES, type ActorKind, type ActorRole, type WorldActor } from './types.js';

export const SELECTOR_KEYS = ['id', 'role', 'kind', 'space', 'host', 'grade'] as const;
export type SelectorKey = (typeof SELECTOR_KEYS)[number];

export type WorldSelector = Readonly<{
  id?: string;
  role?: ActorRole;
  kind?: ActorKind;
  space?: string;
  host?: string;
  grade?: string;
}>;

export class WorldSelectorError extends Error {
  constructor(raw: string, why: string) {
    super(`selector "${raw}": ${why}`);
    this.name = 'WorldSelectorError';
  }
}

/** `role=hand,kind=els-tab` → selector. 모르는 키·enum 밖 값은 throw. */
export function parseSelector(raw: string): WorldSelector {
  const selector: Record<SelectorKey, string | undefined> = {
    id: undefined,
    role: undefined,
    kind: undefined,
    space: undefined,
    host: undefined,
    grade: undefined,
  };
  for (const part of raw.split(',')) {
    const trimmed = part.trim();
    if (trimmed === '') continue;
    const eq = trimmed.indexOf('=');
    if (eq <= 0) throw new WorldSelectorError(raw, `not key=value: "${trimmed}"`);
    const key = trimmed.slice(0, eq).trim() as SelectorKey;
    const value = trimmed.slice(eq + 1).trim();
    if (value === '') throw new WorldSelectorError(raw, `empty value for ${key}`);
    if (!(SELECTOR_KEYS as readonly string[]).includes(key)) {
      throw new WorldSelectorError(raw, `unknown key "${key}" (keys: ${SELECTOR_KEYS.join('|')})`);
    }
    if (key === 'role' && !(ACTOR_ROLES as readonly string[]).includes(value)) {
      throw new WorldSelectorError(raw, `unknown role "${value}" (roles: ${ACTOR_ROLES.join('|')})`);
    }
    if (key === 'kind' && !(ACTOR_KINDS as readonly string[]).includes(value)) {
      throw new WorldSelectorError(raw, `unknown kind "${value}" (kinds: ${ACTOR_KINDS.join('|')})`);
    }
    selector[key] = value;
  }
  // role·kind 값은 위 includes 검증(enum 밖 거절)을 지난 값이라 런타임 그대로 WorldSelector.
  return selector as WorldSelector;
}

export function selectorIsEmpty(selector: WorldSelector): boolean {
  return Object.values(selector).every((value) => value === undefined);
}

export function matchesSelector(actor: WorldActor, selector: WorldSelector): boolean {
  if (selector.id !== undefined && actor.id !== selector.id) return false;
  if (selector.role !== undefined && actor.role !== selector.role) return false;
  if (selector.kind !== undefined && actor.kind !== selector.kind) return false;
  if (selector.space !== undefined && (actor.space ?? null) !== selector.space) return false;
  if (selector.host !== undefined && (actor.host ?? null) !== selector.host) return false;
  if (selector.grade !== undefined && (actor.grade ?? null) !== selector.grade) return false;
  return true;
}

export function formatSelector(selector: WorldSelector): string {
  return SELECTOR_KEYS.filter((key) => selector[key] !== undefined)
    .map((key) => `${key}=${selector[key]}`)
    .join(',');
}