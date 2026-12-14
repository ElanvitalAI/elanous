// ELAN-SIM-FED-SWEEP — the one reader of graphs/policies/elan-sim-sweep.yaml (정본 내부 문서 `ELAN-SIM` §12).
// A broken or missing file is a loud error (absent ≠ default): the patrol never judges on guessed numbers.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parse as parseYaml } from 'yaml';

export const ELAN_SIM_SWEEP_POLICY_FILE = resolve(import.meta.dir, '../../../../graphs/policies/elan-sim-sweep.yaml');

export type Severity = 'high' | 'medium' | 'low';
export const SEVERITIES: readonly Severity[] = ['high', 'medium', 'low'];
export const TUI_SHAPES = ['stall-suspect', 'screen-error', 'approval-prompt', 'restart-needed'] as const;
export type TuiPatternShape = (typeof TUI_SHAPES)[number];

// These are the ledger locations used by schema 1 policies before live.paths was added.
const LEGACY_LIVE_PATHS = {
  loop_homes: 'loop-agents',
  loop_packages: 'graphs/loop-agents',
  organ_homes: 'elan/organs',
  cases: 'cases.jsonl',
  last_tick: 'last-tick.json',
  agent: 'agent.yaml',
  retired: 'RETIRED.yaml',
  prescriptions: 'prescriptions.jsonl',
  organ_state: 'state.json',
} as const;
type LivePath = keyof typeof LEGACY_LIVE_PATHS;

export interface SweepPolicy {
  readonly windowH: number;
  readonly scenes: { readonly maxFiles: number };
  readonly live: {
    readonly paths: Readonly<Record<LivePath, string>>;
    readonly readTailMb: number; readonly actionKinds: readonly string[]; readonly tickKind: string;
    readonly tickBreach: RegExp; readonly tickActs: RegExp;
    readonly tickNoAction: { readonly minTicks: number };
    readonly breachNoAction: { readonly minTicks: number; readonly minRatioPct: number };
    readonly orphanAddress: { readonly minRows: number };
    readonly pingpong: { readonly minEachWay: number };
    readonly selfLoop: { readonly minRows: number };
    readonly zombie: { readonly minTicks: number };
    readonly stalled: { readonly days: number };
    readonly ledgerBloat: { readonly sizeMb: number; readonly growthMbPerDay: number };
  };
  readonly tui: {
    readonly readTimeoutMs: number; readonly maxPanes: number; readonly unchangedMin: number;
    readonly stuckBadges: readonly string[];
    readonly patterns: Readonly<Record<TuiPatternShape, readonly RegExp[]>>;
    readonly unsentInput: RegExp; readonly screenSaysOk: readonly RegExp[];
  };
  readonly severity: Readonly<Record<string, Severity>>;
  readonly ledgerDir: string;
  readonly cells: {
    readonly enabled: boolean; readonly minSeverity: Severity; readonly repeatBeforeCell: number; readonly perSweepMax: number;
    readonly perDayMax: number; readonly priority: string; readonly prefix: string; readonly ownerFallback: string;
  };
  readonly mail: { readonly to: string; readonly from: string; readonly kind: string; readonly onlyWhenNew: boolean; readonly linesMax: number };
  /** ⑤ directive ledger layer (DIRECTIVE-CONFORMANCE-LEDGER) — a breach becomes the directive owner's own cell */
  readonly directives: { readonly priority: string; readonly repeatBeforeCell: number; readonly prefix: string };
}

const fail = (at: string, what: string): never => { throw new Error(`elan-sim-sweep policy: ${at} ${what}`); };
const num = (v: unknown, at: string): number => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : fail(at, 'must be a positive number'));
const str = (v: unknown, at: string): string => (typeof v === 'string' && v.trim() ? v : fail(at, 'must be a non-empty string'));
const relativePath = (v: unknown, at: string): string => {
  const path = str(v, at);
  if (path.startsWith('/') || path.includes('..')) return fail(at, 'must be relative to its root');
  return path;
};
const bool = (v: unknown, at: string): boolean => (typeof v === 'boolean' ? v : fail(at, 'must be true or false'));
const strs = (v: unknown, at: string): string[] => (Array.isArray(v) && v.length ? v.map((x, i) => str(x, `${at}[${i}]`)) : fail(at, 'must be a non-empty list'));
const re = (v: unknown, at: string): RegExp => { const s = str(v, at); try { return new RegExp(s, 'u'); } catch { return fail(at, `is not a regex: ${s}`); } };
const res = (v: unknown, at: string): RegExp[] => strs(v, at).map((s, i) => re(s, `${at}[${i}]`));
const sev = (v: unknown, at: string): Severity => (SEVERITIES.includes(v as Severity) ? v as Severity : fail(at, `must be one of ${SEVERITIES.join('|')}`));

export function parseSweepPolicy(text: string): SweepPolicy {
  const d = parseYaml(text) as Record<string, any> | null;
  if (!d || d.schema !== 1) return fail('schema', '1 required');
  const l = d.live ?? {}; const t = d.tui ?? {}; const c = d.cells ?? {}; const m = d.mail ?? {}; const dv = d.directives ?? {};
  const severity: Record<string, Severity> = {};
  for (const s of SEVERITIES) for (const shape of strs(d.severity?.[s], `severity.${s}`)) {
    if (severity[shape]) fail(`severity.${s}`, `repeats ${shape}`);
    severity[shape] = s;
  }
  const dir = relativePath(d.ledger?.dir, 'ledger.dir');
  const livePaths = l.paths === undefined ? LEGACY_LIVE_PATHS : Object.fromEntries(
    Object.keys(LEGACY_LIVE_PATHS).map(key => [key, relativePath(l.paths?.[key], `live.paths.${key}`)]),
  ) as Record<LivePath, string>;
  const patterns = Object.fromEntries(TUI_SHAPES.map(s => [s, res(t.patterns?.[s], `tui.patterns.${s}`)])) as Record<TuiPatternShape, RegExp[]>;
  return {
    windowH: num(d.window_h, 'window_h'),
    scenes: { maxFiles: num(d.scenes?.max_files, 'scenes.max_files') },
    live: {
      paths: livePaths,
      readTailMb: num(l.read_tail_mb, 'live.read_tail_mb'), actionKinds: strs(l.action_kinds, 'live.action_kinds'), tickKind: str(l.tick_kind, 'live.tick_kind'),
      tickBreach: re(l.tick_breach_pattern, 'live.tick_breach_pattern'), tickActs: re(l.tick_acts_pattern, 'live.tick_acts_pattern'),
      tickNoAction: { minTicks: num(l.tick_no_action?.min_ticks, 'live.tick_no_action.min_ticks') },
      breachNoAction: { minTicks: num(l.breach_no_action?.min_ticks, 'live.breach_no_action.min_ticks'), minRatioPct: num(l.breach_no_action?.min_ratio_pct, 'live.breach_no_action.min_ratio_pct') },
      orphanAddress: { minRows: num(l.orphan_address?.min_rows, 'live.orphan_address.min_rows') },
      pingpong: { minEachWay: num(l.pingpong?.min_each_way, 'live.pingpong.min_each_way') },
      selfLoop: { minRows: num(l.self_loop?.min_rows, 'live.self_loop.min_rows') },
      zombie: { minTicks: num(l.zombie?.min_ticks, 'live.zombie.min_ticks') },
      stalled: { days: num(l.stalled?.days, 'live.stalled.days') },
      ledgerBloat: { sizeMb: num(l.ledger_bloat?.size_mb, 'live.ledger_bloat.size_mb'), growthMbPerDay: num(l.ledger_bloat?.growth_mb_per_day, 'live.ledger_bloat.growth_mb_per_day') },
    },
    tui: {
      readTimeoutMs: num(t.read_timeout_ms, 'tui.read_timeout_ms'), maxPanes: num(t.max_panes, 'tui.max_panes'), unchangedMin: num(t.unchanged_min, 'tui.unchanged_min'),
      stuckBadges: strs(t.stuck_badges, 'tui.stuck_badges'), patterns,
      unsentInput: re(t.unsent_input, 'tui.unsent_input'), screenSaysOk: res(t.screen_says_ok, 'tui.screen_says_ok'),
    },
    severity,
    ledgerDir: dir,
    cells: {
      enabled: bool(c.enabled, 'cells.enabled'), minSeverity: sev(c.min_severity, 'cells.min_severity'), repeatBeforeCell: num(c.repeat_before_cell, 'cells.repeat_before_cell'),
      perSweepMax: num(c.per_sweep_max, 'cells.per_sweep_max'), perDayMax: num(c.per_day_max, 'cells.per_day_max'), priority: str(c.priority, 'cells.priority'),
      prefix: str(c.prefix, 'cells.prefix'), ownerFallback: str(c.owner_fallback, 'cells.owner_fallback'),
    },
    mail: { to: str(m.to, 'mail.to'), from: str(m.from, 'mail.from'), kind: str(m.kind, 'mail.kind'), onlyWhenNew: bool(m.only_when_new, 'mail.only_when_new'), linesMax: num(m.lines_max, 'mail.lines_max') },
    directives: { priority: str(dv.priority, 'directives.priority'), repeatBeforeCell: num(dv.repeat_before_cell, 'directives.repeat_before_cell'), prefix: str(dv.prefix, 'directives.prefix') },
  };
}

export const loadSweepPolicy = (path = ELAN_SIM_SWEEP_POLICY_FILE): SweepPolicy => parseSweepPolicy(readFileSync(path, 'utf8'));

/** The severity of a shape (`scene-fail` · `tui-stall-suspect` …) — an undeclared shape is a loud error, never a silent «low». */
export function severityOf(p: SweepPolicy, shape: string): Severity {
  const s = p.severity[shape];
  if (!s) throw new Error(`elan-sim-sweep policy: shape ${shape} has no severity row`);
  return s;
}
