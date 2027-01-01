import { readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { debug } from '../debug/log.js';
import { getProject } from './project-store.js';
import { getProjectKnowledge } from './project-knowledge.js';
import { getProjectContextReceptor, type InstructionFile, type StateNoteResult, type WorkStepStatus } from './project-context.js';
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
export function sessionProjectId(sessionId: string | undefined, requestedProjectId: string | undefined): string | undefined {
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
  // DESKTOP-PROJECT-CONTEXT — index the project's context folder now, so the conversation's next turn finds dropped files
  if (bound) void getProjectContextReceptor().prepare(projectId).catch(() => { /* the turn's own read re-checks */ });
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
  // DESKTOP-PROJECT-CONTEXT — the instruction files of graphs/policies/project-context.yaml (AGENTS.md · CLAUDE.md ·
  // CONTEXT-INDEX.md …) through the project-context receptor. The TUI's universal preamble already carries AGENTS.md, so
  // `panelInstructions` (that path's block) holds the panel text ⊕ every OTHER instruction file.
  const files = instructionFilesFor(projectId, folder);
  const panelBody = panelInstructions?.replace(/^Project instructions \(set in the Elanous Project panel\):\n/u, '').trim() ?? '';
  const visibleFiles = panelBody
    ? files.filter((f) => !((f.file === 'AGENTS.md' || f.file === 'CLAUDE.md') && f.text.trim() === panelBody))
    : files;
  const block = (f: InstructionFile): string => `Project instructions (${f.path}):\n${f.text}`;
  const others = visibleFiles.filter((f) => f.file !== 'AGENTS.md').map(block);
  const instructions = [...visibleFiles.map(block), panelInstructions].filter(Boolean).join('\n\n');
  const preambleExtra = [panelInstructions, ...others].filter(Boolean).join('\n\n');
  return {
    cwd: folder,
    ...(instructions ? { instructions } : {}),
    ...(preambleExtra ? { panelInstructions: preambleExtra } : {}),
  };
}

/** Instruction files never break a turn: a broken receptor (policy unreadable) falls back to AGENTS.md alone. */
function instructionFilesFor(projectId: string, folder: string): InstructionFile[] {
  try { return getProjectContextReceptor().instructions(projectId); }
  catch (error) {
    debug.log('project.context', 'instructions-unavailable', { reason: error instanceof Error ? error.message : String(error) }, { level: 'warn' });
    const path = join(folder, 'AGENTS.md');
    try {
      const text = readFileSync(path, 'utf8');
      return text.trim() ? [{ file: 'AGENTS.md', path, text, cut: false }] : [];
    } catch { return []; }
  }
}

/** PROJECT-CHAT-READ — the line every project turn carries after its passages. */
export const PROJECT_READ_HINT = 'Project files: the passages above are excerpts. When they do not show every row or column the question '
  + 'needs (status, dates, owners, amounts), call project_read (query = the key word, e.g. «지연»; or file = the cited file) '
  + 'before answering — it reads the whole sheet and shows the rows as a table. Do not search for other tools first, and '
  + 'say a fact is missing only after project_read found nothing.';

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
    // DESKTOP-PROJECT-CONTEXT — the receptor: the context folder is registered as knowledge, the passages for this message are
    // retrieved, and one evidence row «Read: <file>» per file is left for the Project screen (no hint is written by hand).
    const reading = getProjectContextReceptor().read(projectId, userText, { kind: 'chat', sessionId });
    if (reading?.passages.length) debug.log('project.knowledge', 'turn-retrieved', { hits: reading.passages.length, chars: reading.passagesBlock?.length ?? 0 });
    if (!reading?.passagesBlock) return undefined;
    // PROJECT-CHAT-READ (예행 3 D10) — the passages are excerpts; the project's read tool is named here so a partial
    // excerpt leads to reading the rows at step one, not to tool discovery and «cannot tell».
    return `${reading.passagesBlock}\n\n${PROJECT_READ_HINT}`;
  } catch (error) {
    debug.log('project.knowledge', 'turn-retrieval-failed', { reason: error instanceof Error ? error.message : String(error) }, { level: 'warn' });
    return undefined;
  }
}

/**
 * CUSTOMER-A-REHEARSAL-1208 — how a prompt turn enters web research. A project-bound turn (desktop `/app/chat?project=`) answers
 * from the project first: its passages are already in the prompt, so the default research route (a question-plan call, then
 * a fan-out of research agents) only slowed an easy in-project answer to 55 s on minih. Same entry as the member web chat
 * (WEBCHAT-ORDINARY-SKIP-GROUNDING): research on request — the web tools stay with the model.
 */
export function promptResearchEntry(o: { webChatMember: boolean; projectBound: boolean }): 'on-request' | undefined {
  return o.webChatMember || o.projectBound ? 'on-request' : undefined;
}

/**
 * CHAT-STATE-IN-FOLDER — update the project folder's state note at the end of a chat work step so a new chat with
 * another brain can continue from it. Fail-soft: never breaks a turn when no project is bound or writing fails.
 */
export function recordSessionStepState(opts: {
  sessionId: string | undefined;
  projectId?: string;
  stepId?: string;
  brain?: string;
  status: WorkStepStatus;
  goal?: string;
  summary: string;
  next?: string;
  files?: readonly string[];
}): StateNoteResult {
  try {
    const projectId = sessionProjectId(opts.sessionId, opts.projectId);
    if (!projectId) return { ok: false, reason: 'no-project' };
    return getProjectContextReceptor().recordStepState(projectId, {
      ...(opts.stepId ? { stepId: opts.stepId } : {}),
      by: 'chat',
      ref: opts.sessionId ?? 'chat',
      ...(opts.brain ? { brain: opts.brain } : {}),
      status: opts.status,
      ...(opts.goal ? { goal: opts.goal } : {}),
      summary: opts.summary,
      ...(opts.next ? { next: opts.next } : {}),
      ...(opts.files ? { files: opts.files } : {}),
    });
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    debug.log('project.context', 'session-state-failed', { reason }, { level: 'warn' });
    return { ok: false, reason };
  }
}
