// DESKTOP-OVERVIEW-GRID · DESKTOP-NEEDS-YOU-STRIP (0.4.5 P0 · 내부 문서 `DESKTOP-SHELL-REDESIGN` §4c) — the desktop's
// first screen in three calls:
//   GET  /v1/desktop/overview        every desktop terminal pane (state · source · reason · last lines · children) ⊕ the
//                                    Elans (shown after the projects). Read-only; the page groups panes with its chats.
//   POST /v1/desktop/overview/input  answer a pane from the strip: a typed reply (text + Enter) · approve / deny (Elanous
//                                    panes only — eln's own approval keys). A person's input, written as `human`.
//   POST /v1/desktop/overview/pane   open a new pane in a project folder running one chooser launcher (policy ids only —
//                                    the command comes from graphs/policies/desktop-overview.yaml, never from the request).
// No daemon timer, no polling loop: each GET reads the panes once. A plain folder is fine — nothing here reads git.

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { parse as parseYaml } from 'yaml';
import { loadDesktopTerminalLaunchers, resolveDesktopAgy } from './desktop-terminal-launchers-route.js';
import type { ResolveAcpBinPathOpts } from '../../acp/client.js';
import { HandLoopDetector } from '../../acp/hand-loop-detect.js';
import type { DesktopPaneHandoff, DesktopPaneInbox } from '../../maturity/desktop-pane-handoff.js';
import { DESKTOP_PANE_PROMOTION_PATH, type DesktopPromotedOrgan } from '../../desktop-overview/pane-promotion.js';
import { paneStatus } from '../../els/pane-status.js';
import {
  classifyPane,
  DESKTOP_PANE_ID,
  launchLine,
  shellQuote,
  paneInputBytes,
  parseDesktopOverviewPolicy,
  type DesktopOverviewPolicy,
  type OverviewChild,
  type OverviewPane,
  type PaneEventFacts,
  type PaneInput,
} from '../../maturity/desktop-overview.js';

export const DESKTOP_OVERVIEW_POLICY = fileURLToPath(new URL('../../../graphs/policies/desktop-overview.yaml', import.meta.url));

export function loadDesktopOverviewPolicy(path = DESKTOP_OVERVIEW_POLICY): DesktopOverviewPolicy {
  return parseDesktopOverviewPolicy(parseYaml(readFileSync(path, 'utf8')));
}

/** One desktop pane as the daemon holds it (preview-tap-registry · src/preview/terminal.ts). */
export interface DesktopPaneSource {
  readonly terminalId: string;
  readonly cwd: string | null;
  readonly alive: boolean;
  readonly lastOutputAt: number;
  /** The pane's buffer as plain text lines (the newest last); undefined = it could not be read. */
  readonly lines: readonly string[] | undefined;
  /** A command holds the shell's terminal now (it may print nothing). Absent = not known. */
  readonly commandRunning?: boolean;
  readonly shellPid?: number;
}

export interface DesktopOverviewElan {
  readonly id: string;
  readonly template: string;
  readonly state: string;
  readonly goal: string;
  readonly lastTickAt: string;
  readonly steps: number;
}

export interface DesktopOverviewDeps {
  readonly authorize: (req: Request) => boolean;
  readonly policy: () => DesktopOverviewPolicy;
  readonly listPanes: () => readonly DesktopPaneSource[];
  /** The last Elanous event of a pane and its children (pane-events-host.ts). */
  readonly paneEvents: (terminalId: string) => { event: PaneEventFacts | null; children: OverviewChild[] };
  readonly readHandoffs?: (activePanes: readonly string[]) => readonly DesktopPaneHandoff[];
  readonly listElans?: () => readonly DesktopOverviewElan[];
  readonly listPromotedOrgans?: () => readonly DesktopPromotedOrgan[];
  readonly promotePanes?: (terminalIds: readonly string[]) => DesktopPromotedOrgan;
  /** Chat answers being written now, scheduled ones included (UPDATE-WITHOUT-ASKING). */
  readonly answers?: () => number;
  readonly now?: () => number;
}

export interface DesktopOverviewElanItem { readonly id: string; readonly title: string; readonly steps: number; readonly lastTickAt: string }

export interface DesktopOverviewBody {
  readonly panes: OverviewPane[];
  readonly handoffs?: DesktopPaneInbox;
  readonly answers?: number;
  readonly elans: { readonly ok: boolean; readonly items: DesktopOverviewElanItem[]; readonly organs?: readonly DesktopPromotedOrgan[]; readonly error?: string };
}

const json = (body: unknown, status = 200): Response => Response.json(body, { status, headers: { 'cache-control': 'no-store' } });

/** One pane → its overview row (pure given its source and events). */
export function overviewPane(source: DesktopPaneSource, events: { event: PaneEventFacts | null; children: OverviewChild[] }, policy: DesktopOverviewPolicy, now: number): OverviewPane {
  const lines = source.lines ?? [];
  // A program that has just started writes at the top of a tall window: counted from its last text, not from the empty rows below it.
  // Without this the question of Codex about its update had lost its first choice (seen 01-01).
  let end = lines.length;
  while (end > 0 && lines[end - 1]!.trim() === '') end -= 1;
  const read = lines.slice(Math.max(0, end - policy.panes.readLines), end);
  const screen = paneStatus({
    pane: source.terminalId, alive: source.alive, exited: !source.alive, screen: source.lines === undefined ? undefined : read.join('\n'),
    lastOutputAt: source.lastOutputAt, now,
  });
  const visible = read.filter((line) => line.trim() !== '');
  const repeatedBlock = new HandLoopDetector().text(`${visible.join('\n')}\n`) === 'text';
  const verdict = classifyPane({ alive: source.alive, event: events.event, screen, repeatedBlock, now }, policy);
  return {
    terminalId: source.terminalId,
    cwd: source.cwd,
    alive: source.alive,
    lastOutputAt: source.lastOutputAt,
    tail: visible.slice(-policy.panes.tailLines).map((line) => line.slice(0, 240)),
    state: verdict.state,
    source: verdict.source,
    reason: verdict.reason.slice(0, 200),
    runtime: events.event ? 'eln' : null,
    children: events.children,
    ...(source.commandRunning === undefined ? {} : { commandRunning: source.commandRunning }),
    ...(source.shellPid ? { shellPid: source.shellPid } : {}),
  };
}

export async function handleDesktopOverview(req: Request, deps: DesktopOverviewDeps): Promise<Response> {
  if (!deps.authorize(req)) return json({ error: 'unauthorized' }, 401);
  if (new URL(req.url).pathname === DESKTOP_PANE_PROMOTION_PATH) return handlePanePromotion(req, deps);
  if (req.method !== 'GET') return json({ error: 'method-not-allowed' }, 405);
  let policy: DesktopOverviewPolicy;
  try { policy = deps.policy(); } catch (error) { return json({ error: 'policy-unreadable', reason: error instanceof Error ? error.message : String(error) }, 500); }
  const now = (deps.now ?? Date.now)();
  const seen = new Set<string>();
  const panes: OverviewPane[] = [];
  for (const source of deps.listPanes()) {
    if (!DESKTOP_PANE_ID.test(source.terminalId) || seen.has(source.terminalId)) continue;
    seen.add(source.terminalId);
    panes.push(overviewPane(source, deps.paneEvents(source.terminalId), policy, now));
  }
  let elans: DesktopOverviewBody['elans'];
  if (!deps.listElans) elans = { ok: false, items: [], error: 'elan ledger is not wired' };
  else {
    try {
      elans = { ok: true, items: deps.listElans().filter((row) => row.state === 'active').map((row) => ({
        id: row.id, title: row.goal.trim().split(/\r?\n/, 1)[0] || row.template, steps: row.steps, lastTickAt: row.lastTickAt,
      })), ...(deps.listPromotedOrgans ? { organs: deps.listPromotedOrgans() } : {}) };
    } catch (error) {
      console.error('[desktop] overview Elans read failed', error);
      elans = { ok: false, items: [], error: error instanceof Error ? error.message : String(error) };
    }
  }
  const needs = panes.filter((p) => p.state === 'needs-approval' || p.state === 'needs-reply' || p.state === 'asks-update' || p.state === 'error-loop').length;
  console.log(`[desktop] overview tiles=${panes.length} needs=${needs} events=${panes.filter((p) => p.source === 'events').length}`);
  let handoffs: DesktopPaneInbox | undefined;
  if (deps.readHandoffs) {
    try {
      handoffs = { ok: true, items: deps.readHandoffs(panes.filter((pane) => pane.alive).map((pane) => pane.terminalId)) };
    } catch {
      console.warn('[desktop] overview handoff inbox unreadable');
      handoffs = { ok: false, items: [], error: 'inbox-unreadable' };
    }
  }
  const body: DesktopOverviewBody = { panes, elans, ...(handoffs ? { handoffs } : {}), ...(deps.answers ? { answers: deps.answers() } : {}) };
  return json(body);
}

export interface DesktopOverviewInputDeps {
  readonly authorize: (req: Request) => boolean;
  /** Write a person's bytes to the pane; false = no live pane with that id. */
  readonly writePane: (terminalId: string, bytes: string) => boolean | Promise<boolean>;
  readonly paneEvents: (terminalId: string) => { event: PaneEventFacts | null };
}

const readJson = async (req: Request): Promise<Record<string, unknown> | null> => {
  try { const body = await req.json(); return body && typeof body === 'object' && !Array.isArray(body) ? body as Record<string, unknown> : null; } catch { return null; }
};

async function handlePanePromotion(req: Request, deps: DesktopOverviewDeps): Promise<Response> {
  if (req.method !== 'POST') return json({ error: 'method-not-allowed' }, 405);
  const body = await readJson(req);
  if (!Array.isArray(body?.terminalIds) || body.terminalIds.length === 0 ||
    !body.terminalIds.every((id): id is string => typeof id === 'string' && DESKTOP_PANE_ID.test(id))) {
    return json({ error: 'invalid-pane-selection' }, 400);
  }
  const terminalIds = [...new Set<string>(body.terminalIds)];
  const known = new Set(deps.listPanes().map((pane) => pane.terminalId));
  if (terminalIds.some((id) => !known.has(id))) return json({ error: 'pane-not-found' }, 404);
  if (!deps.promotePanes) return json({ error: 'promotion-unavailable' }, 503);
  try {
    const organ = deps.promotePanes(terminalIds);
    console.log(`[desktop] overview promoted organ=${organ.id} members=${terminalIds.length}`);
    return json(organ, 201);
  } catch (error) {
    console.error('[desktop] overview promotion write failed', error);
    return json({ error: 'promotion-write-failed' }, 500);
  }
}

export async function handleDesktopOverviewInput(req: Request, deps: DesktopOverviewInputDeps): Promise<Response> {
  if (!deps.authorize(req)) return json({ error: 'unauthorized' }, 401);
  if (req.method !== 'POST') return json({ error: 'method-not-allowed' }, 405);
  const body = await readJson(req);
  const terminalId = typeof body?.terminalId === 'string' ? body.terminalId : '';
  if (!DESKTOP_PANE_ID.test(terminalId)) return json({ error: 'invalid-terminal' }, 400);
  const kind = body?.kind;
  const input: PaneInput | null = kind === 'reply' && typeof body?.text === 'string' ? { kind: 'reply', text: body.text.slice(0, 4000) }
    : kind === 'approve' ? { kind: 'approve' } : kind === 'deny' ? { kind: 'deny' } : null;
  if (!input) return json({ error: 'invalid-input' }, 400);
  const bytes = paneInputBytes(input, deps.paneEvents(terminalId).event ? 'eln' : null);
  if (bytes === null) return json({ error: input.kind === 'reply' ? 'empty-reply' : 'approval-keys-need-an-elanous-pane' }, 400);
  const delivered = await deps.writePane(terminalId, bytes);
  console.log(`[desktop] overview input pane=${terminalId} kind=${input.kind} delivered=${delivered}`);
  return delivered ? json({ delivered: true }) : json({ delivered: false, error: 'pane-not-found' }, 404);
}

export interface DesktopOverviewPaneDeps {
  readonly authorize: (req: Request) => boolean;
  readonly policy: () => DesktopOverviewPolicy;
  /** The project's folder (a plain folder is fine), or null for an unknown project. */
  readonly projectFolder: (projectId: string) => Promise<string | null>;
  /** The folder a pane without a project starts in. */
  readonly defaultFolder: () => string;
  /** DESKTOP-FIRST-SCREEN — the folder a desktop pane ran in (Resume continues there), or null when the daemon does not know it. */
  readonly paneFolder?: (terminalId: string) => Promise<string | null>;
  /** Start a desktop pane shell in `cwd` and type `command` + Enter into it (empty = a plain shell). Returns its id. */
  readonly agyOptions?: ResolveAcpBinPathOpts;
  readonly spawnPane: (opts: { cwd: string; command: string }) => Promise<string>;
}

export async function handleDesktopOverviewPane(req: Request, deps: DesktopOverviewPaneDeps): Promise<Response> {
  if (!deps.authorize(req)) return json({ error: 'unauthorized' }, 401);
  if (req.method !== 'POST') return json({ error: 'method-not-allowed' }, 405);
  const body = await readJson(req);
  let policy: DesktopOverviewPolicy;
  try { policy = deps.policy(); } catch (error) { return json({ error: 'policy-unreadable', reason: error instanceof Error ? error.message : String(error) }, 500); }
  const launcher = policy.picker.launchers.find((l) => l.id === body?.launcher);
  if (!launcher) return json({ error: 'unknown-launcher' }, 400);
  const projectId = typeof body?.projectId === 'string' && body.projectId.trim() ? body.projectId.trim() : null;
  // Resume of a pane continues in that pane's own folder (the daemon's record — never a path from the request).
  const fromPane = typeof body?.fromPane === 'string' && DESKTOP_PANE_ID.test(body.fromPane) ? body.fromPane : null;
  const paneCwd = fromPane && deps.paneFolder ? await deps.paneFolder(fromPane) : null;
  // Resume never falls back to another folder: that would continue some other session.
  if (body?.fromPane !== undefined && body?.resume === true && !paneCwd) return json({ error: 'pane-folder-unknown' }, 404);
  const cwd = paneCwd ?? (projectId ? await deps.projectFolder(projectId) : deps.defaultFolder());
  if (!cwd) return json({ error: 'unknown-project' }, 404);
  try {
    // DESKTOP-FIRST-SCREEN — Resume (continue the CLI's last session here) or the «What do you want to do?» line as its prompt.
    const resume = body?.resume === true;
    const prompt = typeof body?.prompt === 'string' ? body.prompt : '';
    let command = launchLine(launcher, { resume, prompt });
    let resolvedPath: string | null | undefined;
    if (launcher.id === 'agy') {
      const agy = await resolveDesktopAgy(deps.agyOptions);
      resolvedPath = agy.resolvedPath;
      if (resolvedPath) {
        command = launchLine(launcher, { resume, prompt, resolvedPath });
      } else if (agy.gatekeeperHeld) {
        const message = loadDesktopTerminalLaunchers().launchers.find((entry) => entry.id === launcher.id)?.gatekeeperMessage;
        if (!message) throw new Error('Antigravity Gatekeeper message is missing from the launcher policy');
        command = `printf '%s\\n' ${shellQuote(message)}`;
      } else {
        return json({ error: 'launcher-unavailable', resolvedPath }, 409);
      }
    }
    const terminalId = await deps.spawnPane({ cwd, command });
    console.log(`[desktop] split agent=${launcher.id} pane=${terminalId} project=${projectId ?? 'none'}${resume ? ' resume' : ''}${prompt ? ' prompt' : ''}`);
    return json({ terminalId, launcher: launcher.id, cwd, ...(resolvedPath !== undefined ? { resolvedPath } : {}) });
  } catch (error) {
    return json({ error: 'spawn-failed', reason: error instanceof Error ? error.message : String(error) }, 500);
  }
}
