import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { checkSpacePolicyLock, type SpacePolicyLock } from './space-scope-lock.js';

export interface GraphV2PolicyLowerConfig {
  readonly version: number;
  readonly allowKeys: readonly string[];
  readonly forbidKeys: readonly string[];
  readonly policyMetaKeys: readonly string[];
  readonly policyTypes: readonly string[];
  readonly maxSideEffectsValues: readonly string[];
}

export interface GraphManifestForbidDeclaration {
  readonly recipes?: string[];
  readonly skills?: string[];
  readonly capabilities?: string[];
}

export interface GraphManifestAllowDeclaration {
  recipes: string[];
  skills: string[];
  domainPacks: string[];
  capabilities?: string[];
  mcp?: string[];
  maxSideEffects?: 'none' | 'write' | 'spawn';
}

export interface LoweredGraphManifest {
  graphId: string;
  purpose: string;
  allow: GraphManifestAllowDeclaration;
  forbid?: GraphManifestForbidDeclaration;
  policy: Record<string, unknown>;
  hitl: string[];
  observe?: { categories: string[] };
  disclaimers?: string[];
  [key: string]: unknown;
}

export interface GraphV2PolicyIssue {
  readonly path: string;
  readonly message: string;
}

const DEFAULT_CONFIG_PATH = resolve(
  import.meta.dir,
  '../../graphs/policies/graph-v2-lower-policy-keys.yaml',
);

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function asNonEmptyStringArray(value: unknown, field: string): readonly string[] {
  if (!Array.isArray(value) || value.length === 0 || !value.every((v) => typeof v === 'string' && v.trim().length > 0)) {
    throw new Error(`graph-v2-lower-policy-keys invalid ${field}`);
  }
  return Object.freeze(value.map((v) => v.trim()));
}

let cachedConfig: GraphV2PolicyLowerConfig | undefined;

export function loadGraphV2PolicyLowerConfig(
  configPath: string = DEFAULT_CONFIG_PATH,
): GraphV2PolicyLowerConfig {
  if (configPath === DEFAULT_CONFIG_PATH && cachedConfig) return cachedConfig;
  const raw = asRecord(parseYaml(readFileSync(configPath, 'utf8')));
  if (!raw || typeof raw.version !== 'number' || !Number.isInteger(raw.version) || raw.version <= 0) {
    throw new Error('graph-v2-lower-policy-keys policy invalid version');
  }
  const parsed: GraphV2PolicyLowerConfig = Object.freeze({
    version: raw.version,
    allowKeys: asNonEmptyStringArray(raw.allow_keys, 'allow_keys'),
    forbidKeys: asNonEmptyStringArray(raw.forbid_keys, 'forbid_keys'),
    policyMetaKeys: asNonEmptyStringArray(raw.policy_meta_keys, 'policy_meta_keys'),
    policyTypes: asNonEmptyStringArray(raw.policy_types, 'policy_types'),
    maxSideEffectsValues: asNonEmptyStringArray(raw.max_side_effects_values, 'max_side_effects_values'),
  });
  if (configPath === DEFAULT_CONFIG_PATH) cachedConfig = parsed;
  return parsed;
}

function parseUniqueStringList(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  if (!value.every((item) => typeof item === 'string' && item.trim().length > 0)) return undefined;
  const list = value as string[];
  if (new Set(list).size !== list.length) return undefined;
  return [...list];
}

export function isPolicyDefaultValid(
  type: string,
  value: unknown,
  definition: Record<string, unknown>,
): boolean {
  const choices = Array.isArray(definition.values) ? definition.values : definition.bounds;
  switch (type) {
    case 'string':
    case 'ref':
      return typeof value === 'string';
    case 'enum':
      return typeof value === 'string' && Array.isArray(choices) && choices.includes(value);
    case 'enum[]':
      return (
        Array.isArray(value)
        && value.every((item) => typeof item === 'string')
        && Array.isArray(choices)
        && value.every((item) => choices.includes(item))
      );
    case 'int':
    case 'versions':
      return (
        typeof value === 'number'
        && Number.isSafeInteger(value)
        && (!Array.isArray(definition.bounds)
          || (typeof definition.bounds[0] === 'number'
            && typeof definition.bounds[1] === 'number'
            && value >= definition.bounds[0]
            && value <= definition.bounds[1]))
      );
    case 'number':
      return (
        typeof value === 'number'
        && Number.isFinite(value)
        && (!Array.isArray(definition.bounds)
          || (typeof definition.bounds[0] === 'number'
            && typeof definition.bounds[1] === 'number'
            && value >= definition.bounds[0]
            && value <= definition.bounds[1]))
      );
    case 'boolean':
      return typeof value === 'boolean';
    case 'glob[]':
      return Array.isArray(value) && value.every((item) => typeof item === 'string');
    case 'accept-item[]':
      return (
        Array.isArray(value)
        && value.every((item) => item !== null && typeof item === 'object' && !Array.isArray(item))
      );
    default:
      return false;
  }
}

export function collectV2PolicyRefs(value: unknown, out: Set<string>): void {
  if (typeof value === 'string') {
    for (const match of value.matchAll(/\$policy\.([A-Za-z0-9_.-]+)/g)) {
      if (match[1]) out.add(match[1]);
    }
  } else if (Array.isArray(value)) {
    for (const item of value) collectV2PolicyRefs(item, out);
  } else if (value && typeof value === 'object') {
    for (const item of Object.values(value)) collectV2PolicyRefs(item, out);
  }
}

export function lowerV2PolicyKeysToManifest(input: {
  readonly label: string;
  readonly graphId: string;
  readonly purpose: string;
  readonly doc: Record<string, unknown>;
  readonly hitlNodeIds: readonly string[];
  readonly errors: GraphV2PolicyIssue[];
  readonly config?: GraphV2PolicyLowerConfig;
  readonly spaceLock?: SpacePolicyLock;
}): LoweredGraphManifest | undefined {
  const { label, graphId, purpose, doc, hitlNodeIds, errors } = input;
  const cfg = input.config ?? loadGraphV2PolicyLowerConfig();
  const hasAllow = doc.allow !== undefined;
  const hasForbid = doc.forbid !== undefined;
  const hasPolicy = doc.policy !== undefined;

  const allowKeySet = new Set(cfg.allowKeys);
  const forbidKeySet = new Set(cfg.forbidKeys);
  const metaKeySet = new Set(cfg.policyMetaKeys);
  const policyTypeSet = new Set(cfg.policyTypes);
  const sideEffectsSet = new Set(cfg.maxSideEffectsValues);

  const allow: GraphManifestAllowDeclaration = {
    recipes: [],
    skills: [],
    domainPacks: [],
  };

  if (hasAllow) {
    const allowRaw = asRecord(doc.allow);
    if (!allowRaw) {
      errors.push({ path: `${label}/allow`, message: 'allow 는 맵이어야 한다' });
    } else {
      for (const [key, val] of Object.entries(allowRaw)) {
        if (!allowKeySet.has(key)) {
          errors.push({ path: `${label}/allow/${key}`, message: `미지원 allow 키: ${key}` });
          continue;
        }
        if (key === 'maxSideEffects') {
          if (typeof val !== 'string' || !sideEffectsSet.has(val)) {
            errors.push({ path: `${label}/allow/maxSideEffects`, message: 'allow.maxSideEffects 는 none|write|spawn 이어야 한다' });
          } else {
            allow.maxSideEffects = val as 'none' | 'write' | 'spawn';
          }
          continue;
        }
        const parsed = parseUniqueStringList(val);
        if (!parsed) {
          errors.push({ path: `${label}/allow/${key}`, message: `allow.${key} 는 중복 없는 문자열 목록이어야 한다` });
          continue;
        }
        if (key === 'recipes') allow.recipes = parsed;
        else if (key === 'skills') allow.skills = parsed;
        else if (key === 'domainPacks') allow.domainPacks = parsed;
        else if (key === 'capabilities') allow.capabilities = parsed;
        else if (key === 'mcp') allow.mcp = parsed;
      }
    }
  }

  const forbidRecipes = new Set<string>();
  const forbidSkills = new Set<string>();
  const forbidCapabilities = new Set<string>();

  const parseForbidMap = (rawForbid: unknown, basePath: string): void => {
    const map = asRecord(rawForbid);
    if (!map) {
      errors.push({ path: basePath, message: 'forbid 는 맵이어야 한다' });
      return;
    }
    for (const [key, val] of Object.entries(map)) {
      if (!forbidKeySet.has(key)) {
        errors.push({ path: `${basePath}/${key}`, message: `미지원 forbid 키: ${key}` });
        continue;
      }
      const parsed = parseUniqueStringList(val);
      if (!parsed) {
        errors.push({ path: `${basePath}/${key}`, message: `forbid.${key} 는 중복 없는 문자열 목록이어야 한다` });
        continue;
      }
      if (key === 'recipes') parsed.forEach((v) => forbidRecipes.add(v));
      else if (key === 'skills') parsed.forEach((v) => forbidSkills.add(v));
      else if (key === 'capabilities') parsed.forEach((v) => forbidCapabilities.add(v));
    }
  };

  if (hasForbid) {
    parseForbidMap(doc.forbid, `${label}/forbid`);
  }

  const policyParams: Record<string, unknown> = {};
  let disclaimers: string[] | undefined;
  let declaredHitl: string[] | undefined;

  if (hasPolicy) {
    const policyRaw = asRecord(doc.policy);
    if (!policyRaw) {
      errors.push({ path: `${label}/policy`, message: 'policy 는 맵이어야 한다' });
    } else {
      if (policyRaw.hitl !== undefined) {
        const hitlList = parseUniqueStringList(policyRaw.hitl);
        if (!hitlList) {
          errors.push({ path: `${label}/policy/hitl`, message: 'policy.hitl 은 중복 없는 문자열 목록이어야 한다' });
        } else {
          declaredHitl = hitlList;
        }
      }
      if (policyRaw.forbid !== undefined) {
        parseForbidMap(policyRaw.forbid, `${label}/policy/forbid`);
      }
      if (policyRaw.forbid_recipes !== undefined) {
        const fr = parseUniqueStringList(policyRaw.forbid_recipes);
        if (!fr) {
          errors.push({ path: `${label}/policy/forbid_recipes`, message: 'policy.forbid_recipes 는 중복 없는 문자열 목록이어야 한다' });
        } else {
          fr.forEach((v) => forbidRecipes.add(v));
        }
      }
      if (policyRaw.disclaimers !== undefined) {
        const disc = parseUniqueStringList(policyRaw.disclaimers);
        if (!disc) {
          errors.push({ path: `${label}/policy/disclaimers`, message: 'policy.disclaimers 는 중복 없는 문자열 목록이어야 한다' });
        } else {
          disclaimers = disc;
        }
      }
      for (const [key, value] of Object.entries(policyRaw)) {
        if (metaKeySet.has(key)) continue;
        const def = asRecord(value);
        if (!def || typeof def.type !== 'string' || !policyTypeSet.has(def.type)) {
          errors.push({
            path: `${label}/policy`,
            message: `미지원 policy 선언(${key})은 실행 경계에서 강제되지 않아 안전 거부한다`,
          });
          continue;
        }
        if (!Object.hasOwn(def, 'default') || !isPolicyDefaultValid(def.type, def.default, def)) {
          errors.push({
            path: `${label}/policy/${key}`,
            message: `policy.${key}.default 는 ${def.type} 타입과 일치해야 한다`,
          });
          continue;
        }
        if (def.bounds !== undefined && !Array.isArray(def.bounds) && !asRecord(def.bounds)) {
          errors.push({
            path: `${label}/policy/${key}/bounds`,
            message: `policy.${key}.bounds 는 배열 또는 객체여야 한다`,
          });
          continue;
        }
        policyParams[key] = def;
      }
    }
  }

  // Conflict check: allow ∩ forbid must be empty (fail-closed)
  for (const r of allow.recipes) {
    if (forbidRecipes.has(r)) {
      errors.push({ path: `${label}/forbid/recipes`, message: `allow 와 forbid 가 같은 recipe(${r})를 선언해 충돌한다` });
    }
  }
  for (const s of allow.skills) {
    if (forbidSkills.has(s)) {
      errors.push({ path: `${label}/forbid/skills`, message: `allow 와 forbid 가 같은 skill(${s})을 선언해 충돌한다` });
    }
  }
  for (const c of allow.capabilities ?? []) {
    if (forbidCapabilities.has(c)) {
      errors.push({ path: `${label}/forbid/capabilities`, message: `allow 와 forbid 가 같은 capability(${c})를 선언해 충돌한다` });
    }
  }

  // Validate $policy.<key> references anywhere in the graph document
  const refs = new Set<string>();
  collectV2PolicyRefs(doc, refs);
  for (const refKey of refs) {
    if (!Object.hasOwn(policyParams, refKey)) {
      errors.push({
        path: `${label}/policy/${refKey}`,
        message: `그래프 ${graphId} 가 미선언 policy 키를 참조한다: $policy.${refKey}`,
      });
    }
  }

  // Build observe categories if declared
  let observe: { categories: string[] } | undefined;
  const obsRaw = asRecord(doc.observe);
  if (obsRaw?.categories !== undefined) {
    const cats = parseUniqueStringList(obsRaw.categories);
    if (!cats) {
      errors.push({ path: `${label}/observe/categories`, message: 'observe.categories 는 중복 없는 문자열 목록이어야 한다' });
    } else {
      observe = { categories: cats };
    }
  }

  if (input.spaceLock) {
    errors.push(...checkSpacePolicyLock(label, input.spaceLock, declaredHitl ?? hitlNodeIds, allow));
  }

  if (!hasAllow && !hasForbid && !hasPolicy && !observe) {
    return undefined;
  }

  const forbid: GraphManifestForbidDeclaration | undefined =
    forbidRecipes.size > 0 || forbidSkills.size > 0 || forbidCapabilities.size > 0
      ? {
          ...(forbidRecipes.size > 0 ? { recipes: [...forbidRecipes] } : {}),
          ...(forbidSkills.size > 0 ? { skills: [...forbidSkills] } : {}),
          ...(forbidCapabilities.size > 0 ? { capabilities: [...forbidCapabilities] } : {}),
        }
      : undefined;

  return {
    graphId,
    purpose,
    allow,
    ...(forbid ? { forbid } : {}),
    policy: policyParams,
    hitl: declaredHitl ?? [...hitlNodeIds],
    ...(observe ? { observe } : {}),
    ...(disclaimers ? { disclaimers } : {}),
  };
}
