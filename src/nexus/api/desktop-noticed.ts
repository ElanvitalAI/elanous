// DESKTOP-NOTICED-CROSS-PROJECT (0.4.6 P0 · DESKTOP-EXPERIENCE §6 P4) — the Home «Noticed across your projects» panel.
//   Source   ← cross-project proposal cards (src/context-bus/cross-project-memory.ts): a decision / failure / artifact from
//              project A that matches project B's context, each with its evidence excerpt and a link back to A's session.
//   Use      → the suggestion is written into B's project memory (the instructions «What Elanous knows here» shows and edits).
//   Ignore   → learned: that suggestion never comes back (the card id is deterministic, so a regenerated card stays hidden).
//   Show     → client only (the evidence is already in the item).
// Every state change and every first appearance is one line in <stateRoot>/cross-project-memory/noticed-events.jsonl and one
// debug line (elanous logs --category desktop.noticed): suggested · used · ignored. At most 3 suggestions are shown.

import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { debug } from '../../debug/log.js';
import { redactSecretText } from '../../debug/secret-redaction.js';
import {
  crossProjectMemoryDir, generateCrossProjectProposals, ingestExternalCliSessions, listCrossProjectProposals, normalizeProjectPath,
  type CrossProjectProposalCard, type ProjectMemoryCategory,
} from '../../context-bus/cross-project-memory.js';
import { listProjects } from '../../project/project-store.js';
import { getProjectKnowledge } from '../../project/project-knowledge.js';

export const DESKTOP_NOTICED_PATH = '/v1/desktop/noticed';
/** Panel size bound (DESKTOP-EXPERIENCE §4: 제안 ≤3). */
export const NOTICED_MAX = 3; // not-policy: display bound · 출처: 내부 문서 `DESKTOP-EXPERIENCE` §4 «제안 ≤3»

export type NoticedEventKind = 'suggested' | 'used' | 'ignored';

export interface NoticedEvent {
  readonly kind: NoticedEventKind;
  readonly id: string;
  readonly at: string;
  readonly sourceProject: string;
  readonly targetProject: string;
  readonly targetProjectId?: string | null;
}

export interface DesktopHomeNoticed {
  readonly id: string;
  readonly title: string;
  readonly proposal: string;
  readonly category: ProjectMemoryCategory;
  readonly matchedTerms: readonly string[];
  /** No folder paths, session ids or session-file links leave the daemon: the card says which project, not where on disk. */
  readonly sourceProject: { readonly name: string };
  readonly targetProject: { readonly name: string; readonly id: string | null };
  readonly evidence: { readonly source: string; readonly excerpt: string };
}

export interface NoticedDeps {
  readonly stateRoot: string;
  readonly listProposals: () => readonly CrossProjectProposalCard[];
  /** Nexus project id whose folder is the card's target project (null when B is not a registered project). */
  readonly resolveProjectId: (card: CrossProjectProposalCard) => string | null;
  readonly readInstructions: (projectId: string) => string;
  readonly writeInstructions: (projectId: string, text: string) => void;
  readonly now?: () => Date;
}

export function noticedEventsPath(stateRoot: string): string {
  return join(crossProjectMemoryDir(stateRoot), 'noticed-events.jsonl');
}

export function readNoticedEvents(stateRoot: string): NoticedEvent[] {
  const path = noticedEventsPath(stateRoot);
  if (!existsSync(path)) return [];
  const events: NoticedEvent[] = [];
  for (const line of readFileSync(path, 'utf8').split('\n')) {
    if (!line.trim()) continue;
    try { events.push(JSON.parse(line) as NoticedEvent); } catch { /* skip a corrupt line */ }
  }
  return events;
}

function record(stateRoot: string, event: NoticedEvent): void {
  const path = noticedEventsPath(stateRoot);
  mkdirSync(dirname(path), { recursive: true });
  appendFileSync(path, `${JSON.stringify(event)}\n`);
  debug.log('desktop.noticed', event.kind, {
    id: event.id, source: event.sourceProject, target: event.targetProject, projectId: event.targetProjectId ?? null,
  });
}

/** The one line written into B's project memory. Same card → same line (the idempotence key). */
export function memoryLineFor(card: CrossProjectProposalCard): string {
  return `From ${shown(card.sourceProject.name)}: ${shown(card.evidence.excerpt)}`;
}

/** What leaves the card or enters B's memory: secrets masked, one line, bounded. */
const LINE_MAX = 300; // not-policy: one memory line, display/prompt bound
function shown(text: string): string {
  const flat = redactSecretText(text).replace(/[\p{Cc}\s]+/gu, ' ').trim();
  return flat.length <= LINE_MAX ? flat : `${flat.slice(0, LINE_MAX - 1)}…`;
}

/** Cards still worth showing: not ignored, not already used. Highest score first, at most NOTICED_MAX. */
export function visibleCards(cards: readonly CrossProjectProposalCard[], events: readonly NoticedEvent[]): CrossProjectProposalCard[] {
  const settled = new Set(events.filter((e) => e.kind === 'used' || e.kind === 'ignored').map((e) => e.id));
  const seen = new Set<string>();
  return cards
    .filter((card) => { if (settled.has(card.id) || seen.has(card.id)) return false; seen.add(card.id); return true; })
    .sort((a, b) => b.score - a.score || a.id.localeCompare(b.id))
    .slice(0, NOTICED_MAX);
}

/** The Home panel: items + the first-appearance `suggested` event for each card (once per card, ever). */
export function noticedItems(deps: NoticedDeps, onlyProjectId?: string): DesktopHomeNoticed[] {
  const events = readNoticedEvents(deps.stateRoot);
  const announced = new Set(events.filter((e) => e.kind === 'suggested').map((e) => e.id));
  const at = (deps.now?.() ?? new Date()).toISOString();
  // With a project given, only suggestions FOR that open project (its folder = the card's target) are shown or announced.
  const cards = onlyProjectId === undefined ? deps.listProposals() : deps.listProposals().filter((card) => deps.resolveProjectId(card) === onlyProjectId);
  return visibleCards(cards, events).map((card) => {
    const projectId = deps.resolveProjectId(card);
    if (!announced.has(card.id)) {
      announced.add(card.id);
      record(deps.stateRoot, { kind: 'suggested', id: card.id, at, sourceProject: card.sourceProject.name, targetProject: card.targetProject.name, targetProjectId: projectId });
    }
    return {
      id: card.id,
      title: shown(card.title),
      proposal: shown(card.proposal),
      category: card.category,
      matchedTerms: card.matchedTerms,
      sourceProject: { name: shown(card.sourceProject.name) },
      targetProject: { name: shown(card.targetProject.name), id: projectId },
      evidence: { source: card.evidence.source, excerpt: shown(card.evidence.excerpt) },
    };
  });
}

export type NoticedActionResult =
  | { readonly ok: true; readonly action: 'use' | 'ignore'; readonly id: string; readonly projectId?: string; readonly line?: string; readonly alreadyKnown?: boolean }
  | { readonly ok: false; readonly status: number; readonly error: string };

/** Use → append the evidence line to B's project memory (once) · Ignore → remember the refusal. */
export function applyNoticedAction(deps: NoticedDeps, input: { readonly id?: unknown; readonly action?: unknown; readonly projectId?: unknown }): NoticedActionResult {
  if (typeof input.id !== 'string' || !input.id) return { ok: false, status: 400, error: 'A suggestion id is required.' };
  if (input.action !== 'use' && input.action !== 'ignore') return { ok: false, status: 400, error: 'action must be use or ignore.' };
  const card = deps.listProposals().find((c) => c.id === input.id);
  if (!card) return { ok: false, status: 404, error: 'Suggestion not found.' };
  // The caller names the project it is looking at; a card for another project is not actionable from there.
  if (typeof input.projectId === 'string' && deps.resolveProjectId(card) !== input.projectId) return { ok: false, status: 409, error: 'This suggestion is for a different project.' };
  const at = (deps.now?.() ?? new Date()).toISOString();
  const base = { id: card.id, at, sourceProject: card.sourceProject.name, targetProject: card.targetProject.name };
  if (input.action === 'ignore') {
    record(deps.stateRoot, { ...base, kind: 'ignored' });
    return { ok: true, action: 'ignore', id: card.id };
  }
  const projectId = deps.resolveProjectId(card);
  if (!projectId) return { ok: false, status: 409, error: `${card.targetProject.name} is not an open project, so there is no memory to add this to.` };
  const line = memoryLineFor(card);
  const current = deps.readInstructions(projectId);
  const alreadyKnown = current.split('\n').some((existing) => existing.trim() === line);
  if (!alreadyKnown) deps.writeInstructions(projectId, current.trim() ? `${current.replace(/\s+$/u, '')}\n${line}` : line);
  record(deps.stateRoot, { ...base, kind: 'used', targetProjectId: projectId });
  return { ok: true, action: 'use', id: card.id, projectId, line, alreadyKnown };
}

/** Re-scan at most this often: Home reads on every focus, the session files are read from disk. */
const REFRESH_MIN_MS = 60_000; // not-policy: re-scan throttle · 출처: Home reads once per focus (DesktopHome.tsx)
const lastRefresh = new Map<string, number>(); // key: stateRoot + project

/**
 * Project A work → project B open: read the Codex/Claude sessions (read-only), then match every other project's memory against
 * each Nexus project's own context (its name + its instructions) and keep the proposal cards. Never throws: a failed scan leaves
 * the cards already kept.
 */
export function refreshProposals(stateRoot: string, nowMs = Date.now(), onlyProjectId?: string): void {
  const key = `${stateRoot}\0${onlyProjectId ?? ''}`;
  if (nowMs - (lastRefresh.get(key) ?? 0) < REFRESH_MIN_MS) return;
  lastRefresh.set(key, nowMs);
  try {
    ingestExternalCliSessions(stateRoot, { now: new Date(nowMs) });
    const knowledge = getProjectKnowledge();
    for (const project of listProjects()) {
      if (!project.primaryFolder || (onlyProjectId !== undefined && project.id !== onlyProjectId)) continue;
      generateCrossProjectProposals({
        stateRoot, targetProjectPath: project.primaryFolder, targetProjectName: project.name,
        contextText: `${project.name}\n${knowledge.readInstructions(project.id)}`, now: new Date(nowMs),
      });
    }
  } catch (error) {
    debug.log('desktop.noticed', 'refresh-failed', { reason: error instanceof Error ? error.message : String(error) }, { level: 'warn' });
  }
}

/** The daemon's live wiring: proposals from the state root, targets resolved by folder, memory = the project's instructions. */
export function liveNoticedDeps(stateRoot: string): NoticedDeps {
  const knowledge = getProjectKnowledge();
  return {
    stateRoot,
    listProposals: () => listCrossProjectProposals(stateRoot),
    resolveProjectId: (card) => listProjects().find((p) => p.primaryFolder && normalizeProjectPath(p.primaryFolder).key === card.targetProject.key)?.id ?? null,
    readInstructions: (id) => knowledge.readInstructions(id),
    writeInstructions: (id, text) => knowledge.writeInstructions(id, text),
  };
}

export async function handleDesktopNoticed(req: Request, deps: NoticedDeps & { authorize: (req: Request) => boolean }): Promise<Response> {
  if (!deps.authorize(req)) return Response.json({ error: 'unauthorized' }, { status: 401 });
  if (req.method !== 'POST') return Response.json({ error: 'method-not-allowed' }, { status: 405 });
  const body = await req.json().catch(() => null) as { id?: unknown; action?: unknown } | null;
  if (!body) return Response.json({ error: 'Invalid request body.' }, { status: 400 });
  try {
    const result = applyNoticedAction(deps, body);
    return result.ok ? Response.json(result) : Response.json({ error: result.error }, { status: result.status });
  } catch (error) {
    return Response.json({ error: error instanceof Error ? error.message : String(error) }, { status: 400 });
  }
}

/** Run the scan after the response is on its way (it reads session files synchronously). The next Home read sees its cards. */
export function refreshProposalsSoon(stateRoot: string, onlyProjectId?: string): void {
  setTimeout(() => refreshProposals(stateRoot, Date.now(), onlyProjectId), 0);
}
