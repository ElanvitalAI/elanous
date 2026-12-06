// COPILOT-ABSORB ① (대표 12-06 18:1x «코파일럿을 흡수하는 형태로» · 18:2x «채팅에서 이미 프로젝트를 만들었을 것 — 그러면 지나가고,
// 아니면 지정하는 형태») — the Copilot contract at the one entry every person already uses: the first screen's «What do you want
// to do?» line and the chat input. No Copilot screen.
//
// S: the Copilot had its own page (goal box · folder field · done-when) — a second place to start work, next to the chat.
// C: a goal typed into the chat must get the same contract (a folder · checks a machine can verify) without a form: a chat that
//    already belongs to a project asks nothing about the folder, and the checks are never an empty field to fill.
// Q: what does the entry ask, at most once, and how does it tell a goal from a chat line without a keyword list?
// A: `entryAsks(projectId)` — a known project = 0 folder questions · none = one project pick (default = the most recent).
//    `draftDoneWhen` runs the conductor's own clarify (same prompt · same parser · same world receptors): a line the brain
//    cannot turn into a checkable done-when is a chat line (it goes to the chat as before); otherwise the draft checks are shown
//    and ⏎ accepts them as they are (or after removing / adding one). The accepted checks start the conductor as a preset
//    (graph.ts clarify takes a preset as is) — the person is never asked for the checks twice.
//
// 세 얼굴: 관측 = the draft answer names its kind (goal · chat) and why / 판단 근거 = the clarify brain's own JSON (parseClarified) /
//          수복과 인계 = a brain error answers `chat` with the reason — the line still reaches the chat, nothing is lost.
// No node imports: the page (apps/pwa · GoalDraftCard), the daemon door and the sim scene share this file. The draft itself
// (the brain call) is entry-draft.ts, daemon side.
import type { CopilotCheck } from './events.js';
// No .js on a value import here — the PWA bundles this file and webpack does not map .js back to .ts (R-PWA3 · fresh-build P0 12-07).
import { checkLabel } from './copilot-view';

/** A relative path that stays inside the folder (goal.ts re-exports this one). */
export const unsafePath = (p: string): boolean => p.startsWith('/') || p.split(/[\\/]/).includes('..');

export interface EntryProject { readonly id: string; readonly name: string; readonly primaryFolder?: string | null; readonly updatedAt?: string | null; readonly createdAt?: string | null }

/** What the entry asks before a goal runs. `project` = one pick (only when the conversation has no project). */
export interface EntryAsks { readonly project: boolean; readonly questions: number }

/** Pure: a conversation that already belongs to a project asks nothing about the folder; one without asks once. */
export function entryAsks(projectId: string | null | undefined): EntryAsks {
  const project = !projectId;
  return { project, questions: project ? 1 : 0 };
}

/** Pure: the default pick = the most recently touched project that has a folder (null = none yet → New project / Open a folder…). */
export function defaultEntryProject(projects: readonly EntryProject[]): EntryProject | null {
  const withFolder = projects.filter((p) => typeof p.primaryFolder === 'string' && p.primaryFolder.length > 0);
  return [...withFolder].sort((a, b) => (b.updatedAt ?? b.createdAt ?? '').localeCompare(a.updatedAt ?? a.createdAt ?? ''))[0] ?? null;
}

export type DraftAnswer =
  | { readonly kind: 'goal'; readonly doneWhen: readonly CopilotCheck[]; readonly deliverable: string; readonly questions: readonly string[] }
  | { readonly kind: 'chat'; readonly why: string };

/** Pure: the checks the person accepted (the draft minus removed ids ⊕ added lines). An added line is a judge check over the
 *  files the draft already names — a line with no file to read is not addable (null). Ids stay unique. */
export function acceptedChecks(draft: readonly CopilotCheck[], removed: readonly string[], added: readonly string[]): readonly CopilotCheck[] | null {
  const kept = draft.filter((c) => !removed.includes(c.id));
  const paths = [...new Set(draft.flatMap((c) => (c.kind === 'file' ? [c.path] : c.kind === 'judge' ? c.paths : [])))].filter((p) => !unsafePath(p));
  const lines = added.map((a) => a.trim()).filter(Boolean);
  if (lines.length && !paths.length) return null;
  const ids = new Set(kept.map((c) => c.id));
  const extra = lines.map((question, i) => {
    let id = `added-${i + 1}`;
    while (ids.has(id)) id = `${id}x`;
    ids.add(id);
    return { id, kind: 'judge', question, paths } as CopilotCheck;
  });
  const out = [...kept, ...extra];
  return out.length ? out : null;
}

/** The line a check shows on the draft (the same words as the run's done-when list · copilot-view.ts). */
export { checkLabel };
