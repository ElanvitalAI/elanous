// COPILOT-ABSORB ① — the draft, daemon side: the conductor's own clarify (prompt · parser · world receptors) once, without a
// run. Rules and the answer shape = entry.ts. A line the brain cannot turn into a checkable done-when is a chat line.
import { clarifyPrompt, parseClarified, type CopilotPolicy, type WorldFacts } from './goal.js';
import type { DraftAnswer } from './entry.js';

/** The world a draft reads when no folder is chosen yet (the first screen before the project pick): nothing about the folder is
 *  claimed — the brain is told it is unknown, and the person sees the draft before any folder is touched. */
export function noFolderWorld(): WorldFacts {
  return { workdir: '(no folder chosen yet — its files and whether it is a git repo are unknown; do not assume either)', git: false, files: [], heads: {} };
}

/** The conductor's clarify, once, without starting a run: goal ⊕ world → the draft checks, or «this is a chat line». */
export async function draftDoneWhen(
  goal: string,
  deps: { readonly policy: CopilotPolicy; readonly llm: (system: string, user: string) => Promise<string>; readonly world: WorldFacts },
): Promise<DraftAnswer> {
  const text = goal.trim();
  if (!text) return { kind: 'chat', why: 'empty line' };
  const { system, user } = clarifyPrompt(text, deps.world, deps.policy, null);
  let answer: string;
  try { answer = await deps.llm(system, user); } catch (e) { return { kind: 'chat', why: `brain: ${e instanceof Error ? e.message : String(e)}` }; }
  const c = parseClarified(answer, deps.policy);
  if ('error' in c) return { kind: 'chat', why: c.error };
  if (c.doneWhen.length < deps.policy.clarify.minChecks) return { kind: 'chat', why: `only ${c.doneWhen.length} checks` };
  return { kind: 'goal', doneWhen: c.doneWhen, deliverable: c.deliverable, questions: c.questions };
}
