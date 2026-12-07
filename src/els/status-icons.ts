// ELS-AGENT-STATUS-ICONS-CUSTOM (0.4.8 P1 · UX):
// Fixed 7-state agent status vocabulary (`working`, `needs-you`, `blocked`, `stalled`, `idle`, `failed`, `offline`),
// single-timer lightweight blink phase for `working`, and `federation.yaml` customization:
// `agents.statusIcons` per-key emoji overrides strictly bounded to those 7 keys (unknown keys/values
// warn in English naming file:line) plus `agents.statusIconSet` selecting one of the three built-in
// sets (dots · activity · faces). The status itself is judged once from the ledger event through the
// single canonical status-vocab table (`AGENT_STATUS_KEY_OF_WORD` is the only word→key bridge).
import { isMap, isScalar, LineCounter, parseDocument } from 'yaml';
import type { SeatState } from '../agent-events/protocol.js';
import { wordOfSeatState, type StatusWord } from './status-vocab.js';

export const AGENT_STATUS_KEYS = [
  'working',
  'needs-you',
  'blocked',
  'stalled',
  'idle',
  'failed',
  'offline',
] as const;

export type AgentStatusKey = (typeof AGENT_STATUS_KEYS)[number];
const KEY_SET: ReadonlySet<string> = new Set(AGENT_STATUS_KEYS);

export interface AgentStatusEntry {
  readonly key: AgentStatusKey;
  readonly icon: string;
  /** Optional alternate blink frame used only by `working` on odd ticks. */
  readonly blinkIcon?: string;
  readonly label: string;
}

export const DEFAULT_AGENT_STATUS_ICONS: Readonly<Record<AgentStatusKey, AgentStatusEntry>> = {
  working: { key: 'working', icon: '🟢', blinkIcon: '🟩', label: 'working' },
  'needs-you': { key: 'needs-you', icon: '🙋', label: 'needs you' },
  blocked: { key: 'blocked', icon: '🟡', label: 'blocked' },
  stalled: { key: 'stalled', icon: '⏸', label: 'stalled' },
  idle: { key: 'idle', icon: '💤', label: 'idle' },
  failed: { key: 'failed', icon: '🔴', label: 'failed' },
  offline: { key: 'offline', icon: '⚫', label: 'offline' },
};

// status-vocab is the single canonical status table (SEAT-STATE-ENUM judges the word once from the
// ledger event); this bridge is the one mapping from those words to the 7 icon keys — consumers
// never re-derive a status. 'done' rests like idle; 'unknown' (no signal) shows offline.
export const AGENT_STATUS_KEY_OF_WORD: Readonly<Record<StatusWord | 'exited', AgentStatusKey>> = {
  working: 'working',
  blocked: 'blocked',
  stalled: 'stalled',
  idle: 'idle',
  done: 'idle',
  failed: 'failed',
  unknown: 'offline',
  exited: 'idle',
};

export type CustomStatusIconValue = string | readonly [string, string];
export type CustomStatusIconsMap = Readonly<Partial<Record<AgentStatusKey, CustomStatusIconValue>>>;

// The three built-in icon sets, selected via `agents.statusIconSet` (dots · activity · faces).
// Each set covers all 7 keys; `working` carries its own blink pair so it still blinks in every set.
export const AGENT_STATUS_ICON_SET_NAMES = ['dots', 'activity', 'faces'] as const;
export type AgentStatusIconSetName = (typeof AGENT_STATUS_ICON_SET_NAMES)[number];
export const AGENT_STATUS_ICON_SETS: Readonly<
  Record<AgentStatusIconSetName, Readonly<Record<AgentStatusKey, CustomStatusIconValue>>>
> = {
  dots: {
    working: ['🟢', '🟩'],
    'needs-you': '🔵',
    blocked: '🟡',
    stalled: '🟤',
    idle: '⚪',
    failed: '🔴',
    offline: '⚫',
  },
  activity: {
    working: ['⏳', '⌛'],
    'needs-you': '✋',
    blocked: '🛑',
    stalled: '⏸',
    idle: '🌙',
    failed: '❌',
    offline: '📴',
  },
  faces: {
    working: ['😀', '😃'],
    'needs-you': '🥺',
    blocked: '😖',
    stalled: '😐',
    idle: '😴',
    failed: '😵',
    offline: '😶',
  },
};

export interface ParsedStatusIconsResult {
  readonly icons: Readonly<Record<AgentStatusKey, AgentStatusEntry>>;
  readonly warnings: readonly string[];
  /** Built-in set the icons came from — always populated by this module's resolvers ('default' when none). */
  readonly set?: AgentStatusIconSetName | 'default';
}

function isValidGlyph(v: unknown): v is string {
  return typeof v === 'string' && v.trim().length > 0 && !/\s/.test(v.trim());
}

/** Apply one `agents.statusIcons` override onto `merged`. `at` (e.g. ` at federation.yaml:6`) is the
 *  English file:line suffix the YAML parse path attaches to every warning it raises here. */
function applyStatusIconOverride(
  merged: Record<AgentStatusKey, AgentStatusEntry>,
  rawKey: string,
  rawVal: unknown,
  at: string | undefined,
  warnings: string[],
): void {
  const key = rawKey.trim().toLowerCase();
  if (!KEY_SET.has(key)) {
    warnings.push(`unknown statusIcons key "${rawKey}"${at ?? ''} — only the 7 fixed keys (${AGENT_STATUS_KEYS.join(', ')}) are allowed`);
    return;
  }
  const typedKey = key as AgentStatusKey;
  const base = merged[typedKey] ?? DEFAULT_AGENT_STATUS_ICONS[typedKey];
  if (isValidGlyph(rawVal)) {
    merged[typedKey] = {
      ...base,
      icon: rawVal.trim(),
      ...(typedKey === 'working' ? { blinkIcon: base.blinkIcon } : {}),
    };
  } else if (Array.isArray(rawVal) && rawVal.length === 2 && isValidGlyph(rawVal[0]) && isValidGlyph(rawVal[1])) {
    merged[typedKey] = {
      ...base,
      icon: rawVal[0].trim(),
      ...(typedKey === 'working' ? { blinkIcon: rawVal[1].trim() } : {}),
    };
  } else {
    warnings.push(`invalid statusIcons value for "${rawKey}"${at ?? ''} — expected non-empty emoji string or [on, off] pair`);
  }
}

export interface ResolvedStatusIconSet {
  readonly table: Readonly<Record<AgentStatusKey, AgentStatusEntry>>;
  readonly set: AgentStatusIconSetName | 'default';
  readonly warning?: string;
}

/** Resolve `agents.statusIconSet` — one of the 3 built-in sets (dots · activity · faces), else the
 *  default emoji table. Unknown set names fall back to the default table with an English warning. */
export function resolveAgentStatusIconSet(set: unknown): ResolvedStatusIconSet {
  if (set == null || set === '') {
    return { table: DEFAULT_AGENT_STATUS_ICONS, set: 'default' };
  }
  if (typeof set === 'string') {
    const name = set.trim().toLowerCase();
    if ((AGENT_STATUS_ICON_SET_NAMES as readonly string[]).includes(name)) {
      const named = name as AgentStatusIconSetName;
      const table: Record<AgentStatusKey, AgentStatusEntry> = { ...DEFAULT_AGENT_STATUS_ICONS };
      for (const key of AGENT_STATUS_KEYS) applyStatusIconOverride(table, key, AGENT_STATUS_ICON_SETS[named][key], undefined, []);
      return { table, set: named };
    }
  }
  return {
    table: DEFAULT_AGENT_STATUS_ICONS,
    set: 'default',
    warning: `unknown statusIconSet ${JSON.stringify(set)} — built-in sets: ${AGENT_STATUS_ICON_SET_NAMES.join(', ')} (or omit for the default emoji set)`,
  };
}

/** Merge `federation.yaml` `agents.statusIcons` overrides onto the default table (or a set's table).
 *  Unknown keys or malformed values are ignored with explicit warnings (vocabulary stays fixed at 7). */
export function resolveAgentStatusIcons(
  overrides?: Readonly<Record<string, unknown>> | null,
  set?: unknown,
): ParsedStatusIconsResult {
  const warnings: string[] = [];
  const resolvedSet = resolveAgentStatusIconSet(set);
  if (resolvedSet.warning) warnings.push(resolvedSet.warning);
  const merged: Record<AgentStatusKey, AgentStatusEntry> = { ...resolvedSet.table };

  if (overrides && typeof overrides === 'object' && !Array.isArray(overrides)) {
    for (const [rawKey, rawVal] of Object.entries(overrides)) {
      applyStatusIconOverride(merged, rawKey, rawVal, undefined, warnings);
    }
  }

  return { icons: merged, warnings, set: resolvedSet.set };
}

/** Parse `agents.statusIconSet` + `agents.statusIcons` from a `federation.yaml` document string.
 *  Unknown keys, unknown sets, or malformed values are ignored with explicit English warnings that
 *  name `fileName:line` (the YAML line of the offending key). */
export function parseFederationStatusIconsYaml(yamlText: string, fileName = 'federation.yaml'): ParsedStatusIconsResult {
  const lineCounter = new LineCounter();
  let doc: ReturnType<typeof parseDocument>;
  try {
    doc = parseDocument(yamlText, { lineCounter });
  } catch (err) {
    return {
      icons: { ...DEFAULT_AGENT_STATUS_ICONS },
      warnings: [`${fileName} parse error: ${err instanceof Error ? err.message : String(err)}`],
      set: 'default' as const,
    };
  }
  const warnings: string[] = [];
  if (doc.errors.length > 0) {
    for (const error of doc.errors) warnings.push(`${fileName} parse error: ${error.message}`);
    return { icons: { ...DEFAULT_AGENT_STATUS_ICONS }, warnings, set: 'default' as const };
  }

  const setNode = doc.getIn(['agents', 'statusIconSet'], true);
  const resolvedSet = resolveAgentStatusIconSet(isScalar(setNode) ? setNode.value : setNode);
  if (resolvedSet.warning && isScalar(setNode)) {
    const setLine = yamlLineOf(setNode, lineCounter);
    if (setLine !== undefined) warnings.push(`${resolvedSet.warning} at ${fileName}:${setLine}`);
  }
  const merged: Record<AgentStatusKey, AgentStatusEntry> = { ...resolvedSet.table };

  const statusIconsNode = doc.getIn(['agents', 'statusIcons'], true);
  if (isMap(statusIconsNode)) {
    for (const pair of statusIconsNode.items) {
      const keyNode = isScalar(pair.key) ? pair.key : undefined;
      const keyLine = yamlLineOf(keyNode, lineCounter);
      const at = keyLine !== undefined ? ` at ${fileName}:${keyLine}` : undefined;
      applyStatusIconOverride(merged, String(keyNode ? keyNode.value : pair.key), yamlValueOf(pair.value), at, warnings);
    }
  } else if (isScalar(statusIconsNode) && statusIconsNode.value != null) {
    const nodeLine = yamlLineOf(statusIconsNode, lineCounter);
    warnings.push(
      `statusIcons must be a map of the 7 fixed keys (${AGENT_STATUS_KEYS.join(', ')}) — got ${typeof statusIconsNode.value}${nodeLine !== undefined ? ` at ${fileName}:${nodeLine}` : ''}`,
    );
  }

  return { icons: merged, warnings, set: resolvedSet.set };
}

/** 1-based YAML source line of a scalar node (LineCounter), or undefined when it has no range. */
function yamlLineOf(node: unknown, lineCounter: LineCounter): number | undefined {
  if (!isScalar(node)) return undefined;
  const range = node.range;
  if (!range) return undefined;
  return lineCounter.linePos(range[0]).line;
}

/** Plain JS value of a YAML node (JSON semantics), or null for missing/blank nodes. */
function yamlValueOf(node: unknown): unknown {
  if (node && typeof node === 'object' && 'toJSON' in node) {
    const toJSON = (node as { toJSON?: () => unknown }).toJSON;
    if (typeof toJSON === 'function') return toJSON.call(node);
  }
  return null;
}

export type BlinkTimerStarter = (onTick: () => void, intervalMs: number) => () => void;

/** Shared single-timer blink state for all `working` rows (one lightweight tick driver for the whole els UI).
 *  Accepts an injected scheduler (so els wires its single UI frame tick without adding resident `setInterval` calls)
 *  and also supports pure time-based `phaseAt(nowMs)` evaluation. */
export class SharedBlinkClock {
  private tick = 0;
  private readonly intervalMs: number;
  private stopTimer: (() => void) | null = null;
  private readonly startTimer?: BlinkTimerStarter;
  private readonly listeners = new Set<(phase: 0 | 1) => void>();

  constructor(intervalMs = 600, startTimer?: BlinkTimerStarter) { // 출처: ELS-AGENT-STATUS-ICONS-CUSTOM single lightweight working blink timer
    this.intervalMs = intervalMs;
    this.startTimer = startTimer;
  }

  phase(): 0 | 1 {
    return (this.tick % 2) as 0 | 1;
  }

  phaseAt(nowMs: number): 0 | 1 {
    return (Math.floor(Math.max(0, nowMs) / this.intervalMs) % 2) as 0 | 1;
  }

  advance(): 0 | 1 {
    this.tick += 1;
    const p = this.phase();
    for (const cb of this.listeners) cb(p);
    return p;
  }

  activeTimerCount(): number {
    return this.stopTimer ? 1 : 0;
  }

  subscribe(cb: (phase: 0 | 1) => void, autoStart = false): () => void {
    this.listeners.add(cb);
    if (autoStart && !this.stopTimer && this.startTimer) {
      this.stopTimer = this.startTimer(() => this.advance(), this.intervalMs);
    }
    return () => {
      this.listeners.delete(cb);
      if (this.listeners.size === 0 && this.stopTimer) {
        this.stopTimer();
        this.stopTimer = null;
      }
    };
  }

  dispose(): void {
    if (this.stopTimer) {
      this.stopTimer();
      this.stopTimer = null;
    }
    this.listeners.clear();
  }
}

/** Resolve the rendered glyph for one agent status at the given shared blink phase (`0 | 1`). */
export function renderAgentStatusIcon(
  status: AgentStatusKey,
  icons: Readonly<Record<AgentStatusKey, AgentStatusEntry>> = DEFAULT_AGENT_STATUS_ICONS,
  blinkPhase: 0 | 1 = 0,
): string {
  const entry = icons[status] ?? DEFAULT_AGENT_STATUS_ICONS[status];
  if (status === 'working' && blinkPhase === 1 && entry.blinkIcon) {
    return entry.blinkIcon;
  }
  return entry.icon;
}

/** Map structured seat state + reachability into one of the 7 fixed agent status keys.
 *  The word is judged once from the ledger event by the single canonical status-vocab table
 *  (`wordOfSeatState`); the three branches below are facts that table does not carry:
 *  reachability, protocol failure, and the approval wait that status-vocab folds into 'blocked'. */
export function agentStatusFromSeatState(
  state: SeatState | 'FAILED' | 'OFFLINE',
  reachable = true,
): AgentStatusKey {
  if (!reachable || state === 'OFFLINE') return 'offline';
  if (state === 'WAITING_APPROVAL') return 'needs-you';
  if (state === 'FAILED') return 'failed';
  return AGENT_STATUS_KEY_OF_WORD[wordOfSeatState(state)];
}
