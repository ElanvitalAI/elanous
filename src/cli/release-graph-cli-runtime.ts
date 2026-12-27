/** Configuration, executor adapters and common command helpers for release graph. */
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { effectiveInstanceRoot, releaseLedgerRoot } from '../instance/resolve.js';
import { DEFAULT_HQ_REPO_SEGMENTS, DEFAULT_SEAT_STATE_SEGMENTS } from '../kit/resource-facts/defaults.js';
import { releaseGraphConfigPath } from '../release-loop/release-graph-knob.js';
import { defaultConditionProbes } from '../loops/trigger-conditions.js';
import type { readSchedule } from '../release-loop/feature-store.js';
import { announceBoardFlip, flipBoardAfterPublish } from '../release-loop/current-board.js';
import { nextReleaseAfter } from '../release-loop/release-next.js';
import { rolloverAtCutBoard } from '../release-loop/cut-rollover.js';
import { measuredCutCommit } from '../release-loop/cut-commit.js';
import {
  configuredMode, cutWorktree, defaultDetect, defaultHandCut, defaultStart, loadRun, pidAlive,
  releaseHome, type ExecDeps, type PlanOptions, type PlanPaths,
} from '../release-loop/release-graph-exec.js';

export function readConfig(): Record<string, unknown> | null {
  const path = releaseGraphConfigPath();
  try { return existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown> : null; } catch { return null; }
}

/** RELEASE-GRAPH-TAIL-STEPS-FIX: the tail hosts come from config (`release.graph.{pregateHost,pagesHost,railHosts}`), never flags. */
const GRAPH_STRING_KEYS = ['cli', 'cwd', 'pregateHost', 'pagesHost', 'railHosts'] as const;
export type ReleaseGraphConfig = Partial<Record<(typeof GRAPH_STRING_KEYS)[number], string>>;

/** Pure reader of `release.graph` (blank or non-string values are ignored = the step default). */
export function readGraphConfig(config: Record<string, unknown> | null): ReleaseGraphConfig {
  const g = (config as { release?: { graph?: Record<string, unknown> } } | null)?.release?.graph;
  const out: ReleaseGraphConfig = {};
  for (const key of GRAPH_STRING_KEYS) {
    const value = g?.[key];
    if (typeof value === 'string' && value.trim()) out[key] = value.trim();
  }
  return out;
}

function graphConfig(): ReleaseGraphConfig { return readGraphConfig(readConfig()); }

export function seatState(): string { return process.env.ELANOUS_SEAT_STATE ?? join(homedir(), ...DEFAULT_SEAT_STATE_SEGMENTS); }

export interface ReleaseGraphCliDeps {
  exec?: (stateRoot: string) => Partial<ExecDeps>; stateRoot?: string;
  sleep?: (ms: number) => Promise<void>;
  graphConfig?: () => { mode?: unknown; version?: unknown } | undefined;
  schedule?: (version: string) => ReturnType<typeof readSchedule>;
  heartbeat?: (event: { name: string; saw: number; everyMin: number; last?: string; err?: string }) => void;
}

export function defaultExecDeps(stateRoot: string, over: Partial<ExecDeps> = {}): ExecDeps {
  const cfg = graphConfig();
  const repo = cfg.cwd ?? join(homedir(), ...DEFAULT_HQ_REPO_SEGMENTS);
  const planOptions: PlanOptions & PlanPaths = { seatState: seatState(), repo, instanceRoot: effectiveInstanceRoot(), ...(cfg.cli ? { cli: cfg.cli } : {}),
    ...(cfg.pregateHost ? { pregateHost: cfg.pregateHost } : {}), ...(cfg.pagesHost ? { pagesHost: cfg.pagesHost } : {}), ...(cfg.railHosts ? { railHosts: cfg.railHosts } : {}) };
  return {
    now: () => new Date(),
    stateRoot,
    mode: (v, state) => configuredMode(v, readConfig(), state),
    graphConfigPath: releaseGraphConfigPath(),
    ledgerRoot: releaseLedgerRoot(),
    probes: defaultConditionProbes(),
    detect: defaultDetect({ seatState: seatState(), repo }),
    start: defaultStart(repo),
    alive: pidAlive,
    // RELEASE-STEP-HEAL: the network probe a network-class retry waits on — the same remote the cut/publish steps talk to.
    networkUp: () => spawnSync('git', ['-C', repo, 'ls-remote', '--exit-code', '-q', 'origin', 'HEAD'], { timeout: 20_000, stdio: 'ignore' }).status === 0,
    post: (to, kind, body) => {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const { openMsgStore } = require('../msg/msg-store.js') as typeof import('../msg/msg-store.js');
      const store = openMsgStore();
      try { return `msg#${store.post({ from: 'release-graph', to, kind, body } as Parameters<typeof store.post>[0]).id}`; } finally { store.close(); }
    },
    incident: async (key, body) => {
      const [{ routeOutbound }, { getUserConfig }] = await Promise.all([
        import('../nexus/outbound/router.js'), import('../user-config.js'),
      ]);
      return (await routeOutbound(getUserConfig(), { text: body, kind: 'incident', markdown: false, dedupKey: key })).delivered;
    },
    planOptions,
    // CURRENT-RELEASE-ONE-SOURCE: the one current-board record (release ledger root) + one bus/fact announcement per flip.
    // RELEASE-CUT-TRIGGER-OWNER ④a: the next board is the next SCHEDULED version (0.3.40 → 0.4.1), not +1 (the 11-30 cut
    // copied 3 cells to a 0.3.41 board nobody reads); +1 only when no later row is scheduled. RELEASE-LINE-SINGLE-SOURCE: the
    // same `nextReleaseAfter` the dev bump uses (policy transition → schedule → +1) — one answer for flip · rollover · bump.
    desktopAtCut: async (cut, dir) => {
      const { desktopAtCut } = await import('../land-graph/desktop-scenario-suite.js');
      const { resourceFacts } = await import('../kit/resource-facts/index.js');
      return desktopAtCut(cut, dir, resourceFacts({ fresh: true }).hosts);
    },
    rolloverAtCut: (version) => [...rolloverAtCutBoard({ from: version, to: nextReleaseAfter(version).version, by: 'release-graph' }).moved],
    // RELEASE-CUT-TRIGGER-OWNER ③: a hand cut already in place (cut.sha ⊕ its worktree) is adopted, never cut twice. The
    // worktree is the one the cut step would create — from the plan paths actually in use (an override's repo wins).
    handCut: (v, st) => defaultHandCut({ worktree: (x) => cutWorktree(x, over.planOptions ?? planOptions) })(v, st),
    cutCommit: (now, v) => measuredCutCommit(stateRoot, over.planOptions?.repo ?? repo, now, v),
    flipBoard: (published, input) => {
      const r = flipBoardAfterPublish({ published, to: nextReleaseAfter(published).version, by: input.by, cause: input.cause, now: input.now });
      const announced = r.kind === 'flipped' ? announceBoardFlip(r.record, { stateRoot }) : undefined;
      return { kind: r.kind, current: r.record.current, previous: r.record.previous, ...(r.kind === 'refused' ? { reason: r.reason } : {}), ...(announced ? { announced } : {}) };
    },
    // RELEASE-ROSTER-NEXT-AUTO: the next board's cell ids — a pre-written rank id that moved off it is reported at the flip.
    boardCells: (version) => {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const { listChecklist } = require('../release-loop/checklist.js') as typeof import('../release-loop/checklist.js');
      return listChecklist(version).items.map((item) => item.id);
    },
    // RELEASE-PRESIGNED-AUTO: the same kit gate critpath uses, fed from this run's own cut (cut.json) and the critpath
    // dry-run ledger the `prepare` step wrote (binding ⊕ dryRunPass). No prepare yet → no binding → not a GO.
    preAuthGo: async (version, profile, opts) => {
      const home = releaseHome(version);
      const read = <T>(path: string): T | null => { try { return JSON.parse(readFileSync(path, 'utf8')) as T; } catch { return null; } };
      const cut = read<{ sha?: string }>(join(home, 'cut.json'))?.sha?.trim().toLowerCase();
      const crit = read<{ binding?: { version: string; cutSha: string; notesSha256: string }; dryRunPass?: { cutSha: string; notesSha256: string; at: string } }>(join(home, 'critpath.json'));
      const run = loadRun(stateRoot, version);
      if (!crit?.binding || !run) return { ok: false, reason: 'no critpath dry-run binding yet' };
      // Terra r1: bind to what publish ships — the prepared folder's own source commit (release.json) — and to this run's
      // version and notes bytes; the cut file is the run's cut. Any mismatch fails the cut-head condition (closed).
      const prepared = read<{ version?: string; sourceCommit?: string }>(join(run.prepDir, 'release.json'));
      if (crit.binding.version !== version || prepared?.version !== version) return { ok: false, reason: `critpath binding/prepare is for ${crit.binding.version}/${prepared?.version ?? 'none'}, not ${version}` };
      const { createHash } = await import('node:crypto');
      let notesSha = '';
      try { notesSha = createHash('sha256').update(readFileSync(run.notesFile)).digest('hex'); } catch { notesSha = ''; }
      if (notesSha !== crit.binding.notesSha256) return { ok: false, reason: `notes changed since the dry run (${notesSha.slice(0, 12) || 'unreadable'} ≠ ${crit.binding.notesSha256.slice(0, 12)})` };
      const { defaultPreAuthDeps } = await import('./release-critpath-cli.js');
      const { preAuthUseLine } = await import('../kit/release-preauth/index.js');
      const preparedCommit = prepared?.sourceCommit?.trim().toLowerCase() ?? '';
      if (preparedCommit !== crit.binding.cutSha) return { ok: false, reason: `prepared ${preparedCommit.slice(0, 12) || 'none'} ≠ dry-run cut ${crit.binding.cutSha.slice(0, 12)}` };
      const r = await (await defaultPreAuthDeps()).gate({ binding: crit.binding, preparedCommit, branchHead: cut ?? new Error('cut.json missing'),
        notesFile: run.notesFile, ...(crit.dryRunPass ? { dryRunPass: crit.dryRunPass } : {}), modes: profile === 'normal' ? ['auto'] : ['auto', 'surgery'] },
        { record: opts.record, by: `release-graph:${version}:go` });
      return r.ok ? { ok: true, id: r.use.preAuthId, mode: r.use.mode, line: preAuthUseLine(r.use) } : { ok: false, reason: r.reasons.join('; ') };
    },
    ...over,
  };
}

/** `--at` replays the countdown on a virtual clock — shadow only, so a replay can never execute a release step. */
export function virtualClock(d: ExecDeps, version: string, at?: string): ExecDeps {
  if (!at) return d;
  if (Number.isNaN(Date.parse(at))) throw new Error(`--at must be an ISO time: ${at}`);
  if (d.mode(version.replace(/-rehearsal$/, ''), loadRun(d.stateRoot, version) ?? undefined) === 'live') throw new Error('--at is shadow-only; this version is configured live');
  const fixed = new Date(at);
  return { ...d, mode: () => 'shadow', now: () => fixed, probes: { ...d.probes, now: () => fixed } };
}

export function out(value: unknown, json?: boolean, human?: () => void): void {
  if (json) process.stdout.write(`${JSON.stringify(value)}\n`);
  else if (human) human();
  else console.log(JSON.stringify(value, null, 2));
}

export function fail(e: unknown, json?: boolean): void {
  const message = e instanceof Error ? e.message : String(e);
  if (json) process.stdout.write(`${JSON.stringify({ outcome: 'error', ok: false, error: message })}\n`); else console.error(`⛔ release graph: ${message}`);
  process.exitCode = 1;
}
