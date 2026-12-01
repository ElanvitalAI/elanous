// ELS-AGENT-STATUS-ICONS-CUSTOM (0.4.8 P1 · UX):
// Fixed 7-state agent status vocabulary (`working`, `needs-you`, `blocked`, `stalled`, `idle`, `failed`, `offline`),
// single-timer lightweight blink phase for `working`, and `federation.yaml` `agents.statusIcons` customization
// strictly bounded to those 7 keys.
import { parse } from 'yaml';
import type { SeatState } from '../agent-events/protocol.js';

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

export type CustomStatusIconValue = string | readonly [string, string];
export type CustomStatusIconsMap = Readonly<Partial<Record<AgentStatusKey, CustomStatusIconValue>>>;

export interface ParsedStatusIconsResult {
  readonly icons: Readonly<Record<AgentStatusKey, AgentStatusEntry>>;
  readonly warnings: readonly string[];
}

function isValidGlyph(v: unknown): v is string {
  return typeof v === 'string' && v.trim().length > 0 && !/\s/.test(v.trim());
}

/** Merge `federation.yaml` `agents.statusIcons` overrides onto the 7 fixed status keys.
 *  Unknown keys or malformed values are ignored with explicit warnings (vocabulary stays fixed at 7). */
export function resolveAgentStatusIcons(
  overrides?: Readonly<Record<string, unknown>> | null,
): ParsedStatusIconsResult {
  const warnings: string[] = [];
  const merged: Record<AgentStatusKey, AgentStatusEntry> = { ...DEFAULT_AGENT_STATUS_ICONS };

  if (overrides && typeof overrides === 'object' && !Array.isArray(overrides)) {
    for (const [rawKey, rawVal] of Object.entries(overrides)) {
      const key = rawKey.trim().toLowerCase();
      if (!KEY_SET.has(key)) {
        warnings.push(`unknown statusIcons key "${rawKey}" — only the 7 fixed keys (${AGENT_STATUS_KEYS.join(', ')}) are allowed`);
        continue;
      }
      const typedKey = key as AgentStatusKey;
      const base = DEFAULT_AGENT_STATUS_ICONS[typedKey];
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
        warnings.push(`invalid statusIcons value for "${rawKey}" — expected non-empty emoji string or [on, off] pair`);
      }
    }
  }

  return { icons: merged, warnings };
}

/** Parse `agents.statusIcons` directly from a `federation.yaml` document string. */
export function parseFederationStatusIconsYaml(yamlText: string): ParsedStatusIconsResult {
  let doc: unknown;
  try {
    doc = parse(yamlText);
  } catch (err) {
    return {
      icons: { ...DEFAULT_AGENT_STATUS_ICONS },
      warnings: [`federation.yaml parse error: ${err instanceof Error ? err.message : String(err)}`],
    };
  }
  const agents = doc && typeof doc === 'object' && !Array.isArray(doc)
    ? (doc as Record<string, unknown>).agents
    : undefined;
  const statusIcons = agents && typeof agents === 'object' && !Array.isArray(agents)
    ? (agents as Record<string, unknown>).statusIcons
    : undefined;
  return resolveAgentStatusIcons(
    statusIcons && typeof statusIcons === 'object' && !Array.isArray(statusIcons)
      ? (statusIcons as Record<string, unknown>)
      : undefined,
  );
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

/** Map structured seat state + reachability into one of the 7 fixed agent status keys. */
export function agentStatusFromSeatState(
  state: SeatState | 'FAILED' | 'OFFLINE',
  reachable = true,
): AgentStatusKey {
  if (!reachable || state === 'OFFLINE') return 'offline';
  switch (state) {
    case 'WORKING': return 'working';
    case 'WAITING_APPROVAL': return 'needs-you';
    case 'BLOCKED': return 'blocked';
    case 'STALLED': return 'stalled';
    case 'IDLE':
    case 'WAITING_REPLY':
    case 'EXITED':
      return 'idle';
    case 'FAILED': return 'failed';
  }
}
