// Surface-unification ROADMAP §E1 (2026-05-11) — daemon /v1/triggers
// snapshot endpoint. Returns every active trigger node across the
// discovered workflows, grouped by variant. v1 = REST snapshot only.
// SSE event stream (subscribe / unsubscribe / fire) is the v2 wire
// (registry emitter hook + nexus event bus fan-out); the PWA panel
// (E2) builds on the snapshot first and polls for now.

import { Database } from 'bun:sqlite';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { cronMatches } from '../../domains/cron-match.js';
import { schedulesDbPath } from '../../domains/schedule-registry.js';
import { effectiveInstanceRoot } from '../../instance/resolve.js';
import { elanousStateRoot } from '../../autopilot/state-paths.js';
import { NexusTriggersView } from '../../ui/view.js';
import { listTriggers, memoSkipCounts, triggerRegistryPath } from '../../loops/trigger-ledger-read.js';

import { discoverWorkflows } from '../../workflow-runtime/discovery.js';
import {
  isChatTriggerNode,
  isDiscordTriggerNode,
  isManualTriggerNode,
  isScheduleTriggerNode,
  isTelegramTriggerNode,
  isWebhookTriggerNode,
} from '../../workflow-runtime/schema.js';
import { jsonResponse } from './json-response.js';
import { checkAuth } from './meta-auth.js';
import type { MetaApiOpts } from './meta-api-opts.js';

export interface TriggerSnapshotEntry {
  workflowName: string;
  nodeId: string;
  variant: 'schedule' | 'webhook' | 'discord' | 'telegram' | 'manual' | 'chat';
  payload: Record<string, unknown>;
}

export interface TriggerSnapshot {
  triggers: TriggerSnapshotEntry[];
  /** Workflow count contributing entries — useful for the PWA panel's
   *  "N workflows · M triggers active" header. */
  workflowsScanned: number;
}

/** Pure: convert the discovered workflow list into a flat trigger
 *  inventory. Exported for unit testability. */
export function buildTriggerSnapshot(
  workflows: ReturnType<typeof discoverWorkflows>,
): TriggerSnapshot {
  const triggers: TriggerSnapshotEntry[] = [];
  for (const wf of workflows) {
    for (const node of wf.definition.nodes ?? []) {
      const workflowName = wf.definition.name;
      const nodeId = node.id;
      if (isScheduleTriggerNode(node)) {
        triggers.push({ workflowName, nodeId, variant: 'schedule', payload: node.scheduleTrigger });
      } else if (isWebhookTriggerNode(node)) {
        triggers.push({ workflowName, nodeId, variant: 'webhook', payload: node.webhookTrigger });
      } else if (isDiscordTriggerNode(node)) {
        triggers.push({ workflowName, nodeId, variant: 'discord', payload: node.discordTrigger as Record<string, unknown> });
      } else if (isTelegramTriggerNode(node)) {
        triggers.push({ workflowName, nodeId, variant: 'telegram', payload: node.telegramTrigger as Record<string, unknown> });
      } else if (isManualTriggerNode(node)) {
        triggers.push({ workflowName, nodeId, variant: 'manual', payload: (node.manualTrigger ?? {}) as Record<string, unknown> });
      } else if (isChatTriggerNode(node)) {
        triggers.push({ workflowName, nodeId, variant: 'chat', payload: node.chatTrigger as Record<string, unknown> });
      }
    }
  }
  return { triggers, workflowsScanned: workflows.length };
}

/** GET /v1/triggers — snapshot of every trigger node in the discovered
 *  workflow set. Each entry is keyed by (workflowName, nodeId) so the
 *  PWA can render an "Active triggers" panel + click-through to the
 *  graph for each one. */
export async function handleTriggersSnapshot(
  req: Request,
  opts: MetaApiOpts,
): Promise<Response> {
  if (!checkAuth(req, opts)) return jsonResponse({ error: 'unauthorized' }, 401);
  const snapshot = buildTriggerSnapshot(discoverWorkflows());
  return jsonResponse(snapshot, 200);
}

// ── NEXUS-TRIGGERS-ONE-VIEW (대표 12-07) ─────────────────────────────────
// «Nexus Triggers» (넥서스 트리거) — one word, one list. Each source keeps its
// own ledger (no copies): the graph trigger registry (`eln loop trigger`),
// eln schedule (schedules.db), chat schedules (schedules.db rows created by
// the chat confirm door) and watch promises (`eln watch`). This reads them
// all and returns one list; CLI (`eln nexus triggers list`), the daemon
// (`GET /v1/nexus/triggers`) and the TUI/desktop Triggers screen render the
// same rows through `renderNexusTriggerLines`. User triggers come first;
// system loops are folded by default.

export type NexusTriggerSource = 'graph' | 'schedule' | 'chat-schedule' | 'watch';

export interface NexusTrigger {
  id: string;
  source: NexusTriggerSource;
  name: string;
  owner: 'user' | 'system';
  when: { rule: string; next: string | null };
  lastResult: { status: string; at: string | null } | null;
  /** Memo-skipped windows inside the policy's skip window. */
  skipped: number;
  enabled: boolean;
  /** `eln` argv for on/off and run-now — null when the source has no such door. */
  controls: { toggle: string[] | null; runNow: string[] | null };
}

export interface NexusTriggerView {
  triggers: NexusTrigger[];
  counts: { user: number; system: number };
  folded: { system: number };
}

interface NexusTriggerPolicy { nextRunScanMinutes: number; skipWindowHours: number }

export function nexusTriggerPolicy(): NexusTriggerPolicy {
  const raw = parseYaml(readFileSync(new URL('../../../graphs/policies/nexus-triggers.yaml', import.meta.url), 'utf8')) as Record<string, unknown> | null;
  const n = (key: string): number => {
    const v = raw?.[key];
    if (typeof v !== 'number' || !Number.isSafeInteger(v) || v < 1) throw new Error(`Invalid nexus-triggers policy field: ${key}`);
    return v;
  };
  if (raw?.version !== 1) throw new Error('Invalid nexus-triggers policy version');
  return { nextRunScanMinutes: n('next_run_scan_minutes'), skipWindowHours: n('skip_window_hours') };
}

const MINUTE = 60_000;

function nextCron(expr: string, now: Date, scanMinutes: number, timeZone?: string): string | null {
  const start = Math.floor(now.getTime() / MINUTE) * MINUTE + MINUTE;
  for (let i = 0; i < scanMinutes; i++) {
    const at = new Date(start + i * MINUTE);
    if (cronMatches(expr, at, timeZone ? { timeZone } : undefined)) return at.toISOString();
  }
  return null;
}

function openReadOnly(path: string): Database | null {
  return existsSync(path) ? new Database(path, { readonly: true }) : null;
}

function graphTriggers(stateRoot: string, now: Date, policy: NexusTriggerPolicy): NexusTrigger[] {
  const db = openReadOnly(triggerRegistryPath(stateRoot));
  if (!db) return [];
  try {
    const skips = memoSkipCounts(db, new Date(now.getTime() - policy.skipWindowHours * 60 * MINUTE).toISOString());
    return listTriggers(db).map((row): NexusTrigger => ({
      id: row.graphId,
      source: 'graph',
      name: row.graphId,
      owner: 'system',
      when: row.cron
        ? { rule: row.cron, next: nextCron(row.cron, now, policy.nextRunScanMinutes, row.timeZone) }
        : { rule: `condition: ${row.condition?.predicate ? JSON.stringify(row.condition.predicate) : '?'}`, next: null },
      lastResult: row.lastStatus ? { status: row.lastStatus, at: row.lastAt } : null,
      skipped: skips.get(row.graphId) ?? 0,
      enabled: row.stage !== 'retired',
      controls: { toggle: ['loop', 'trigger', row.stage === 'retired' ? 'revive' : 'retire', row.graphId], runNow: null },
    }));
  } finally { db.close(); }
}

const CHAT_SCHEDULE = /\bworkflow run (chat-schedule-[A-Za-z0-9_-]+)\b/;

function scheduleTriggers(stateRoot: string, now: Date, policy: NexusTriggerPolicy): NexusTrigger[] {
  const db = openReadOnly(join(stateRoot, 'schedules.db'));
  if (!db) return [];
  try {
    const rows = db.query('SELECT * FROM schedule_registry ORDER BY id').all() as Array<Record<string, unknown>>;
    const out: NexusTrigger[] = [];
    for (const r of rows) {
      // Ported to the graph registry → that row is the one source (no copy).
      if (r.run_via === 'trigger') continue;
      const id = String(r.id);
      const command = typeof r.command === 'string' ? r.command : '';
      const chat = CHAT_SCHEDULE.exec(command)?.[1];
      const cron = typeof r.cron === 'string' && r.cron ? r.cron : null;
      const interval = typeof r.interval_ms === 'number' ? r.interval_ms : null;
      const lastRun = typeof r.last_run === 'string' ? r.last_run : null;
      const next = cron ? nextCron(cron, now, policy.nextRunScanMinutes)
        : interval ? new Date((lastRun ? Date.parse(lastRun) : now.getTime()) + interval).toISOString() : null;
      const enabled = Number(r.enabled) === 1;
      out.push({
        id,
        source: chat ? 'chat-schedule' : 'schedule',
        name: chat ?? String(r.name),
        owner: r.managed_by === 'daemon' || r.autopilot_id ? 'system' : 'user',
        when: { rule: cron ?? (interval ? `every ${Math.round(interval / MINUTE)}m` : '?'), next },
        lastResult: typeof r.last_status === 'string' ? { status: r.last_status, at: lastRun } : null,
        skipped: 0,
        enabled,
        controls: {
          toggle: r.managed_by === 'daemon' ? null : ['schedule', enabled ? 'disable' : 'enable', id],
          runNow: chat ? ['workflow', 'run', chat] : null,
        },
      });
    }
    return out;
  } finally { db.close(); }
}

function watchTriggers(stateRoot: string): NexusTrigger[] {
  const dir = join(stateRoot, 'watch-promises');
  if (!existsSync(dir)) return [];
  const out: NexusTrigger[] = [];
  for (const file of readdirSync(dir).filter(f => f.endsWith('.jsonl')).sort()) {
    for (const line of readFileSync(join(dir, file), 'utf8').split('\n')) {
      if (!line.trim()) continue;
      const row = JSON.parse(line) as Record<string, unknown>;
      if (row.type === 'observation') continue;
      const target = row.target as { url?: string; command?: string[] } | undefined;
      const status = String(row.status);
      out.push({
        id: String(row.id),
        source: 'watch',
        name: target?.url ?? (target?.command ?? []).join(' '),
        owner: 'user',
        when: { rule: `every ${row.every}m until ${new Date(Number(row.until)).toISOString()}`, next: status === 'active' ? new Date(Number(row.nextAt)).toISOString() : null },
        lastResult: status === 'active' ? null : { status, at: null },
        skipped: 0,
        enabled: status === 'active',
        controls: { toggle: null, runNow: null },
      });
    }
  }
  return out;
}

/** Where each source keeps its ledger. One string = one test universe holding all of them. */
export interface NexusTriggerRoots { graph: string; schedule: string; watch: string }

/** The live roots — the same resolution each source's own door uses. */
export function liveNexusTriggerRoots(): NexusTriggerRoots {
  return { graph: effectiveInstanceRoot(), schedule: dirname(schedulesDbPath()), watch: elanousStateRoot() };
}

/** Every trigger from every source (read-only · each source stays the one ledger). */
export function collectNexusTriggers(roots: string | NexusTriggerRoots = liveNexusTriggerRoots(), opts: { now?: Date } = {}): NexusTrigger[] {
  const r = typeof roots === 'string' ? { graph: roots, schedule: roots, watch: roots } : roots;
  const now = opts.now ?? new Date();
  const policy = nexusTriggerPolicy();
  return [...graphTriggers(r.graph, now, policy), ...scheduleTriggers(r.schedule, now, policy), ...watchTriggers(r.watch)];
}

/** Default filter: user triggers first; system loops folded unless asked. */
export function nexusTriggerView(all: NexusTrigger[], opts: { showSystem?: boolean } = {}): NexusTriggerView {
  const byNext = (a: NexusTrigger, b: NexusTrigger) => (a.when.next ?? '￿').localeCompare(b.when.next ?? '￿') || a.name.localeCompare(b.name);
  const user = all.filter(t => t.owner === 'user').sort(byNext);
  const system = all.filter(t => t.owner === 'system').sort(byNext);
  return {
    triggers: opts.showSystem ? [...user, ...system] : user,
    counts: { user: user.length, system: system.length },
    folded: { system: opts.showSystem ? 0 : system.length },
  };
}

/** The one text rendering (CLI · els · TUI/desktop Triggers screen). */
export function renderNexusTriggerLines(view: NexusTriggerView): string[] {
  const head = `Nexus Triggers (넥서스 트리거) · user ${view.counts.user} · system ${view.counts.system}${view.folded.system ? ' (folded)' : ''}`;
  const lines = [head];
  for (const t of view.triggers) {
    const last = t.lastResult ? `${t.lastResult.status}${t.lastResult.at ? ` ${t.lastResult.at}` : ''}` : '—';
    lines.push(`${t.enabled ? '●' : '○'} [${t.owner}] ${t.name} · ${t.source} · ${t.when.rule} · next ${t.when.next ?? '—'} · last ${last}${t.skipped ? ` · skipped(memo) ${t.skipped}` : ''}`);
  }
  if (view.folded.system) lines.push(`▸ system ${view.folded.system} folded — show with --all`);
  return lines;
}

/** The live Triggers screen (TUI · desktop terminal) — same lines as the CLI. */
export function nexusTriggersScreen(roots: string | NexusTriggerRoots = liveNexusTriggerRoots()): NexusTriggersView {
  return new NexusTriggersView(showSystem => renderNexusTriggerLines(nexusTriggerView(collectNexusTriggers(roots), { showSystem })));
}

/** GET /v1/nexus/triggers[?all=1] — the one Nexus Triggers list for desktop · PWA · els. */
export async function handleNexusTriggers(req: Request, opts: MetaApiOpts, roots: string | NexusTriggerRoots = liveNexusTriggerRoots()): Promise<Response> {
  if (!checkAuth(req, opts)) return jsonResponse({ error: 'unauthorized' }, 401);
  const showSystem = new URL(req.url).searchParams.get('all') === '1';
  return jsonResponse(nexusTriggerView(collectNexusTriggers(roots), { showSystem }), 200);
}
