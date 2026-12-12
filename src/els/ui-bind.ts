// ELS-UI-BIND (0.4.8 P1 · OP · 내부 문서 `ELS-UI-YAML` §5 & §9):
// 6 read-only structured binding sources (`bus`, `ledger`, `run`, `kg`, `ind`, `hitl`)
// with pure event-driven server push (0 polling timers, 0 subscriptions when 0 layers open),
// graceful missing-source fallback (`—` + toast), and fail-closed `act-human` guard on `decide`.

export const UI_BIND_SOURCES = ['bus', 'ledger', 'run', 'kg', 'ind', 'hitl'] as const;
export type UiBindSource = (typeof UI_BIND_SOURCES)[number];
const SOURCE_SET: ReadonlySet<string> = new Set(UI_BIND_SOURCES);

/** Digested bus types allowed in UI read bindings (내부 문서 `ELS-UI-YAML` §5 · LOOP-GRAPH-CORE D13). */
export const ALLOWED_BUS_BIND_TYPES = ['decision', 'commitment', 'handoff', 'status'] as const;
const BUS_TYPE_SET: ReadonlySet<string> = new Set(ALLOWED_BUS_BIND_TYPES);

export const MISSING_BIND_PLACEHOLDER = '—';

export interface ParsedBindUri {
  readonly raw: string;
  readonly source: UiBindSource;
  readonly path: string;
  readonly segments: readonly string[];
  readonly query: Readonly<Record<string, string>>;
}

export type ParseBindResult =
  | { readonly ok: true; readonly parsed: ParsedBindUri }
  | { readonly ok: false; readonly reason: string };

/** Parse and validate a read-only UI binding URI (`<source>:<path>[?query]`). */
export function parseBindUri(raw: string): ParseBindResult {
  const trimmed = raw.trim();
  const colon = trimmed.indexOf(':');
  if (colon <= 0) return { ok: false, reason: `invalid bind URI "${raw}": missing scheme` };
  const scheme = trimmed.slice(0, colon);
  if (!SOURCE_SET.has(scheme)) {
    return { ok: false, reason: `unknown bind source "${scheme}" — allowed: ${UI_BIND_SOURCES.join(', ')}` };
  }
  const rest = trimmed.slice(colon + 1);
  const qIdx = rest.indexOf('?');
  const path = (qIdx >= 0 ? rest.slice(0, qIdx) : rest).trim();
  if (!path) return { ok: false, reason: `bind URI "${raw}" has empty path` };
  const segments = path.split('/').filter((s) => s.length > 0);
  if (segments.length === 0) return { ok: false, reason: `bind URI "${raw}" has no path segments` };

  if (scheme === 'bus' && !BUS_TYPE_SET.has(segments[0]!)) {
    return {
      ok: false,
      reason: `bus bind "${raw}" uses undigested type "${segments[0]}" — allowed: ${ALLOWED_BUS_BIND_TYPES.join(', ')}`,
    };
  }

  const query: Record<string, string> = {};
  if (qIdx >= 0) {
    const qs = rest.slice(qIdx + 1);
    for (const pair of qs.split('&')) {
      if (!pair) continue;
      const eq = pair.indexOf('=');
      if (eq < 0) query[pair] = 'true';
      else query[pair.slice(0, eq)] = pair.slice(eq + 1);
    }
  }

  return {
    ok: true,
    parsed: {
      raw: trimmed,
      source: scheme as UiBindSource,
      path,
      segments,
      query,
    },
  };
}

export interface UiLayerPushPayload {
  readonly op: 'overlay';
  readonly layerId: string;
  readonly changedUris: readonly string[];
  readonly values: Readonly<Record<string, unknown>>;
  readonly missing: readonly string[];
  readonly toast?: string;
}

export type UiEffectActor = 'human-key' | 'mcp' | 'llm' | 'graph-node';

export interface UiEmitEffectInput {
  /** The base four, or a verb registered in graphs/policies/els-ui-effects.yaml (passed as `registered`). */
  readonly verb: string;
  readonly args?: Readonly<Record<string, unknown>>;
  readonly actor: UiEffectActor;
}

export type UiEmitEffectResult =
  | { readonly ok: true; readonly verb: string; readonly acceptedBy: UiEffectActor }
  | { readonly ok: false; readonly code: 'act-human-required' | 'unknown-verb'; readonly reason: string };

/** Enforce ELS-UI-YAML §5/§6: `decide` is strictly `act-human` (human key input only; MCP/LLM/graph-node refused). */
export function authorizeUiEmitEffect(
  input: UiEmitEffectInput,
  /** ELAN-SIM-ELS-SURFACE: verbs registered by graphs/policies/els-ui-effects.yaml (verb → grade). act-human = human key only. */
  registered?: ReadonlyMap<string, { readonly grade: 'act-view' | 'act-human' }>,
): UiEmitEffectResult {
  if (input.verb === 'decide') {
    if (input.actor !== 'human-key') {
      return {
        ok: false,
        code: 'act-human-required',
        reason: `emit verb "decide" requires human-key input (refused actor "${input.actor}")`,
      };
    }
    return { ok: true, verb: 'decide', acceptedBy: 'human-key' };
  }
  if (input.verb === 'open' || input.verb === 'close' || input.verb === 'save') {
    return { ok: true, verb: input.verb, acceptedBy: input.actor };
  }
  const row = registered?.get(input.verb);
  if (row) {
    if (row.grade === 'act-human' && input.actor !== 'human-key') {
      return { ok: false, code: 'act-human-required', reason: `emit verb "${input.verb}" requires human-key input (refused actor "${input.actor}")` };
    }
    return { ok: true, verb: input.verb, acceptedBy: input.actor };
  }
  return { ok: false, code: 'unknown-verb', reason: `unknown emit verb "${String(input.verb)}"` };
}

interface LayerSubscription {
  readonly layerId: string;
  readonly uris: readonly string[];
  readonly onPush: (payload: UiLayerPushPayload) => void;
  lastPushMs: number;
  pendingUris: Set<string>;
}

export interface UiBindingHubOptions {
  readonly now?: () => number;
  /** Minimum interval between pushes to one layer (250ms = 4 Hz per 내부 문서 `ELS-UI-YAML` §5). */
  readonly coalesceMs?: number;
}

/** Event-driven read-only binding hub (0 polling timers; subscriptions exist only for open layers). */
export class UiBindingHub {
  private readonly store = new Map<string, unknown>();
  private readonly layers = new Map<string, LayerSubscription>();
  private readonly uriToLayers = new Map<string, Set<string>>();
  private readonly now: () => number;
  private readonly coalesceMs: number;
  private readonly timerPolls = 0;

  constructor(opts: UiBindingHubOptions = {}) {
    this.now = opts.now ?? (() => Date.now());
    this.coalesceMs = opts.coalesceMs ?? 250; // 출처: 내부 문서 `ELS-UI-YAML` §5 (4 Hz coalesce per layer)
  }

  /** Number of active polling timers — guaranteed 0 (pure event-driven push). */
  pollingTimerCount(): number {
    return this.timerPolls;
  }

  /** Count of currently subscribed binding URIs across open layers (0 when no layers are open). */
  activeSubscriptionCount(): number {
    return this.uriToLayers.size;
  }

  /** Seed or update a read-only source value without polling; notifies only subscribed layers. */
  publish(uri: string, value: unknown): { readonly ok: boolean; readonly notifiedLayers: readonly string[]; readonly error?: string } {
    const parsed = parseBindUri(uri);
    if (!parsed.ok) return { ok: false, notifiedLayers: [], error: parsed.reason };
    const key = parsed.parsed.raw;
    this.store.set(key, value);

    const layerIds = this.uriToLayers.get(key);
    if (!layerIds || layerIds.size === 0) return { ok: true, notifiedLayers: [] };

    const ts = this.now();
    const notified: string[] = [];
    for (const lid of layerIds) {
      const sub = this.layers.get(lid);
      if (!sub) continue;
      sub.pendingUris.add(key);
      if (ts - sub.lastPushMs >= this.coalesceMs) {
        this.emitToLayer(sub, ts);
        notified.push(lid);
      }
    }
    return { ok: true, notifiedLayers: notified };
  }

  /** Flush any coalesced updates once the coalesce window has elapsed. */
  flushCoalesced(): readonly string[] {
    const ts = this.now();
    const flushed: string[] = [];
    for (const sub of this.layers.values()) {
      if (sub.pendingUris.size > 0 && ts - sub.lastPushMs >= this.coalesceMs) {
        this.emitToLayer(sub, ts);
        flushed.push(sub.layerId);
      }
    }
    return flushed;
  }

  /** Open a UI layer, validate its binding URIs, subscribe ONLY to them, and return initial snapshot. */
  openLayer(
    layerId: string,
    bindUris: readonly string[],
    onPush: (payload: UiLayerPushPayload) => void,
  ): { readonly ok: true; readonly snapshot: UiLayerPushPayload } | { readonly ok: false; readonly errors: readonly string[] } {
    const errors: string[] = [];
    const validUris: string[] = [];
    for (const raw of bindUris) {
      const p = parseBindUri(raw);
      if (!p.ok) errors.push(p.reason);
      else validUris.push(p.parsed.raw);
    }
    if (errors.length > 0) return { ok: false, errors };

    this.closeLayer(layerId);
    const sub: LayerSubscription = {
      layerId,
      uris: validUris,
      onPush,
      lastPushMs: -Infinity,
      pendingUris: new Set(),
    };
    this.layers.set(layerId, sub);
    for (const u of validUris) {
      let set = this.uriToLayers.get(u);
      if (!set) {
        set = new Set();
        this.uriToLayers.set(u, set);
      }
      set.add(layerId);
    }
    const snapshot = this.buildPayload(sub, validUris);
    return { ok: true, snapshot };
  }

  /** Close a UI layer and release all of its subscriptions (0 open layers => 0 subscriptions). */
  closeLayer(layerId: string): void {
    const existing = this.layers.get(layerId);
    if (!existing) return;
    this.layers.delete(layerId);
    for (const u of existing.uris) {
      const set = this.uriToLayers.get(u);
      if (!set) continue;
      set.delete(layerId);
      if (set.size === 0) this.uriToLayers.delete(u);
    }
  }

  private buildPayload(sub: LayerSubscription, changedUris: readonly string[]): UiLayerPushPayload {
    const values: Record<string, unknown> = {};
    const missing: string[] = [];
    for (const u of sub.uris) {
      if (this.store.has(u)) {
        values[u] = this.store.get(u);
      } else {
        values[u] = MISSING_BIND_PLACEHOLDER;
        missing.push(u);
      }
    }
    return {
      op: 'overlay',
      layerId: sub.layerId,
      changedUris,
      values,
      missing,
      ...(missing.length > 0 ? { toast: `missing source(s): ${missing.join(', ')}` } : {}),
    };
  }

  private emitToLayer(sub: LayerSubscription, ts: number): void {
    const changed = [...sub.pendingUris];
    sub.pendingUris.clear();
    sub.lastPushMs = ts;
    sub.onPush(this.buildPayload(sub, changed));
  }
}
