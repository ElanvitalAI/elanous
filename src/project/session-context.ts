import { readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { debug } from '../debug/log.js';
import { getProject } from './project-store.js';
import { getProjectKnowledge } from './project-knowledge.js';
import { loadSession, updateSessionMeta } from '../session/index.js';

export interface SessionProjectContext {
  cwd: string;
  /** Folder AGENTS.md ⊕ Project-panel instructions, ready to append to a system prompt. */
  instructions?: string;
  /** Project-panel instructions alone (DESKTOP-PROJECT-KNOWLEDGE) — for turns whose preamble already carries AGENTS.md. */
  panelInstructions?: string;
}

/** Project-panel instructions never break a turn: a broken store reads as «no instructions». */
function panelInstructionsFor(projectId: string): string | undefined {
  try { return getProjectKnowledge().instructionsBlock(projectId); }
  catch (error) {
    debug.log('project.knowledge', 'instructions-unavailable', { reason: error instanceof Error ? error.message : String(error) }, { level: 'warn' });
    return undefined;
  }
}

/** The session's own project wins; a validated request project (see {@link requestedProjectId}) fills in when it has none. */
function sessionProjectId(sessionId: string | undefined, requestedProjectId: string | undefined): string | undefined {
  const own = sessionId ? loadSession(sessionId)?.meta.projectId : undefined;
  return own || requestedProjectId || undefined;
}

/**
 * DESKTOP-PROJECT-CHAT-BIND — the `projectId` a prompt request names (desktop `/app/chat?project=<id>`), kept only when it
 * is a string naming an existing project. Anything else is ignored (logged) — a bad id never breaks the turn.
 */
export function requestedProjectId(raw: unknown): string | undefined {
  if (raw === undefined || raw === null) return undefined;
  try {
    if (typeof raw === 'string' && raw.trim() && getProject(raw)) return raw;
  } catch (error) {
    debug.log('project', 'request-project-unavailable', { reason: error instanceof Error ? error.message : String(error) }, { level: 'warn' });
    return undefined;
  }
  debug.log('project', 'request-project-ignored', { projectId: typeof raw === 'string' ? raw.slice(0, 80) : typeof raw });
  return undefined;
}

/** DESKTOP-PROJECT-CHAT-BIND — the ACP path: the desktop chat names its project in `_meta.elanous.projectId`. */
export function requestedProjectFromPromptMeta(promptMeta: Readonly<Record<string, unknown>> | undefined): string | undefined {
  const elanous = promptMeta?.elanous;
  if (!elanous || typeof elanous !== 'object' || Array.isArray(elanous) || !('projectId' in elanous)) return undefined;
  return requestedProjectId((elanous as { projectId?: unknown }).projectId);
}

/**
 * DESKTOP-PROJECT-CHAT-BIND — store the requested project on the conversation once it exists on disk, so the
 * conversation list and project filters see it. Never re-binds a conversation that already has a project; false when
 * nothing was written (no session yet, already bound, store failure — the turn is never broken).
 */
export function bindSessionProject(sessionId: string | undefined, projectId: string | undefined): boolean {
  if (!sessionId || !projectId) return false;
  let bound = false;
  try {
    updateSessionMeta(sessionId, (m) => {
      if (m.projectId) return;
      m.projectId = projectId;
      bound = true;
    });
  } catch (error) {
    debug.log('project', 'assign-failed', { sessionId, projectId, reason: error instanceof Error ? error.message : String(error) }, { level: 'warn' });
    return false;
  }
  if (bound) debug.log('project', 'assign', { sessionId, projectId, previous: null, via: 'prompt' });
  return bound;
}

/** Resolve the assigned project's folder for a persisted conversation, never from client-supplied paths. */
export function resolveSessionProjectContext(sessionId: string | undefined, requestedProjectId?: string): SessionProjectContext | null {
  const projectId = sessionProjectId(sessionId, requestedProjectId);
  if (!projectId) return null;
  const folder = getProject(projectId)?.primaryFolder;
  if (!folder) return null;
  try {
    if (!statSync(folder).isDirectory()) return null;
  } catch { return null; }
  const panelInstructions = panelInstructionsFor(projectId);
  const file = join(folder, 'AGENTS.md');
  let agents: string | undefined;
  try {
    const text = readFileSync(file, 'utf8');
    if (text.trim()) agents = `Project instructions (${file}):\n${text}`;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
  const instructions = [agents, panelInstructions].filter(Boolean).join('\n\n');
  return {
    cwd: folder,
    ...(instructions ? { instructions } : {}),
    ...(panelInstructions ? { panelInstructions } : {}),
  };
}

/**
 * DESKTOP-PROJECT-KNOWLEDGE — the retrieved-passages block for this turn of a project conversation (desktop chat,
 * eln TUI, any ACP brain: they all build their turn here). Undefined when the session has no project, nothing
 * matched, or the index is unavailable — retrieval never breaks a turn.
 */
export function resolveSessionProjectKnowledge(sessionId: string | undefined, userText: string | undefined, requestedProjectId?: string): string | undefined {
  if (!sessionId || !userText?.trim()) return undefined;
  try {
    const projectId = sessionProjectId(sessionId, requestedProjectId);
    if (!projectId) return undefined;
    const turn = getProjectKnowledge().turnKnowledge(projectId, userText);
    if (turn) debug.log('project.knowledge', 'turn-retrieved', { hits: turn.hits.length, chars: turn.block.length });
    return turn?.block;
  } catch (error) {
    debug.log('project.knowledge', 'turn-retrieval-failed', { reason: error instanceof Error ? error.message : String(error) }, { level: 'warn' });
    return undefined;
  }
}
