import { isRecord } from '../primitives/guards.js';
import type { GraphParseIssue } from './graph-yaml.js';

export interface LandUnitTrainPolicySpec {
  readonly express: {
    readonly by: readonly ('queueFlag' | 'predecessorOf' | 'multiplierTier' | 'p0InCutWindow2h')[];
    readonly waitsForBatch: false;
    readonly directive: string;
  };
  readonly batch: {
    readonly min: number;
    readonly max: number;
    readonly groupBy: readonly ('area' | 'cellPrefix')[];
    readonly maxWaitMin: number;
    readonly order: readonly ('express' | 'predecessor' | 'enqueued')[];
    readonly directive: string;
  };
  readonly scenarioPrebuild: {
    readonly source: readonly ('src/ux-sim' | 'scenarios/ux-sim' | 'fake-llm' | 'fake-harness')[];
    readonly mock: 'required';
    readonly directive: string;
  };
  readonly gate: { readonly oncePerBatch: true; readonly directive: string };
  readonly land: {
    readonly perPr: 'squash';
    readonly pinnedHead: true;
    readonly ejectOnFail: true;
    readonly integrationPr: false;
    readonly directive: string;
  };
}

function exactKeys(value: Record<string, unknown>, keys: readonly string[]): boolean {
  return Object.keys(value).length === keys.length && keys.every((key) => Object.hasOwn(value, key));
}

function isEnumList<T extends string>(value: unknown, allowed: readonly T[], expected: readonly T[]): value is T[] {
  return Array.isArray(value) && value.every((item): item is T => typeof item === 'string' && allowed.includes(item as T))
    && value.length === expected.length && expected.every((item, index) => value[index] === item);
}

function isDirectiveText(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  const entry = value.replace(/[\p{P}\p{S}\s]/gu, '');
  return entry.length > 0;
}

export function parseLandUnitTrainPolicy(
  value: unknown,
  path: string,
  errors: GraphParseIssue[],
): LandUnitTrainPolicySpec | undefined {
  if (value === undefined) return undefined;
  const fail = (suffix: string, message: string): void => { errors.push({ path: `${path}${suffix}`, message }); };
  if (!isRecord(value) || !exactKeys(value, ['express', 'batch', 'scenarioPrebuild', 'gate', 'land'])) {
    fail('', 'policy 는 express·batch·scenarioPrebuild·gate·land 만 가진 맵이어야 한다');
    return undefined;
  }
  const express = value.express;
  const batch = value.batch;
  const scenarioPrebuild = value.scenarioPrebuild;
  const gate = value.gate;
  const land = value.land;
  const field = (name: string, raw: unknown, keys: readonly string[]): Record<string, unknown> | undefined => {
    if (!isRecord(raw) || !exactKeys(raw, keys)) {
      fail(`/${name}`, `${name} 필드는 ${keys.join('·')} 키만 가진 맵이어야 한다`);
      return undefined;
    }
    if (!isDirectiveText(raw.directive))
      fail(`/${name}/directive`, 'directive 는 구두점만으로 된 값이 아닌 비어 있지 않은 문자열이어야 한다');
    return raw;
  };
  const e = field('express', express, ['by', 'waitsForBatch', 'directive']);
  const b = field('batch', batch, ['min', 'max', 'groupBy', 'maxWaitMin', 'order', 'directive']);
  const s = field('scenarioPrebuild', scenarioPrebuild, ['source', 'mock', 'directive']);
  const g = field('gate', gate, ['oncePerBatch', 'directive']);
  const l = field('land', land, ['perPr', 'pinnedHead', 'ejectOnFail', 'integrationPr', 'directive']);

  if (e && !isEnumList(e.by, ['queueFlag', 'predecessorOf', 'multiplierTier', 'p0InCutWindow2h'], ['queueFlag', 'predecessorOf', 'multiplierTier', 'p0InCutWindow2h']))
    fail('/express/by', 'by 는 queueFlag·predecessorOf·multiplierTier·p0InCutWindow2h 를 각각 한 번 포함해야 한다');
  if (e && e.waitsForBatch !== false) fail('/express/waitsForBatch', 'express 는 waitsForBatch: false 여야 한다');
  if (b) {
    if (!Number.isSafeInteger(b.min) || b.min !== 2) fail('/batch/min', 'min 은 정확히 2여야 한다');
    if (!Number.isSafeInteger(b.max) || b.max !== 4) fail('/batch/max', 'max 는 정확히 4여야 한다');
    if (Number.isSafeInteger(b.min) && Number.isSafeInteger(b.max) && (b.min as number) > (b.max as number)) fail('/batch', 'min 은 max 이하여야 한다');
    if (!isEnumList(b.groupBy, ['area', 'cellPrefix'], ['area', 'cellPrefix'])) fail('/batch/groupBy', 'groupBy 는 area·cellPrefix 를 각각 한 번 포함해야 한다');
    if (!Number.isSafeInteger(b.maxWaitMin) || (b.maxWaitMin as number) !== 30) fail('/batch/maxWaitMin', 'maxWaitMin 은 30 정수여야 한다');
    if (!Array.isArray(b.order) || b.order.length !== 3 || b.order.some((item, index) => item !== ['express', 'predecessor', 'enqueued'][index]))
      fail('/batch/order', 'order 는 express·predecessor·enqueued 순이어야 한다');
  }
  if (s && !isEnumList(s.source, ['src/ux-sim', 'scenarios/ux-sim', 'fake-llm', 'fake-harness'], ['src/ux-sim', 'scenarios/ux-sim', 'fake-llm', 'fake-harness']))
    fail('/scenarioPrebuild/source', 'source 는 UX sim·fake LLM·fake harness 네 경로를 각각 한 번 포함해야 한다');
  if (s && s.mock !== 'required') fail('/scenarioPrebuild/mock', 'mock 은 required 여야 한다');
  if (g && g.oncePerBatch !== true) fail('/gate/oncePerBatch', 'oncePerBatch 는 true 여야 한다');
  if (l) {
    if (l.perPr !== 'squash') fail('/land/perPr', 'perPr 은 squash 여야 한다');
    if (l.pinnedHead !== true) fail('/land/pinnedHead', 'pinnedHead 는 true 여야 한다');
    if (l.ejectOnFail !== true) fail('/land/ejectOnFail', 'ejectOnFail 은 true 여야 한다');
    if (l.integrationPr !== false) fail('/land/integrationPr', 'integrationPr 는 false 여야 한다');
  }
  if (!e || !b || !s || !g || !l || errors.some((error) => error.path.startsWith(`${path}/`))) return undefined;
  return {
    express: { by: e.by as LandUnitTrainPolicySpec['express']['by'], waitsForBatch: false, directive: e.directive as string },
    batch: { min: b.min as number, max: b.max as number, groupBy: b.groupBy as LandUnitTrainPolicySpec['batch']['groupBy'], maxWaitMin: b.maxWaitMin as number,
      order: b.order as LandUnitTrainPolicySpec['batch']['order'], directive: b.directive as string },
    scenarioPrebuild: { source: s.source as LandUnitTrainPolicySpec['scenarioPrebuild']['source'], mock: 'required', directive: s.directive as string },
    gate: { oncePerBatch: true, directive: g.directive as string },
    land: { perPr: 'squash', pinnedHead: true, ejectOnFail: true, integrationPr: false, directive: l.directive as string },
  };
}
