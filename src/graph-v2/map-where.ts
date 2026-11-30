import { bindGraphV2NodeInput } from './input-bindings.js';

/** Closed comparison operators for Graph v2 two-term `map.where` predicates (zero expression engine). */
export const MAP_WHERE_OPS = ['==', '!=', '>', '>=', '<', '<='] as const;
export type MapWhereOp = typeof MAP_WHERE_OPS[number];

export interface GraphV2MapWhere {
  readonly left: string;
  readonly op: MapWhereOp;
  readonly right: string | number | boolean | null;
}

const VALID_OPS = new Set<string>(MAP_WHERE_OPS);
const DISALLOWED_PATH_SEGMENTS = new Set(['__proto__', 'prototype', 'constructor']);
const PATH_SEGMENT_RE = /^[A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+)*$/;
const ALIAS_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;
const RIGHT_REF_RE = /^\$(?:input(?:\.[A-Za-z0-9_-]+)*|[A-Za-z0-9_][A-Za-z0-9._-]*\.result(?:\.[A-Za-z0-9_-]+)*)$/;
const COMPOUND_EXPRESSION_RE = /&&|\|\||[();?`]|=>/;

function isSafePath(path: string): boolean {
  if (!PATH_SEGMENT_RE.test(path)) return false;
  return !path.split('.').some(segment => DISALLOWED_PATH_SEGMENTS.has(segment));
}

function isValidLeftReference(left: string, alias: string): boolean {
  if (!ALIAS_RE.test(alias)) return false;
  if (left === '$index' || left === `$${alias}`) return true;
  const prefix = `$${alias}.`;
  return left.startsWith(prefix) && isSafePath(left.slice(prefix.length));
}

function isValidRightValue(right: unknown): right is string | number | boolean | null {
  if (right === null || typeof right === 'boolean') return true;
  if (typeof right === 'number') return Number.isFinite(right);
  if (typeof right === 'string') {
    if (right.startsWith('$') && !RIGHT_REF_RE.test(right)) return false;
    return true;
  }
  return false;
}

/** Validate a structured two-term `map.where` predicate (`{ left, op, right }`). Rejects compound expressions. */
export function validateGraphV2MapWhere(value: unknown, alias: string): GraphV2MapWhere | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record);
  if (keys.length !== 3 || !keys.every(key => key === 'left' || key === 'op' || key === 'right')) return undefined;
  if (typeof record.left !== 'string' || !isValidLeftReference(record.left, alias)) return undefined;
  if (typeof record.op !== 'string' || !VALID_OPS.has(record.op)) return undefined;
  if (!isValidRightValue(record.right)) return undefined;
  return { left: record.left, op: record.op as MapWhereOp, right: record.right };
}

export type ParseWorkflowFilterWhereResult =
  | { readonly ok: true; readonly where: GraphV2MapWhere }
  | { readonly ok: false; readonly reason: string };

/** Lower a single two-term workflow filter condition into `GraphV2MapWhere`. Rejects compound expressions fail-closed. */
export function parseWorkflowFilterWhere(
  condition: string,
  knownNodeIds: ReadonlySet<string>,
  alias = 'item',
): ParseWorkflowFilterWhereResult {
  const trimmed = condition.trim();
  if (!trimmed) return { ok: false, reason: 'empty filter condition' };
  if (COMPOUND_EXPRESSION_RE.test(trimmed)) {
    return { ok: false, reason: 'compound filter expressions are not supported (zero expression engine)' };
  }
  const match = /^(\$[A-Za-z_][A-Za-z0-9_.]*)\s*(==|!=|>=|<=|>|<)\s*(.+)$/.exec(trimmed);
  if (!match) {
    return { ok: false, reason: `filter condition must be a two-term comparison: ${trimmed}` };
  }
  const [, rawLeft, rawOp, rawRightText] = match;
  const left = rawLeft === '$item' ? `$${alias}`
    : rawLeft!.startsWith('$item.') ? `$${alias}.${rawLeft!.slice('$item.'.length)}`
      : rawLeft!;
  if (!isValidLeftReference(left, alias)) {
    return { ok: false, reason: `unsupported map.where left operand: ${rawLeft}` };
  }
  const rightText = rawRightText!.trim();
  let right: string | number | boolean | null;
  if ((rightText.startsWith("'") && rightText.endsWith("'") && !rightText.slice(1, -1).includes("'"))
    || (rightText.startsWith('"') && rightText.endsWith('"') && !rightText.slice(1, -1).includes('"'))) {
    right = rightText.slice(1, -1);
  } else if (rightText === 'true') {
    right = true;
  } else if (rightText === 'false') {
    right = false;
  } else if (rightText === 'null') {
    right = null;
  } else if (/^-?\d+(?:\.\d+)?$/.test(rightText) && Number.isFinite(Number(rightText))) {
    right = Number(rightText);
  } else if (rightText === '$ARGUMENTS') {
    right = '$input.arguments';
  } else if (rightText === '$ARTIFACTS_DIR') {
    right = '$input.artifactsDir';
  } else {
    const nodeRef = /^\$([a-z0-9]+(?:-[a-z0-9]+)*)\.output(?:\.([A-Za-z_][A-Za-z0-9_.]*))?$/.exec(rightText);
    if (!nodeRef || !knownNodeIds.has(nodeRef[1]!)) {
      return { ok: false, reason: `unsupported map.where right operand: ${rightText}` };
    }
    right = nodeRef[2] ? `$${nodeRef[1]}.result.${nodeRef[2]}` : `$${nodeRef[1]}.result`;
  }
  const validated = validateGraphV2MapWhere({ left, op: rawOp, right }, alias);
  if (!validated) return { ok: false, reason: `invalid two-term map.where predicate: ${trimmed}` };
  return { ok: true, where: validated };
}

function readItemPath(item: unknown, path: string): unknown {
  if (!item || typeof item !== 'object') return undefined;
  let current: unknown = item;
  for (const segment of path.split('.')) {
    if (DISALLOWED_PATH_SEGMENTS.has(segment) || current === null || typeof current !== 'object'
      || !Object.hasOwn(current, segment)) return undefined;
    current = (current as Record<string, unknown>)[segment];
  }
  return current;
}

export function stringifyGraphDataScalar(value: unknown): string {
  if (typeof value === 'string') return value;
  if (value === null || value === undefined) return '';
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  try { return JSON.stringify(value); } catch { return String(value); }
}

/** Evaluate a validated two-term `map.where` predicate for one mapped element. */
export function evaluateGraphV2MapWhere(
  where: GraphV2MapWhere,
  context: {
    readonly alias: string;
    readonly item: unknown;
    readonly index: number;
    readonly graphInput?: unknown;
    readonly outputs?: Readonly<Record<string, unknown>>;
  },
): boolean {
  const leftValue = where.left === '$index'
    ? context.index
    : where.left === `$${context.alias}`
      ? context.item
      : readItemPath(context.item, where.left.slice(context.alias.length + 2));
  const rightValue = typeof where.right === 'string' && where.right.startsWith('$')
    ? bindGraphV2NodeInput(where.right, context.graphInput, context.outputs ?? {})
    : where.right;
  if (where.op === '==' || where.op === '!=') {
    const equal = typeof rightValue === 'string' && typeof leftValue !== 'string'
      ? stringifyGraphDataScalar(leftValue) === rightValue
      : leftValue === rightValue;
    return where.op === '==' ? equal : !equal;
  }
  if (typeof leftValue !== 'number' || !Number.isFinite(leftValue)
    || typeof rightValue !== 'number' || !Number.isFinite(rightValue)) {
    return false;
  }
  if (where.op === '>') return leftValue > rightValue;
  if (where.op === '>=') return leftValue >= rightValue;
  if (where.op === '<') return leftValue < rightValue;
  return leftValue <= rightValue;
}
