import { evaluateOverlayCondition } from '../self-implement/graph-overlay-condition.js';
import {
  statuslineBreakpoints,
  statuslineWidthBand,
  type StatuslineComputeDef,
  type StatuslineDefinition,
  type StatuslineRuleDef,
  type StatuslineSegmentDef,
  type StatuslineWidthBand,
} from './schema.js';

/** Read-only snapshot. A missing source or field renders as «?»; it never throws. */
export type StatuslineSnapshot = Readonly<Record<string, Readonly<Record<string, unknown>> | undefined>>;

export interface StatuslineRenderedSegment {
  readonly id: string;
  readonly text: string;
  readonly color?: string;
  readonly glyph?: string;
}

export interface StatuslineFrame {
  readonly band: ReturnType<typeof statuslineWidthBand>;
  readonly lines: readonly (readonly StatuslineRenderedSegment[])[];
  readonly text: string;
}

const MISSING = '?';

function readDottedPath(snapshot: StatuslineSnapshot, dotted: string): unknown {
  const [sourceName, ...parts] = dotted.split('.');
  if (!sourceName || parts.length === 0) return undefined;
  const source = snapshot[sourceName];
  if (source === undefined) return undefined;
  let cursor: unknown = source;
  for (const part of parts) {
    if (typeof cursor !== 'object' || cursor === null || Array.isArray(cursor)) return undefined;
    if (!Object.hasOwn(cursor, part)) return undefined;
    cursor = (cursor as Record<string, unknown>)[part];
  }
  return cursor;
}

function readField(snapshot: StatuslineSnapshot, segment: StatuslineSegmentDef): unknown {
  return readDottedPath(snapshot, `${segment.source}.${segment.field}`);
}

/**
 * Evaluate declarative `compute:` entries (sum, ratio, threshold grade) in declaration order.
 * Derived values are exposed under `computed.<id>` (and `computed_<id>` for `when:` conditions).
 */
export function evaluateStatuslineCompute(
  defs: readonly StatuslineComputeDef[] | undefined,
  snapshot: StatuslineSnapshot,
): StatuslineSnapshot {
  if (!defs || defs.length === 0) return snapshot;
  const computed: Record<string, unknown> = { ...(snapshot.computed ?? {}) };
  let working: StatuslineSnapshot = { ...snapshot, computed };

  for (const def of defs) {
    if (def.op === 'sum') {
      let total = 0;
      let sawNumber = false;
      for (const path of def.fields) {
        const val = readDottedPath(working, path);
        if (typeof val === 'number' && Number.isFinite(val)) {
          total += val;
          sawNumber = true;
        }
      }
      computed[def.id] = sawNumber ? total : undefined;
    } else if (def.op === 'ratio') {
      const num = readDottedPath(working, def.numerator);
      const den = readDottedPath(working, def.denominator);
      computed[def.id] =
        typeof num === 'number' && Number.isFinite(num) && typeof den === 'number' && Number.isFinite(den) && den !== 0
          ? num / den
          : undefined;
    } else if (def.op === 'grade') {
      let matched: string | number | boolean | undefined = def.default;
      for (const item of def.cases) {
        if (applies(item.when, working)) {
          matched = item.value;
          break;
        }
      }
      computed[def.id] = matched;
    }
    working = { ...snapshot, computed: { ...computed } };
  }
  return working;
}

function formatValue(value: unknown, format: StatuslineSegmentDef['format']): string {
  if (value === undefined || value === null || value === '') return MISSING;
  if (format === 'count') {
    return typeof value === 'number' && Number.isFinite(value) ? String(Math.trunc(value)) : MISSING;
  }
  if (format === 'ratio') {
    return typeof value === 'number' && Number.isFinite(value) ? value.toFixed(2) : MISSING;
  }
  if (format === 'dot') {
    if (value === 'green' || value === 'yellow' || value === 'red') return value;
    return MISSING;
  }
  if (typeof value === 'string') return value;
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  if (typeof value === 'boolean') return value ? 'true' : 'false';
  return MISSING;
}

function applies(when: string | undefined, snapshot: StatuslineSnapshot): boolean {
  if (when === undefined) return true;
  const flat: Record<string, unknown> = {};
  for (const [source, fields] of Object.entries(snapshot)) {
    if (fields === undefined) continue;
    for (const [key, value] of Object.entries(fields)) flat[`${source}_${key}`] = value;
  }
  const verdict = evaluateOverlayCondition(when, flat);
  return verdict.kind === 'applies';
}

function matchingRules(rules: readonly StatuslineRuleDef[], segmentId: string, snapshot: StatuslineSnapshot, band?: StatuslineWidthBand): readonly StatuslineRuleDef[] {
  return rules.filter((rule) => {
    if (rule.segments !== undefined && rule.segments.length > 0 && !rule.segments.includes(segmentId)) return false;
    if (rule.bands !== undefined && band !== undefined && !rule.bands.includes(band)) return false;
    return applies(rule.when, snapshot);
  });
}

function renderSegment(segment: StatuslineSegmentDef, rules: readonly StatuslineRuleDef[], snapshot: StatuslineSnapshot, band?: StatuslineWidthBand): StatuslineRenderedSegment | undefined {
  if (!applies(segment.when, snapshot)) return undefined;
  const matched = matchingRules(rules, segment.id, snapshot, band);
  if (matched.some((rule) => rule.hide === true)) return undefined;
  const value = formatValue(readField(snapshot, segment), segment.format);
  const label = segment.label ? `${segment.label} ` : '';
  const glyph = [...matched].reverse().find((rule) => rule.glyph !== undefined)?.glyph;
  const color = [...matched].reverse().find((rule) => rule.color !== undefined)?.color;
  const marked = glyph ? `${glyph} ${label}${value}` : `${label}${value}`;
  return { id: segment.id, text: marked, ...(color !== undefined ? { color } : {}), ...(glyph !== undefined ? { glyph } : {}) };
}

function lineOf(ids: readonly string[], definition: StatuslineDefinition, snapshot: StatuslineSnapshot, band?: StatuslineWidthBand): readonly StatuslineRenderedSegment[] {
  const byId = new Map(definition.segments.map((segment) => [segment.id, segment]));
  const rendered: StatuslineRenderedSegment[] = [];
  for (const id of ids) {
    const segment = byId.get(id);
    if (!segment) continue;
    const row = renderSegment(segment, definition.rules, snapshot, band);
    if (row) rendered.push(row);
  }
  return rendered;
}

export const STATUSLINE_SEPARATOR = ' · ';

const lineWidth = (line: readonly StatuslineRenderedSegment[]): number => Bun.stringWidth(line.map((segment) => segment.text).join(STATUSLINE_SEPARATOR));

/**
 * Make the line fit `columns`:
 * 1) Explicit `layout.drop` order (shortening first if configured, then dropping).
 * 2) Continuous priority-based folding (STATUSLINE-COMPUTE-PRIORITY): if still wider than `columns`
 *    and any segment declares a `priority`, fold remaining segments from lowest priority upward
 *    (ties broken right-to-left), trying `shorter` before dropping.
 */
function fitLine(
  line: readonly StatuslineRenderedSegment[],
  drop: readonly string[],
  shorter: ReadonlyMap<string, StatuslineRenderedSegment>,
  priorities: ReadonlyMap<string, number>,
  columns: number,
): readonly StatuslineRenderedSegment[] {
  const shrinkOrDrop = (current: readonly StatuslineRenderedSegment[], id: string): readonly StatuslineRenderedSegment[] => {
    const short = shorter.get(id);
    if (short && current.some((segment) => segment.id === id)) {
      const shortened = current.map((segment) => (segment.id === id ? short : segment));
      if (lineWidth(shortened) <= columns) return shortened;
      return shortened.filter((segment) => segment !== short);
    }
    return current.filter((segment) => segment.id !== id);
  };

  let fitted = line;
  for (const id of drop) {
    if (lineWidth(fitted) <= columns) break;
    fitted = shrinkOrDrop(fitted, id);
  }

  if (lineWidth(fitted) > columns && priorities.size > 0) {
    const orderedIds = [...fitted]
      .map((segment, index) => ({ id: segment.id, priority: priorities.get(segment.id) ?? 0, index }))
      .sort((a, b) => a.priority - b.priority || b.index - a.index)
      .map((entry) => entry.id);
    for (const id of orderedIds) {
      if (lineWidth(fitted) <= columns) break;
      fitted = shrinkOrDrop(fitted, id);
    }
  }
  return fitted;
}

/** Render one frame. Width picks the layout; a band with no layout falls back to the next narrower one. */
export function renderStatusline(definition: StatuslineDefinition, snapshot: StatuslineSnapshot, columns: number,
  forcedBand?: ReturnType<typeof statuslineWidthBand>): StatuslineFrame {
  const effectiveSnapshot = evaluateStatuslineCompute(definition.compute, snapshot);
  const band = forcedBand ?? statuslineWidthBand(columns, statuslineBreakpoints(definition));
  const order: readonly (typeof band)[] = band === 'lg' ? ['lg', 'md', 'sm', 'xs']
    : band === 'md' ? ['md', 'sm', 'xs']
      : band === 'sm' ? ['sm', 'xs']
        : ['xs'];
  const layout = order.map((name) => definition.layouts.find((row) => row.band === name)).find((row) => row !== undefined);
  const drop = layout?.drop ?? [];
  const priorities = new Map<string, number>();
  for (const seg of definition.segments) {
    if (seg.priority !== undefined) priorities.set(seg.id, seg.priority);
  }
  const shorter = new Map<string, StatuslineRenderedSegment>();
  for (const [id, shortId] of Object.entries(layout?.shorten ?? {})) {
    const rendered = lineOf([shortId], definition, effectiveSnapshot, band)[0];
    if (rendered) shorter.set(id, rendered);
  }
  const lines = layout === undefined ? [] : [
    lineOf(layout.segments, definition, effectiveSnapshot, band),
    ...(layout.lines === 2 && layout.secondLine ? [lineOf(layout.secondLine, definition, effectiveSnapshot, band)] : []),
  ].map((line) => fitLine(line, drop, shorter, priorities, columns));
  return {
    band,
    lines,
    text: lines.map((line) => line.map((segment) => segment.text).join(STATUSLINE_SEPARATOR)).join('\n'),
  };
}
