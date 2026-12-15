import type { SimWorldScenario } from '../types.js';

// CUSTOMER-A-REHEARSAL-1208 — a question inside a desktop project chat («로봇사업부 과제 몇 개야?») is answered from the project
// first. Rehearsal 1 on minih (12:09): the turn entered the default web-research route — a 15 s question-plan call, then a
// research fan-out (primary-data · counterevidence · news-filings agents running OmniSearch/Grep over docs/) — and the easy
// answer took 55 s (target 20 s) although the project's own passages were already in the prompt. The member web chat already
// enters research only on request (WEBCHAT-ORDINARY-SKIP-GROUNDING); a project-bound turn takes the same entry.
export const simWorldScenarios: readonly SimWorldScenario[] = [
  { id: 'DESKTOP-PROJECT-CHAT-RESEARCH-ON-REQUEST', title: 'A project-bound desktop chat turn enters web research only on request; a plain chat keeps the default route',
    async run(ctx) {
      const mod = await import(new URL('../../../project/session-context.ts', import.meta.url).href) as Record<string, unknown>;
      const entry = mod.promptResearchEntry as undefined | ((o: { webChatMember: boolean; projectBound: boolean }) => 'on-request' | undefined);
      if (typeof entry !== 'function') {
        ctx.recorder.event('desktop.project-research-entry.check', { ok: false, rule: 'missing' });
        return { ok: false, diff: 'no research-entry rule for a project-bound turn — it enters the default web-research route (55 s easy answer)' };
      }
      const project = entry({ webChatMember: false, projectBound: true });
      const member = entry({ webChatMember: true, projectBound: false });
      const plain = entry({ webChatMember: false, projectBound: false });
      const ok = project === 'on-request' && member === 'on-request' && plain === undefined;
      ctx.recorder.event('desktop.project-research-entry.check', { ok, project: project ?? null, member: member ?? null, plain: plain ?? null });
      return ok ? { ok: true } : { ok: false, diff: `project=${project} member=${member} plain=${plain}` };
    } },
];
